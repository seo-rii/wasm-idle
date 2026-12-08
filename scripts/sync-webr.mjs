import { createHash } from 'node:crypto';
import { installWebRConsole, loadWebRModule } from './runtime-workers/webr-console.mjs';
import { chmod, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_FILE = fileURLToPath(import.meta.url);
const THIS_DIR = path.dirname(THIS_FILE);
const REPO_ROOT = path.resolve(THIS_DIR, '..');
const DEFAULT_SOURCE_DIR = path.resolve(REPO_ROOT, 'node_modules', 'webr', 'dist');
const DEFAULT_TARGET_DIR = path.resolve(REPO_ROOT, 'static', 'webr');
const DEFAULT_VERSION_MODULE_PATH = path.resolve(
	REPO_ROOT,
	'src',
	'lib',
	'playground',
	'wasmRVersion.ts'
);

const WEBR_ASSET_ENTRIES = [
	'webr.js',
	'R.js',
	'R.wasm',
	'webr-worker.js',
	'libRblas.so',
	'libRlapack.so',
	'vfs'
];

async function collectAssetFiles(sourceDir) {
	const files = [];
	for (const entry of WEBR_ASSET_ENTRIES) {
		const sourcePath = path.join(sourceDir, entry);
		const entryStats = await stat(sourcePath).catch(() => null);
		if (!entryStats) {
			throw new Error(`webR asset ${entry} was not found in ${sourceDir}.`);
		}
		if (entryStats.isFile()) {
			files.push(entry);
			continue;
		}
		if (!entryStats.isDirectory()) {
			throw new Error(`webR asset ${entry} is not a file or directory.`);
		}
		await collectDirectoryFiles(sourceDir, entry, files);
	}
	return files.sort();
}

async function collectDirectoryFiles(sourceDir, relativeDir, files) {
	const entries = await readdir(path.join(sourceDir, relativeDir), { withFileTypes: true });
	for (const entry of entries) {
		const relativePath = path.join(relativeDir, entry.name);
		if (entry.isDirectory()) {
			await collectDirectoryFiles(sourceDir, relativePath, files);
			continue;
		}
		if (entry.isFile()) {
			files.push(relativePath);
		}
	}
}

// The bundled R extension registers literal EM_ASM functions during startup.
// Compile the known section into its loader so the pinned runtime works under
// script-src 'wasm-unsafe-eval'. Third-party extensions retain WebR's loader.
function compileBundledEmAsm(loader, wasm) {
	const start = wasm.indexOf(Buffer.from('{Module.canvasCtx.lineWidth = $0;}\0'));
	if (start < 0) throw new Error('Missing WebR embedded callback section.');
	const entries = [];
	let cursor = start;
	while (wasm[cursor] === 123) {
		const end = wasm.indexOf(0, cursor);
		if (end < 0) throw new Error('Unterminated WebR embedded callback.');
		const body = wasm.toString('utf8', cursor, end);
		if (!body.endsWith('}')) break;
		const args = [];
		while (body.includes('$' + args.length)) args.push('$' + args.length);
		entries.push(`[${JSON.stringify(body)},(${args.join(',')})=>${body}]`);
		cursor = end + 1;
	}
	const digest = createHash('sha256').update(wasm.subarray(start, cursor)).digest('hex');
	if (digest !== '0d6f65a74f89797e7b5c4a1330425b3ce630312f67650d2a451c3fae30f6f4d5')
		throw new Error('Unexpected WebR embedded callback section.');
	const original = 'ASM_CONSTS[start]=eval(func)';
	if (loader.split(original).length !== 2) throw new Error('Unsupported WebR EM_ASM loader.');
	return (
		'const wasmIdleEmAsm=new Map([' +
		entries.join(',') +
		']);\n' +
		loader.replace(original, 'ASM_CONSTS[start]=wasmIdleEmAsm.get(body)??eval(func)')
	);
}

async function consoleAssets(sourceDir) {
	let main = await readFile(path.join(sourceDir, 'webr.js'), 'utf8');
	const replacements = [
		[
			'let o={type:"init",data:{config:t,channelType:U.PostMessage}}',
			'this.openWasmIdleConsole=p=>n.postMessage({type:"wasm-idle-open-r-console"},[p]);let o={type:"init",data:{config:t,channelType:U.PostMessage}}'
		],
		[
			'this.objs={},this.Shelter',
			'this.openWasmIdleConsole=p=>this.#e.openWasmIdleConsole(p),this.objs={},this.Shelter'
		]
	];
	for (const [before, after] of replacements) {
		if (main.split(before).length !== 2)
			throw new Error('Unsupported WebR channel glue: ' + before);
		main = main.replace(before, after);
	}
	const binary = await readFile(path.join(REPO_ROOT, 'src/lib/playground/worker/r-console.wasm'));
	const wasm = await readFile(path.join(sourceDir, 'R.wasm'));
	const loader = compileBundledEmAsm(await readFile(path.join(sourceDir, 'R.js'), 'utf8'), wasm);
	const hashes = {};
	for (const [file, bytes] of [
		['R.js', loader],
		['R.wasm', wasm],
		['libRlapack.so', await readFile(path.join(sourceDir, 'libRlapack.so'))]
	]) {
		hashes[file] = createHash('sha256').update(bytes).digest('hex');
	}
	let worker = await readFile(path.join(sourceDir, 'webr-worker.js'), 'utf8');
	const startup = 'setTimeout(()=>{let t=`${X.baseUrl}R.js`;Tt(t)})';
	const inflateImage = 's.gzip&&(o=Lr(o).buffer)';
	if (worker.split(startup).length !== 2 || worker.split(inflateImage).length !== 3)
		throw new Error('Unsupported WebR worker startup or filesystem image glue.');
	worker = worker.replace(
		startup,
		`setTimeout(()=>wasmIdleLoadR(X.baseUrl,c,Tt,${JSON.stringify(hashes)}).catch(error=>setTimeout(()=>{throw error})))`
	);
	// An HTTP Content-Encoding header may already have decoded the upstream VFS image.
	worker = worker.replaceAll(
		inflateImage,
		's.gzip&&new Uint8Array(o)[0]===31&&new Uint8Array(o)[1]===139&&(o=Lr(o).buffer)'
	);
	return new Map([
		['R.js', loader],
		['webr.js', main],
		[
			'webr-worker.js',
			"'use strict';\nconst wasmIdleLoadR=" +
				loadWebRModule.toString() +
				';\n(' +
				installWebRConsole.toString() +
				')(' +
				JSON.stringify(binary.toString('base64')) +
				');\n' +
				worker
		]
	]);
}

async function computeFingerprint(sourceDir, assetFiles, derived) {
	const hash = createHash('sha256');
	for (const fileName of assetFiles) {
		const sourcePath = path.join(sourceDir, fileName);
		hash.update(fileName);
		hash.update('\0');
		hash.update(derived.get(fileName) ?? (await readFile(sourcePath)));
		hash.update('\n');
	}
	return hash.digest('hex').slice(0, 16);
}

async function writeVersionModule(versionModulePath, fingerprint) {
	await mkdir(path.dirname(versionModulePath), { recursive: true });
	const moduleSource = `export const WASM_R_ASSET_VERSION = '${fingerprint}';\n`;
	const current = await readFile(versionModulePath, 'utf8').catch(() => '');
	if (current === moduleSource) return;
	await writeFile(versionModulePath, moduleSource, 'utf8');
}

export async function syncWebRAssets({
	sourceDir = DEFAULT_SOURCE_DIR,
	targetDir = DEFAULT_TARGET_DIR,
	versionModulePath = DEFAULT_VERSION_MODULE_PATH
} = {}) {
	const sourceStats = await stat(sourceDir).catch(() => null);
	if (!sourceStats?.isDirectory()) {
		throw new Error(
			`webR dist directory was not found at ${sourceDir}. Install dependencies with "pnpm install".`
		);
	}
	const assetFiles = await collectAssetFiles(sourceDir);

	const derived = await consoleAssets(sourceDir);
	const fingerprint = await computeFingerprint(sourceDir, assetFiles, derived);
	const versionedTargetDir = path.join(targetDir, fingerprint);
	await rm(targetDir, { recursive: true, force: true });
	await mkdir(versionedTargetDir, { recursive: true });
	for (const fileName of assetFiles) {
		const targetPath = path.join(versionedTargetDir, fileName);
		await mkdir(path.dirname(targetPath), { recursive: true });
		if (derived.has(fileName)) await writeFile(targetPath, derived.get(fileName));
		else await cp(path.join(sourceDir, fileName), targetPath);
		if (fileName.endsWith('.wasm') || fileName.endsWith('.so')) await chmod(targetPath, 0o644);
	}
	await writeVersionModule(versionModulePath, fingerprint);
	return { sourceDir, targetDir: versionedTargetDir, fingerprint, versionModulePath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === THIS_FILE) {
	const [, , sourceDirArg, targetDirArg] = process.argv;
	const { sourceDir, targetDir } = await syncWebRAssets({
		sourceDir: sourceDirArg || DEFAULT_SOURCE_DIR,
		targetDir: targetDirArg || DEFAULT_TARGET_DIR
	});

	console.log(`Synced webR from ${sourceDir} to ${targetDir}`);
}
