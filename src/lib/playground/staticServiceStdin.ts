import { closeSyncChannel, writeSyncChannel } from './syncWorkerChannel';
import { StaticStdinRingOverflowError } from './staticStdinRing';

const encoder = new TextEncoder();

/** The worker pulls one UTF-8 chunk at a time, including when input preceded the run. */
export class StaticPullStdinHost {
	private queue: { text: string; bytes: number }[] = [];
	private queuedBytes = 0;
	private waiting = false;
	private closed = false;

	constructor(
		readonly descriptor:
			| { protocol: 'wasm-idle-service-stdin'; url: string }
			| { protocol: 'wasm-idle-message-stdin' },
		private readonly limit: number,
		private readonly send: (chunk: string | null) => void
	) {}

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
		if (this.descriptor.protocol === 'wasm-idle-service-stdin')
			closeSyncChannel(this.descriptor.url);
	}

	private flush() {
		if (!this.waiting) return;
		const chunk = this.queue.shift();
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
