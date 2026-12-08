export type BrowserExecutionStdinChunk = string | Uint8Array | ArrayBuffer | null;
export type BrowserExecutionStdinReader =
	(() => BrowserExecutionStdinChunk | Promise<BrowserExecutionStdinChunk>) | undefined;

export function toStandaloneBytes(value: Uint8Array | ArrayBuffer) {
	const source = value instanceof Uint8Array ? value : new Uint8Array(value);
	return new Uint8Array(source);
}

export function toTextBytes(value: Exclude<BrowserExecutionStdinChunk, null>) {
	if (typeof value === 'string') {
		return new TextEncoder().encode(value);
	}
	return toStandaloneBytes(value);
}

export class BufferedExecutionInput {
	private currentChunk = new Uint8Array(0);
	private currentOffset = 0;
	private readonly readInput: BrowserExecutionStdinReader;

	constructor(readInput: BrowserExecutionStdinReader) {
		this.readInput = readInput;
	}

	private eof = false;

	private accept(chunk: BrowserExecutionStdinChunk) {
		if (chunk === null) {
			this.eof = true;
			return;
		}
		if (chunk === undefined) {
			throw new Error(
				'wasm-rust stdin() must return null to signal EOF; undefined is not a valid stdin chunk'
			);
		}
		this.currentChunk = toTextBytes(chunk);
		this.currentOffset = 0;
		if (this.currentChunk.byteLength === 0) {
			throw new Error(
				'wasm-rust stdin() must return a non-empty chunk or null to signal EOF; empty chunks are not allowed'
			);
		}
	}

	fill(asynchronous: boolean) {
		if (this.currentOffset < this.currentChunk.length || this.eof || !this.readInput) return;
		const chunk = this.readInput();
		if (chunk !== null && typeof chunk === 'object' && 'then' in chunk) {
			if (asynchronous) return Promise.resolve(chunk).then((value) => this.accept(value));
			void Promise.resolve(chunk).catch(() => {});
			throw new Error('Asynchronous Rust stdin requires WebAssembly JSPI.');
		}
		this.accept(chunk);
	}

	readBuffered(size: number) {
		const data = this.currentChunk.subarray(this.currentOffset, this.currentOffset + size);
		this.currentOffset += data.byteLength;
		return data;
	}

	read(size: number) {
		if (size > 0) this.fill(false);
		return this.readBuffered(size);
	}
}
