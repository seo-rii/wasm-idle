import type { PrivateTargetWorkerInitializeMessage } from '../types.js';
import {
	loadEmscriptenModuleFactory,
	mountDebugFiles,
	postWorkerMessage
} from './module-loader.js';
import { createCooperativeFutex, PrivateDebugPipe } from './private-transport.js';

/** Run the receipt-verified WAMR producer in this target worker. */
export function createPrivateWamrTarget(
	message: PrivateTargetWorkerInitializeMessage,
	argv: string[]
) {
	const rsp = new PrivateDebugPipe(message.rspPort);
	const stdin = message.stdinPort ? new PrivateDebugPipe(message.stdinPort) : undefined;
	const memory = new WebAssembly.Memory({ initial: 1024, maximum: 32768 });
	const futex = createCooperativeFutex(memory);
	const channels = { stdout: new TextDecoder(), stderr: new TextDecoder() };
	const streams: Partial<Record<'stdin' | 'stdout' | 'stderr', object>> = {};
	let stopped = false;
	let requestedInterrupt = false;
	let settle!: (error: Error) => void;
	const failure = new Promise<never>((_, reject) => {
		settle = reject;
	});
	void failure.catch(() => undefined);
	function emit(channel: keyof typeof channels, data: string) {
		if (data && !stopped)
			postWorkerMessage({ type: 'output', channel, data, generation: message.generation });
	}
	function close() {
		if (stopped) return;
		stopped = true;
		rsp.close();
		stdin?.close();
		futex.close();
		settle(new Error('WAMR session closed'));
	}
	async function run() {
		if (
			!(message.assets.js instanceof ArrayBuffer) ||
			!message.assets.js.byteLength ||
			!(message.assets.wasm instanceof ArrayBuffer) ||
			!message.assets.wasm.byteLength
		) {
			throw new TypeError(
				'private WAMR runtime requires verified JavaScript and WebAssembly bytes'
			);
		}
		const url = URL.createObjectURL(new Blob([message.assets.js], { type: 'text/javascript' }));
		let timer: ReturnType<typeof setInterval> | undefined;
		try {
			const [factory, compiled] = await Promise.all([
				loadEmscriptenModuleFactory(url),
				message.compiledModule || WebAssembly.compile(message.assets.wasm)
			]);
			if (stopped) return;
			const module = await factory({
				noInitialRun: true,
				stdin: () => null,
				stdout: () => {},
				stderr: () => {},
				onAbort: (reason: unknown) => settle(new Error('WAMR aborted: ' + String(reason))),
				wasmIdlePrivate: {
					module: compiled,
					memory,
					streams,
					futex: futex.imports,
					fail: (error: unknown) =>
						settle(error instanceof Error ? error : new Error(String(error))),
					readRsp: async (ptr: number, n: number, timeout: number) => {
						const count = await rsp.readInto(memory, ptr, n, timeout);
						if (count === -3 && requestedInterrupt && n > 0) {
							requestedInterrupt = false;
							// GDB's out-of-band interrupt is a single ETX byte without a packet header.
							new Uint8Array(memory.buffer)[ptr >>> 0] = 3;
							return 1;
						}
						return count;
					},
					writeRsp: (ptr: number, n: number) =>
						rsp.write(new Uint8Array(memory.buffer, ptr >>> 0, n >>> 0)),
					closeRsp: () => rsp.close(),
					interruptRsp: () => rsp.interrupt(),
					readStdin: (ptr: number, n: number) =>
						stdin ? stdin.readInto(memory, ptr, n) : -2,
					output: (channel: keyof typeof channels, bytes: Uint8Array) =>
						emit(channel, channels[channel].decode(bytes, { stream: true }))
				}
			});
			if (stopped) return;
			for (const [index, name] of (['stdin', 'stdout', 'stderr'] as const).entries()) {
				const node = module.FS.getStream?.(index)?.node;
				if (!node) throw new Error(`private WAMR did not initialize ${name}`);
				streams[name] = node;
			}
			mountDebugFiles(module, message.module, message.workspaceFiles);
			module.FS.chdir('/workspace');
			let lastSize = 0;
			const sample = () => {
				const bytes = memory.buffer.byteLength;
				if (bytes === lastSize || stopped) return;
				lastSize = bytes;
				postWorkerMessage({
					type: 'memory',
					worker: 'target',
					bytes,
					generation: message.generation
				});
			};
			sample();
			timer = setInterval(sample, 250);
			postWorkerMessage({ type: 'ready', worker: 'target', generation: message.generation });
			const exitCode = await Promise.race([module.callMain(argv), failure]);
			sample();
			if (!stopped) {
				if (!Number.isSafeInteger(exitCode))
					throw new Error('WAMR exited without a valid exit code');
				emit('stdout', channels.stdout.decode());
				emit('stderr', channels.stderr.decode());
				postWorkerMessage({ type: 'exit', exitCode, generation: message.generation });
			}
		} catch (error) {
			if (!stopped) throw error;
		} finally {
			clearInterval(timer);
			URL.revokeObjectURL(url);
			close();
		}
	}
	return {
		run,
		close,
		interrupt: () => {
			requestedInterrupt = true;
			rsp.interrupt();
			stdin?.interrupt();
		}
	};
}
