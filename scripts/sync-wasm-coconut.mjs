#!/usr/bin/env node
// Reproduces static/wasm-coconut/ from pinned upstream PyPI wheels.
//
// Coconut publishes a universal pure-Python wheel. On CPython it prefers the cPyparsing C extension,
// which Pyodide cannot load; Coconut's own import fallback then uses pure-Python pyparsing, pinned
// here to the 2.4.7 release Coconut declares for non-CPython interpreters (pyparsing>=2.4.7,<2.4.8).
// No other runtime dependency is needed to compile and run a program: Coconut's command-line,
// highlighting and async helpers (prompt_toolkit, pygments, psutil, anyio, ...) are imported
// lazily or optionally. `--check` only verifies the committed wheels and never touches the network.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const COCONUT_STATIC_DIR = path.join(root, 'static', 'wasm-coconut');
/** @param {Uint8Array} bytes */
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Committed wheels; must equal WASM_COCONUT_WHEELS in src/lib/playground/wasmCoconutVersion.ts. */
export const COCONUT_WHEEL_SOURCES = Object.freeze([
	Object.freeze({
		url: 'https://files.pythonhosted.org/packages/8a/bb/488841f56197b13700afd5658fc279a2025a39e22449b7cf29864669b15d/pyparsing-2.4.7-py2.py3-none-any.whl',
		fileName: 'pyparsing-2.4.7-py2.py3-none-any.whl',
		bytes: 67842,
		sha256: 'ef9d7589ef3c200abe66653d3f1ab1033c3c419ae9b9bdb1240a85b024efc88b'
	}),
	Object.freeze({
		url: 'https://files.pythonhosted.org/packages/0e/03/d31b2dae8b5e53f7d667e48d9d5fae9402ebb26323b999238fb08ea13f77/coconut-3.3.1-py2.py3-none-any.whl',
		fileName: 'coconut-3.3.1-py2.py3-none-any.whl',
		bytes: 601166,
		sha256: '7ec71128c707bb7db9c92b53ad4dcfb32446e0a6cfb04fc2859a9287d245577c'
	})
]);

export const COCONUT_WHEEL_RECEIPTS = Object.freeze(
	COCONUT_WHEEL_SOURCES.map(({ fileName, bytes, sha256 }) =>
		Object.freeze({ fileName, bytes, sha256 })
	)
);

/** @param {Uint8Array} bytes @param {{ fileName: string; bytes: number; sha256: string }} receipt */
export function assertReceipt(bytes, receipt) {
	const actual = { bytes: bytes.length, sha256: sha256(bytes) };
	if (actual.bytes !== receipt.bytes || actual.sha256 !== receipt.sha256) {
		throw new Error(
			`${receipt.fileName} receipt mismatch: expected ${receipt.bytes} bytes/${receipt.sha256}, got ${actual.bytes} bytes/${actual.sha256}`
		);
	}
}

export async function checkCoconutWheels(staticDir = COCONUT_STATIC_DIR) {
	for (const receipt of COCONUT_WHEEL_RECEIPTS) {
		assertReceipt(await readFile(path.join(staticDir, receipt.fileName)), receipt);
	}
}

export async function syncCoconutWheels(staticDir = COCONUT_STATIC_DIR, fetchImpl = fetch) {
	const downloads = [];
	for (const source of COCONUT_WHEEL_SOURCES) {
		const response = await fetchImpl(source.url);
		if (!response.ok) throw new Error(`${source.url} failed with HTTP ${response.status}`);
		const bytes = new Uint8Array(await response.arrayBuffer());
		assertReceipt(bytes, source);
		downloads.push({ fileName: source.fileName, bytes });
	}
	await mkdir(staticDir, { recursive: true });
	for (const { fileName, bytes } of downloads) {
		await writeFile(path.join(staticDir, fileName), bytes);
	}
	await checkCoconutWheels(staticDir);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	if (process.argv.includes('--check')) {
		await checkCoconutWheels();
		console.log('static/wasm-coconut wheels match their pinned receipts');
	} else {
		await syncCoconutWheels();
		console.log(`Synced Coconut wheels into ${COCONUT_STATIC_DIR}`);
	}
}
