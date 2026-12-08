import * as javaStdin from '../playground/javaStdin';
import * as javaJspi from '../playground/worker/javaJspi';
import * as programInput from '../playground/worker/programInput';

// These VM workers exercise the synchronous ABI. Real Chromium tests cover JSPI.
export const javaWorkerHostModules: Record<string, unknown> = {
	'@wasm-idle/llvm-core/clang/jspi': { getJspi: () => undefined },
	'../javaStdin': javaStdin,
	'./javaJspi': javaJspi,
	'./programInput': programInput
};
