import { createWasiClockPoll, wasiStringImports } from '@wasm-idle/core/wasi-host';
import { ConsoleStdout, Fd, WASI, WASIProcExit, wasi } from '@bjorn3/browser_wasi_shim';
import {
	BufferedExecutionInput,
	getJspi,
	supportsJspi,
	suspendingWasiImports
} from '@wasm-idle/core/jspi';
import { WorkerProgramInput } from './programInput';
import { waitForBufferedStdin } from '$lib/playground/stdinBuffer';

declare var self: any;

self.document = {
	querySelectorAll() {
		return [];
	}
};

const encoder = new TextEncoder();
const programInput = new WorkerProgramInput();

const postExecutionReady = () =>
	postMessage({
		progress: {
			kind: 'ready',
			state: 'running',
			reason: 'started',
			label: 'TinyGo program started'
		}
	});

let stdinBufferTinyGo: Int32Array | null = null;
let stdinChunkTinyGo = new Uint8Array(0);
let stdinChunkOffsetTinyGo = 0;

class TinyGoStdin extends Fd {
	fd_fdstat_get() {
		const fdstat = new wasi.Fdstat(wasi.FILETYPE_CHARACTER_DEVICE, 0);
		fdstat.fs_rights_base = BigInt(wasi.RIGHTS_FD_READ);
		fdstat.fs_rights_inherited = 0n;
		return { ret: wasi.ERRNO_SUCCESS, fdstat };
	}

	fd_filestat_get() {
		return {
			ret: wasi.ERRNO_SUCCESS,
			filestat: new wasi.Filestat(0n, wasi.FILETYPE_CHARACTER_DEVICE, 0n)
		};
	}

	fd_read(size: number) {
		if (stdinChunkOffsetTinyGo >= stdinChunkTinyGo.length) {
			if (stdinBufferTinyGo === null) {
				return {
					ret: wasi.ERRNO_SUCCESS,
					data: new Uint8Array(0)
				};
			}
			const nextChunk = waitForBufferedStdin(stdinBufferTinyGo, () =>
				postMessage({ buffer: true })
			);
			if (nextChunk === null) {
				stdinChunkTinyGo = new Uint8Array(0);
				stdinChunkOffsetTinyGo = 0;
				return {
					ret: wasi.ERRNO_SUCCESS,
					data: new Uint8Array(0)
				};
			}
			stdinChunkTinyGo = encoder.encode(nextChunk);
			stdinChunkOffsetTinyGo = 0;
		}

		const end = Math.min(stdinChunkOffsetTinyGo + size, stdinChunkTinyGo.length);
		const data = stdinChunkTinyGo.slice(stdinChunkOffsetTinyGo, end);
		stdinChunkOffsetTinyGo = end;
		return {
			ret: wasi.ERRNO_SUCCESS,
			data
		};
	}
}

self.onmessage = async (event: { data: any }) => {
	if (programInput.handleMessage(event.data)) return;
	const { load, artifact, buffer, stdin, runId, args = [], log } = event.data;

	try {
		if (load) {
			postMessage({ load: true, ...(supportsJspi() ? { jspi: true } : {}) });
			return;
		}

		const bytes =
			artifact instanceof Uint8Array
				? artifact
				: artifact instanceof ArrayBuffer
					? new Uint8Array(artifact)
					: ArrayBuffer.isView(artifact)
						? new Uint8Array(artifact.buffer, artifact.byteOffset, artifact.byteLength)
						: null;
		if (!bytes) {
			throw new Error('TinyGo worker expected a wasm artifact');
		}

		if (stdin !== undefined && typeof stdin !== 'string') {
			throw new Error('TinyGo worker expected stdin to be a string');
		}
		stdinBufferTinyGo = buffer && stdin === undefined ? new Int32Array(buffer) : null;
		stdinChunkTinyGo =
			stdin === undefined || runId !== undefined ? new Uint8Array(0) : encoder.encode(stdin);
		stdinChunkOffsetTinyGo = 0;

		const stdoutDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
		const stderrDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
		const stdout = new ConsoleStdout((chunk) => {
			const text = stdoutDecoder.decode(chunk, { stream: true });
			if (text) postMessage({ output: text });
		});
		const stderr = new ConsoleStdout((chunk) => {
			const text = stderrDecoder.decode(chunk, { stream: true });
			if (text) postMessage({ output: text });
		});
		const stdinFd = new TinyGoStdin();
		const wasiRuntime = new WASI(args, ['USER=jungol'], [stdinFd, stdout, stderr]);
		const jspi =
			runId !== undefined || typeof wasiRuntime.wasiImport.poll_oneoff === 'function'
				? getJspi()
				: undefined;
		const memory = () => wasiRuntime.inst.exports.memory.buffer;
		Object.assign(
			wasiRuntime.wasiImport,
			wasiStringImports(memory, wasiRuntime.args, wasiRuntime.env)
		);
		const imports: WebAssembly.ModuleImports =
			jspi && runId !== undefined
				? suspendingWasiImports(
						jspi,
						wasiRuntime,
						stdinFd,
						new BufferedExecutionInput(programInput.forRun(stdin, undefined, runId))
					)
				: { ...wasiRuntime.wasiImport };
		if (jspi)
			imports.poll_oneoff = new jspi.Suspending(
				createWasiClockPoll(memory, wasiRuntime.wasiImport.poll_oneoff)
			);
		const wasmModule = (await WebAssembly.instantiate(bytes, {
			wasi_snapshot_preview1: imports,
			wasi_unstable: imports
		})) as WebAssembly.Instance | WebAssembly.WebAssemblyInstantiatedSource;
		const instance =
			typeof WebAssembly.Instance === 'function' && wasmModule instanceof WebAssembly.Instance
				? wasmModule
				: 'instance' in wasmModule
					? wasmModule.instance
					: wasmModule;
		const exportsObject = instance.exports as Record<string, unknown>;

		const invoke = (entry: unknown) => {
			const fn = entry as () => unknown;
			return jspi ? jspi.promising(fn)() : fn();
		};
		if (jspi) wasiRuntime.inst = instance as Parameters<WASI['start']>[0];
		let exitCode = 0;
		try {
			if (typeof exportsObject._start === 'function') {
				postExecutionReady();
				if (jspi) await invoke(exportsObject._start);
				else exitCode = wasiRuntime.start(instance as Parameters<WASI['start']>[0]);
			} else if (
				typeof exportsObject.memory === 'object' &&
				(typeof exportsObject.main === 'function' ||
					typeof exportsObject._initialize === 'function')
			) {
				if (jspi) {
					if (typeof exportsObject._initialize === 'function')
						await invoke(exportsObject._initialize);
				} else wasiRuntime.initialize(instance as Parameters<WASI['initialize']>[0]);
				if (
					typeof exportsObject._initialize !== 'function' &&
					typeof exportsObject.__wasm_call_ctors === 'function'
				) {
					await invoke(exportsObject.__wasm_call_ctors);
				}
				if (typeof exportsObject.main === 'function') {
					postExecutionReady();
					const mainResult = await invoke(exportsObject.main);
					exitCode = typeof mainResult === 'number' ? mainResult : 0;
				}
			} else {
				throw new Error(
					'TinyGo worker expected a WASI artifact with _start or a reactor artifact with _initialize or main'
				);
			}
		} catch (error) {
			if (error instanceof WASIProcExit) {
				exitCode = error.code;
			} else {
				throw error;
			}
		} finally {
			for (const decoder of [stdoutDecoder, stderrDecoder]) {
				const text = decoder.decode();
				if (text) postMessage({ output: text });
			}
		}

		if (log) {
			console.log(`[wasm-idle:tinygo-worker] wasi run complete exitCode=${String(exitCode)}`);
		}
		if (exitCode !== 0) {
			throw new Error(`TinyGo program exited with code ${exitCode}`);
		}
		postMessage({ results: true });
	} catch (error: any) {
		if (log) {
			console.error('[wasm-idle:tinygo-worker] failed', error);
		}
		postMessage({ error: error?.message || String(error) });
	} finally {
		const stdinChunk = stdinChunkTinyGo;
		stdinBufferTinyGo = null;
		stdinChunkTinyGo = new Uint8Array(0);
		stdinChunkOffsetTinyGo = 0;
		try {
			stdinChunk.fill(0);
		} catch {
			// Stdin cleanup must not replace the execution result.
		}
	}
};
