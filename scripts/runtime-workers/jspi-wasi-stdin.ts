// Bundled into the two verified standalone WASI workers by their asset producers.
import { BufferedExecutionInput } from '../../packages/llvm-core/runtime/clang/src/execution-input.js';
import { getJspi } from '../../packages/llvm-core/runtime/clang/src/jspi.js';

import { requestStdinChunk } from './pull-stdin.mjs';

function createInput(runId: string, flush?: () => void) {
	const jspi = getJspi();
	if (!jspi || typeof runId !== 'string')
		throw new Error('Message stdin requires WebAssembly JSPI and a run ID.');
	const input = new BufferedExecutionInput(() =>
		requestStdinChunk(runId, () => {
			flush?.();
			self.postMessage({ type: 'stdin-request', runId });
		})
	);
	return { input, jspi };
}

export function createStaticWasiStdin(runId: string, flush?: () => void) {
	const { input, jspi } = createInput(runId, flush);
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

/** C3 and MoonBit export a main function and import individual bytes or Unicode scalars. */
export function createStaticByteStdin(runId: string, flush: () => void) {
	const { input, jspi } = createInput(runId, flush);
	const decoder = new TextDecoder();
	const pending: number[] = [];
	const firstByte = (value: Uint8Array) => (value.length ? value[0]! : -1);
	const readByte = () => {
		const value = input.read(1);
		return value instanceof Promise ? value.then(firstByte) : firstByte(value);
	};
	const readChar = async () => {
		while (!pending.length) {
			const byte = await readByte();
			const text =
				byte < 0 ? decoder.decode() : decoder.decode(Uint8Array.of(byte), { stream: true });
			for (const char of text) pending.push(char.codePointAt(0)!);
			if (byte < 0 && !pending.length) return -1;
		}
		return pending.shift()!;
	};
	return {
		readByte,
		readChar,
		suspending: (read: () => number | Promise<number>) => new jspi.Suspending(read),
		start: (entry: () => unknown) => jspi.promising(entry)()
	};
}
