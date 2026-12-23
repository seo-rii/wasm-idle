// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock('../../packages/core/src/persistent-asset-cache.js', async (original) => ({
	...(await original<typeof import('../../packages/core/src/persistent-asset-cache.js')>()),
	readPersistentRuntimeAsset: async ({ identity }: any) => store.get(identity.url)?.slice(),
	writePersistentRuntimeAsset: async ({ identity, bytes }: any) => {
		store.set(identity.url, bytes.slice());
		return true;
	}
}));
import { RUBY_SPLIT_BUNDLE } from '../../packages/core/src/ruby-split.generated.js';
import { preflightRubySplitRuntimeAssets } from '../../packages/core/src/ruby-split.js';

const root = new URL('../../static/wasm-ruby/split/', import.meta.url);
const assets = 1 + Object.keys(RUBY_SPLIT_BUNDLE.assets).length;
const network = vi.fn(async (input: RequestInfo | URL) => {
	const name = new URL(String(input)).pathname.split('/').at(-1)!;
	return new Response(Uint8Array.from(await readFile(new URL(name, root))));
});
const load = (reportProgress = vi.fn()) =>
	preflightRubySplitRuntimeAssets({
		baseUrl: 'https://runtime.test/ruby/',
		fetch: network as unknown as typeof fetch,
		persistentCache: { enabled: true },
		reportProgress
	});

afterEach(() => {
	store.clear();
	network.mockClear();
});

describe('Ruby split persistent cache', () => {
	it('stores the verified files and starts the next session without a download', async () => {
		const first = await load();
		expect(network).toHaveBeenCalledTimes(assets);
		expect(store.size).toBe(assets);
		const progress = vi.fn();
		const second = await load(progress);
		expect(network).toHaveBeenCalledTimes(assets);
		// A deep comparison of 16 MB would take minutes.
		expect(Buffer.from(second.wasmBytes).equals(first.wasmBytes)).toBe(true);
		const last = progress.mock.lastCall![0];
		expect(last.loadedBytes).toBe(last.totalBytes);
	});

	it('does not store a file that fails verification', async () => {
		network.mockImplementationOnce(
			async () => new Response(new Uint8Array(RUBY_SPLIT_BUNDLE.manifest.bytes))
		);
		await expect(load()).rejects.toThrow();
		expect([...store.keys()].some((url) => url.includes(RUBY_SPLIT_BUNDLE.manifest.path))).toBe(
			false
		);
	});
});
