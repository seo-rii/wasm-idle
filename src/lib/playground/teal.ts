import { resolveTealCompilerUrl } from '$lib/playground/assets';
import Lua from '$lib/playground/lua';
import { WASM_TEAL_COMPILER_RECEIPT } from '$lib/playground/wasmTealVersion';
import { RuntimeConfigurationError } from '@wasm-idle/core';

/**
 * Teal runs the pinned official `tl.lua` compiler on the shared wasm-lua (wasmoon) worker.
 * The worker fetches and verifies the compiler against its receipt, type-checks the program
 * with it like `tl run`, and runs the generated Lua 5.4 code on the same VM.
 */
class Teal extends Lua {
	constructor() {
		super({
			label: 'Teal',
			runtimeId: 'TEAL',
			defaultActivePath: 'main.tl',
			resolveWorkerLoadExtras(runtimeAssets, currentUrl) {
				const compilerUrl = resolveTealCompilerUrl(runtimeAssets, currentUrl);
				if (!compilerUrl) {
					throw new RuntimeConfigurationError(
						'Teal compiler is not configured. Set runtimeAssets.teal.compilerUrl.',
						{ runtimeId: 'TEAL' }
					);
				}
				return {
					tealCompiler: {
						url: compilerUrl,
						receipt: { ...WASM_TEAL_COMPILER_RECEIPT }
					}
				};
			}
		});
	}
}

export default Teal;
