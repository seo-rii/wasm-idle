/** A single-reader byte stream for a debug session's dedicated MessagePort. */
export class PrivateDebugPipe {
	private readonly chunks: Uint8Array[] = [];
	private head = 0;
	private offset = 0;
	private buffered = 0;
	private writable = 0;
	private writeTail?: Promise<number>;
	private wakeWriter?: () => void;
	private interrupted = false;
	private ended = false;
	private disposed = false;
	private readonly waiters = new Set<() => void>();

	constructor(
		private readonly port: MessagePort,
		private readonly capacity = 16 * 1024 * 1024
	) {
		port.onmessage = ({ data }) => {
			if (this.ended) return;
			if (data?.type === 'credit') {
				if (
					!Number.isSafeInteger(data.count) ||
					data.count <= 0 ||
					!Number.isSafeInteger(this.writable + data.count)
				) {
					this.close();
					return;
				}
				this.writable += data.count;
				this.wakeWriter?.();
				return;
			}
			if (data?.type === 'bytes') {
				if (
					!(data.bytes instanceof Uint8Array) ||
					data.bytes.byteLength > this.capacity - this.buffered
				) {
					this.close();
					return;
				}
				if (!data.bytes.length) return;
				this.chunks.push(data.bytes);
				this.buffered += data.bytes.length;
			} else if (data?.type === 'interrupt') this.interrupted = true;
			else if (data?.type === 'close') {
				this.ended = true;
				this.wakeWriter?.();
			} else return;
			this.wake();
		};
		port.onmessageerror = () => this.close();
		port.start();
		// Each receiver advertises its own window. Only consumed bytes reopen it.
		port.postMessage({ type: 'credit', count: capacity });
	}

	private wake() {
		for (const wake of [...this.waiters]) wake();
	}

	/** Returns bytes, zero on a poll timeout, -2 at EOF, or -3 on interrupt. */
	async read(length: number, timeoutMs = -1): Promise<Uint8Array | number> {
		if (!length) return new Uint8Array();
		const deadline = timeoutMs < 0 ? Infinity : performance.now() + timeoutMs;
		while (!this.buffered && !this.ended && !this.interrupted) {
			const remaining = deadline - performance.now();
			if (remaining <= 0) return 0;
			await new Promise<void>((resolve) => {
				let timer: ReturnType<typeof setTimeout> | undefined;
				const wake = () => {
					clearTimeout(timer);
					this.waiters.delete(wake);
					resolve();
				};
				this.waiters.add(wake);
				if (Number.isFinite(remaining))
					timer = setTimeout(wake, Math.min(remaining, 0x7fffffff));
			});
		}
		if (this.buffered) {
			const count = Math.min(length, this.buffered);
			const result = new Uint8Array(count);
			for (let copied = 0; copied < count;) {
				const chunk = this.chunks[this.head]!;
				const n = Math.min(count - copied, chunk.length - this.offset);
				result.set(chunk.subarray(this.offset, this.offset + n), copied);
				copied += n;
				this.offset += n;
				if (this.offset === chunk.length) {
					this.head++;
					this.offset = 0;
				}
			}
			this.buffered -= count;
			if (!this.ended) this.port.postMessage({ type: 'credit', count });
			if (this.head && (this.head === this.chunks.length || this.head >= 128)) {
				this.chunks.splice(0, this.head);
				this.head = 0;
			}
			return result;
		}
		if (this.ended) return -2;
		this.interrupted = false;
		return -3;
	}

	async readInto(
		memory: WebAssembly.Memory,
		destination: number,
		length: number,
		timeoutMs = -1
	) {
		const result = await this.read(length >>> 0, timeoutMs);
		if (typeof result === 'number') return result;
		new Uint8Array(memory.buffer, destination >>> 0, result.length).set(result);
		return result.length;
	}

	private send(bytes: Uint8Array<ArrayBuffer>) {
		this.writable -= bytes.length;
		this.port.postMessage({ type: 'bytes', bytes }, [bytes.buffer]);
	}

	write(bytes: Uint8Array): number | Promise<number> {
		if (this.ended) return -2;
		const size = bytes.length;
		if (!size) return 0;
		// Wasm memory can grow while waiting. Own the input for the full write.
		const owned = Uint8Array.from(bytes);
		if (!this.writeTail && this.writable >= size) {
			this.send(owned);
			return size;
		}
		const drain = async () => {
			let offset = 0;
			while (offset < size) {
				if (this.ended) return -2;
				if (!this.writable) {
					await new Promise<void>((resolve) => {
						this.wakeWriter = resolve;
					});
					this.wakeWriter = undefined;
					continue;
				}
				const end = Math.min(size, offset + this.writable);
				this.send(offset === 0 && end === size ? owned : owned.slice(offset, end));
				offset = end;
			}
			return size;
		};
		// Several cooperative native tasks can write while an earlier one is suspended.
		const write = this.writeTail ? this.writeTail.then(drain) : drain();
		this.writeTail = write;
		const clear = () => {
			if (this.writeTail === write) this.writeTail = undefined;
		};
		void write.then(clear, clear);
		return write;
	}

	/** Wakes a read in this realm; the producer uses it when a guest stops. */
	interrupt() {
		this.interrupted = true;
		this.wake();
	}

	close() {
		if (this.disposed) return;
		this.disposed = this.ended = true;
		this.port.postMessage({ type: 'close' });
		this.port.close();
		this.wakeWriter?.();
		this.wake();
	}
}

type WaitValue = (
	base: number,
	expected: number | bigint,
	timeoutNs: bigint,
	offset: number
) => number | Promise<number>;

export function createCooperativeFutex(memory: WebAssembly.Memory) {
	const { Suspending } = WebAssembly as unknown as {
		Suspending: new (fn: WaitValue) => WebAssembly.ImportValue;
	};
	const waiting = new Map<number, Set<(code?: number) => void>>();
	let closed = false;
	function address(base: number, offset: number, alignment: number) {
		const addr = (base >>> 0) + (offset >>> 0);
		if (addr % alignment || addr + alignment > memory.buffer.byteLength) {
			throw new WebAssembly.RuntimeError('invalid debugger futex address');
		}
		return addr;
	}
	const wait =
		(width: 4 | 8): WaitValue =>
		(base, expected, timeout, offset) => {
			if (closed) throw new Error('debug runtime was disposed');
			const addr = address(base, offset, width);
			const memoryView = new DataView(memory.buffer);
			const current =
				width === 4 ? memoryView.getInt32(addr, true) : memoryView.getBigInt64(addr, true);
			if (current !== expected) return 1;
			if (timeout === 0n) return 2;
			const queue = waiting.get(addr) ?? new Set();
			waiting.set(addr, queue);
			return new Promise<number>((resolve, reject) => {
				let timer: ReturnType<typeof setTimeout> | undefined;
				const wake = (code?: number) => {
					clearTimeout(timer);
					queue.delete(wake);
					if (!queue.size) waiting.delete(addr);
					if (code === undefined) reject(new Error('debug runtime was disposed'));
					else resolve(code);
				};
				queue.add(wake);
				if (timeout > 0n) {
					const deadline = performance.now() + Number(timeout) / 1e6;
					const expire = () => {
						const remaining = Math.ceil(deadline - performance.now());
						if (remaining <= 0) wake(2);
						else timer = setTimeout(expire, Math.min(remaining, 0x7fffffff));
					};
					expire();
				}
			});
		};
	return {
		imports: {
			wait32: new Suspending(wait(4)),
			wait64: new Suspending(wait(8)),
			notify(base: number, count: number, offset: number) {
				const queue = waiting.get(address(base, offset, 4));
				let n = 0;
				if (queue)
					for (const wake of queue) {
						if (n >= count >>> 0) break;
						wake(0);
						n++;
					}
				return n;
			}
		},
		close() {
			closed = true;
			for (const queue of waiting.values()) for (const wake of queue) wake();
		}
	};
}
