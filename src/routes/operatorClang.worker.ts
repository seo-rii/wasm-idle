import { loadRuntimeManifest, resolveRuntimeManifestUrl } from '@wasm-idle/llvm-core/clang';
import {
	recordClangOperators,
	type OperatorStepRequest
} from '@wasm-idle/llvm-core/clang/operators';
import {
	configureWorkerRuntimeAssets,
	handleWorkerAssetMessage,
	type WorkerRuntimeAssetConfig
} from '$lib/playground/worker/assets';

type Request =
	| (OperatorStepRequest & { operatorRecording: true; assets: WorkerRuntimeAssetConfig })
	| { operatorPage: { id: number; ref: number; start: number; count: number } };

// Keep the operator recorder and its WABT dependency out of the runtime
// package's ordinary Clang worker. This worker owns exactly one replay.
let store: Awaited<ReturnType<typeof recordClangOperators>>['pages'] | undefined;
self.onmessage = async ({ data }: MessageEvent<Request>) => {
	if (handleWorkerAssetMessage(data)) return;
	if ('operatorPage' in data) {
		const { id, ref, start, count } = data.operatorPage;
		postMessage({ id, members: store?.read(ref, start, Math.min(count, 50)) ?? [] });
		return;
	}
	if (!data.operatorRecording) return;
	try {
		configureWorkerRuntimeAssets(data.assets);
		const runtimeBaseUrl = data.assets.baseUrl;
		const manifest = await loadRuntimeManifest(resolveRuntimeManifestUrl(runtimeBaseUrl));
		const { pages, ...recording } = await recordClangOperators(
			{ runtimeBaseUrl, manifest },
			data
		);
		store = pages.hasPages ? pages : undefined;
		postMessage({ recording, paged: !!store });
	} catch (error) {
		postMessage({ error: String(error) });
	}
};
