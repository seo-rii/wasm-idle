import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { gzipSync } from 'fflate';
import { format, resolveConfig } from 'prettier';
import { readTarFiles } from './sync-wasm-rescript.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
/** @param {Uint8Array} bytes */
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const BRIDGE_ANCHOR = 'let s=null;addEventListener("message",';
const LOADER_PREFIX = '!function(){"use strict";';
const LOADER_SUFFIX = '}();\n';

/**
 * Turns the official minizinc-worker.js into an ES module that exports its Emscripten factory.
 * Only the package's own postMessage bridge after the factory is removed; the loader code that
 * instantiates the pinned Wasm program and mounts the pinned data package is kept byte for byte.
 * @param {Uint8Array} bytes
 */
export function deriveMiniZincLoader(bytes) {
	const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	const bridge = text.indexOf(BRIDGE_ANCHOR);
	if (
		!text.startsWith(LOADER_PREFIX) ||
		!text.endsWith(LOADER_SUFFIX) ||
		bridge < 0 ||
		text.indexOf(BRIDGE_ANCHOR, bridge + 1) !== -1 ||
		!text.slice(0, bridge).endsWith(',i=e(t);')
	)
		throw new Error('MiniZinc worker loader layout changed');
	return Buffer.from(
		'const createMiniZincModule=' +
			text.slice(1, bridge) +
			'return i}();\nexport default createMiniZincModule;\n'
	);
}

/**
 * Older syncs wrote the verified loader verbatim. Never follow a link or discard local edits.
 * @param {string} targetDir
 * @param {Uint8Array} verifiedLoader
 */
export async function removeLegacyMiniZincLoader(targetDir, verifiedLoader) {
	const file = path.join(targetDir, 'minizinc.mjs');
	const stat = await lstat(file).catch((error) => {
		if (error.code !== 'ENOENT') throw error;
	});
	if (!stat?.isFile() || stat.size !== verifiedLoader.byteLength) return;
	if ((await readFile(file)).equals(verifiedLoader)) await unlink(file);
}

/** @param {{sourceTarball?:string,targetDir?:string,versionModulePath?:string,fetchImpl?:typeof fetch}} [options] */
export async function syncWasmMiniZincAssets({
	sourceTarball,
	targetDir = path.join(root, 'static/wasm-minizinc'),
	versionModulePath = path.join(root, 'src/lib/playground/wasmMiniZincVersion.ts'),
	fetchImpl = fetch
} = {}) {
	const lock = JSON.parse(
		await readFile(new URL('./wasm-minizinc-assets.lock.json', import.meta.url), 'utf8')
	);
	const tarball = sourceTarball
		? new Uint8Array(await readFile(sourceTarball))
		: new Uint8Array(
				await (
					await fetchImpl(lock.package.tarball, {
						redirect: 'error',
						signal: AbortSignal.timeout(180000)
					})
				).arrayBuffer()
			);
	if (
		tarball.length !== lock.package.bytes ||
		digest(tarball) !== lock.package.sha256 ||
		`sha512-${createHash('sha512').update(tarball).digest('base64')}` !== lock.package.integrity
	)
		throw new Error('MiniZinc npm tarball receipt mismatch');
	const files = readTarFiles(gunzipSync(tarball));
	/** @type {Record<string, Uint8Array>} */
	const verified = {};
	for (const [name, receipt] of Object.entries(lock.upstream)) {
		const bytes = files.get(name);
		if (!bytes || bytes.length !== receipt.bytes || digest(bytes) !== receipt.sha256)
			throw new Error(`MiniZinc ${name} receipt mismatch`);
		verified[name] = bytes;
	}
	const assets = {
		'minizinc.mjs': deriveMiniZincLoader(verified['package/dist/minizinc-worker.js']),
		'minizinc.wasm': verified['package/dist/minizinc.wasm'],
		'minizinc.data': verified['package/dist/minizinc.data']
	};
	for (const [name, bytes] of Object.entries(assets)) {
		if (bytes.length !== lock.assets[name].bytes || digest(bytes) !== lock.assets[name].sha256)
			throw new Error(`MiniZinc derived ${name} receipt mismatch`);
	}
	/** @type {Record<string, Uint8Array>} */
	const notices = {};
	for (const [name, expected] of Object.entries(lock.notices)) {
		const bytes = await readFile(path.join(root, 'runtimes/wasm-minizinc', name));
		if (bytes.length !== expected.bytes || digest(bytes) !== expected.sha256)
			throw new Error(`MiniZinc ${name} notice mismatch`);
		notices[name] = bytes;
	}
	if (digest(notices.LICENSE) !== lock.upstream['package/LICENSE'].sha256)
		throw new Error('MiniZinc LICENSE differs from the npm package');
	const source = await readFile(
		new URL('./runtime-workers/wasm-minizinc-runner-worker.js', import.meta.url),
		'utf8'
	);
	const placeholder = '__WASM_IDLE_MINIZINC_ASSET_LOCK__';
	if (source.split(placeholder).length !== 2)
		throw new Error('MiniZinc worker lock placeholder mismatch');
	const worker = Buffer.from(
		source.replace(placeholder, JSON.stringify({ assets: lock.assets }))
	);
	const workerReceipt = { bytes: worker.length, sha256: digest(worker) };
	const profile = { ...lock, workerReceipt };
	await mkdir(targetDir, { recursive: true });
	for (const [name, bytes] of Object.entries(assets)) {
		// All three payloads are verified before use, even on raw hosts serving .mjs as text.
		const stored = gzipSync(bytes, { level: 9, mtime: 0 });
		const file = name + '.gz.bin';
		if (
			stored.length !== lock.storage[file].bytes ||
			digest(stored) !== lock.storage[file].sha256
		)
			throw new Error(`MiniZinc ${file} storage mismatch`);
		await writeFile(path.join(targetDir, file), stored);
	}
	for (const [name, bytes] of Object.entries(notices))
		await writeFile(path.join(targetDir, name), bytes);
	await writeFile(path.join(targetDir, 'runner-worker.js'), worker);
	await writeFile(
		versionModulePath,
		await format(
			`// Generated by sync:wasm-minizinc.\nexport const WASM_MINIZINC_PROFILE = ${JSON.stringify(profile)} as const;\n`,
			{
				useTabs: true,
				singleQuote: true,
				trailingComma: 'none',
				printWidth: 100,
				...(await resolveConfig(path.join(root, 'src/lib/playground/minizinc.ts'))),
				parser: 'typescript'
			}
		)
	);
	await removeLegacyMiniZincLoader(targetDir, assets['minizinc.mjs']);
	return { targetDir, workerReceipt };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await syncWasmMiniZincAssets());
