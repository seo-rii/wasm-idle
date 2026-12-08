import type { PrivateLldbWorkerInitializeMessage } from '../types.js';
import { PrivateDebugPipe, createCooperativeFutex } from './private-transport.js';
import {
	createByteOutput,
	loadEmscriptenModuleFactory,
	mountDebugFiles,
	postWorkerMessage,
	startLinearMemoryTelemetry
} from './module-loader.js';

export async function runPrivateLldb(
	message: PrivateLldbWorkerInitializeMessage,
	signal: AbortSignal
) {
	const { generation } = message;
	const dap = new PrivateDebugPipe(message.dapPort);
	const rsp = new PrivateDebugPipe(message.rspPort);
	const connections = [dap, rsp];
	// Match INITIAL_MEMORY and MAXIMUM_MEMORY of the pinned Emscripten build.
	const memory = new WebAssembly.Memory({ initial: 4096, maximum: 65536 });
	const futex = createCooperativeFutex(memory);
	const script = URL.createObjectURL(new Blob([message.assets.js], { type: 'text/javascript' }));
	let stopMemory = () => {};
	let fail!: (reason: unknown) => void;
	const failure = new Promise<never>((_, reject) => {
		fail = reject;
	});
	void failure.catch(() => {});
	const close = () => {
		dap.close();
		rsp.close();
		futex.close();
		fail(signal.reason ?? new Error('LLDB debug session closed'));
	};
	signal.addEventListener('abort', close, { once: true });
	try {
		signal.throwIfAborted();
		const [module, factory] = await Promise.all([
			message.compiledModule ?? WebAssembly.compile(message.assets.wasm),
			loadEmscriptenModuleFactory(script)
		]);
		signal.throwIfAborted();
		const cooperative = {
			module,
			memory,
			futex: futex.imports,
			mailboxes: new Map(),
			fail,
			// The original libc reports EAGAIN for its internal nonblocking pipes.
			// Polling them on another event-loop turn lets other native tasks run.
			waitForIO(deadline: number) {
				return new Promise<void>((resolve) =>
					setTimeout(resolve, Math.min(8, Math.max(0, deadline - performance.now())))
				);
			},
			open(session: string, channel: number) {
				return session === generation && connections[channel] ? channel + 1 : -1;
			},
			async read(id: number, ptr: number, length: number, timeoutMicros: bigint) {
				const pipe = connections[id - 1];
				if (!pipe) return -1;
				if (!length) return 0;
				const timeout = Number(timeoutMicros);
				const result = await pipe.readInto(
					memory,
					ptr,
					length,
					timeout < 0 ? -1 : timeout / 1000
				);
				// LLDB's transport distinguishes a poll timeout (-2) from EOF (-4).
				return result === 0 ? -2 : result === -2 ? -4 : result;
			},
			write(id: number, ptr: number, length: number) {
				const pipe = connections[id - 1];
				if (!pipe) return -1;
				const result = pipe.write(new Uint8Array(memory.buffer, ptr >>> 0, length >>> 0));
				// LLDB uses -4 for a closed stream, including writes settled by peer disposal.
				const written = (count: number) => (count === -2 ? -4 : count);
				return typeof result === 'number' ? written(result) : result.then(written);
			},
			interrupt(id: number) {
				const pipe = connections[id - 1];
				if (!pipe) return -1;
				pipe.interrupt();
				return 0;
			},
			close(id: number) {
				const pipe = connections[id - 1];
				if (!pipe) return -1;
				pipe.close();
				return 0;
			}
		};
		const output = (channel: 'stdout' | 'stderr') =>
			createByteOutput((data) =>
				postWorkerMessage({ type: 'output', channel, data, generation })
			);
		const runtime = await Promise.race([
			factory({
				noInitialRun: true,
				cooperative,
				stdout: output('stdout'),
				stderr: output('stderr'),
				onAbort: fail,
				onExit: (code: number) => fail(new Error(`LLDB exited with status ${code}`))
			}),
			failure
		]);
		signal.throwIfAborted();
		mountDebugFiles(runtime, message.module, message.sources);
		stopMemory = startLinearMemoryTelemetry(runtime, 'lldb', generation);
		postWorkerMessage({ type: 'ready', worker: 'lldb', generation });
		await Promise.race([runtime.callMain([generation]), failure]);
	} finally {
		signal.removeEventListener('abort', close);
		stopMemory();
		dap.close();
		rsp.close();
		futex.close();
		URL.revokeObjectURL(script);
	}
}
