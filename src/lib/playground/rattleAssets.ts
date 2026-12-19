import {
	AssetTooLargeError,
	ResourceLimitError,
	RuntimeConfigurationError,
	getJspi,
	defineRuntimeRegistryManifest,
	preflightRuntimeAssets,
	verifyRuntimeAssetIntegrity,
	type ExecutionLimits,
	type RuntimeAssetCacheOptions
} from '@wasm-idle/core';
import { decompressGzip } from '@wasm-idle/core/runtime-asset-loader';
import type { PlaygroundRuntimeAssets } from './assets';
import { WASM_RATTLE_PROFILE as profile } from './wasmRattleVersion';

const runtimeId = 'RATTLE';
export const RATTLE_MEMORY_BYTES =
	Object.values(profile.memoryMiB).reduce<number>((s, n) => s + n, 0) * 1024 ** 2;
const kernel = profile.kernel;
const assets = [
	{
		key: 'roomette32.wasm',
		path: 'roomette32.wasm',
		encoding: 'identity' as const,
		mediaType: 'application/octet-stream',
		compressedSha256: kernel.sha256,
		uncompressedSha256: kernel.sha256,
		compressedBytes: kernel.bytes,
		uncompressedBytes: kernel.bytes
	},
	...Object.entries(profile.assets).map(([key, info]) => ({
		key,
		path: info.path,
		encoding: 'gzip' as const,
		mediaType: key.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream',
		compressedSha256: info.compressed.sha256,
		uncompressedSha256: info.sha256,
		compressedBytes: info.compressed.bytes,
		uncompressedBytes: info.bytes
	}))
];
const maxAsset = Math.max(
	...assets.map((a) => Math.max(a.uncompressedBytes, a.compressedBytes)),
	profile.workerReceipt.bytes
);
function manifest(files: typeof assets) {
	return defineRuntimeRegistryManifest({
		schemaVersion: 2,
		manifestId: 'wasm-idle/rattle',
		revision: profile.workerReceipt.sha256,
		runtimes: [
			{
				runtimeId,
				identity: {
					languageId: runtimeId,
					implementationId: 'rattle-linux-roomette',
					implementationVersion: profile.version,
					profile: {
						profileId: profile.profileId,
						manifestSchemaVersion: 1,
						manifestSha256: profile.workerReceipt.sha256,
						protocolVersion: 1,
						trustProfileId: profile.profileId,
						trustProfileSchemaVersion: 1
					}
				},
				capabilities: {
					stdin: 'streaming',
					workspace: true,
					abort: true,
					artifacts: false,
					streamingOutput: true
				},
				workerLifetime: { mode: 'per-run' },
				requiredBrowserFeatures: ['wasm', 'jspi', 'decompression-stream'],
				assetRoot: '.',
				assets: files,
				contracts: {
					routeId: runtimeId,
					runtimeAssetKey: 'rattle',
					documentationId: 'rattle',
					syncTarget: 'wasm-rattle',
					browserTestId: runtimeId
				}
			}
		]
	});
}

export const RATTLE_RUNTIME_MANIFEST = manifest(assets.slice(1));
const ROOMETTE_KERNEL_MANIFEST = manifest(assets.slice(0, 1));

export function resolveRattleRuntimeAssetConfig(
	assets: string | PlaygroundRuntimeAssets,
	currentUrl: string
) {
	const root = typeof assets === 'string' ? assets : assets.rootUrl || '';
	const override = typeof assets === 'string' ? undefined : assets.rattle?.baseUrl;
	const base = new URL(override ?? `${root.replace(/\/+$/, '')}/wasm-rattle/`, currentUrl);
	if (
		!['http:', 'https:'].includes(base.protocol) ||
		base.username ||
		base.password ||
		base.search ||
		base.hash
	)
		throw new RuntimeConfigurationError(
			'Rattle requires a credential-free HTTP(S) asset directory',
			{ runtimeId }
		);
	if (!base.pathname.endsWith('/')) base.pathname += '/';
	const worker = new URL('runner-worker.js', base);
	worker.searchParams.set('v', profile.workerReceipt.sha256);
	return {
		baseUrl: base.href,
		workerUrl: worker.href,
		workerReceipt: profile.workerReceipt,
		manifestFingerprint: profile.workerReceipt.sha256
	};
}

export function checkRattleLimits(limits: Partial<ExecutionLimits>) {
	if (limits.maxWasmMemoryBytes !== undefined && limits.maxWasmMemoryBytes < RATTLE_MEMORY_BYTES)
		throw new ResourceLimitError(
			`Rattle requires ${RATTLE_MEMORY_BYTES / 1024 ** 2} MiB of WebAssembly memory`,
			{
				runtimeId,
				phase: 'asset',
				resource: 'wasm-memory',
				actual: RATTLE_MEMORY_BYTES,
				limit: limits.maxWasmMemoryBytes
			}
		);
	if (limits.maxAssetBytes !== undefined && limits.maxAssetBytes < maxAsset)
		throw new AssetTooLargeError('Rattle runtime asset exceeds the configured limit', {
			runtimeId,
			actual: maxAsset,
			limit: limits.maxAssetBytes
		});
}

export async function preflightRattleRuntimeAssets(
	baseUrl: string,
	options: {
		limits: ExecutionLimits;
		persistentCache?: RuntimeAssetCacheOptions;
		signal?: AbortSignal;
		fetch?: typeof globalThis.fetch;
	}
) {
	checkRattleLimits(options.limits);
	if (!getJspi() || typeof DecompressionStream !== 'function')
		throw new RuntimeConfigurationError(
			'Rattle requires WebAssembly JSPI and gzip decompression. Use a current Chromium browser.',
			{ runtimeId }
		);
	const config = {
		runtimeId,
		limits: options.limits,
		persistentCache: options.persistentCache,
		signal: options.signal,
		fetch: options.fetch,
		redirect: 'error' as const,
		requireExactResponseUrl: true,
		maxConcurrentDownloads: 3
	};
	const [linux, result] = await Promise.all([
		preflightRuntimeAssets({
			...config,
			manifest: ROOMETTE_KERNEL_MANIFEST,
			rootUrl: new URL('.', kernel.url)
		}),
		preflightRuntimeAssets({
			...config,
			manifest: RATTLE_RUNTIME_MANIFEST,
			rootUrl: baseUrl,
			assetUrls: Object.fromEntries(
				assets
					.slice(1)
					.map((a) => [a.key, new URL(`${a.path}?v=${a.compressedSha256}`, baseUrl)])
			)
		})
	]);
	const parts: Blob[] = [];
	let cpu: WebAssembly.Module | undefined;
	for (const [key, expected] of Object.entries(profile.assets)) {
		options.signal?.throwIfAborted();
		const decoded = await decompressGzip(
			result.assets[key].bytes,
			key,
			expected.bytes,
			options.signal
		);
		await verifyRuntimeAssetIntegrity({ runtimeId, asset: key, bytes: decoded, expected });
		const bytes = Uint8Array.from(decoded);
		if (key === 'cpu.wasm') cpu = await WebAssembly.compile(bytes);
		else parts.push(new Blob([bytes]));
	}
	if (!cpu) throw new RuntimeConfigurationError('Missing Roomette CPU', { runtimeId });
	const module = await WebAssembly.compile(
		Uint8Array.from(linux.assets['roomette32.wasm'].bytes)
	);
	options.signal?.throwIfAborted();
	return Object.freeze({ cpu, kernel: module, disk: new Blob(parts) });
}
