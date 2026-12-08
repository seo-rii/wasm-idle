export type InputChunk = string | Uint8Array | ArrayBuffer | null;
export type ReadExecutionInput = () => InputChunk | Promise<InputChunk>;

/** A device read returns the available chunk, even when the guest provided a larger buffer. */
export class BufferedExecutionInput {
	private bytes = new Uint8Array(0);
	private offset = 0;
	private eof = false;

	constructor(private readonly readInput?: ReadExecutionInput) {}

	private accept(chunk: InputChunk) {
		if (chunk === null) {
			this.eof = true;
			return;
		}
		this.bytes =
			typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk);
		this.offset = 0;
	}

	read(size: number, asynchronous: false): Uint8Array;
	read(size: number): Uint8Array | Promise<Uint8Array>;
	read(size: number, asynchronous = true): Uint8Array | Promise<Uint8Array> {
		if (size === 0) return new Uint8Array(0);
		while (!this.eof && this.offset >= this.bytes.length) {
			const chunk = this.readInput?.() ?? null;
			if (chunk !== null && typeof chunk === 'object' && 'then' in chunk) {
				if (!asynchronous) {
					// Observe any rejection before reporting the unsupported callback contract.
					void Promise.resolve(chunk).catch(() => {});
					throw new Error('Asynchronous stdin requires WebAssembly JSPI.');
				}
				return Promise.resolve(chunk).then((value) => {
					this.accept(value);
					return this.read(size);
				});
			}
			this.accept(chunk);
		}
		const data = this.bytes.subarray(this.offset, this.offset + size);
		this.offset += data.byteLength;
		return data;
	}

	/** WASI Preview 1 fd_read, called directly at the Wasm boundary. */
	readIovecs(memory: WebAssembly.Memory, iovs: number, count: number, nread: number) {
		const view = new DataView(memory.buffer);
		const vectors: { address: number; length: number }[] = [];
		let capacity = 0;
		for (let i = 0; i < count >>> 0; ++i) {
			const pointer = (iovs >>> 0) + 8 * i;
			const address = view.getUint32(pointer, true);
			const length = view.getUint32(pointer + 4, true);
			if (length > 0) {
				vectors.push({ address, length });
				capacity += length;
			}
		}
		const copy = (bytes: Uint8Array) => {
			// Another host callback may grow memory while the guest is suspended.
			const destination = new Uint8Array(memory.buffer);
			let offset = 0;
			for (const { address, length } of vectors) {
				if (offset === bytes.length) break;
				const part = bytes.subarray(offset, offset + length);
				destination.set(part, address);
				offset += part.byteLength;
			}
			new DataView(destination.buffer).setUint32(nread >>> 0, offset, true);
			return 0;
		};
		const bytes = this.read(capacity);
		return bytes instanceof Promise ? bytes.then(copy) : copy(bytes);
	}
}
