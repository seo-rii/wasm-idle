// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { PARIGP_MIRROR_BASE_URL, syncWasmPariGpAssets } from '../../scripts/sync-wasm-parigp.mjs';

describe('PARI/GP asset sync', () => {
	it('rejects altered upstream bytes before publishing a bundle', async () => {
		const directory = await mkdtemp(path.join(tmpdir(), 'parigp-sync-test-'));
		const fetchImpl = vi.fn(async () => new Response('corrupt'));
		try {
			await expect(
				syncWasmPariGpAssets({
					targetDir: path.join(directory, 'runtime'),
					versionModulePath: path.join(directory, 'version.ts'),
					fetchImpl
				})
			).rejects.toThrow(/integrity mismatch/);
			expect(fetchImpl).toHaveBeenCalledTimes(1);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	it('rejects oversized upstream files without trying the mirror', async () => {
		const fetchImpl = vi.fn(
			async () => new Response('large', { headers: { 'content-length': '999999999' } })
		);
		await expect(syncWasmPariGpAssets({ fetchImpl })).rejects.toThrow(/exceeds pinned size/);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it.each([
		['is unreachable', async () => Promise.reject(new TypeError('fetch failed'))],
		['returns an error', async () => new Response('', { status: 503 })]
	])('checks the pinned mirror when upstream %s', async (_reason, upstream) => {
		const urls: string[] = [];
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			urls.push(String(input));
			return urls.length === 1 ? upstream() : new Response(gzipSync('altered mirror'));
		});
		await expect(syncWasmPariGpAssets({ fetchImpl })).rejects.toThrow(/integrity mismatch/);
		expect(urls).toEqual([
			'https://pari.math.u-bordeaux.fr/pub/pari/javascript/wasm/gp-2.19.0.js',
			`${PARIGP_MIRROR_BASE_URL}gp.mjs.gz`
		]);
	});

	it('names both sources when neither is available', async () => {
		const fetchImpl = vi.fn(async () => new Response('', { status: 503 }));
		await expect(syncWasmPariGpAssets({ fetchImpl })).rejects.toThrow(
			/gp\.js: neither https:\/\/pari\.math\.u-bordeaux\.fr\/.+ nor its mirror/
		);
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});
});
