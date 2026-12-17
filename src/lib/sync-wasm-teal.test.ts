// @vitest-environment node

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { readTealAssetLock, syncWasmTealAssets } from '../../scripts/sync-wasm-teal.mjs';
import { WASM_TEAL_COMPILER_RECEIPT } from './playground/wasmTealVersion';

it('pins the unmodified tagged tl.lua and its license', async () => {
	const lock = await readTealAssetLock();
	expect(lock.upstream).toMatchObject({
		repository: 'https://github.com/teal-language/tl',
		tag: `v${WASM_TEAL_COMPILER_RECEIPT.tealVersion}`,
		license: 'MIT'
	});
	expect(lock.upstream.files['tl.lua'].url).toBe(
		`https://raw.githubusercontent.com/teal-language/tl/v${WASM_TEAL_COMPILER_RECEIPT.tealVersion}/tl.lua`
	);
	expect(Object.keys(lock.assets).sort()).toEqual([
		'LICENSE.txt',
		WASM_TEAL_COMPILER_RECEIPT.path.replace('wasm-teal/', '')
	]);
	const compiler = await readFile(join('static', WASM_TEAL_COMPILER_RECEIPT.path));
	const license = await readFile('static/wasm-teal/LICENSE.txt', 'utf8');
	expect(gunzipSync(compiler).toString('utf8')).toContain(
		`local VERSION = "${WASM_TEAL_COMPILER_RECEIPT.tealVersion}"`
	);
	expect(license).toContain('Permission is hereby granted, free of charge');
	expect(license).toContain('Hisham Muhammad');
});

it('copies verified Teal assets and rejects a modified compiler', async () => {
	const targetDir = await mkdtemp(join(tmpdir(), 'wasm-idle-teal-sync-'));
	try {
		await expect(syncWasmTealAssets({ targetDir })).resolves.toMatchObject({
			version: WASM_TEAL_COMPILER_RECEIPT.tealVersion
		});
		const name = WASM_TEAL_COMPILER_RECEIPT.path.replace('wasm-teal/', '');
		expect(await readFile(join(targetDir, name))).toEqual(
			await readFile(join('static', WASM_TEAL_COMPILER_RECEIPT.path))
		);
		await writeFile(join(targetDir, name), 'modified');
		await expect(syncWasmTealAssets({ sourceDir: targetDir })).rejects.toThrow(
			'receipt mismatch'
		);
	} finally {
		await rm(targetDir, { recursive: true, force: true });
	}
});
