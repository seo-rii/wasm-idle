import { RuntimeAssetCache } from './session-asset-cache.js';
import { runtimeAbortReason, waitForRuntimeAssetOperation } from './runtime-asset-operation.js';

export interface ProgressSink {
	set?: (value: number) => void;
}

// Providers can apply different credentials, pins or storage at the same URL.
// Keep both caches within that provider identity and allow unused providers to be collected.
const providerCaches = new WeakMap<typeof fetch, RuntimeAssetCache>();
const neverAborted = new AbortController().signal;

function resolveAssetProvider(fetchImpl?: typeof fetch) {
	const provider = fetchImpl ?? globalThis.fetch;
	if (!provider) throw new Error('Fetch is unavailable while loading runtime assets');
	let cache = providerCaches.get(provider);
	if (!cache) {
		cache = new RuntimeAssetCache();
		providerCaches.set(provider, cache);
	}
	return { provider, cache };
}
const moduleFingerprints = new WeakMap<WebAssembly.Module, Promise<string | undefined>>();

/** The digest belongs to the exact bytes compiled, including cancellable uncached loads. */
export function getCompiledModuleFingerprint(module: WebAssembly.Module) {
	return moduleFingerprints.get(module) ?? Promise.resolve(undefined);
}

async function fingerprintCompiledBytes(bytes: Uint8Array<ArrayBuffer>) {
	try {
		return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) =>
			byte.toString(16).padStart(2, '0')
		).join('');
	} catch {
		// Missing WebCrypto or digest failures affect optional cache reuse only.
		return undefined;
	}
}

const isGzip = (bytes: Uint8Array) =>
	bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;

export const DEFAULT_MAX_DECOMPRESSED_ASSET_BYTES = 128 * 1024 * 1024;
export const DEFAULT_MAX_RUNTIME_JSON_BYTES = 4 * 1024 * 1024;
const DEFAULT_DECOMPRESSION_BUFFER_BYTES = 64 * 1024;
const MAX_ASSET_RESERVATION_BYTES = 64 * 1024 * 1024;

export interface RuntimeJsonFetchOptions {
	fetchImpl?: typeof fetch;
	label?: string;
	maxBytes?: number;
	signal?: AbortSignal;
}

function appendChunk(
	bytes: Uint8Array<ArrayBuffer>,
	offset: number,
	chunk: Uint8Array,
	limit: number,
	initialCapacity: number
) {
	const end = offset + chunk.byteLength;
	if (end > bytes.byteLength) {
		const grown = new Uint8Array(
			Math.min(limit, Math.max(end, bytes.byteLength * 2, initialCapacity))
		);
		if (offset > 0) grown.set(bytes.subarray(0, offset));
		bytes = grown;
	}
	bytes.set(chunk, offset);
	return bytes;
}

async function readBoundedDecompressionStream(
	stream: ReadableStream<Uint8Array>,
	assetUrl: string | URL,
	maxOutputBytes: number,
	signal?: AbortSignal,
	reserveBytes = 0
) {
	const reader = stream.getReader();
	const abortSignal = signal;
	let readerCancelled = false;
	if (abortSignal?.aborted) {
		readerCancelled = true;
		const reason = runtimeAbortReason(abortSignal);
		try {
			void Promise.resolve(reader.cancel(reason)).catch(() => {});
		} catch {}
		try {
			reader.releaseLock();
		} catch {}
		throw reason;
	}
	let cancelOnAbort: (() => void) | undefined;
	const aborted = abortSignal
		? new Promise<never>((_resolve, reject) => {
				cancelOnAbort = () => {
					if (readerCancelled) return;
					readerCancelled = true;
					const reason = runtimeAbortReason(abortSignal);
					try {
						void Promise.resolve(reader.cancel(reason)).catch(() => {});
					} catch {}
					reject(reason);
				};
				abortSignal.addEventListener('abort', cancelOnAbort, { once: true });
			})
		: undefined;
	let bytes = new Uint8Array(
		reserveBytes ? 0 : Math.min(DEFAULT_DECOMPRESSION_BUFFER_BYTES, maxOutputBytes)
	);
	let receivedLength = 0;
	let completed = false;
	let result!: Uint8Array;
	let releaseFailure: { error: unknown } | undefined;
	try {
		throwIfRuntimeAssetAborted(abortSignal);
		while (true) {
			const pendingRead = reader.read();
			const { done, value } = aborted
				? await Promise.race([pendingRead, aborted])
				: await pendingRead;
			throwIfRuntimeAssetAborted(abortSignal);
			if (done) break;
			if (!value) continue;
			const nextLength = receivedLength + value.byteLength;
			if (nextLength > maxOutputBytes) {
				throw new Error(
					`Runtime asset ${assetUrl} decompressed size exceeds the ${maxOutputBytes} byte limit`
				);
			}
			bytes = appendChunk(bytes, receivedLength, value, maxOutputBytes, reserveBytes);
			receivedLength = nextLength;
		}
		throwIfRuntimeAssetAborted(abortSignal);
		result = bytes.subarray(0, receivedLength);
		completed = true;
	} catch (error) {
		if (abortSignal?.aborted) throw runtimeAbortReason(abortSignal);
		if (!readerCancelled) {
			readerCancelled = true;
			try {
				void Promise.resolve(reader.cancel(error)).catch(() => {});
			} catch {}
		}
		throw error;
	} finally {
		if (cancelOnAbort) abortSignal?.removeEventListener('abort', cancelOnAbort);
		try {
			reader.releaseLock();
		} catch (error) {
			if (completed) releaseFailure = { error };
		}
	}
	if (releaseFailure) throw releaseFailure.error;
	return result;
}

function resolveRuntimeAssetUrl(name: string) {
	let resolvedUrl: URL;
	try {
		resolvedUrl = new URL(name, typeof location !== 'undefined' ? location.href : undefined);
	} catch {
		throw new Error('Runtime asset URL must be absolute outside a browser document');
	}
	if (resolvedUrl.protocol !== 'http:' && resolvedUrl.protocol !== 'https:') {
		throw new Error('Runtime assets must use HTTP(S)');
	}
	if (resolvedUrl.username || resolvedUrl.password) {
		throw new Error('Runtime asset URLs must not include credentials');
	}
	if (resolvedUrl.hash) throw new Error('Runtime asset URLs must not include fragments');
	return resolvedUrl;
}

function readContentLength(response: Response) {
	const value = response.headers.get('Content-Length');
	if (value === null) return 0;
	const contentLength = Number(value);
	if (!/^\d+$/u.test(value) || !Number.isSafeInteger(contentLength)) {
		throw new Error('Runtime asset has an invalid Content-Length');
	}
	return contentLength;
}

function throwIfRuntimeAssetAborted(signal?: AbortSignal) {
	if (signal?.aborted) throw runtimeAbortReason(signal);
}

function cancelResponseBody(response: Response, reason?: unknown) {
	try {
		void response.body?.cancel(reason).catch(() => {});
	} catch {}
}

async function readResponseBytes(
	response: Response,
	assetUrl: string | URL,
	maxOutputBytes: number,
	progress?: ProgressSink,
	signal?: AbortSignal,
	reserveBytes = 0
) {
	if (signal?.aborted) {
		const reason = runtimeAbortReason(signal);
		cancelResponseBody(response, reason);
		throw reason;
	}
	let contentLength: number;
	try {
		contentLength = readContentLength(response);
	} catch (error) {
		cancelResponseBody(response, error);
		throw error;
	}
	if (contentLength > maxOutputBytes) {
		cancelResponseBody(response);
		throw new Error(`Runtime asset ${assetUrl} size exceeds the ${maxOutputBytes} byte limit`);
	}
	if (!response.body) {
		const bytes = new Uint8Array(
			await waitForRuntimeAssetOperation(response.arrayBuffer(), signal)
		);
		if (signal?.aborted) throw runtimeAbortReason(signal);
		if (bytes.byteLength > maxOutputBytes) {
			throw new Error(
				`Runtime asset ${assetUrl} size exceeds the ${maxOutputBytes} byte limit`
			);
		}
		// Custom providers may retain the ArrayBuffer returned by a bodyless response.
		const ownedBytes = bytes.slice();
		progress?.set?.(1);
		return { bytes: ownedBytes, ownsExactBuffer: true };
	}

	const abortSignal = signal;
	const reader = response.body.getReader();
	let readerCancelled = false;
	const cancelReader = (reason?: unknown) => {
		if (readerCancelled) return;
		readerCancelled = true;
		try {
			void Promise.resolve(reader.cancel(reason)).catch(() => {});
		} catch {}
	};
	if (abortSignal?.aborted) {
		const reason = runtimeAbortReason(abortSignal);
		cancelReader(reason);
		try {
			reader.releaseLock();
		} catch {}
		throw reason;
	}
	let cancelOnAbort: (() => void) | undefined;
	const aborted = abortSignal
		? new Promise<never>((_resolve, reject) => {
				cancelOnAbort = () => {
					const reason = runtimeAbortReason(abortSignal);
					cancelReader(reason);
					reject(reason);
				};
				abortSignal.addEventListener('abort', cancelOnAbort, { once: true });
			})
		: undefined;
	let bytes!: Uint8Array<ArrayBuffer>;
	let receivedLength = 0;
	let receivedBytes!: Uint8Array<ArrayBuffer>;
	let releaseFailure: { error: unknown } | undefined;
	try {
		bytes = new Uint8Array(
			reserveBytes
				? 0
				: Math.min(maxOutputBytes, contentLength || DEFAULT_DECOMPRESSION_BUFFER_BYTES)
		);
		while (true) {
			throwIfRuntimeAssetAborted(abortSignal);
			const pendingRead = reader.read();
			const { done, value } = aborted
				? await Promise.race([pendingRead, aborted])
				: await pendingRead;
			throwIfRuntimeAssetAborted(abortSignal);
			if (done) break;
			if (!value) continue;
			const nextLength = receivedLength + value.byteLength;
			if (nextLength > maxOutputBytes) {
				const error = new Error(
					`Runtime asset ${assetUrl} size exceeds the ${maxOutputBytes} byte limit`
				);
				cancelReader(error);
				throw error;
			}
			bytes = appendChunk(bytes, receivedLength, value, maxOutputBytes, reserveBytes);
			receivedLength = nextLength;
			if (contentLength > 0) progress?.set?.(receivedLength / contentLength);
		}
		throwIfRuntimeAssetAborted(abortSignal);
		receivedBytes = bytes.subarray(0, receivedLength);
	} catch (error) {
		if (abortSignal?.aborted) {
			const reason = runtimeAbortReason(abortSignal);
			cancelReader(reason);
			throw reason;
		}
		cancelReader(error);
		throw error;
	} finally {
		if (cancelOnAbort) abortSignal?.removeEventListener('abort', cancelOnAbort);
		try {
			reader.releaseLock();
		} catch (error) {
			if (!abortSignal?.aborted) releaseFailure = { error };
		}
	}
	if (abortSignal?.aborted) {
		const reason = runtimeAbortReason(abortSignal);
		cancelReader(reason);
		throw reason;
	}
	if (releaseFailure) throw releaseFailure.error;
	return { bytes: receivedBytes, ownsExactBuffer: receivedBytes.byteLength === bytes.byteLength };
}

export async function fetchRuntimeJson(
	url: string | URL,
	options: RuntimeJsonFetchOptions = {}
): Promise<unknown> {
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_RUNTIME_JSON_BYTES;
	if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
		throw new Error('Runtime JSON byte limit must be a positive safe integer');
	}
	const resolvedUrl = resolveRuntimeAssetUrl(url.toString());
	const label = options.label?.trim() || 'runtime JSON';
	const fetchImpl = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);
	if (!fetchImpl) throw new Error(`Fetch is unavailable while loading ${label}`);
	if (options.signal?.aborted) throw runtimeAbortReason(options.signal);
	const requestInit: RequestInit = {
		cache: 'no-store',
		credentials: 'omit',
		redirect: 'error',
		referrerPolicy: 'no-referrer'
	};
	if (options.signal) requestInit.signal = options.signal;
	const pendingResponse = Promise.resolve(fetchImpl(resolvedUrl.toString(), requestInit));
	const response = await waitForRuntimeAssetOperation(
		pendingResponse,
		options.signal,
		(lateResponse, reason) => {
			cancelResponseBody(lateResponse, reason);
		}
	);
	if (options.signal?.aborted) {
		const reason = runtimeAbortReason(options.signal);
		cancelResponseBody(response, reason);
		throw reason;
	}
	if (response.url) {
		let finalUrl: URL;
		try {
			finalUrl = new URL(response.url);
		} catch {
			cancelResponseBody(response);
			throw new Error(`${label} returned an invalid final URL`);
		}
		if (finalUrl.href !== resolvedUrl.href) {
			cancelResponseBody(response);
			throw new Error(`${label} returned an unexpected final URL`);
		}
	}
	if (!response.ok) {
		cancelResponseBody(response);
		throw new Error(`Failed to load ${label} from ${resolvedUrl}: ${response.status}`);
	}
	const { bytes } = await readResponseBytes(
		response,
		resolvedUrl,
		maxBytes,
		undefined,
		options.signal
	);
	let source: string;
	try {
		source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch (error) {
		throw new Error(`${label} is not valid UTF-8`, { cause: error });
	}
	try {
		return JSON.parse(source) as unknown;
	} catch (error) {
		throw new Error(`${label} is not valid JSON`, { cause: error });
	}
}

export async function decompressGzip(
	bytes: Uint8Array,
	assetUrl: string | URL = 'runtime asset',
	maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_ASSET_BYTES,
	signal?: AbortSignal
) {
	if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 0) {
		throw new Error('Runtime asset decompression limit must be a non-negative safe integer');
	}
	throwIfRuntimeAssetAborted(signal);
	// Browsers expose an already-decoded body when the server sets Content-Encoding: gzip.
	if (!isGzip(bytes)) {
		if (bytes.byteLength > maxOutputBytes) {
			throw new Error(
				`Runtime asset ${assetUrl} decompressed size exceeds the ${maxOutputBytes} byte limit`
			);
		}
		return bytes;
	}
	if (typeof DecompressionStream !== 'function') {
		throw new Error(
			`Failed to decompress runtime asset ${assetUrl}: DecompressionStream('gzip') is unavailable`
		);
	}
	try {
		const compressed = Uint8Array.from(bytes);
		const source = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(compressed);
				controller.close();
			}
		});
		const decompressor = new DecompressionStream('gzip');
		const stream = source.pipeThrough({
			readable: decompressor.readable as ReadableStream<Uint8Array>,
			writable: decompressor.writable as WritableStream<Uint8Array>
		});
		return await readBoundedDecompressionStream(stream, assetUrl, maxOutputBytes, signal);
	} catch (error) {
		if (signal?.aborted) throw runtimeAbortReason(signal);
		throw new Error(
			`Failed to decompress runtime asset ${assetUrl}: ${error instanceof Error ? error.message : String(error)}`
		);
	}
}

async function readGzipResponse(
	response: Response,
	assetUrl: URL,
	maxOutputBytes: number,
	progress?: ProgressSink,
	signal?: AbortSignal,
	reserveBytes = 0
) {
	if (signal?.aborted) {
		const reason = runtimeAbortReason(signal);
		cancelResponseBody(response, reason);
		throw reason;
	}
	let contentLength: number;
	try {
		contentLength = readContentLength(response);
	} catch (error) {
		cancelResponseBody(response, error);
		throw error;
	}
	if (contentLength > maxOutputBytes) {
		cancelResponseBody(response);
		throw new Error(
			`Runtime asset ${assetUrl} download size exceeds the ${maxOutputBytes} byte limit`
		);
	}
	if (!response.body) {
		const source = new Uint8Array(
			await waitForRuntimeAssetOperation(response.arrayBuffer(), signal)
		);
		throwIfRuntimeAssetAborted(signal);
		if (source.byteLength > maxOutputBytes) {
			throw new Error(
				`Runtime asset ${assetUrl} download size exceeds the ${maxOutputBytes} byte limit`
			);
		}
		const result = await decompressGzip(source, assetUrl, maxOutputBytes, signal);
		throwIfRuntimeAssetAborted(signal);
		const bytes = result === source ? source.slice() : result;
		progress?.set?.(1);
		return bytes;
	}

	const reader = response.body.getReader();
	const leadingChunks: Uint8Array[] = [];
	let leadingLength = 0;
	let receivedLength = 0;
	let readerDone = false;
	let readerReleased = false;
	let readerCancelled = false;
	const releaseReader = () => {
		if (readerReleased) return;
		readerReleased = true;
		reader.releaseLock();
	};
	const cancelReader = (reason?: unknown) => {
		if (readerReleased || readerCancelled) return;
		readerCancelled = true;
		try {
			void Promise.resolve(reader.cancel(reason)).catch(() => {});
		} catch {}
		try {
			releaseReader();
		} catch {}
	};
	if (signal?.aborted) {
		const reason = runtimeAbortReason(signal);
		cancelReader(reason);
		throw reason;
	}
	let cancelOnAbort: (() => void) | undefined;
	const aborted = signal
		? new Promise<never>((_resolve, reject) => {
				cancelOnAbort = () => {
					const reason = runtimeAbortReason(signal);
					cancelReader(reason);
					reject(reason);
				};
				signal.addEventListener('abort', cancelOnAbort, { once: true });
			})
		: undefined;
	try {
		throwIfRuntimeAssetAborted(signal);
		while (leadingLength < 2) {
			const pendingRead = reader.read();
			const { done, value } = aborted
				? await Promise.race([pendingRead, aborted])
				: await pendingRead;
			throwIfRuntimeAssetAborted(signal);
			if (done) {
				readerDone = true;
				releaseReader();
				break;
			}
			if (!value) continue;
			const nextLength = receivedLength + value.byteLength;
			if (nextLength > maxOutputBytes) {
				const error = new Error(
					`Runtime asset ${assetUrl} download size exceeds the ${maxOutputBytes} byte limit`
				);
				cancelReader(error);
				throw error;
			}
			leadingChunks.push(value);
			leadingLength += value.byteLength;
			receivedLength = nextLength;
			if (contentLength > 0) {
				progress?.set?.(Math.min(receivedLength / contentLength, 1));
			}
		}
		throwIfRuntimeAssetAborted(signal);
	} catch (error) {
		cancelReader(error);
		if (signal?.aborted) throw runtimeAbortReason(signal);
		throw error;
	} finally {
		if (cancelOnAbort) signal?.removeEventListener('abort', cancelOnAbort);
	}

	let firstByte: number | undefined;
	let secondByte: number | undefined;
	for (const chunk of leadingChunks) {
		for (const byte of chunk) {
			if (firstByte === undefined) firstByte = byte;
			else if (secondByte === undefined) secondByte = byte;
			if (secondByte !== undefined) break;
		}
		if (secondByte !== undefined) break;
	}

	let leadingIndex = 0;
	const source = new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (leadingIndex < leadingChunks.length) {
				controller.enqueue(leadingChunks[leadingIndex++]);
				return;
			}
			if (readerDone) {
				controller.close();
				return;
			}
			try {
				const { done, value } = await reader.read();
				throwIfRuntimeAssetAborted(signal);
				if (done) {
					readerDone = true;
					releaseReader();
					controller.close();
					return;
				}
				if (!value) return;
				const nextLength = receivedLength + value.byteLength;
				if (nextLength > maxOutputBytes) {
					const error = new Error(
						`Runtime asset ${assetUrl} download size exceeds the ${maxOutputBytes} byte limit`
					);
					cancelReader(error);
					controller.error(error);
					return;
				}
				receivedLength = nextLength;
				if (contentLength > 0) {
					progress?.set?.(Math.min(receivedLength / contentLength, 1));
				}
				controller.enqueue(value);
			} catch (error) {
				cancelReader(error);
				controller.error(error);
			}
		},
		cancel(reason) {
			cancelReader(reason);
		}
	});

	let output = source;
	if (firstByte === 0x1f && secondByte === 0x8b) {
		if (typeof DecompressionStream !== 'function') {
			const error = new Error(
				`Failed to decompress runtime asset ${assetUrl}: DecompressionStream('gzip') is unavailable`
			);
			cancelReader(error);
			throw error;
		}
		const decompressor = new DecompressionStream('gzip');
		output = source.pipeThrough({
			readable: decompressor.readable as ReadableStream<Uint8Array>,
			writable: decompressor.writable as WritableStream<Uint8Array>
		});
	}

	try {
		const result = await readBoundedDecompressionStream(
			output,
			assetUrl,
			maxOutputBytes,
			signal,
			reserveBytes
		);
		progress?.set?.(1);
		return result;
	} catch (error) {
		cancelReader(error);
		if (signal?.aborted) throw runtimeAbortReason(signal);
		throw new Error(
			`Failed to decompress runtime asset ${assetUrl}: ${error instanceof Error ? error.message : String(error)}`
		);
	}
}

async function unzipFirstFile(
	bytes: Uint8Array,
	assetUrl: string | URL,
	maxOutputBytes: number,
	signal?: AbortSignal
) {
	throwIfRuntimeAssetAborted(signal);
	const { unzipSync } = await import('fflate');
	throwIfRuntimeAssetAborted(signal);
	let selectedFile: string | undefined;
	const entries = unzipSync(bytes, {
		filter(file) {
			if (file.name.endsWith('/') || selectedFile !== undefined) return false;
			if (file.originalSize > maxOutputBytes) {
				throw new Error(
					`Runtime asset ${assetUrl} extracted size exceeds the ${maxOutputBytes} byte limit`
				);
			}
			selectedFile = file.name;
			return true;
		}
	});
	throwIfRuntimeAssetAborted(signal);
	for (const [entryName, entryBytes] of Object.entries(entries)) {
		if (!entryName.endsWith('/')) return entryBytes;
	}
	throw new Error('No entry found');
}

// The cached bytes remain private. Compilation can borrow this immutable view;
// public readBuffer callers must still receive their own mutable copy.
const readBufferInternal = async (
	name: string,
	progress?: ProgressSink,
	maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_ASSET_BYTES,
	signal?: AbortSignal,
	fetchImpl?: typeof fetch,
	receipt?: { bytes: number }
) => {
	if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 0) {
		throw new Error('Runtime asset byte limit must be a non-negative safe integer');
	}
	throwIfRuntimeAssetAborted(signal);
	const { provider, cache } = resolveAssetProvider(fetchImpl);

	const resolvedUrl = resolveRuntimeAssetUrl(name);
	const cacheKey = 'bytes:' + resolvedUrl.href + '\0' + maxOutputBytes;
	// Explicit signals promise exclusive, transferable bytes and direct provider cancellation.
	const exclusive = !!signal;
	let ownedBytes: Uint8Array<ArrayBuffer> | undefined;
	const load = async (signal: AbortSignal | undefined, progress?: ProgressSink) => {
		const requestInit: RequestInit = {
			credentials: 'omit',
			redirect: 'error',
			referrerPolicy: 'no-referrer'
		};
		if (signal) requestInit.signal = signal;
		let response: Response;
		try {
			const pendingResponse = Promise.resolve(provider(resolvedUrl, requestInit));
			response = await waitForRuntimeAssetOperation(
				pendingResponse,
				signal,
				(lateResponse, reason) => {
					cancelResponseBody(lateResponse, reason);
				}
			);
		} catch (error) {
			if (signal?.aborted) throw runtimeAbortReason(signal);
			throw error;
		}
		if (signal?.aborted) {
			const reason = runtimeAbortReason(signal);
			cancelResponseBody(response, reason);
			throw reason;
		}
		if (response.url) {
			let finalUrl: URL;
			try {
				finalUrl = new URL(response.url);
			} catch {
				cancelResponseBody(response);
				throw new Error('Runtime asset returned an invalid final URL');
			}
			if (finalUrl.href !== resolvedUrl.href) {
				cancelResponseBody(response);
				throw new Error('Runtime asset returned an unexpected final URL');
			}
		}
		if (!response.ok) {
			cancelResponseBody(response);
			throw new Error(`Failed to load runtime asset ${resolvedUrl}: ${response.status}`);
		}
		// A pinned size can reserve decoded storage once the stream starts delivering bytes.
		const reserveBytes =
			signal &&
			receipt?.bytes === maxOutputBytes &&
			maxOutputBytes <= MAX_ASSET_RESERVATION_BYTES
				? maxOutputBytes
				: 0;
		if (resolvedUrl.pathname.endsWith('.gz')) {
			const bytes = await readGzipResponse(
				response,
				resolvedUrl,
				maxOutputBytes,
				progress,
				signal,
				reserveBytes
			);
			const { buffer } = bytes;
			if (signal && buffer instanceof ArrayBuffer && bytes.byteLength === buffer.byteLength) {
				ownedBytes = new Uint8Array(buffer);
			}
			return bytes;
		}
		const zipped = resolvedUrl.pathname.endsWith('.zip');
		const { bytes, ownsExactBuffer } = await readResponseBytes(
			response,
			resolvedUrl,
			maxOutputBytes,
			progress,
			signal,
			zipped ? 0 : reserveBytes
		);
		if (zipped) {
			return await unzipFirstFile(bytes, resolvedUrl, maxOutputBytes, signal);
		}
		// Cancellable raw reads have no other consumers. Only hand off a whole
		// stream accumulator so neither provider storage nor spare capacity escapes.
		if (exclusive && ownsExactBuffer) ownedBytes = bytes;
		return bytes;
	};
	const data = exclusive
		? await load(signal, progress)
		: (cache.get<Uint8Array>(cacheKey) ??
			(await cache.share<Uint8Array, number>(
				cacheKey,
				signal ?? neverAborted,
				async (shared, report) => {
					const result = await load(undefined, { set: (value) => report(value) });
					throwIfRuntimeAssetAborted(shared);
					cache.set(cacheKey, result, result.byteLength);
					return result;
				},
				(value) => progress?.set?.(value)
			)));
	throwIfRuntimeAssetAborted(signal);
	progress?.set?.(1);
	return { data, ownedBytes: exclusive ? ownedBytes : undefined, cacheKey };
};

/** Binary caches are scoped to the fetch function identity. For uncached reads the caller can hint
 * at the decoded size with a receipt, and remains responsible for verifying its size and digest. */
export const readBuffer = async (
	name: string,
	progress?: ProgressSink,
	maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_ASSET_BYTES,
	signal?: AbortSignal,
	fetchImpl?: typeof fetch,
	receipt?: { bytes: number }
) => {
	const { data, ownedBytes } = await readBufferInternal(
		name,
		progress,
		maxOutputBytes,
		signal,
		fetchImpl,
		receipt
	);
	throwIfRuntimeAssetAborted(signal);
	return ownedBytes ?? Uint8Array.from(data);
};

export async function compile(
	filename: string,
	progress?: ProgressSink,
	signal?: AbortSignal,
	maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_ASSET_BYTES,
	fetchImpl?: typeof fetch
) {
	// TODO: make compileStreaming work. It needs the server to use the
	// application/wasm mimetype.
	throwIfRuntimeAssetAborted(signal);
	const { provider, cache } = resolveAssetProvider(fetchImpl);
	const resolvedUrl = resolveRuntimeAssetUrl(filename);
	const cacheKey = 'module:' + resolvedUrl.href + '\0' + maxOutputBytes;
	const cached = signal ? undefined : cache.get<WebAssembly.Module>(cacheKey);
	if (cached) {
		progress?.set?.(1);
		return cached;
	}
	const build = async (signal: AbortSignal | undefined, report: (value: number) => void) => {
		const { data: bytes, cacheKey: bytesKey } = await readBufferInternal(
			resolvedUrl.href,
			{ set: (value) => report(value) },
			maxOutputBytes,
			signal,
			provider
		);
		throwIfRuntimeAssetAborted(signal);
		const buffer = bytes.buffer;
		if (!(buffer instanceof ArrayBuffer)) {
			throw new TypeError('Runtime asset compilation requires an ArrayBuffer');
		}
		// Narrow the backing store without copying the byte range.
		const compileBytes = new Uint8Array(buffer, bytes.byteOffset, bytes.byteLength);
		let module: WebAssembly.Module;
		try {
			module = await waitForRuntimeAssetOperation(WebAssembly.compile(compileBytes), signal);
		} catch (error) {
			if (!signal && (error as { name?: string })?.name === 'CompileError')
				cache.deleteIfSame(bytesKey, bytes);
			throw error;
		}
		throwIfRuntimeAssetAborted(signal);
		moduleFingerprints.set(module, fingerprintCompiledBytes(compileBytes));
		if (!signal) cache.set(cacheKey, module, bytes.byteLength);
		return module;
	};
	if (signal) return build(signal, (value) => progress?.set?.(value));
	return cache.share<WebAssembly.Module, number>(
		cacheKey,
		neverAborted,
		(_signal, report) => build(undefined, report),
		(value) => progress?.set?.(value)
	);
}

export function getInstance(module: WebAssembly.Module, imports: WebAssembly.Imports) {
	return WebAssembly.instantiate(module, imports) as Promise<WebAssembly.Instance>;
}
