// @vitest-environment node
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { RUNTIME_ASSET_LOCK } from '../../packages/core/src/runtime-asset-lock.generated';
import inputs from '../../producers/wasm-blood/inputs.lock.json';
import lock from '../../scripts/wasm-blood-assets.lock.json';
import { WASM_BLOOD_PROFILE as profile } from './playground/wasmBloodVersion';

const root = fileURLToPath(new URL('../../', import.meta.url));
const target = path.join(root, 'static/wasm-blood');
const receipt = (bytes: Uint8Array) => ({
	bytes: bytes.length,
	sha256: createHash('sha256').update(bytes).digest('hex')
});

describe('Blood delivery receipts', () => {
	it('matches every installed byte and the library index', async () => {
		expect(profile).toMatchObject({
			version: inputs.version,
			assets: lock.assets,
			workerReceipt: lock.storage['runner-worker.js']
		});
		expect((await readdir(target)).sort()).toEqual(Object.keys(lock.storage).sort());
		for (const [name, expected] of Object.entries(lock.storage)) {
			const bytes = await readFile(path.join(target, name));
			expect(receipt(bytes), name).toEqual(expected);
			if (name !== 'NOTICE.txt.gz')
				expect(RUNTIME_ASSET_LOCK.assets['wasm-blood/' + name], name).toMatchObject(
					expected
				);
			const asset = Object.values(lock.assets).find((a) => a.path === name);
			if (asset) {
				expect(expected).toEqual(asset.compressed);
				expect(receipt(gunzipSync(bytes)), name).toEqual({
					bytes: asset.bytes,
					sha256: asset.sha256
				});
			}
		}
		const libraryBytes = Object.entries(lock.assets)
			.filter(([key]) => key.startsWith('library.'))
			.reduce((total, [, asset]) => total + asset.bytes, 0);
		expect(lock.library.reduce((total, [, size]) => total + Number(size), 0)).toBe(
			libraryBytes
		);
		const notice = gunzipSync(await readFile(path.join(target, 'NOTICE.txt.gz'))).toString();
		for (const name of [
			'wasm-idle/LICENSE',
			'@bjorn3/browser_wasi_shim/LICENSE-MIT',
			'blood/LICENSE',
			'blood/THIRD-PARTY-NOTICES.md',
			'blood/UNICODE-LICENSE.txt'
		])
			expect(notice.includes(`=== ${name} ===`), name).toBe(true);
	}, 60_000);

	it('rejects a changed toolchain before writing deliveries', async () => {
		const directory = await mkdtemp(path.join(tmpdir(), 'wasm-idle-blood-test-'));
		const [source, output] = ['source', 'output'].map((name) => path.join(directory, name));
		try {
			for (const name of ['std-store', 'cache', 'licenses'])
				await mkdir(path.join(source, name), { recursive: true });
			await writeFile(path.join(source, 'blood.wasm'), 'changed');
			for (const name of ['LICENSE', 'THIRD-PARTY-NOTICES.md', 'UNICODE-LICENSE.txt'])
				await writeFile(path.join(source, 'licenses', name), name);
			await mkdir(output);
			await expect(
				promisify(execFile)(
					process.execPath,
					['scripts/sync-runtime.mjs', 'wasm-blood', source, output],
					{ cwd: root }
				)
			).rejects.toThrow(/receipt mismatch/);
			expect(await readdir(output)).toEqual([]);
		} finally {
			await rm(directory, { recursive: true });
		}
	}, 30_000);
});
