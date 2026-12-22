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

	constructor(files: GuestFiles) {
		this.#worker.postMessage({ type: 'prepare', files } satisfies GuestRequest);
		this.#worker.onmessage = ({ data }: MessageEvent<GuestResponse>) => {
			const pending = this.#pending;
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

	/**
	 * Starts the guest. A snapshot moves to the thread and back without a copy. `returned`
	 * gives it back even if the guest is terminated meanwhile. Only a failed thread loses it.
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
			this.#worker.postMessage({ type, ...request } as GuestRequest, transfer);
		});
	}

	sendInput(bytes: Uint8Array | null) {
		this.#worker.postMessage(
			{ type: 'input', bytes } satisfies GuestRequest,
			bytes ? [bytes.buffer as ArrayBuffer] : []
		);
	}

	/**
	 * Ends the guest at once, whatever it does, and frees its memory. Only a guest that is
	 * still reading a snapshot, and so runs nothing yet, ends right after that.
	 */
	terminate(reason: unknown = new Error('The guest was stopped.')) {
		if (this.#end) return;
		this.#end = { reason };
		if (!this.#returned) this.#worker.terminate();
		this.#pending?.reject(reason);
		this.#pending = undefined;
	}

	#fail(message: string) {
		this.#return();
		this.terminate(new Error(message));
	}

	#return(snapshot?: Bytes) {
		this.#returned?.(snapshot);
		this.#returned = undefined;
		if (this.#end) this.#worker.terminate();
	}
}
