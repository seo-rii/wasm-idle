import {
	defineRuntimeRegistryManifest,
	preflightRuntimeAssets,
	verifyRuntimeAssetIntegrity,
	RuntimeConfigurationError,
	ResourceLimitError,
	AssetIntegrityError,
	type ExecutionLimits,
	type RuntimeAssetCacheOptions
} from '@wasm-idle/core';
import type { PlaygroundRuntimeAssets } from './assets';
import { WASM_MINIZINC_PROFILE as profile } from './wasmMiniZincVersion';

/** The upstream program declares 512 initial Wasm pages. */
export const MINIZINC_MINIMUM_MEMORY_BYTES = 32 * 1024 * 1024;

const deliveryAssets = Object.entries(profile.assets).map(([key, receipt]) => {
	const path = key.endsWith('.mjs') ? key : `${key}.gz.bin`;
	const storage = profile.storage[path as keyof typeof profile.storage];
	return {
		key,
		path,
		compressedSha256: storage.sha256,
		uncompressedSha256: receipt.sha256,
		compressedBytes: storage.bytes,
		uncompressedBytes: receipt.bytes,
		encoding: key.endsWith('.mjs') ? ('identity' as const) : ('gzip' as const),
		mediaType: key.endsWith('.mjs')
			? 'text/javascript'
			: key.endsWith('.wasm')
				? 'application/wasm'
				: 'application/octet-stream'
	};
});
export const MINIZINC_RUNTIME_MANIFEST = defineRuntimeRegistryManifest({
	schemaVersion: 2,
	manifestId: 'wasm-idle/minizinc',
	revision: profile.assets['minizinc.wasm'].sha256,
	runtimes: [
		{
			runtimeId: 'MINIZINC',
			identity: {
				languageId: 'MINIZINC',
				implementationId: 'minizinc-js-official-wasm',
				implementationVersion: profile.version,
				profile: {
					profileId: profile.profileId,
					manifestSchemaVersion: 1,
					manifestSha256: profile.assets['minizinc.wasm'].sha256,
					protocolVersion: 1,
					trustProfileId: profile.profileId,
					trustProfileSchemaVersion: 1
				}
			},
			capabilities: {
				stdin: 'prebuffered',
				workspace: true,
				abort: true,
				artifacts: false,
				streamingOutput: true
			},
			workerLifetime: { mode: 'per-run' },
			requiredBrowserFeatures: ['wasm', 'decompression-stream'],
			assetRoot: '.',
			assets: deliveryAssets,
			contracts: {
				routeId: 'MINIZINC',
				runtimeAssetKey: 'minizinc',
				documentationId: 'minizinc',
				syncTarget: 'wasm-minizinc',
				browserTestId: 'MINIZINC'
			}
		}
	]
});

export function resolveMiniZincRuntimeAssetConfig(
	assets: string | PlaygroundRuntimeAssets,
	currentUrl: string
) {
	const root = typeof assets === 'string' ? assets : assets.rootUrl || '';
	const override = typeof assets === 'string' ? undefined : assets.minizinc?.baseUrl;
	const base = new URL(override ?? `${root.replace(/\/+$/, '')}/wasm-minizinc/`, currentUrl);
	if (
		!['http:', 'https:'].includes(base.protocol) ||
		base.username ||
		base.password ||
		base.search ||
		base.hash
	)
		throw new RuntimeConfigurationError(
			'MiniZinc requires a credential-free HTTP(S) asset directory',
			{ runtimeId: 'MINIZINC' }
		);
	if (!base.pathname.endsWith('/')) base.pathname += '/';
	const worker = new URL('runner-worker.js', base);
	worker.searchParams.set('v', profile.workerReceipt.sha256);
	return {
		baseUrl: base.href,
		workerUrl: worker.href,
		workerReceipt: profile.workerReceipt,
		manifestFingerprint: profile.assets['minizinc.wasm'].sha256
	};
}

export async function preflightMiniZincRuntimeAssets(
	baseUrl: string,
	options: {
		limits: ExecutionLimits;
		persistentCache?: RuntimeAssetCacheOptions;
		signal?: AbortSignal;
		fetch?: typeof globalThis.fetch;
	}
) {
	if (options.limits.maxWasmMemoryBytes < MINIZINC_MINIMUM_MEMORY_BYTES)
		throw new ResourceLimitError('MiniZinc requires at least 32 MiB of Wasm memory', {
			runtimeId: 'MINIZINC',
			phase: 'asset',
			resource: 'wasm-memory',
			actual: MINIZINC_MINIMUM_MEMORY_BYTES,
			limit: options.limits.maxWasmMemoryBytes
		});
	const result = await preflightRuntimeAssets({
		manifest: MINIZINC_RUNTIME_MANIFEST,
		runtimeId: 'MINIZINC',
		rootUrl: baseUrl,
		assetUrls: Object.fromEntries(
			deliveryAssets.map((a) => [
				a.key,
				new URL(`${a.path}?v=${a.compressedSha256}`, baseUrl)
			])
		),
		limits: options.limits,
		persistentCache: options.persistentCache,
		signal: options.signal,
		fetch: options.fetch,
		redirect: 'error',
		requireExactResponseUrl: true,
		maxConcurrentDownloads: 3
	});
	const payload: Record<string, unknown> = {
		fingerprint: profile.assets['minizinc.wasm'].sha256
	};
	for (const asset of deliveryAssets) {
		let bytes = result.assets[asset.key].bytes;
		if (asset.encoding === 'gzip') {
			const reader = new Response(Uint8Array.from(bytes))
				.body!.pipeThrough(new DecompressionStream('gzip'))
				.getReader();
			const output = new Uint8Array(asset.uncompressedBytes);
			let offset = 0;
			try {
				for (;;) {
					options.signal?.throwIfAborted();
					const part = await reader.read();
					if (part.done) break;
					if (offset + part.value.length > output.length)
						throw new AssetIntegrityError(
							'MiniZinc decompression exceeded its receipt',
							{
								runtimeId: 'MINIZINC'
							}
						);
					output.set(part.value, offset);
					offset += part.value.length;
				}
			} catch (error) {
				await reader.cancel().catch(() => {});
				throw error;
			}
			if (offset !== output.length)
				throw new AssetIntegrityError('MiniZinc decompression size mismatch', {
					runtimeId: 'MINIZINC'
				});
			bytes = output;
		}
		await verifyRuntimeAssetIntegrity({
			asset: asset.key,
			bytes,
			expected: profile.assets[asset.key as keyof typeof profile.assets],
			runtimeId: 'MINIZINC'
		});
		payload[asset.key] = bytes;
	}
	return Object.freeze(payload);
}
