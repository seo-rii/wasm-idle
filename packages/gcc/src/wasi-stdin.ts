import { Fd, type WASI, wasi } from '@bjorn3/browser_wasi_shim';

export const defaultStreamInputLimit = 4 * 1024 * 1024;

/** Own the stream lock until completion or cancellation and bound bytes before copying. */
export class GccStdinReader {
	private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
	private ended = false;
	private released = false;
	private total = 0;
	constructor(
		stream: ReadableStream<Uint8Array>,
		private readonly limit: number
	) {
		if (!Number.isSafeInteger(limit) || limit < 0)
			throw new RangeError('Invalid GCC WASI stdin limit');
		this.reader = stream.getReader();
	}
	async next(): Promise<Uint8Array | null> {
		while (!this.ended) {
			const { done, value } = await this.reader.read();
			if (done) {
				this.ended = true;
				return null;
			}
			if (!(value instanceof Uint8Array))
				throw new TypeError('GCC WASI stdin stream must provide Uint8Array chunks');
			if (value.byteLength > this.limit - this.total)
				throw new RangeError('GCC WASI program exceeded its stdin limit');
			if (value.byteLength) {
				this.total += value.byteLength;
				return Uint8Array.from(value);
			}
		}
		return null;
	}
	close() {
		if (this.released) return;
		this.released = true;
		if (!this.ended) void this.reader.cancel().catch(() => {});
		this.ended = true;
		this.reader.releaseLock();
	}
}

/** A non-seekable device. Each read returns the bytes currently available from one stream chunk. */
export class GccWasiStreamInput extends Fd {
	private pending: Uint8Array = new Uint8Array();
	private offset = 0;
	private eof = false;
	private reader?: GccStdinReader;

	constructor(
		private readonly stream: ReadableStream<Uint8Array>,
		private readonly limit: number
	) {
		super();
	}

	override fd_fdstat_get() {
		const fdstat = new wasi.Fdstat(wasi.FILETYPE_CHARACTER_DEVICE, 0);
		fdstat.fs_rights_base = BigInt(wasi.RIGHTS_FD_READ);
		return { ret: wasi.ERRNO_SUCCESS, fdstat };
	}

	override fd_filestat_get() {
		return {
			ret: wasi.ERRNO_SUCCESS,
			filestat: new wasi.Filestat(0n, wasi.FILETYPE_CHARACTER_DEVICE, 0n)
		};
	}

	override fd_read(size: number) {
		const data = this.pending.subarray(this.offset, this.offset + size);
		this.offset += data.byteLength;
		return { ret: wasi.ERRNO_SUCCESS, data };
	}

	read(
		host: WASI,
		fd: number,
		iovs: number,
		count: number,
		nread: number
	): number | Promise<number> {
		const read = () => host.wasiImport.fd_read(fd, iovs, count, nread) as number;
		if (host.fds[fd] !== this) return read();
		const view = new DataView(host.inst.exports.memory.buffer);
		const pointer = iovs >>> 0,
			length = count >>> 0;
		if (length > 1024) return wasi.ERRNO_INVAL;
		if (pointer + length * 8 > view.byteLength || (nread >>> 0) + 4 > view.byteLength)
			return wasi.ERRNO_FAULT;
		let requested = false;
		for (let index = 0; index < length; index++) {
			const entry = pointer + index * 8;
			const address = view.getUint32(entry, true),
				size = view.getUint32(entry + 4, true);
			if (address + size > view.byteLength) return wasi.ERRNO_FAULT;
			requested ||= size > 0;
		}
		if (!requested || this.offset < this.pending.length || this.eof) return read();
		this.reader ??= new GccStdinReader(this.stream, this.limit);
		return this.reader.next().then((chunk) => {
			if (chunk === null) this.eof = true;
			else {
				this.pending = chunk;
				this.offset = 0;
			}
			return read();
		});
	}

	close() {
		this.reader?.close();
	}
}
