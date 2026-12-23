import { supportsBlobWorkers } from './blob-worker-support.js';
import {
	loadPersistentRuntimeAsset,
	readPersistentRuntimeAsset,
	resolveRuntimeAssetCacheOptions,
	type RuntimeAssetCacheOptions
} from './persistent-asset-cache.js';
import { loadRuntimeAssetLockEntry } from './runtime-asset-lock-loader.js';
import type { RuntimeAssetLockEntry } from './runtime-asset-lock-manifest.js';

export interface LockedRuntimeAssetOptions {
	/** Directory that the bundled release lock describes under `assetPrefix`. */
	assetRoot: string | URL;
	/** Lock path of `assetRoot`, for example `wasm-duckdb`. */
	assetPrefix?: string;
	persistentCache?: RuntimeAssetCacheOptions;
	/** Leave larger files to the runtime's own loader, which reports the limit. */
	maxAssetBytes?: number;
	signal?: AbortSignal;
	fetch?: typeof globalThis.fetch;
	lookup?: typeof loadRuntimeAssetLockEntry;
}

export interface LockedRuntimeAsset {
	/** Verified bytes of the file at the requested URL, already decompressed. */
	readonly bytes: Uint8Array<ArrayBuffer>;
	readonly sha256: string;
	readonly mediaType: string;
}

/** A sole `v` fingerprint names the same release file; any other query is not a pinned asset. */
export function lockedRuntimeAssetUrl(input: string | URL): URL | undefined {
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		return undefined;
	}
	const keys = [...url.searchParams.keys()];
	if (keys.length > 1 || (keys.length === 1 && keys[0] !== 'v') || url.hash) return undefined;
	url.search = '';
	return url;
}

/** Read a whole stream that may not exceed `limit` bytes. */
async function readBody(stream: ReadableStream<Uint8Array>, limit: number) {
	const reader = stream.getReader();
	const bytes = new Uint8Array(limit);
	let length = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return bytes.subarray(0, length);
			if (value.byteLength > limit - length)
				throw new Error('Pinned release file is larger than its receipt');
			bytes.set(value, length);
			length += value.byteLength;
		}
	} catch (error) {
		void reader.cancel(error).catch(() => {});
		throw error;
	}
}

const gunzip = (bytes: Uint8Array) =>
	new Response(bytes as Uint8Array<ArrayBuffer>).body!.pipeThrough(
		new DecompressionStream('gzip')
	);

/**
 * Load one file of the bundled release through the persistent cache.
 *
 * Runtimes that download their own files (native `import()`, `importScripts()`, nested
 * Workers) bypass the cache. Their host loads the pinned bytes here and hands them over.
 * The result is `undefined` when the file is not part of the bundled release, its bytes
 * differ, or caching is off, so the caller can keep the runtime's ordinary loading path.
 */
export async function loadLockedRuntimeAsset(
	input: string | URL,
	options: LockedRuntimeAssetOptions
): Promise<LockedRuntimeAsset | undefined> {
	const { signal } = options;
	signal?.throwIfAborted();
	const cache = resolveRuntimeAssetCacheOptions(options.persistentCache);
	const network = options.fetch ?? globalThis.fetch;
	const pinned = lockedRuntimeAssetUrl(input);
	if (!cache.enabled || !pinned || typeof network !== 'function') return undefined;
	const lookup = options.lookup ?? loadRuntimeAssetLockEntry;
	const location = { assetRoot: options.assetRoot, assetPrefix: options.assetPrefix, signal };
	const href = new URL(input).href;
	const request = (url: string, receipt: RuntimeAssetLockEntry) => ({
		identity: {
			url,
			sha256: receipt.sha256,
			bytes: receipt.bytes,
			validationKey: 'locked-runtime-asset-v1'
		},
		cache,
		signal
	});
	const open = async (url: string) => {
		const response = await network.call(globalThis, url, {
			credentials: 'omit',
			redirect: 'error',
			referrerPolicy: 'no-referrer',
			signal
		});
		if (response.status === 200 && response.body) return response;
		void response.body?.cancel().catch(() => {});
		throw new Error(`Pinned release file is unavailable (${response.status})`);
	};
	// The cache verifies the length and SHA-256 of what `body` holds before it stores it.
	const load = (
		url: string,
		receipt: RuntimeAssetLockEntry,
		body?: ReadableStream<Uint8Array> | Uint8Array
	) =>
		loadPersistentRuntimeAsset({
			...request(url, receipt),
			load: async () =>
				body instanceof Uint8Array
					? body
					: await readBody(body ?? (await open(url)).body!, receipt.bytes)
		});
	try {
		const receipt = await lookup(pinned, location);
		if (!receipt || receipt.bytes > (options.maxAssetBytes ?? Infinity)) return undefined;
		const result = (bytes: Uint8Array): LockedRuntimeAsset => {
			signal?.throwIfAborted();
			return {
				bytes: bytes as Uint8Array<ArrayBuffer>,
				sha256: receipt.sha256,
				mediaType: receipt.mediaType ?? 'application/octet-stream'
			};
		};
		if (receipt.deliveryPath && typeof DecompressionStream === 'function') {
			// The release stores this file as `<name>.gz`. Keep the smaller body.
			const gzip = new URL(href);
			gzip.pathname += '.gz';
			const physical = await lookup(new URL(`${pinned.href}.gz`), location);
			if (physical?.uncompressedSha256 === receipt.sha256) {
				let compressed = await readPersistentRuntimeAsset(request(gzip.href, physical));
				if (!compressed) {
					// A host that sends Content-Encoding hands over the logical file, which is
					// stored under its own receipt.
					const logical = await readPersistentRuntimeAsset(request(href, receipt));
					if (logical) return result(logical);
					try {
						const response = await open(gzip.href);
						if (response.headers.has('content-encoding'))
							return result(await load(href, receipt, response.body!));
						const body = await readBody(
							response.body!,
							Math.max(physical.bytes, receipt.bytes)
						);
						try {
							compressed = await load(gzip.href, physical, body);
						} catch {
							// A host may compress the same file with other settings.
							signal?.throwIfAborted();
							return result(await load(href, receipt, gunzip(body)));
						}
					} catch {
						// Some hosts store only the logical file.
						signal?.throwIfAborted();
					}
				}
				if (compressed) {
					return result(await readBody(gunzip(compressed), receipt.bytes));
				}
			}
		}
		return result(await load(href, receipt));
	} catch {
		// Preserve cancellation; every other failure keeps the runtime's own loading path.
		signal?.throwIfAborted();
		return undefined;
	}
}

/**
 * Create Blob URLs for the bundled release files among `urls`, keyed by the requested URL.
 * A file that is not available from the bundled release is left out, and so is every file when
 * the content security policy keeps Workers from reading Blob URLs. The caller owns the URLs.
 */
export async function createLockedRuntimeAssetUrls(
	urls: readonly string[],
	options: LockedRuntimeAssetOptions
): Promise<Map<string, string>> {
	if (
		!urls.length ||
		!resolveRuntimeAssetCacheOptions(options.persistentCache).enabled ||
		!(await supportsBlobWorkers())
	)
		return new Map();
	const assets = await Promise.all(
		urls.map(async (url) => [url, await loadLockedRuntimeAsset(url, options)] as const)
	);
	const result = new Map<string, string>();
	for (const [url, asset] of assets) {
		if (!asset) continue;
		result.set(url, URL.createObjectURL(new Blob([asset.bytes], { type: asset.mediaType })));
	}
	return result;
}
