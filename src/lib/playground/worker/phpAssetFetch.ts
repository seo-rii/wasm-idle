import {
	loadRuntimeAssetLockEntry,
	verifyRuntimeAssetIntegrity,
	type RuntimeAssetCacheOptions
} from '@wasm-idle/core';
import { decompressGzip } from '@wasm-idle/core/runtime-asset-loader';
import { fetchRuntimeAssetBytes } from './runtimeAssetFetch';

/** The upstream loader names logical Wasm and intl files. Static hosting serves their gzip objects. */
export function createPhpAssetFetch(
	moduleUrl: string,
	persistentCache: RuntimeAssetCacheOptions | undefined,
	network: typeof fetch,
	cached: typeof fetch
): typeof fetch {
	const root = new URL('./', moduleUrl);
	const scope = { assetRoot: root.href, assetPrefix: 'wasm-php' };
	return async (input, init) => {
		const request = input instanceof Request ? input : undefined;
		const url = new URL(request?.url ?? String(input), root);
		if (
			(init?.method ?? request?.method ?? 'GET') !== 'GET' ||
			url.origin !== root.origin ||
			!url.pathname.startsWith(root.pathname + 'assets/') ||
			!/\.(?:wasm|so)$/.test(url.pathname)
		)
			return cached(input, init);
		const logical = await loadRuntimeAssetLockEntry(url, scope);
		if (!logical?.deliveryPath?.startsWith('wasm-php/') || !logical.bytes)
			return cached(input, init);
		const physical = new URL(logical.deliveryPath.slice('wasm-php/'.length), root);
		physical.search = url.search;
		const encoded = await loadRuntimeAssetLockEntry(physical, scope);
		if (
			encoded?.uncompressedSha256 !== logical.sha256 ||
			encoded?.uncompressedBytes !== logical.bytes
		)
			throw new Error('PHP release asset delivery does not match its logical receipt');
		const signal = init?.signal ?? request?.signal;
		let missing = false;
		let downloaded: Uint8Array<ArrayBuffer>;
		try {
			downloaded = await fetchRuntimeAssetBytes({
				url: physical.href,
				label: 'PHP runtime image',
				expected: encoded,
				maxAssetBytes: Math.max(encoded.bytes ?? 0, logical.bytes),
				persistentCache,
				signal,
				fetch: async (target, options) => {
					const response = await network(target, options);
					missing = response.status === 404;
					return response;
				}
			});
		} catch (error) {
			if (missing && !signal?.aborted) return cached(input, init);
			throw error;
		}
		const bytes = await decompressGzip(downloaded, physical, logical.bytes, signal);
		await verifyRuntimeAssetIntegrity({
			asset: url.href,
			expected: { sha256: logical.sha256, bytes: logical.bytes },
			bytes,
			runtimeId: 'PHP'
		});
		return new Response(Uint8Array.from(bytes), {
			headers: {
				'Content-Type': logical.mediaType ?? 'application/octet-stream',
				'Content-Length': String(bytes.length)
			}
		});
	};
}
