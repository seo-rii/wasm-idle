// @vitest-environment node
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { RUNTIME_ASSET_LOCK } from '../../packages/core/src/runtime-asset-lock.generated';
import lock from '../../scripts/wasm-purescript-assets.lock.json';
import { WASM_PURESCRIPT_PROFILE as profile } from './playground/wasmPureScriptVersion';

const root = fileURLToPath(new URL('../../', import.meta.url));
const target = path.join(root, 'static/wasm-purescript');
const receipt = (bytes: Uint8Array) => ({
	bytes: bytes.length,
	sha256: createHash('sha256').update(bytes).digest('hex')
});

describe('PureScript producer and delivery receipts', () => {
	it('matches every installed byte, including decoded compiler, libraries, QuickJS and the standalone adapter', async () => {
		expect(profile).toMatchObject({
			profileId: lock.profileId,
			version: lock.version,
			assets: lock.assets,
			workerReceipt: lock.storage['runner-worker.js'],
			memoryMiB: lock.memoryMiB
		});
		expect((await readdir(target)).sort()).toEqual(Object.keys(lock.storage).sort());
		for (const [name, expected] of Object.entries(lock.storage)) {
			const bytes = await readFile(path.join(target, name));
			expect(receipt(bytes), name).toEqual(expected);
			if (name !== 'NOTICE.txt.gz')
				expect(RUNTIME_ASSET_LOCK.assets['wasm-purescript/' + name], name).toMatchObject(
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
			'quickjs-emscripten/LICENSE',
			'browser_wasi_shim/LICENSE-MIT',
			'ghc/ghc/LICENSE',
			'WebAssembly/wasi-libc/LICENSE',
			'purescript/LICENSE',
			'prelude-6.0.2/LICENSE',
			'console-6.1.0/LICENSE',
			'effect-4.0.0/LICENSE'
		])
			expect(notice.includes('=== ' + name + ' ==='), name).toBe(true);
	}, 30_000);

	it('keeps compiler imports confined to WASI and reserves QuickJS memory for the worker', async () => {
		const load = async (name: string) => {
			const bytes = gunzipSync(await readFile(path.join(target, name + '.wasm.gz.bin')));
			return WebAssembly.Module.imports(await WebAssembly.compile(Uint8Array.from(bytes)));
		};
		const compiler = await load('purs');
		expect(compiler.length).toBeGreaterThan(0);
		expect(compiler.every(({ module }) => module === 'wasi_snapshot_preview1')).toBe(true);
		expect((await load('quickjs')).filter(({ kind }) => kind === 'memory')).toHaveLength(1);
	}, 30_000);

	it('pins every runtime download in the standalone adapter', async () => {
		const module = await readFile(path.join(target, 'sandbox.mjs'));
		expect(module.byteLength).toBeLessThanOrEqual(512 * 1024);
		expect(module.includes(profile.workerReceipt.sha256)).toBe(true);
		for (const asset of Object.values(profile.assets)) {
			expect(module.includes(asset.compressed.sha256), asset.path).toBe(true);
			expect(module.includes(asset.sha256), asset.path).toBe(true);
		}
	});

	it('rejects an unpinned compiler before invoking it', async () => {
		const dir = await mkdtemp(path.join(tmpdir(), 'wasm-idle-purescript-test-'));
		try {
			await writeFile(path.join(dir, 'purs.wasm'), 'unverified');
			await expect(
				promisify(execFile)(
					process.execPath,
					['scripts/sync-runtime.mjs', 'wasm-purescript', dir, dir],
					{ cwd: root }
				)
			).rejects.toThrow(/receipt mismatch/);
			expect(await readdir(dir)).toEqual(['purs.wasm']);
		} finally {
			await rm(dir, { recursive: true });
		}
	}, 30_000);
});
