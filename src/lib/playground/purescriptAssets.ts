import {
	AssetTooLargeError,
	ResourceLimitError,
	RuntimeConfigurationError,
	defineRuntimeRegistryManifest,
	preflightRuntimeAssets,
	verifyRuntimeAssetIntegrity,
	type ExecutionLimits,
	type RuntimeAssetCacheOptions
} from '@wasm-idle/core';
import { decompressGzip } from '@wasm-idle/core/runtime-asset-loader';
import type { PlaygroundRuntimeAssets } from './assets';
import { WASM_PURESCRIPT_PROFILE as profile } from './wasmPureScriptVersion';

const runtimeId = 'PURESCRIPT';
export const PURESCRIPT_MEMORY_BYTES =
	Object.values(profile.memoryMiB).reduce<number>((s, n) => s + n, 0) * 1024 ** 2;
const assets = Object.entries(profile.assets).map(([key, info]) => ({
	key,
	path: info.path,
	encoding: 'gzip' as const,
	mediaType: key.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream',
	compressedSha256: info.compressed.sha256,
	uncompressedSha256: info.sha256,
	compressedBytes: info.compressed.bytes,
	uncompressedBytes: info.bytes
}));
const maxAsset = Math.max(
	...assets.map((a) => Math.max(a.uncompressedBytes, a.compressedBytes)),
	profile.workerReceipt.bytes
);
export const PURESCRIPT_RUNTIME_MANIFEST = defineRuntimeRegistryManifest({
	schemaVersion: 2,
	manifestId: 'wasm-idle/purescript',
	revision: profile.workerReceipt.sha256,
	runtimes: [
		{
			runtimeId,
			identity: {
				languageId: runtimeId,
				implementationId: 'purescript-wasi-quickjs',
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
			requiredBrowserFeatures: ['wasm', 'decompression-stream'],
			assetRoot: '.',
			assets,
			contracts: {
				routeId: runtimeId,
				runtimeAssetKey: 'purescript',
				documentationId: 'purescript',
				syncTarget: 'wasm-purescript',
				browserTestId: runtimeId
			}
		}
	]
});

export function resolvePureScriptRuntimeAssetConfig(
	assets: string | PlaygroundRuntimeAssets,
	currentUrl: string
) {
	const root = typeof assets === 'string' ? assets : assets.rootUrl || '';
	const override = typeof assets === 'string' ? undefined : assets.purescript?.baseUrl;
	const base = new URL(override ?? `${root.replace(/\/+$/, '')}/wasm-purescript/`, currentUrl);
	if (
		!['http:', 'https:'].includes(base.protocol) ||
		base.username ||
		base.password ||
		base.search ||
		base.hash
	)
		throw new RuntimeConfigurationError(
			'PureScript requires a credential-free HTTP(S) asset directory',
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

export function checkPureScriptLimits(limits: Partial<ExecutionLimits>) {
	if (
		limits.maxWasmMemoryBytes !== undefined &&
		limits.maxWasmMemoryBytes < PURESCRIPT_MEMORY_BYTES
	)
		throw new ResourceLimitError(
			`PureScript requires ${PURESCRIPT_MEMORY_BYTES / 1024 ** 2} MiB of WebAssembly memory`,
			{
				runtimeId,
				phase: 'asset',
				resource: 'wasm-memory',
				actual: PURESCRIPT_MEMORY_BYTES,
				limit: limits.maxWasmMemoryBytes
			}
		);
	if (limits.maxAssetBytes !== undefined && limits.maxAssetBytes < maxAsset)
		throw new AssetTooLargeError('PureScript runtime asset exceeds the configured limit', {
			runtimeId,
			actual: maxAsset,
			limit: limits.maxAssetBytes
		});
}

export async function preflightPureScriptRuntimeAssets(
	baseUrl: string,
	options: {
		limits: ExecutionLimits;
		persistentCache?: RuntimeAssetCacheOptions;
		signal?: AbortSignal;
		fetch?: typeof globalThis.fetch;
	}
) {
	checkPureScriptLimits(options.limits);
	if (typeof DecompressionStream !== 'function')
		throw new RuntimeConfigurationError('PureScript requires gzip decompression.', {
			runtimeId
		});
	const result = await preflightRuntimeAssets({
		manifest: PURESCRIPT_RUNTIME_MANIFEST,
		runtimeId,
		rootUrl: baseUrl,
		assetUrls: Object.fromEntries(
			assets.map((asset) => [
				asset.key,
				new URL(`${asset.path}?v=${asset.compressedSha256}`, baseUrl)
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
	async function decode(key: keyof typeof profile.assets) {
		const expected = profile.assets[key];
		options.signal?.throwIfAborted();
		const bytes = await decompressGzip(
			result.assets[key].bytes,
			key,
			expected.bytes,
			options.signal
		);
		await verifyRuntimeAssetIntegrity({ runtimeId, asset: key, bytes, expected });
		return Uint8Array.from(bytes);
	}
	const [compiler, quickjs, libraryBytes] = await Promise.all([
		decode('purs.wasm').then((bytes) => WebAssembly.compile(bytes)),
		decode('quickjs.wasm').then((bytes) => WebAssembly.compile(bytes)),
		decode('libraries.json')
	]);
	options.signal?.throwIfAborted();
	const libraries = JSON.parse(new TextDecoder().decode(libraryBytes)) as Record<string, string>;
	return Object.freeze({ compiler, quickjs, libraries });
}
