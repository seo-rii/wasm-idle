import { closeSyncChannel, writeSyncChannel } from './syncWorkerChannel';
import { StaticStdinRingOverflowError } from './staticStdinRing';

const encoder = new TextEncoder();

/** The worker pulls one UTF-8 chunk at a time, including when input preceded the run. */
export class StaticPullStdinHost {
	private queue: ({ text: string; bytes: number } | undefined)[] = [];
	private queuedBytes = 0;
	private head = 0;
	private preloaded = '';
	private cancelled = false;
	private waiting = false;
	private closed = false;

	constructor(
		readonly descriptor:
			| { protocol: 'wasm-idle-service-stdin'; url: string }
			| { protocol: 'wasm-idle-message-stdin' },
		private readonly limit: number,
		private readonly send: (chunk: string | null) => void
	) {}

	preload(text: string) {
		if (this.closed || this.queuedBytes || this.preloaded)
			throw new Error('Static stdin already initialized');
		this.preloaded = text;
		this.close();
	}

	enqueue(text: string) {
		if (this.closed) throw new Error('Static stdin is closed');
		if (!text) return;
		const bytes = encoder.encode(text).byteLength;
		const actual = this.queuedBytes + bytes;
		if (actual > this.limit) throw new StaticStdinRingOverflowError(actual, this.limit);
		this.queuedBytes = actual;
		this.queue.push({ text, bytes });
		this.flush();
	}

	consumerRequestedInput() {
		this.waiting = true;
		this.flush();
	}

	close() {
		this.closed = true;
		this.flush();
	}

	cancel() {
		this.closed = true;
		this.queue.length = this.head = 0;
		this.waiting = false;
		this.cancelled = true;
		this.preloaded = '';
		this.queuedBytes = 0;
		if (this.descriptor.protocol === 'wasm-idle-service-stdin')
			closeSyncChannel(this.descriptor.url);
	}

	private flush() {
		if (!this.waiting || this.cancelled) return;
		if (this.preloaded) {
			// Do not split a UTF-16 pair. encodeInto writes only complete UTF-8 characters.
			const buffer = new Uint8Array(Math.min(this.limit, 64 * 1024));
			const { read } = encoder.encodeInto(this.preloaded, buffer);
			if (!read)
				throw new StaticStdinRingOverflowError(
					encoder.encode(this.preloaded).length,
					this.limit
				);
			const chunk = this.preloaded.slice(0, read);
			this.preloaded = this.preloaded.slice(read);
			this.waiting = false;
			this.send(chunk);
			return;
		}
		const chunk = this.queue[this.head];
		if (chunk) this.queue[this.head++] = undefined;
		if (this.head >= 256 && this.head * 2 >= this.queue.length) {
			this.queue = this.queue.slice(this.head);
			this.head = 0;
		}
		if (!chunk && !this.closed) return;
		this.waiting = false;
		if (chunk) this.queuedBytes -= chunk.bytes;
		this.send(chunk?.text ?? null);
	}
}

export class StaticServiceStdinHost extends StaticPullStdinHost {
	constructor(url: string, limit: number) {
		super({ protocol: 'wasm-idle-service-stdin', url }, limit, (chunk) =>
			writeSyncChannel(url, chunk)
		);
	}
}
