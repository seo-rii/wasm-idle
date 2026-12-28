import type {
	Bytes,
	GuestEvent,
	GuestFiles,
	GuestRequest,
	GuestRequests,
	GuestResponse,
	GuestSource
} from './protocol.js';

/** The page's side of guest-worker.ts. */
export class GuestThread {
	#worker = new Worker(new URL('./guest-worker.js', import.meta.url), {
		type: 'module',
		name: 'unkernel-guest'
	});
	#pending?: {
		resolve(result: unknown): void;
		reject(reason: unknown): void;
		onEvent?(event: GuestEvent): void;
	};
	/** Takes back the snapshot that the guest is reading. */
	#returned?: (snapshot?: Bytes) => void;
	#end?: { reason: unknown };
	#markPrepared!: () => void;
	#reportEnd!: (reason: unknown) => void;
	/** Rejects when the thread ends, for whatever reason. */
	readonly ended = new Promise<never>((_, reject) => (this.#reportEnd = reject));
	/** Resolves when the thread can open a guest. */
	readonly prepared = Promise.race([
		new Promise<void>((resolve) => (this.#markPrepared = resolve)),
		this.ended
	]);

	constructor(files: GuestFiles) {
		// Whoever uses the thread hears of its end.
		this.prepared.catch(() => {});
		try {
			this.#worker.postMessage({ type: 'prepare', files } satisfies GuestRequest);
		} catch (error) {
			this.#worker.terminate();
			throw error;
		}
		this.#worker.onmessage = ({ data }: MessageEvent<GuestResponse>) => {
			const pending = this.#pending;
			if (data.type === 'prepared') return this.#markPrepared();
			// Without a request, the thread could not prepare itself.
			if (data.type === 'error' && !pending) return this.#fail(data.message);
			if (data.type === 'returned') return this.#return(data.snapshot);
			if (data.type !== 'done' && data.type !== 'error') return pending?.onEvent?.(data);
			this.#pending = undefined;
			this.#return();
			if (data.type === 'done') pending?.resolve(data.result);
			else pending?.reject(new Error(data.message));
		};
		this.#worker.onerror = (event) =>
			this.#fail(event.message || 'The unkernel Worker failed.');
		this.#worker.onmessageerror = () =>
			this.#fail('Could not read a message of the unkernel Worker.');
	}

	get alive() {
		return !this.#end;
	}

	/**
	 * Starts the guest. The thread must be prepared, so that it reads a snapshot at once. The
	 * snapshot moves to the thread and back without a copy. A lost snapshot is returned
	 * as undefined so the next guest can start from scratch.
	 */
	open(source: GuestSource) {
		const { snapshot } = source;
		const returned = new Promise<Bytes | undefined>((resolve) => {
			if (this.#end || !snapshot) resolve(snapshot);
			else this.#returned = resolve;
		});
		const opened = this.request('open', { source }, undefined, snapshot && [snapshot.buffer]);
		return { opened, returned };
	}

	request<T extends keyof GuestRequests>(
		type: T,
		request: GuestRequests[T]['request'],
		onEvent?: (event: GuestEvent) => void,
		transfer: ArrayBuffer[] = []
	): Promise<GuestRequests[T]['result']> {
		return new Promise((resolve, reject) => {
			if (this.#end) return reject(this.#end.reason);
			this.#pending = {
				resolve: resolve as (result: unknown) => void,
				reject,
				onEvent
			};
			const message = { type, ...request } as GuestRequest;
			try {
				this.#worker.postMessage(message, transfer);
			} catch (error) {
				// No reply will arrive. Keep a snapshot if the transfer never took it.
				if (message.type === 'open') {
					const { snapshot } = message.source;
					this.#return(snapshot?.byteLength ? snapshot : undefined);
				}
				this.terminate(error);
			}
		});
	}

	sendInput(bytes: Uint8Array | null) {
		// A read can finish after the run ended, even during a later blocks request.
		if (!this.#pending?.onEvent) return;
		this.#worker.postMessage(
			{ type: 'input', bytes } satisfies GuestRequest,
			bytes ? [bytes.buffer as ArrayBuffer] : []
		);
	}

	/** Stop waiting for a lost snapshot, even if the caller has already cancelled. */
	discardSnapshot() {
		if (this.#returned) this.#return();
	}

	/** End the guest, allowing a healthy reader to return its snapshot first. */
	terminate(reason: unknown = new Error('The guest was stopped.')) {
		if (this.#end) return;
		this.#end = { reason };
		if (!this.#returned) this.#worker.terminate();
		this.#pending?.reject(reason);
		this.#pending = undefined;
		this.#reportEnd(reason);
	}

	#fail(message: string) {
		this.discardSnapshot();
		this.terminate(new Error(message));
	}

	#return(snapshot?: Bytes) {
		this.#returned?.(snapshot);
		this.#returned = undefined;
		if (this.#end) this.#worker.terminate();
	}
}
