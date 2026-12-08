import { closeSyncChannel, writeSyncChannel } from './syncWorkerChannel';
import { StaticStdinRingOverflowError } from './staticStdinRing';

const encoder = new TextEncoder();

/** The worker pulls one UTF-8 chunk at a time, including when input preceded the run. */
export class StaticServiceStdinHost {
	readonly descriptor;
	private queue: { text: string; bytes: number }[] = [];
	private queuedBytes = 0;
	private waiting = false;
	private closed = false;

	constructor(
		url: string,
		private readonly limit: number
	) {
		this.descriptor = { protocol: 'wasm-idle-service-stdin', url };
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
		this.queue.length = 0;
		this.queuedBytes = 0;
		closeSyncChannel(this.descriptor.url);
	}

	private flush() {
		if (!this.waiting) return;
		const chunk = this.queue.shift();
		if (!chunk && !this.closed) return;
		this.waiting = false;
		if (chunk) this.queuedBytes -= chunk.bytes;
		writeSyncChannel(this.descriptor.url, chunk?.text ?? null);
	}
}
