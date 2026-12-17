#!/usr/bin/env node
// Reproduces static/wasm-teal/ from the pinned official Teal release.
//
// Teal ships its compiler as the single file `tl.lua`. The asset is that unmodified file from the
// release tag, gzip-compressed with `gzip -9 -n` and stored as `.gz.bin` so static hosts never add
// Content-Encoding. By default the committed files are verified (and copied when a different
// target is given) without touching the network; `--upstream` downloads the tagged sources again.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../', import.meta.url));
export const TEAL_STATIC_DIR = path.join(root, 'static/wasm-teal');
export const TEAL_ASSET_LOCK_PATH = path.join(root, 'scripts/wasm-teal-assets.lock.json');

/** @param {Uint8Array} bytes */
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function readTealAssetLock() {
	return JSON.parse(await readFile(TEAL_ASSET_LOCK_PATH, 'utf8'));
}

/**
 * @param {Uint8Array} bytes
 * @param {{ bytes: number; sha256: string }} receipt
 * @param {string} name
 */
function assertReceipt(bytes, receipt, name) {
	const actualSha256 = sha256(bytes);
	if (bytes.byteLength !== receipt.bytes || actualSha256 !== receipt.sha256) {
		throw new Error(
			`Teal ${name} receipt mismatch: expected ${receipt.bytes} bytes/${receipt.sha256}, got ${bytes.byteLength} bytes/${actualSha256}`
		);
	}
}

/**
 * @param {Record<string, any>} lock
 * @param {(name: string) => Promise<Uint8Array>} readAsset
 */
async function verifyAssets(lock, readAsset) {
	/** @type {Map<string, Uint8Array>} */
	const files = new Map();
	for (const [name, receipt] of Object.entries(lock.assets)) {
		const bytes = await readAsset(name);
		assertReceipt(bytes, receipt, name);
		const upstream = lock.upstream.files[receipt.source];
		if (!upstream) throw new Error(`Teal ${name} has no pinned upstream source`);
		const decoded = name.endsWith('.gz.bin') ? new Uint8Array(gunzipSync(bytes)) : bytes;
		assertReceipt(decoded, upstream, `${name} upstream ${receipt.source}`);
		if (receipt.uncompressedSha256 !== undefined) {
			assertReceipt(
				decoded,
				{ bytes: receipt.uncompressedBytes, sha256: receipt.uncompressedSha256 },
				`${name} decoded`
			);
		}
		files.set(name, bytes);
	}
	return files;
}

/** @param {{ url: string; bytes: number; sha256: string }} source */
async function download(source) {
	const response = await fetch(source.url);
	if (!response.ok) throw new Error(`${source.url} failed with HTTP ${response.status}`);
	const bytes = new Uint8Array(await response.arrayBuffer());
	assertReceipt(bytes, source, source.url);
	return bytes;
}

/**
 * Download the tagged upstream files and rebuild the delivery assets.
 * @param {Record<string, any>} lock
 */
async function produceFromUpstream(lock) {
	/** @type {Map<string, Uint8Array>} */
	const sources = new Map();
	for (const [name, source] of Object.entries(lock.upstream.files)) {
		sources.set(name, await download(/** @type {any} */ (source)));
	}
	return async (/** @type {string} */ name) => {
		const receipt = lock.assets[name];
		const source = sources.get(receipt.source);
		if (!source) throw new Error(`Teal ${name} has no downloaded source`);
		if (!name.endsWith('.gz.bin')) return source;
		return new Uint8Array(
			execFileSync('gzip', lock.compression.arguments, { input: source, maxBuffer: 1 << 26 })
		);
	};
}

/**
 * Verify the committed Teal compiler assets and copy them to another asset root.
 * @param {{ sourceDir?: string; targetDir?: string; upstream?: boolean }} [options]
 */
export async function syncWasmTealAssets({
	sourceDir = TEAL_STATIC_DIR,
	targetDir = sourceDir,
	upstream = false
} = {}) {
	const lock = await readTealAssetLock();
	const readAsset = upstream
		? await produceFromUpstream(lock)
		: async (/** @type {string} */ name) =>
				new Uint8Array(await readFile(path.join(sourceDir, name)));
	const files = await verifyAssets(lock, readAsset);
	if (upstream || path.resolve(sourceDir) !== path.resolve(targetDir)) {
		await mkdir(targetDir, { recursive: true });
		for (const [name, bytes] of files) await writeFile(path.join(targetDir, name), bytes);
	}
	return { sourceDir, targetDir, version: lock.upstream.version };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const upstream = process.argv.includes('--upstream');
	const { version } = await syncWasmTealAssets({ upstream });
	console.log(
		upstream
			? `Synced official Teal ${version} tl.lua into static/wasm-teal`
			: `Verified official Teal ${version} tl.lua assets in static/wasm-teal`
	);
}
