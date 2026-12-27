import { supportsJspi } from '@wasm-idle/core/jspi';
import { StaticWorkerRuntimeSandbox } from './staticWorkerRuntime';
import type { SandboxExecutionOptions } from './options';
import { preflightBloodRuntimeAssets, resolveBloodRuntimeAssetConfig } from './bloodAssets';

const defaults = Object.freeze({ compileTimeoutMs: 180_000, assetTimeoutMs: 180_000 });

function executionOptions(options: SandboxExecutionOptions = {}) {
	return { ...options, limits: { ...defaults, ...options.limits } };
}

type BloodState = {
	key?: string;
	assets?: Awaited<ReturnType<typeof preflightBloodRuntimeAssets>>;
	prepared?: { cacheKey: string; bytes: Uint8Array };
};

/** Upstream Blood compiler built for WASI. The shared Clang and LLD compile and link its LLVM IR. */
export default class Blood extends StaticWorkerRuntimeSandbox {
	readonly defaultExecutionLimits = defaults;
	readonly #state: BloodState;

	constructor() {
		const state: BloodState = {};
		super({
			displayName: 'Blood',
			languageId: 'BLOOD',
			defaultActivePath: 'main.blood',
			workerLifetime: { mode: 'per-run' },
			moduleWorker: true,
			inlineVerifiedWorker: true,
			requireExactWorkerResponseUrl: true,
			includeExecutionLimits: true,
			enforcePhaseTimeouts: true,
			prepareInWorker: true,
			stdin: {
				mode: 'streaming',
				useMessageStdin: supportsJspi,
				sourceHintPattern: /\bread_\w+|\bstdin\b/u
			},
			resolveRuntimeAssets: resolveBloodRuntimeAssetConfig,
			async preflightRuntimeAssets(urls, context) {
				const clangBaseUrl = urls.preflightKey!;
				const key = JSON.stringify([
					urls.baseUrl,
					clangBaseUrl,
					context.limits.maxWasmMemoryBytes
				]);
				if (!state.assets || state.key !== key) {
					state.assets = await preflightBloodRuntimeAssets(
						urls.baseUrl,
						clangBaseUrl,
						context
					);
					state.key = key;
					state.prepared = undefined;
				}
				return { ...state.assets, prepared: state.prepared };
			},
			onEvidence(value) {
				if (
					value &&
					typeof value === 'object' &&
					'cacheKey' in value &&
					typeof value.cacheKey === 'string' &&
					'bytes' in value &&
					value.bytes instanceof Uint8Array
				)
					state.prepared = { cacheKey: value.cacheKey, bytes: value.bytes };
			}
		});
		this.#state = state;
	}

	async load(...args: Parameters<StaticWorkerRuntimeSandbox['load']>) {
		args[4] = executionOptions(args[4]);
		return super.load(...args);
	}

	async run(...args: Parameters<StaticWorkerRuntimeSandbox['run']>) {
		args[5] = executionOptions(args[5]);
		return super.run(...args);
	}

	dispose() {
		this.#state.assets = undefined;
		this.#state.prepared = undefined;
		return super.dispose();
	}
}
