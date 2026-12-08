import { supportsJspi } from '@wasm-idle/llvm-core/clang/jspi';
import { WASM_NIM_RUNNER_RECEIPT } from './wasmNimVersion';
import { resolveNimRuntimeAssetConfig, type PlaygroundRuntimeAssets } from '$lib/playground/assets';
import { StaticWorkerRuntimeSandbox } from '$lib/playground/staticWorkerRuntime';
import {
	RuntimeConfigurationError,
	preflightNimRuntimeAssets,
	snapshotNimRuntimePreflightProfile,
	type NimRuntimePreflightProfile
} from '@wasm-idle/core';

class Nim extends StaticWorkerRuntimeSandbox {
	run(...args: Parameters<StaticWorkerRuntimeSandbox['run']>) {
		const options = args[5] || {};
		const debugMode = options.debugMode || (options.debug ? 'trace' : 'none');
		if (debugMode !== 'none') {
			return Promise.reject(
				new RuntimeConfigurationError(
					'Nim debugging requires a debug-capable compiler producer. The packaged Nim runtime uses LLVM 8 release builds and does not return a DWARF artifact for LLDB.',
					{ runtimeId: 'NIM' }
				)
			);
		}
		return super.run(...args);
	}

	constructor() {
		super({
			displayName: 'Nim',
			languageId: 'NIM',
			defaultActivePath: 'main.nim',
			workerLifetime: { mode: 'per-run' },
			runtimePreflightDelivery: 'transfer-owned',
			stdin: {
				mode: 'streaming',
				useMessageStdin: (receipt) =>
					supportsJspi() &&
					(!receipt || receipt.sha256 === WASM_NIM_RUNNER_RECEIPT.sha256),
				sourceHintPattern: /\b(?:stdin|readLine|readAll|lines)\b/i
			},
			inlineVerifiedWorker: true,
			includeExecutionLimits: true,
			compilerModules(urls) {
				const profile = snapshotNimRuntimePreflightProfile(urls.preflightProfile);
				return Object.fromEntries(
					[
						['nim', profile.nimWasmReceipt],
						['clang', profile.clangWasmReceipt],
						['lld', profile.lldWasmReceipt],
						['memfs', profile.memfsWasmReceipt]
					].map(([key, receipt]) => {
						const integrity = receipt as typeof profile.nimWasmReceipt;
						return [
							key,
							{
								receipt: {
									bytes: integrity.uncompressedBytes!,
									sha256: integrity.uncompressedSha256!
								},
								compileKey: 'nim-llvm8-native-v1'
							}
						];
					})
				);
			},
			resolveRuntimeAssets(runtimeAssets: string | PlaygroundRuntimeAssets, currentUrl) {
				const resolved = resolveNimRuntimeAssetConfig(runtimeAssets, currentUrl);
				const profile = snapshotNimRuntimePreflightProfile(resolved.preflightProfile);
				if (
					!/^[a-f0-9]{64}$/u.test(resolved.manifestFingerprint || '') ||
					profile.manifestFingerprint !== resolved.manifestFingerprint ||
					!resolved.workerReceipt
				) {
					throw new RuntimeConfigurationError(
						'Nim runtime requires one coherent preflight profile, manifest fingerprint, and worker receipt.',
						{ runtimeId: 'NIM' }
					);
				}
				return { ...resolved, preflightProfile: profile };
			},
			async preflightRuntimeAssets(urls, context) {
				const profile = urls.preflightProfile as NimRuntimePreflightProfile;
				const loadedByAsset = new Map<string, number>();
				const decompressedByAsset = new Map<string, number>();
				const totalDownloadBytes = [
					profile.manifestReceipt.bytes,
					profile.nimJavaScriptReceipt.bytes,
					profile.nimWasmReceipt.bytes,
					profile.nimbaseReceipt.bytes,
					profile.clangJavaScriptReceipt.bytes,
					profile.clangWasmReceipt.bytes,
					profile.lldWasmReceipt.bytes,
					profile.memfsWasmReceipt.bytes,
					profile.sysrootReceipt.bytes
				].reduce<number>((total, bytes) => total + (bytes ?? 0), 0);
				const totalDecompressedBytes = [
					profile.nimJavaScriptReceipt.uncompressedBytes,
					profile.nimWasmReceipt.uncompressedBytes,
					profile.clangWasmReceipt.uncompressedBytes,
					profile.lldWasmReceipt.uncompressedBytes,
					profile.memfsWasmReceipt.uncompressedBytes,
					profile.sysrootReceipt.uncompressedBytes
				].reduce<number>((total, bytes) => total + (bytes ?? 0), 0);
				const payload = await preflightNimRuntimeAssets({
					baseUrl: urls.baseUrl,
					manifestUrl: urls.manifestUrl || '',
					profile,
					limits: context.limits,
					persistentCache: context.persistentCache,
					signal: context.signal,
					reportProgress(progress) {
						loadedByAsset.set(progress.assetKey, progress.loadedBytes);
						const loadedBytes = [...loadedByAsset.values()].reduce(
							(total, loaded) => total + loaded,
							0
						);
						const fraction =
							totalDownloadBytes > 0 ? loadedBytes / totalDownloadBytes : 0;
						context.reportProgress(
							0.04 + Math.min(1, fraction) * 0.1,
							`Preflighting Nim asset ${progress.assetKey}`
						);
					},
					reportDecompressionProgress(asset, loadedBytes) {
						decompressedByAsset.set(asset, loadedBytes);
						const decompressedBytes = [...decompressedByAsset.values()].reduce(
							(total, loaded) => total + loaded,
							0
						);
						const fraction =
							totalDecompressedBytes > 0
								? decompressedBytes / totalDecompressedBytes
								: 0;
						context.reportProgress(
							0.14 + Math.min(1, fraction) * 0.03,
							`Decompressing verified Nim ${asset}`
						);
					}
				});
				return context.createOwnedDelivery(payload);
			}
		});
	}
}

export default Nim;
