import { RuntimeConfigurationError } from '@wasm-idle/core';
import { resolveSandboxExecutionArgs, type SandboxExecutionOptions } from './options';
import type { SandboxProgress } from './sandbox';
import Wasm from './wasm';
import { WASM_JQ_INTERPRETER } from './wasmJqVersion';

/** Runs the original jq command-line program with the editor file as its `-f` filter. */
export default class Jq extends Wasm {
	constructor() {
		super(WASM_JQ_INTERPRETER);
	}
	override run(
		code: string,
		prepare: boolean,
		log = true,
		progress?: SandboxProgress,
		args: string[] = [],
		options: SandboxExecutionOptions = {}
	) {
		try {
			const execution = resolveSandboxExecutionArgs('JQ', args, options);
			if (execution.compileArgs.length)
				throw new RuntimeConfigurationError('jq has no compiler arguments', {
					runtimeId: 'JQ'
				});
			return super.run(code, prepare, log, progress, execution.programArgs, options);
		} catch (error) {
			return Promise.reject(error);
		}
	}
}
