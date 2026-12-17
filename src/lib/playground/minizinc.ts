import { StaticWorkerRuntimeSandbox } from './staticWorkerRuntime';
import {
	preflightMiniZincRuntimeAssets,
	resolveMiniZincRuntimeAssetConfig
} from './minizincAssets';

/**
 * A model that declares a parameter without a value (`int: n;`, `enum Colour;`) needs instance
 * data. Preloaded stdin supplies that data as a .dzn or .json file, so only those models wait for
 * input when no stdin was given.
 */
export const MINIZINC_STDIN_HINT =
	/^[ \t]*(?:enum[ \t]+[A-Za-z_]\w*[ \t]*;|(?!(?:var|constraint|solve|output|include|predicate|function|test|annotation)\b)(?![^;=%\n]*\bvar\b)[^;=%\n]*:[ \t]*[A-Za-z_]\w*[ \t]*;)/mu;

/** The official MiniZinc compiler and bundled solvers, isolated in a fresh Worker for every run. */
export default class MiniZinc extends StaticWorkerRuntimeSandbox {
	constructor() {
		super({
			displayName: 'MiniZinc',
			languageId: 'MINIZINC',
			defaultActivePath: 'main.mzn',
			workerLifetime: { mode: 'per-run' },
			runtimePreflightDelivery: 'transfer-owned',
			inlineVerifiedWorker: true,
			requireExactWorkerResponseUrl: true,
			moduleWorker: true,
			includeExecutionLimits: true,
			stdin: { mode: 'prebuffered', sourceHintPattern: MINIZINC_STDIN_HINT },
			resolveRuntimeAssets: resolveMiniZincRuntimeAssetConfig,
			async preflightRuntimeAssets(urls, context) {
				return context.createOwnedDelivery(
					await preflightMiniZincRuntimeAssets(urls.baseUrl, context)
				);
			}
		});
	}
}
