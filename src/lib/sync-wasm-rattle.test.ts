// @vitest-environment node
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { RUNTIME_ASSET_LOCK } from '../../packages/core/src/runtime-asset-lock.generated';
import lock from '../../scripts/wasm-rattle-assets.lock.json';
import { WASM_RATTLE_PROFILE as profile } from './playground/wasmRattleVersion';

const root = fileURLToPath(new URL('../../', import.meta.url));
const target = path.join(root, 'static/wasm-rattle');
const receipt = (bytes: Uint8Array) => ({
	bytes: bytes.length,
	sha256: createHash('sha256').update(bytes).digest('hex')
});

describe('Rattle producer and delivery receipts', () => {
	it('matches every installed byte, including decoded EROFS parts and the standalone adapter', async () => {
		expect(profile).toMatchObject({
			profileId: lock.profileId,
			version: lock.rattle.sourceRevision,
			assets: lock.assets,
			kernel: lock.kernel,
			workerReceipt: lock.storage['runner-worker.js'],
			memoryMiB: lock.memoryMiB
		});
		expect((await readdir(target)).sort()).toEqual(Object.keys(lock.storage).sort());
		for (const [name, expected] of Object.entries(lock.storage)) {
			const bytes = await readFile(path.join(target, name));
			expect(receipt(bytes), name).toEqual(expected);
			if (name !== 'NOTICE.txt.gz')
				expect(RUNTIME_ASSET_LOCK.assets['wasm-rattle/' + name], name).toMatchObject(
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
		const notice = gunzipSync(await readFile(path.join(target, 'NOTICE.txt.gz'))).toString(
			'utf8'
		);
		for (const name of [
			'wasm-idle/LICENSE',
			'roomette/LICENSE',
			'go/LICENSE',
			'golang.org/x/arch/LICENSE',
			'rattle/LICENSE',
			'rattle/notices/README.md',
			'rattle/notices/rattle/LICENSE'
		])
			expect(notice.includes('=== ' + name + ' ==='), name).toBe(true);
	}, 30_000);

	it('rejects a changed source archive before producing a guest image', async () => {
		const dir = await mkdtemp(path.join(tmpdir(), 'wasm-idle-rattle-test-'));
		try {
			await expect(
				promisify(execFile)(
					process.execPath,
					['scripts/sync-runtime.mjs', 'wasm-rattle', 'LICENSE', dir],
					{ cwd: root }
				)
			).rejects.toThrow(/receipt mismatch/);
			expect(await readdir(dir)).toEqual([]);
		} finally {
			await rm(dir, { recursive: true });
		}
	}, 30_000);
});
