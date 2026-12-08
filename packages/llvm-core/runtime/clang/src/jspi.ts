import type { Fd, WASI } from '@bjorn3/browser_wasi_shim';
import type { BufferedExecutionInput } from './execution-input.js';
export { BufferedExecutionInput } from './execution-input.js';

// The WebAssembly JSPI interfaces are not in every supported TypeScript DOM library yet.
interface Jspi {
	Suspending: new (fn: (...args: number[]) => unknown) => WebAssembly.ImportValue;
	promising(fn: () => unknown): () => Promise<unknown>;
}

export function getJspi(): Jspi | undefined {
	if (typeof WebAssembly === 'undefined') return undefined;
	const wasm = WebAssembly as typeof WebAssembly & Partial<Jspi>;
	if (typeof wasm.Suspending === 'function' && typeof wasm.promising === 'function') {
		return wasm as Jspi;
	}
}

export function supportsJspi(): boolean {
	return getJspi() !== undefined;
}

/** Replace only reads from the original stdin descriptor, including after fd_renumber. */
export function suspendingWasiImports(
	jspi: Jspi,
	runtime: WASI,
	stdin: Fd,
	input: BufferedExecutionInput
): WebAssembly.ModuleImports {
	return {
		...runtime.wasiImport,
		fd_read: new jspi.Suspending((fd, iovs, count, nread) =>
			runtime.fds[fd] === stdin
				? input.readIovecs(runtime.inst.exports.memory, iovs, count, nread)
				: runtime.wasiImport.fd_read(fd, iovs, count, nread)
		)
	};
}
