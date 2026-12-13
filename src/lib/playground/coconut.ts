import Python from '$lib/playground/python';
import { resolveCoconutBaseUrl, type PlaygroundRuntimeAssets } from '$lib/playground/assets';
import type { CompilerDiagnostic } from '$lib/playground/options';
import { WASM_COCONUT_VERSION, WASM_COCONUT_WHEELS } from '$lib/playground/wasmCoconutVersion';

export type CoconutWorkerExtension = {
	language: 'coconut';
	version: string;
	wheels: { url: string; fileName: string; bytes: number; sha256: string }[];
};

/**
 * Coconut runs on the shared Pyodide worker: the pinned Coconut and pyparsing wheels are fetched
 * from local static assets, verified against code-pinned receipts, and unpacked into
 * site-packages. Coconut's own compiler turns the source into Python, which then runs with the
 * Python program's stdin, stdout and exit-status handling.
 */
class Coconut extends Python {
	protected override readonly workerLanguage = 'coconut' as const;
	oncompilerdiagnostic?: (diagnostic: CompilerDiagnostic) => void;

	protected override workerLoadExtension(
		runtimeAssets: string | PlaygroundRuntimeAssets,
		currentUrl: string
	): CoconutWorkerExtension {
		const baseUrl = resolveCoconutBaseUrl(runtimeAssets, currentUrl);
		return {
			language: 'coconut',
			version: WASM_COCONUT_VERSION,
			wheels: WASM_COCONUT_WHEELS.map((wheel) => ({
				url: `${baseUrl}${wheel.fileName}`,
				fileName: wheel.fileName,
				bytes: wheel.bytes,
				sha256: wheel.sha256
			}))
		};
	}

	protected override reportCompilerDiagnostic(diagnostic: CompilerDiagnostic) {
		this.oncompilerdiagnostic?.(diagnostic);
	}

	override dispose(): Promise<void> {
		return super.dispose().finally(() => {
			this.oncompilerdiagnostic = undefined;
		});
	}
}

export default Coconut;
