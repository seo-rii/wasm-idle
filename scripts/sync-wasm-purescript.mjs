import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { gzipSync } from 'fflate';
import { format, resolveConfig } from 'prettier';
import { limitWasmMemory } from '../src/lib/playground/wasmMemory.js';
import { compilePureScript } from './runtime-workers/purescript-compiler.mjs';
import { readTarFiles } from './sync-wasm-rescript.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = join(root, 'static/wasm-purescript');
const lockPath = join(root, 'scripts/wasm-purescript-assets.lock.json');
const profilePath = join(root, 'src/lib/playground/wasmPureScriptVersion.ts');
const runtime = createRequire(join(root, 'runtimes/js-sandbox/package.json'));
const quickjs = createRequire(runtime.resolve('quickjs-emscripten'));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const receipt = (bytes) => ({ bytes: bytes.length, sha256: digest(bytes) });
const compress = (bytes) => gzipSync(bytes, { mtime: 0, level: 9 });

function verify(bytes, expected, name) {
	if (!expected || expected.bytes !== bytes.length || expected.sha256 !== digest(bytes))
		throw new Error('PureScript receipt mismatch: ' + name);
}

async function bundle(entry, options) {
	const result = await build({
		absWorkingDir: root,
		entryPoints: [entry],
		bundle: true,
		format: 'esm',
		target: 'es2022',
		minify: true,
		write: false,
		metafile: true,
		tsconfigRaw: {},
		...options
	});
	if (Object.values(result.metafile.outputs).some((output) => output.imports.length))
		throw new Error('PureScript bundles must be self-contained');
	return result.outputFiles[0].contents;
}

async function buildAdapter() {
	return bundle('src/lib/playground/purescript.ts', {
		alias: { '@wasm-idle/core': join(root, 'packages/core/src'), $lib: join(root, 'src/lib') },
		plugins: [
			{
				name: 'purescript-standalone',
				setup(builder) {
					builder.onResolve({ filter: /\?raw$/ }, ({ path, resolveDir }) => ({
						path: resolve(resolveDir, path.slice(0, -4)),
						namespace: 'raw'
					}));
					builder.onLoad({ filter: /.*/, namespace: 'raw' }, async ({ path }) => ({
						contents: await readFile(path, 'utf8'),
						loader: 'text'
					}));
				}
			}
		]
	});
}

async function buildLibraries(packages, compiler, notices) {
	const files = new Map();
	for (const [name, info] of Object.entries(packages)) {
		const url =
			'https://packages.registry.purescript.org/' + name + '/' + info.version + '.tar.gz';
		const response = await fetch(url, {
			redirect: 'error',
			signal: AbortSignal.timeout(60000)
		});
		if (!response.ok) throw new Error('Missing PureScript package: ' + url);
		const archive = new Uint8Array(await response.arrayBuffer());
		verify(archive, info, name);
		const prefix = name + '-' + info.version + '/';
		const contents = readTarFiles(gunzipSync(archive));
		notices.set(prefix + 'LICENSE', contents.get(prefix + 'LICENSE'));
		for (const [path, bytes] of contents) {
			if (path.startsWith(prefix + 'src/') && /\.(js|purs)$/u.test(path))
				files.set('lib/' + path, new TextDecoder('utf-8', { fatal: true }).decode(bytes));
		}
	}
	// Build trusted libraries once with the same compiler that runs in the browser.
	// The user-supplied workspace and the optional Judge module always compile from source.
	const result = await compilePureScript(compiler, files);
	if (result.error || !result.modules?.has('Prelude/index.js'))
		throw new Error(result.error || 'Missing PureScript Prelude');
	for (const [name, js] of result.modules) files.set('output/' + name, js);
	for (const [name, cbor] of result.externs)
		files.set('output/' + name, Buffer.from(cbor).toString('base64'));
	for (const extension of ['purs', 'js'])
		files.set(
			'builtin/Judge.' + extension,
			await readFile(
				join(root, 'scripts/runtime-workers/purescript-judge.' + extension),
				'utf8'
			)
		);
	return Buffer.from(
		JSON.stringify(
			Object.fromEntries([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
		)
	);
}

async function buildPayloads(lock, sourceDir, record) {
	const installed = async (name) => {
		const bytes = await readFile(join(target, name));
		verify(bytes, lock.storage[name], name);
		return gunzipSync(bytes);
	};
	const source = sourceDir
		? await readFile(join(sourceDir, 'purs.wasm'))
		: await installed('purs.wasm.gz.bin');
	if (!record) verify(source, lock.assets['purs.wasm'], 'purs.wasm');
	const { bytes: purs } = await limitWasmMemory(source, lock.memoryMiB.compiler * 1024 ** 2, {
		runtimeLabel: 'PureScript'
	});
	const compiler = await WebAssembly.compile(purs);
	if (
		WebAssembly.Module.imports(compiler).some(
			(item) => item.module !== 'wasi_snapshot_preview1'
		)
	)
		throw new Error('PureScript compiler must be a standalone WASI command');

	const quickjsFile = quickjs.resolve('@jitl/quickjs-wasmfile-release-asyncify/wasm');
	const engine = await readFile(quickjsFile);
	if (digest(engine) !== lock.quickjs.sha256) throw new Error('Unexpected QuickJS binary');
	const worker = await bundle('scripts/runtime-workers/wasm-purescript-runner-worker.js', {
		nodePaths: quickjs.resolve.paths('quickjs-emscripten-core'),
		define: { __QUICKJS_PAGES__: String(lock.memoryMiB.quickjs * 16) }
	});
	const notices = new Map([
		['wasm-idle/LICENSE', await readFile(join(root, 'LICENSE'))],
		['quickjs-emscripten/LICENSE', await readFile(resolve(dirname(quickjsFile), '../LICENSE'))],
		[
			'browser_wasi_shim/LICENSE-MIT',
			await readFile(join(root, 'node_modules/@bjorn3/browser_wasi_shim/LICENSE-MIT'))
		]
	]);
	const libraries = await buildLibraries(lock.packages, compiler, notices);
	const notice = sourceDir
		? compress(
				Buffer.concat([
					await readFile(join(sourceDir, 'NOTICE.compiler.txt')),
					...[...notices].flatMap(([name, bytes]) => [
						Buffer.from('\n=== ' + name + ' ===\n\n'),
						bytes
					])
				])
			)
		: compress(await installed('NOTICE.txt.gz'));
	const files = new Map([
		['runner-worker.js', worker],
		['NOTICE.txt.gz', notice]
	]);
	const assets = {};
	for (const [key, bytes] of [
		['purs.wasm', purs],
		['quickjs.wasm', engine],
		['libraries.json', libraries]
	]) {
		const path = key + '.gz.bin';
		const compressed = compress(bytes);
		files.set(path, compressed);
		assets[key] = { ...receipt(bytes), path, compressed: receipt(compressed) };
	}
	return { assets, files };
}

export async function syncWasmPureScriptAssets({
	sourceDir = process.env.PURESCRIPT_COMPILER_DIR,
	targetDir = target,
	record = process.argv.includes('--record'),
	adapterOnly = process.argv.includes('--adapter-only'),
	check = process.argv.includes('--check')
} = {}) {
	if (check && record) throw new Error('Choose --check or --record');
	if (record && !adapterOnly && !sourceDir)
		throw new Error('Recording requires PURESCRIPT_COMPILER_DIR');
	const lock = JSON.parse(await readFile(lockPath, 'utf8'));
	if (!check) await mkdir(targetDir, { recursive: true });
	const install = async (name, bytes) => {
		if (record) lock.storage[name] = receipt(bytes);
		else verify(bytes, lock.storage[name], name);
		const path = join(targetDir, name);
		if (check) verify(await readFile(path), lock.storage[name], name);
		else await writeFile(path, bytes);
	};
	if (adapterOnly) {
		for (const [name, expected] of Object.entries(lock.storage)) {
			if (name !== 'sandbox.mjs')
				verify(await readFile(join(targetDir, name)), expected, name);
		}
	} else {
		const { assets, files } = await buildPayloads(lock, sourceDir, record);
		if (record) {
			lock.assets = assets;
			lock.storage = {};
		} else if (JSON.stringify(lock.assets) !== JSON.stringify(assets)) {
			throw new Error('PureScript payload mismatch');
		}

		for (const [name, bytes] of files) await install(name, bytes);
	}
	const profile = {
		profileId: lock.profileId,
		version: lock.version,
		memoryMiB: lock.memoryMiB,
		assets: lock.assets,
		workerReceipt: lock.storage['runner-worker.js']
	};
	const version = await format(
		'// Generated by sync:wasm-purescript.\nexport const WASM_PURESCRIPT_PROFILE = ' +
			JSON.stringify(profile) +
			' as const;\n',
		{ ...(await resolveConfig(profilePath)), parser: 'typescript' }
	);
	if (check) {
		if ((await readFile(profilePath, 'utf8')) !== version)
			throw new Error('Stale PureScript profile');
	} else await writeFile(profilePath, version);
	await install('sandbox.mjs', await buildAdapter());
	if (record)
		await writeFile(
			lockPath,
			await format(JSON.stringify(lock), {
				...(await resolveConfig(lockPath)),
				parser: 'json'
			})
		);
	return { sourceDir, targetDir };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await syncWasmPureScriptAssets();
