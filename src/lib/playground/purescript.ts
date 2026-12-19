import { StaticWorkerRuntimeSandbox } from './staticWorkerRuntime';
import type { SandboxExecutionOptions } from './options';
import {
	PURESCRIPT_MEMORY_BYTES,
	checkPureScriptLimits,
	preflightPureScriptRuntimeAssets,
	resolvePureScriptRuntimeAssetConfig
} from './purescriptAssets';

const defaults = Object.freeze({
	maxWasmMemoryBytes: PURESCRIPT_MEMORY_BYTES,
	compileTimeoutMs: 120_000,
	assetTimeoutMs: 120_000
});

function executionOptions(options: SandboxExecutionOptions = {}) {
	const limits = { ...defaults, ...options.limits };
	checkPureScriptLimits(limits);
	return { ...options, limits };
}

type PureScriptState = {
	baseUrl?: string;
	assets?: Awaited<ReturnType<typeof preflightPureScriptRuntimeAssets>>;
	prepared?: { cacheKey: string; bytes: Uint8Array };
};

/** PureScript's WASI compiler and a fresh isolated QuickJS context per execution. */
export default class PureScript extends StaticWorkerRuntimeSandbox {
	readonly defaultExecutionLimits = defaults;
	readonly #state: PureScriptState;

	constructor() {
		const state: PureScriptState = {};
		super({
			displayName: 'PureScript',
			languageId: 'PURESCRIPT',
			defaultActivePath: 'Main.purs',
			workerLifetime: { mode: 'per-run' },
			moduleWorker: true,
			inlineVerifiedWorker: true,
			requireExactWorkerResponseUrl: true,
			includeExecutionLimits: true,
			enforcePhaseTimeouts: true,
			prepareInWorker: true,
			stdin: {
				mode: 'streaming',
				useMessageStdin: () => true,
				sourceHintPattern: /\b(?:readInt|readLine|readAll)\b/u
			},
			resolveRuntimeAssets: resolvePureScriptRuntimeAssetConfig,
			async preflightRuntimeAssets(urls, context) {
				if (!state.assets || urls.baseUrl !== state.baseUrl) {
					const assets = await preflightPureScriptRuntimeAssets(urls.baseUrl, context);
					context.signal?.throwIfAborted();
					state.assets = assets;
					state.baseUrl = urls.baseUrl;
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
					value.bytes instanceof Uint8Array &&
					value.bytes.length <= 16 * 1024 * 1024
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
