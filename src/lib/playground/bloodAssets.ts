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
import { resolveRuntimeAssetConfig, type PlaygroundRuntimeAssets } from './assets';
import { limitC3WasmMemory } from './c3Memory.js';
import { BUNDLED_CLANG_ASSET_INTEGRITY } from './clangAssetIntegrity';
import { WASM_BLOOD_PROFILE as profile } from './wasmBloodVersion';
import { fetchRuntimeAssetBytes } from './worker/runtimeAssetFetch';

const runtimeId = 'BLOOD';
const COMPILER = 'blood.wasm';
/** The compiler needs up to 225 MiB for a small program. The three tools run one after another. */
export const BLOOD_MEMORY_BYTES = 256 * 1024 ** 2;
/** Blood stops at LLVM IR. The Clang and LLD of the C and C++ runtime finish the program. */
const tools = {
	clang: 'bin/clang.wasm.gz',
	lld: 'bin/lld.wasm.gz'
} as const;
const assets = Object.entries(profile.assets).map(([key, info]) => ({
	key,
	path: info.path,
	encoding: 'gzip' as const,
	mediaType: 'application/octet-stream',
	compressedSha256: info.compressed.sha256,
	uncompressedSha256: info.sha256,
	compressedBytes: info.compressed.bytes,
	uncompressedBytes: info.bytes
}));
const maxAsset = Math.max(
	profile.workerReceipt.bytes,
	...assets.map((asset) => Math.max(asset.compressedBytes, asset.uncompressedBytes)),
	...Object.values(tools).map((name) => BUNDLED_CLANG_ASSET_INTEGRITY[name].uncompressedBytes)
);

export const BLOOD_RUNTIME_MANIFEST = defineRuntimeRegistryManifest({
	schemaVersion: 2,
	manifestId: 'wasm-idle/blood',
	revision: profile.workerReceipt.sha256,
	runtimes: [
		{
			runtimeId,
			identity: {
				languageId: runtimeId,
				implementationId: 'blood-wasi',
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
				runtimeAssetKey: 'blood',
				documentationId: 'blood',
				syncTarget: 'wasm-blood',
				browserTestId: runtimeId
			}
		}
	]
});

function assetDirectory(value: string, currentUrl: string) {
	const base = new URL(value, currentUrl);
	if (
		!['http:', 'https:'].includes(base.protocol) ||
		base.username ||
		base.password ||
		base.search ||
		base.hash
	)
		throw new RuntimeConfigurationError(
			'Blood requires credential-free HTTP(S) asset directories',
			{ runtimeId }
		);
	if (!base.pathname.endsWith('/')) base.pathname += '/';
	return base.href;
}

export function resolveBloodRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets,
	currentUrl: string
) {
	const root = typeof options === 'string' ? options : options.rootUrl || '';
	const override = typeof options === 'string' ? undefined : options.blood?.baseUrl;
	const baseUrl = assetDirectory(
		override ?? `${root.replace(/\/+$/, '')}/wasm-blood/`,
		currentUrl
	);
	const clang = resolveRuntimeAssetConfig('clang', options, currentUrl);
	if (clang.loader)
		throw new RuntimeConfigurationError(
			'Blood downloads Clang from clang.baseUrl or rootUrl and does not use clang.loader',
			{ runtimeId }
		);
	const worker = new URL('runner-worker.js', baseUrl);
	worker.searchParams.set('v', profile.workerReceipt.sha256);
	return {
		baseUrl,
		workerUrl: worker.href,
		workerReceipt: profile.workerReceipt,
		manifestFingerprint: profile.workerReceipt.sha256,
		// A different Clang directory needs its own download, so it is part of the asset identity.
		preflightKey: assetDirectory(clang.baseUrl, currentUrl)
	};
}

type PreflightOptions = {
	limits: ExecutionLimits;
	persistentCache?: RuntimeAssetCacheOptions;
	signal?: AbortSignal;
	fetch?: typeof globalThis.fetch;
};

async function loadTool(name: string, baseUrl: string, options: PreflightOptions) {
	const expected =
		BUNDLED_CLANG_ASSET_INTEGRITY[name as keyof typeof BUNDLED_CLANG_ASSET_INTEGRITY];
	const bytes = await fetchRuntimeAssetBytes({
		url: new URL(name, baseUrl).href,
		label: `Blood ${name}`,
		expected,
		maxAssetBytes: options.limits.maxAssetBytes,
		signal: options.signal,
		persistentCache: options.persistentCache,
		fetch: options.fetch,
		integrityContext: { asset: name, runtimeId }
	});
	return compileTool(
		await decode(
			name,
			bytes,
			{ bytes: expected.uncompressedBytes, sha256: expected.uncompressedSha256 },
			options.signal
		),
		options.limits
	);
}

async function compileTool(bytes: Uint8Array<ArrayBuffer>, limits: ExecutionLimits) {
	// The digests are already verified, so skip compiling each tool two more times.
	const limited = await limitC3WasmMemory(bytes, limits.maxWasmMemoryBytes, {
		verifyModules: false
	});
	return WebAssembly.compile(limited.bytes);
}

async function decode(
	name: string,
	bytes: Uint8Array,
	expected: { bytes: number; sha256: string },
	signal?: AbortSignal
) {
	const decoded = await decompressGzip(bytes, name, expected.bytes, signal);
	await verifyRuntimeAssetIntegrity({ runtimeId, asset: name, bytes: decoded, expected });
	signal?.throwIfAborted();
	return Uint8Array.from(decoded);
}

/** Download, verify and compile everything that a Blood Worker needs. */
export async function preflightBloodRuntimeAssets(
	baseUrl: string,
	clangBaseUrl: string,
	options: PreflightOptions
) {
	const { limits } = options;
	if (limits.maxAssetBytes < maxAsset)
		throw new AssetTooLargeError('Blood runtime asset exceeds the configured limit', {
			runtimeId,
			actual: maxAsset,
			limit: limits.maxAssetBytes
		});
	if (limits.maxWasmMemoryBytes < BLOOD_MEMORY_BYTES)
		throw new ResourceLimitError('Blood requires more WebAssembly memory', {
			resource: 'wasm-memory',
			runtimeId,
			actual: BLOOD_MEMORY_BYTES,
			limit: limits.maxWasmMemoryBytes
		});
	const [clang, lld, toolchain] = await Promise.all([
		loadTool(tools.clang, clangBaseUrl, options),
		loadTool(tools.lld, clangBaseUrl, options),
		preflightRuntimeAssets({
			runtimeId,
			manifest: BLOOD_RUNTIME_MANIFEST,
			rootUrl: baseUrl,
			assetUrls: Object.fromEntries(
				assets.map(({ key, path, compressedSha256 }) => [
					key,
					new URL(`${path}?v=${compressedSha256}`, baseUrl)
				])
			),
			limits,
			persistentCache: options.persistentCache,
			signal: options.signal,
			fetch: options.fetch,
			redirect: 'error',
			requireExactResponseUrl: true,
			maxConcurrentDownloads: 3
		}).then(async (result) => {
			const library: Blob[] = [];
			let compiler: WebAssembly.Module | undefined;
			for (const [key, expected] of Object.entries(profile.assets)) {
				const bytes = await decode(key, result.assets[key].bytes, expected, options.signal);
				if (key === COMPILER) compiler = await compileTool(bytes, limits);
				else library.push(new Blob([bytes]));
			}
			if (!compiler)
				throw new RuntimeConfigurationError('Missing Blood compiler', { runtimeId });
			return { compiler, library: new Blob(library) };
		})
	]);
	options.signal?.throwIfAborted();
	return Object.freeze({ ...toolchain, clang, lld });
}
