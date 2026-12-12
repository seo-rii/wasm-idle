import {
	RuntimeAssetCache,
	loadRuntimeAssetLockEntry,
	readPersistentRuntimeAsset,
	resolveRuntimeAssetCacheOptions,
	waitForRuntimeAssetOperation,
	writePersistentRuntimeAsset,
	type RuntimeAssetCacheOptions
} from '@wasm-idle/core';

export interface LockVerifiedFetchOptions {
	/** Directory that the bundled runtime asset lock describes under `assetPrefix`. */
	assetRoot: string;
	/** Lock path prefix for `assetRoot`, for example `wasm-go`. */
	assetPrefix: string;
	/** Separates this consumer's URL references in the shared persistent cache. */
	validationKey: string;
	persistentCache?: RuntimeAssetCacheOptions;
	fetch?: typeof fetch;
	lookup?: typeof loadRuntimeAssetLockEntry;
}

/** A sole `v` fingerprint names the same release file; any other query is not a pinned asset. */
function lockUrl(url: URL) {
	const keys = [...url.searchParams.keys()];
	if (keys.length > 1 || (keys.length === 1 && keys[0] !== 'v') || url.hash) return undefined;
	const canonical = new URL(url.href);
	canonical.search = '';
	return canonical;
}

async function collect(body: ReadableStream<Uint8Array>, limit: number) {
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			length += value.byteLength;
			if (length > limit) {
				await reader.cancel().catch(() => {});
				return undefined;
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const bytes = new Uint8Array(length);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

// The cache shares work until the headers arrive. Each body then owns a
// separate branch. Cancelling a tee must not wait for the other readers.
function shareBody(response: Response, download: AbortController) {
	let readers = 0;
	return (last: boolean, signal?: AbortSignal) => {
		const copy = last ? response : response.clone();
		if (!copy.body) return copy;
		const reader = copy.body.getReader();
		readers++;
		let cancelled = false;
		const cancel = (reason: unknown) => {
			cancelled = true;
			void reader.cancel(reason).catch(() => {});
		};
		const body = new ReadableStream<Uint8Array>(
			{
				start(controller) {
					const abort = () => {
						controller.error(signal!.reason);
						cancel(signal!.reason);
					};
					const release = () => {
						signal?.removeEventListener('abort', abort);
						if (!--readers && cancelled) download.abort(signal?.reason);
					};
					void reader.closed.then(release, release);
					if (signal?.aborted) abort();
					else signal?.addEventListener('abort', abort, { once: true });
				},
				async pull(controller) {
					const chunk = await reader.read();
					if (chunk.done) controller.close();
					else controller.enqueue(chunk.value);
				},
				cancel
			},
			{ highWaterMark: 0 }
		);
		return new Response(body, copy);
	};
}

/**
 * Serve pinned release files from the persistent runtime cache inside a runtime Worker.
 *
 * Only GET requests for files that the bundled asset lock describes are eligible. A
 * network body is stored only after it matches its receipt, and a hit is served only for
 * the exact URL that stored it. Anything else, including a custom or stale deployment
 * whose bytes differ from the lock, is passed through unchanged.
 */
export function createLockVerifiedFetch(options: LockVerifiedFetchOptions): typeof fetch {
	const network = options.fetch ?? globalThis.fetch.bind(globalThis);
	const cache = resolveRuntimeAssetCacheOptions(options.persistentCache);
	if (!cache.enabled) return network;
	const lookup = options.lookup ?? loadRuntimeAssetLockEntry;
	const root = new URL(options.assetRoot);
	const location = { assetRoot: root.href, assetPrefix: options.assetPrefix };
	// Writes that are still storing a network body, by URL. A request for the same file
	// waits for its write instead of downloading the file a second time.
	const pending = new Map<string, Promise<unknown>>();
	const loads = new RuntimeAssetCache();
	const subscribers = new Map<string, number>();
	const neverAborted = new AbortController().signal;
	// Start the one-time inventory import before the runtime's first asset request.
	// An empty relative path would return before importing, so probe a named file.
	void Promise.resolve()
		.then(() => lookup(new URL('wasm-idle-lock-probe', root), location))
		.catch(() => {});
	return (async (input: RequestInfo | URL, init?: RequestInit) => {
		const method = (init?.method ?? 'GET').toUpperCase();
		if (input instanceof Request || method !== 'GET' || new Headers(init?.headers).has('range'))
			return network(input, init);
		const signal = init?.signal ?? undefined;
		let url: URL;
		try {
			url = new URL(String(input), globalThis.location?.href);
		} catch {
			return network(input, init);
		}
		const pinned = lockUrl(url);
		const receipt = pinned
			? await lookup(pinned, { ...location, signal }).catch(() => undefined)
			: undefined;
		signal?.throwIfAborted();
		if (!receipt) return network(input, init);
		const identity = (sha256: string, bytes: number | undefined) => ({
			url: url.href,
			sha256,
			bytes,
			validationKey: options.validationKey
		});
		const stored = identity(receipt.sha256, receipt.bytes);
		// Hosts that send a .gz file with Content-Encoding hand over the decoded body, so
		// such deployments store and reuse the lock's logical receipt instead.
		const decoded =
			receipt.uncompressedSha256 !== undefined && receipt.uncompressedBytes !== undefined
				? identity(receipt.uncompressedSha256, receipt.uncompressedBytes)
				: undefined;
		const writing = pending.get(url.href);
		if (writing) await waitForRuntimeAssetOperation(writing, signal);
		// Register before the first asynchronous storage read. Each waiter receives a
		// fresh body and can abort independently, even if it initiated the fetch.
		const key = JSON.stringify([
			url.href,
			stored.sha256,
			decoded?.sha256,
			init?.credentials,
			init?.mode,
			init?.redirect,
			init?.cache,
			[...new Headers(init?.headers)]
		]);
		subscribers.set(key, (subscribers.get(key) ?? 0) + 1);
		try {
			const response = await loads.share(key, signal ?? neverAborted, async (signal) => {
				const read = (candidate: typeof stored) =>
					readPersistentRuntimeAsset({ identity: candidate, cache, signal }).catch(
						() => undefined
					);
				const hit = (await read(stored)) ?? (decoded ? await read(decoded) : undefined);
				signal?.throwIfAborted();
				if (hit)
					return () =>
						new Response(hit as Uint8Array<ArrayBuffer>, {
							status: 200,
							headers: {
								'content-type': receipt.mediaType ?? 'application/octet-stream',
								'content-length': String(hit.byteLength)
							}
						});
				// Register before the request starts so that a request made meanwhile waits too.
				let release = () => {};
				const write = new Promise<void>((resolve) => (release = resolve));
				pending.set(url.href, write);
				const settle = () => {
					if (pending.get(url.href) === write) pending.delete(url.href);
					release();
				};
				const download = new AbortController();
				let response: Response;
				try {
					response = await network(input, {
						...init,
						signal: AbortSignal.any([signal, download.signal])
					});
				} catch (error) {
					settle();
					throw error;
				}
				const target = response.headers.has('content-encoding') ? decoded : stored;
				if (response.status !== 200 || !response.body || !target) {
					settle();
					return shareBody(response, download);
				}
				const [caller, store] = response.body.tee();
				void collect(store, target.bytes ?? Math.min(cache.maxBytes, cache.maxEntryBytes))
					.then((bytes) =>
						bytes
							? writePersistentRuntimeAsset({ identity: target, cache, bytes })
							: false
					)
					// The write verifies the receipt; a mismatch or full storage only skips caching.
					.catch(() => false)
					.finally(settle);
				return shareBody(new Response(caller, response), download);
			});
			// Transfer the original stream to the last reader. Cloning every response
			// would leave a spare branch buffering the entire download.
			const branch = response(subscribers.get(key) === 1, signal);
			signal?.throwIfAborted();
			return branch;
		} finally {
			const count = subscribers.get(key)! - 1;
			if (count) subscribers.set(key, count);
			else subscribers.delete(key);
		}
	}) as typeof fetch;
}
