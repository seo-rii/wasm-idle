import { StaticWorkerRuntimeSandbox } from './staticWorkerRuntime';
import type { SandboxExecutionOptions } from './options';
import {
	RATTLE_MEMORY_BYTES,
	checkRattleLimits,
	preflightRattleRuntimeAssets,
	resolveRattleRuntimeAssetConfig
} from './rattleAssets';

const defaults = Object.freeze({
	maxWasmMemoryBytes: RATTLE_MEMORY_BYTES,
	compileTimeoutMs: 300_000,
	assetTimeoutMs: 120_000
});

function executionOptions(options: SandboxExecutionOptions = {}) {
	const limits = { ...defaults, ...options.limits };
	checkRattleLimits(limits);
	return { ...options, limits };
}

type RattleState = {
	baseUrl?: string;
	assets?: Awaited<ReturnType<typeof preflightRattleRuntimeAssets>>;
	prepared?: { cacheKey: string; bytes: Uint8Array };
};

/** Real Linux Rattle compiler and x86-64 output running in a fresh Roomette guest per run. */
export default class Rattle extends StaticWorkerRuntimeSandbox {
	readonly defaultExecutionLimits = defaults;
	readonly #state: RattleState;

	constructor() {
		const state: RattleState = {};
		super({
			displayName: 'Rattle',
			languageId: 'RATTLE',
			defaultActivePath: 'main.rt',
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
				sourceHintPattern: /\bstdin\b/u
			},
			resolveRuntimeAssets: resolveRattleRuntimeAssetConfig,
			async preflightRuntimeAssets(urls, context) {
				if (!state.assets || urls.baseUrl !== state.baseUrl) {
					const assets = await preflightRattleRuntimeAssets(urls.baseUrl, context);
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
