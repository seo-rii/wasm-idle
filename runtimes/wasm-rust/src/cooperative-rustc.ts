import { WASIProcExit, type Fd } from '@bjorn3/browser_wasi_shim';
import { instantiateRustcInstance } from './rustc-runtime.js';

type WaitImport = (
	base: number,
	expected: number | bigint,
	timeoutNs: bigint,
	offset: number
) => number | Promise<number>;

interface CompilerJSPI {
	Suspending: new (fn: WaitImport) => WebAssembly.ImportValue;
	promising: (fn: Function) => (...args: number[]) => Promise<unknown>;
}

// The lowered rustc helpers each retain their own Wasm globals, stack and TLS.
// All heaps refer to the same ordinary Memory inside this one compiler worker.
export async function runCooperativeRustc(
	rustcModule: WebAssembly.Module,
	memory: WebAssembly.Memory,
	args: string[],
	fds: Fd[],
	maxThreads: number
) {
	const jspi = WebAssembly as unknown as CompilerJSPI;
	if (typeof jspi.Suspending !== 'function' || typeof jspi.promising !== 'function') {
		throw new Error('the private rustc compiler requires WebAssembly JSPI in its worker');
	}
	type Wake = (result?: number) => void;
	const waiters = new Map<number, Set<Wake>>();
	let stopped = false;
	let nextThread = 0;
	let activeThreads = 0;
	let failHelper!: (error: unknown) => void;
	const helperFailure = new Promise<never>((_, reject) => {
		failHelper = reject;
	});

	function addressOf(base: number, offset: number, alignment: number) {
		const address = (base >>> 0) + (offset >>> 0);
		if (address % alignment || address + alignment > memory.buffer.byteLength) {
			throw new WebAssembly.RuntimeError('invalid rustc futex address');
		}
		return address;
	}
	const wait =
		(width: 4 | 8): WaitImport =>
		(base, expected, timeoutNs, offset) => {
			if (stopped) throw new Error('rustc has exited');
			const address = addressOf(base, offset, width);
			const view = new DataView(memory.buffer);
			const value =
				width === 4 ? view.getInt32(address, true) : view.getBigInt64(address, true);
			if (value !== expected) return 1;
			if (timeoutNs === 0n) return 2;
			const queue = waiters.get(address) ?? new Set<Wake>();
			waiters.set(address, queue);
			return new Promise<number>((resolve, reject) => {
				let timer: ReturnType<typeof setTimeout> | undefined;
				const wake: Wake = (result) => {
					clearTimeout(timer);
					queue.delete(wake);
					if (!queue.size) waiters.delete(address);
					if (result === undefined) reject(new Error('rustc has exited'));
					else resolve(result);
				};
				queue.add(wake);
				if (timeoutNs > 0n) {
					const deadline = performance.now() + Number(timeoutNs) / 1e6;
					const expire = () => {
						const remaining = Math.ceil(deadline - performance.now());
						if (remaining <= 0) wake(2);
						else timer = setTimeout(expire, Math.min(remaining, 0x7fffffff));
					};
					expire();
				}
			});
		};
	const cooperative = {
		wait32: new jspi.Suspending(wait(4)),
		wait64: new jspi.Suspending(wait(8)),
		notify(base: number, count: number, offset: number) {
			const queue = waiters.get(addressOf(base, offset, 4));
			let woken = 0;
			if (queue)
				for (const wake of queue) {
					if (woken >= count >>> 0) break;
					wake(0);
					woken++;
				}
			return woken;
		}
	};
	const instantiate = () =>
		instantiateRustcInstance({ rustcModule, memory, args, fds, threadSpawner, cooperative });
	function threadSpawner(startArg: number) {
		if (stopped || activeThreads >= maxThreads)
			throw new Error('rustc browser thread pool exhausted');
		const id = ++nextThread;
		activeThreads++;
		void instantiate()
			.then(({ instance }) => {
				if (stopped) return;
				return jspi.promising(instance.exports.wasi_thread_start as Function)(id, startArg);
			})
			.catch(failHelper)
			.finally(() => {
				activeThreads--;
			});
		return id;
	}
	try {
		const { instance } = await instantiate();
		await Promise.race([jspi.promising(instance.exports._start as Function)(), helperFailure]);
		return 0;
	} catch (error) {
		if (error instanceof WASIProcExit) return error.code;
		throw error;
	} finally {
		stopped = true;
		for (const queue of waiters.values()) for (const wake of queue) wake();
	}
}
