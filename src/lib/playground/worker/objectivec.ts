import { waitForBufferedStdin } from '$lib/playground/stdinBuffer';
import {
	configureWorkerRuntimeAssets,
	handleWorkerAssetMessage
} from '$lib/playground/worker/assets';
import { installObjectiveCWorker } from '@wasm-idle/llvm-core/objective-c';
import {
	loadLockedRuntimeAsset,
	verifyRuntimeAssetIntegrity,
	type RuntimeAssetCacheOptions
} from '@wasm-idle/core';

declare const self: unknown;

installObjectiveCWorker(self as any, {
	configureRuntimeAssets: configureWorkerRuntimeAssets,
	handleAssetMessage: handleWorkerAssetMessage,
	waitForStdin: waitForBufferedStdin,
	verifyRuntimeAssetIntegrity,
	loadCachedAsset: async ({ url, maxAssetBytes, persistentCache }) =>
		(
			await loadLockedRuntimeAsset(url, {
				assetRoot: new URL('./', url),
				assetPrefix: 'wasm-objectivec',
				maxAssetBytes,
				persistentCache: persistentCache as RuntimeAssetCacheOptions | undefined
			})
		)?.bytes
});
