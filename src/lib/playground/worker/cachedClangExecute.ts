import { OutputLimitError } from '@wasm-idle/core';
import { executeBrowserClangArtifact, supportsJspi } from '@wasm-idle/llvm-core/clang';
import {
	CLANG_STDIN_DATA,
	CLANG_STDIN_EOF,
	CLANG_STDIN_HEADER_BYTES,
	CLANG_STDIN_WAITING,
	type ClangExecuteWorkerRequest,
	type ClangStdinReply,
	type ClangExecuteWorkerResponse
} from '../clangWorkerProtocol';

const worker = globalThis as unknown as {
	onmessage: ((event: MessageEvent<ClangExecuteWorkerRequest | ClangStdinReply>) => void) | null;
	postMessage(message: ClangExecuteWorkerResponse): void;
};

worker.onmessage = async ({ data }) => {
	if (!('artifact' in data)) return;
	let receive: ((bytes: Uint8Array | null) => void) | undefined;
	worker.onmessage = ({ data: reply }) => {
		if ('type' in reply && reply.type === 'stdin-response') {
			const resolve = receive;
			receive = undefined;
			resolve?.(reply.bytes);
		}
	};
	try {
		const hasStaticInput = typeof data.stdin === 'string';
		let staticInput = hasStaticInput ? new TextEncoder().encode(data.stdin) : null;
		let reachedEof = false;
		const buffer = hasStaticInput ? undefined : data.inputBuffer;
		const control = buffer && new Int32Array(buffer, 0, 2);
		const payload = buffer && new Uint8Array(buffer, CLANG_STDIN_HEADER_BYTES);
		if (payload && payload.byteLength === 0) throw new Error('C/C++ stdin buffer is empty.');
		const activePath =
			data.activePath || (data.artifact.language === 'C' ? 'main.c' : 'main.cc');
		const files = (data.workspaceFiles || [])
			.filter(({ path }) => data.code === undefined || path !== activePath)
			.map(({ path, content }) => ({ path, contents: content }));
		if (data.code !== undefined) {
			files.push({
				path: activePath,
				contents: data.code
			});
		}
		// The public executor creates a fresh WASI host, files, descriptors and Wasm
		// instance. Only the immutable compiled Module is reused across executions.
		const result = await executeBrowserClangArtifact(data.artifact, {
			maxWasmMemoryBytes: data.maxWasmMemoryBytes,
			captureOutput: false,
			maxOutputBytes: data.maxOutputBytes,
			args: data.programArgs,
			env: data.env,
			files,
			stdin: () => {
				if (hasStaticInput) {
					const next = staticInput;
					staticInput = null;
					return next?.byteLength ? next : null;
				}
				if (reachedEof) return null;
				if (!control || !payload) {
					if (!supportsJspi())
						throw new Error(
							'Interactive C/C++ stdin requires JSPI or an isolated worker.'
						);
					return new Promise<Uint8Array | null>((resolve) => {
						receive = (bytes) => {
							reachedEof = bytes === null;
							resolve(bytes);
						};
						worker.postMessage({ type: 'stdin' });
					});
				}
				Atomics.store(control, 0, CLANG_STDIN_WAITING);
				worker.postMessage({ type: 'stdin' });
				while (Atomics.load(control, 0) === CLANG_STDIN_WAITING) {
					Atomics.wait(control, 0, CLANG_STDIN_WAITING);
				}
				const state = Atomics.load(control, 0);
				if (state === CLANG_STDIN_EOF) {
					reachedEof = true;
					return null;
				}
				const length = Atomics.load(control, 1);
				if (state !== CLANG_STDIN_DATA || length < 0 || length > payload.byteLength) {
					throw new Error('Invalid C/C++ stdin buffer response.');
				}
				return payload.slice(0, length);
			},
			stdout: (output) => worker.postMessage({ type: 'output', output }),
			stderr: (output) => worker.postMessage({ type: 'output', output })
		});
		worker.postMessage({ type: 'done', exitCode: result.exitCode });
	} catch (error) {
		worker.postMessage({
			type: 'error',
			...(error instanceof OutputLimitError
				? { code: 'output-limit' as const, limit: error.limit, actual: error.actual }
				: {}),
			error: error instanceof Error ? error.message : String(error)
		});
	} finally {
		worker.onmessage = null;
	}
};
