import { verifyRuntimeAssetIntegrity } from '@wasm-idle/core';
import { decompressGzip } from '@wasm-idle/llvm-core';
import {
	compileVerifiedWasmAsset,
	type VerifiedWasmReceipt
} from '@wasm-idle/llvm-core/core/verified-wasm';
import {
	loadLanguageToolAsset,
	requireAllowedAssetUrl,
	type ResolvedLanguageToolAssetConfig
} from '../assets.js';
import { runWithSignalAndTimeout } from '../lifecycle.js';
import { resolveLanguageToolPersistentOptions } from '../persistent-assets.js';
import {
	clangdDigest,
	hasSingleThreadClangdProfile,
	usePrivateClangdMemory
} from './single-thread.js';

export interface PreparedClangdWasm {
	module: WebAssembly.Module;
	bytes: number;
	sha256: string;
	privateMemory?: boolean;
}

// Modules are shared within the host realm, including across replaced LSP workers.
// The byte budget represents engine input bytes, not an estimate of engine memory.
const modules = new Map<string, PreparedClangdWasm>();
const loaderIds = new WeakMap<object, number>();
let nextLoaderId = 1;
const MAX_BYTES = 128 * 1024 * 1024;
const MODULE_BUDGET = 256 * 1024 * 1024;

function cacheKey(config: ResolvedLanguageToolAssetConfig, digest: string, privateMemory: boolean) {
	if (config.loader && !loaderIds.has(config.loader))
		loaderIds.set(config.loader, nextLoaderId++);
	return JSON.stringify([
		config.baseUrl,
		privateMemory,
		config.allowedBaseUrls,
		config.cache,
		config.redirect,
		config.requireExactResponseUrl,
		config.integrity?.['clangd.wasm.gz'],
		config.loader ? loaderIds.get(config.loader) : null,
		digest
	]);
}

function remember(key: string, value: PreparedClangdWasm) {
	modules.delete(key);
	modules.set(key, value);
	let bytes = [...modules.values()].reduce((total, entry) => total + entry.bytes, 0);
	while (modules.size > 2 || bytes > MODULE_BUDGET) {
		const first = modules.entries().next().value!;
		bytes -= first[1].bytes;
		modules.delete(first[0]);
	}
	return value;
}

export async function prepareClangdWasm(
	config: ResolvedLanguageToolAssetConfig,
	reportProgress: (loaded: number, total?: number) => void,
	lifecycle: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<PreparedClangdWasm> {
	// Keep admission, verification, cache identity and Module metadata on one policy.
	// Callers may replace their configuration while a download is still in progress.
	config = {
		...config,
		...resolveLanguageToolPersistentOptions(config),
		allowedBaseUrls: config.allowedBaseUrls?.slice(),
		integrity: config.integrity
			? Object.fromEntries(
					Object.entries(config.integrity).map(([asset, expected]) => [
						asset,
						typeof expected === 'object' ? { ...expected } : expected
					])
				)
			: undefined
	};
	return runWithSignalAndTimeout(
		async (signal) => {
			const expected = config.integrity?.['clangd.wasm.gz'];
			const receipt = typeof expected === 'object' ? expected : undefined;
			const unisolated = globalThis.crossOriginIsolated === false;
			const receiptPrivate =
				unisolated && hasSingleThreadClangdProfile(receipt?.uncompressedSha256 ?? '');
			const fullReceipt =
				receipt &&
				[receipt.bytes, receipt.uncompressedBytes].every(
					(n) => Number.isSafeInteger(n) && n! > 0 && n! <= MAX_BYTES
				) &&
				[receipt.sha256, receipt.uncompressedSha256].every((hash) =>
					/^[a-f0-9]{64}$/.test(hash || '')
				);
			// Data loaders retain their ownership and validation behavior. Native streaming
			// requires both transport and logical receipts and native gzip support.
			if (
				!config.loader &&
				fullReceipt &&
				typeof DecompressionStream === 'function' &&
				!receipt.mediaType
			) {
				const key = cacheKey(config, receipt.uncompressedSha256!, receiptPrivate);
				const cached = modules.get(key);
				if (cached) {
					signal.throwIfAborted();
					reportProgress(cached.bytes, cached.bytes);
					return remember(key, cached);
				}
				if (!receiptPrivate) {
					const url = requireAllowedAssetUrl('clangd.wasm.gz', 'clangd.wasm.gz', config);
					const module = await compileVerifiedWasmAsset(
						url.href,
						receipt as VerifiedWasmReceipt,
						{
							maxAssetBytes: MAX_BYTES,
							persistentCache:
								resolveLanguageToolPersistentOptions(config).persistentCache,
							validationKey: key,
							signal,
							onProgress: reportProgress,
							fetch: (input, init) =>
								fetch(input, {
									...init,
									redirect: config.redirect ?? 'follow',
									...(config.cache ? { cache: config.cache } : {})
								}),
							validateResponse: (response, requested) => {
								if (
									config.requireExactResponseUrl &&
									(!response.url || new URL(response.url).href !== requested.href)
								)
									throw new Error(
										'Runtime asset clangd.wasm.gz returned an unexpected final URL'
									);
								requireAllowedAssetUrl(
									'clangd.wasm.gz',
									response.url || requested.href,
									config
								);
							}
						}
					);
					return remember(key, {
						module,
						bytes: receipt.uncompressedBytes!,
						sha256: receipt.uncompressedSha256!
					});
				}
			}
			const loaded = await loadLanguageToolAsset(
				'clangd',
				'clangd.wasm.gz',
				config,
				reportProgress,
				{ signal, timeoutMs: lifecycle.timeoutMs }
			);
			const bytes = await decompressGzip(loaded.bytes, 'clangd.wasm.gz', MAX_BYTES, signal);
			if (bytes.byteLength > MAX_BYTES)
				throw new Error('clangd Wasm exceeds the runtime byte limit');
			if (
				receipt &&
				(receipt.uncompressedSha256 !== undefined ||
					receipt.uncompressedBytes !== undefined)
			)
				await verifyRuntimeAssetIntegrity({
					asset: 'clangd.wasm.gz',
					bytes,
					expected: receipt,
					stage: 'uncompressed',
					mimeType: 'application/wasm',
					runtimeId: 'clangd'
				});
			signal.throwIfAborted();
			const owned = Uint8Array.from(bytes);
			const sha256 = await clangdDigest(owned);
			signal.throwIfAborted();
			const privateMemory = unisolated && hasSingleThreadClangdProfile(sha256);
			const key = cacheKey(config, sha256, privateMemory);
			const cached = modules.get(key);
			if (cached) return remember(key, cached);
			if (privateMemory) usePrivateClangdMemory(owned, sha256);
			const module = await WebAssembly.compile(owned);
			signal.throwIfAborted();
			return remember(key, {
				module,
				bytes: owned.byteLength,
				sha256,
				...(privateMemory ? { privateMemory } : {})
			});
		},
		{
			signal: lifecycle.signal,
			timeoutMs: lifecycle.timeoutMs ?? 120_000,
			operationName: 'clangd Wasm preparation',
			timeoutError: () => new Error('Timed out preparing clangd Wasm')
		}
	);
}
