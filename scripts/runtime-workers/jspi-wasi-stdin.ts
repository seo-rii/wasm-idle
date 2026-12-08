// Bundled into the two verified standalone WASI workers by their asset producers.
import { BufferedExecutionInput } from '../../packages/llvm-core/runtime/clang/src/execution-input.js';
import { getJspi } from '../../packages/llvm-core/runtime/clang/src/jspi.js';

export function createStaticWasiStdin(runId: string, flush?: () => void) {
	const jspi = getJspi();
	if (!jspi || typeof runId !== 'string')
		throw new Error('Message stdin requires WebAssembly JSPI and a run ID.');
	let pending: ((chunk: string | null) => void) | undefined;
	const input = new BufferedExecutionInput(
		() =>
			new Promise<string | null>((resolve) => {
				pending = resolve;
				flush?.();
				self.postMessage({ type: 'stdin-request', runId });
			})
	);
	self.addEventListener('message', (event: MessageEvent) => {
		const { data } = event;
		if (
			!event.isTrusted ||
			data?.type !== 'stdin-response' ||
			data.runId !== runId ||
			!pending ||
			(data.chunk !== null && typeof data.chunk !== 'string')
		)
			return;
		const resolve = pending;
		pending = undefined;
		resolve(data.chunk);
	});
	return {
		install(imports: WebAssembly.Imports, memory: () => WebAssembly.Memory) {
			for (const namespace of Object.values(imports)) {
				const original = namespace.fd_read;
				if (typeof original !== 'function') continue;
				namespace.fd_read = new jspi.Suspending((fd, iovs, count, nread) =>
					fd === 0
						? input.readIovecs(memory(), iovs, count, nread)
						: original(fd, iovs, count, nread)
				);
			}
		},
		start: (entry: () => unknown) => jspi.promising(entry)()
	};
}
