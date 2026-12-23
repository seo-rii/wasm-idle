// @vitest-environment node
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const store = vi.hoisted(() => new Map<string, Uint8Array>());
const supportsBlobWorkers = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../../packages/core/src/blob-worker-support.js', () => ({ supportsBlobWorkers }));
vi.mock('../../packages/core/src/persistent-asset-cache.js', async (original) => {
	const read = async ({ identity }: any) => store.get(JSON.stringify(identity))?.slice();
	return {
		...(await original<typeof import('../../packages/core/src/persistent-asset-cache.js')>()),
		readPersistentRuntimeAsset: read,
		loadPersistentRuntimeAsset: async ({ identity, load }: any) => {
			const hit = await read({ identity });
			if (hit) return hit;
			const bytes = await load();
			if (sha256(bytes) !== identity.sha256) throw new Error('SHA-256 mismatch');
			store.set(JSON.stringify(identity), bytes.slice());
			return bytes;
		}
	};
});
import {
	createLockedRuntimeAssetUrls,
	loadLockedRuntimeAsset,
	lockedRuntimeAssetUrl
} from '../../packages/core/src/locked-runtime-asset.js';

const root = 'https://app.test/wasm-idle/';
const body = new TextEncoder().encode('runtime file '.repeat(40));
const gzip = new Uint8Array(gzipSync(body));
const entry = (bytes: Uint8Array) => ({ sha256: sha256(bytes), bytes: bytes.byteLength });
const lock: Record<string, any> = {
	[`${root}lib/plain.js`]: { ...entry(body), mediaType: 'text/javascript' },
	[`${root}lib/packed.wasm`]: {
		...entry(body),
		mediaType: 'application/wasm',
		deliveryPath: 'lib/packed.wasm.gz'
	},
	[`${root}lib/packed.wasm.gz`]: {
		...entry(gzip),
		encoding: 'gzip',
		uncompressedSha256: sha256(body),
		uncompressedBytes: body.byteLength
	}
};

function fixture(responses: Record<string, () => Response>) {
	const network = vi.fn(async (url: string, _init?: RequestInit) => {
		const response = responses[url.replace(/\?.*$/u, '')];
		return response ? response() : new Response('missing', { status: 404 });
	});
	const options = {
		assetRoot: root,
		persistentCache: { enabled: true },
		fetch: network as unknown as typeof fetch,
		lookup: (async (url: URL) => lock[url.href]) as never
	};
	return { network, options };
}

beforeEach(() => store.clear());

describe('locked runtime assets', () => {
	it('downloads a pinned file once and then reads it from the cache', async () => {
		const { network, options } = fixture({
			[`${root}lib/plain.js`]: () => new Response(body.slice())
		});
		const url = `${root}lib/plain.js?v=1`;
		for (let attempt = 0; attempt < 2; attempt++)
			expect(await loadLockedRuntimeAsset(url, options)).toEqual({
				bytes: body,
				sha256: sha256(body),
				mediaType: 'text/javascript'
			});
		expect(network).toHaveBeenCalledOnce();
		expect(network).toHaveBeenCalledWith(
			url,
			expect.objectContaining({ credentials: 'omit', redirect: 'error' })
		);
	});

	it('keeps the compressed delivery and returns the decompressed file', async () => {
		const { network, options } = fixture({
			[`${root}lib/packed.wasm.gz`]: () => new Response(gzip.slice())
		});
		for (let attempt = 0; attempt < 2; attempt++) {
			const asset = await loadLockedRuntimeAsset(`${root}lib/packed.wasm`, options);
			expect(asset).toMatchObject({ sha256: sha256(body), mediaType: 'application/wasm' });
			expect(new Uint8Array(asset!.bytes)).toEqual(body);
		}
		expect(network.mock.calls.map(([url]) => url)).toEqual([`${root}lib/packed.wasm.gz`]);
		expect([...store.values()].map((bytes) => bytes.byteLength)).toEqual([gzip.byteLength]);
	});

	it('accepts a host that decodes the delivery and a host without it', async () => {
		const decoded = fixture({
			[`${root}lib/packed.wasm.gz`]: () =>
				new Response(body.slice(), { headers: { 'content-encoding': 'gzip' } })
		});
		for (let attempt = 0; attempt < 2; attempt++)
			expect(
				(await loadLockedRuntimeAsset(`${root}lib/packed.wasm`, decoded.options))?.bytes
			).toEqual(body);
		expect(decoded.network).toHaveBeenCalledOnce();

		store.clear();
		const logical = fixture({
			[`${root}lib/packed.wasm`]: () => new Response(body.slice())
		});
		for (let attempt = 0; attempt < 2; attempt++)
			expect(
				(await loadLockedRuntimeAsset(`${root}lib/packed.wasm`, logical.options))?.bytes
			).toEqual(body);
		expect(logical.network.mock.calls.map(([url]) => url)).toEqual([
			`${root}lib/packed.wasm.gz`,
			`${root}lib/packed.wasm`
		]);
	});

	it('accepts a host that compresses the file with other settings', async () => {
		const stored = new Uint8Array(gzipSync(body, { level: 1 }));
		expect(stored).not.toEqual(gzip);
		const { network, options } = fixture({
			[`${root}lib/packed.wasm.gz`]: () => new Response(stored.slice())
		});
		for (let attempt = 0; attempt < 2; attempt++)
			expect(
				(await loadLockedRuntimeAsset(`${root}lib/packed.wasm`, options))?.bytes
			).toEqual(body);
		expect(network.mock.calls.map(([url]) => url)).toEqual([`${root}lib/packed.wasm.gz`]);

		store.clear();
		const other = fixture({
			[`${root}lib/packed.wasm.gz`]: () => new Response(gzipSync('another file'))
		});
		expect(
			await loadLockedRuntimeAsset(`${root}lib/packed.wasm`, other.options)
		).toBeUndefined();
		expect(store.size).toBe(0);
	});

	it('leaves files that the release does not describe to the caller', async () => {
		const { network, options } = fixture({
			[`${root}lib/plain.js`]: () => new Response('rebuilt by this deployment')
		});
		expect(await loadLockedRuntimeAsset(`${root}lib/plain.js`, options)).toBeUndefined();
		expect(store.size).toBe(0);
		network.mockClear();
		expect(await loadLockedRuntimeAsset(`${root}lib/other.js`, options)).toBeUndefined();
		expect(
			await loadLockedRuntimeAsset(`${root}lib/plain.js?v=1&debug=1`, options)
		).toBeUndefined();
		expect(
			await loadLockedRuntimeAsset(`${root}lib/plain.js`, { ...options, maxAssetBytes: 1 })
		).toBeUndefined();
		expect(
			await loadLockedRuntimeAsset(`${root}lib/plain.js`, {
				...options,
				persistentCache: { enabled: false }
			})
		).toBeUndefined();
		expect(network).not.toHaveBeenCalled();
		expect(lockedRuntimeAssetUrl('not a url')).toBeUndefined();
	});

	it('reports cancellation instead of falling back', async () => {
		const controller = new AbortController();
		const { options } = fixture({
			[`${root}lib/plain.js`]: () => {
				controller.abort(new DOMException('stop', 'AbortError'));
				return new Response(body.slice());
			}
		});
		await expect(
			loadLockedRuntimeAsset(`${root}lib/plain.js`, { ...options, signal: controller.signal })
		).rejects.toMatchObject({ name: 'AbortError' });
	});

	it('creates Blob URLs only for the files that are available', async () => {
		const { options } = fixture({
			[`${root}lib/plain.js`]: () => new Response(body.slice())
		});
		const urls = await createLockedRuntimeAssetUrls(
			[`${root}lib/plain.js?v=1`, `${root}lib/other.js`],
			options
		);
		expect([...urls.keys()]).toEqual([`${root}lib/plain.js?v=1`]);
		const url = urls.get(`${root}lib/plain.js?v=1`)!;
		expect(new Uint8Array(await (await fetch(url)).arrayBuffer())).toEqual(body);
		URL.revokeObjectURL(url);
	});

	it('creates no Blob URL when Workers may not read them', async () => {
		supportsBlobWorkers.mockImplementationOnce(async () => false);
		const plain = vi.fn(() => new Response(body.slice()));
		const { options } = fixture({ [`${root}lib/plain.js`]: plain });
		expect(await createLockedRuntimeAssetUrls([`${root}lib/plain.js`], options)).toEqual(
			new Map()
		);
		expect(plain).not.toHaveBeenCalled();
	});
});
