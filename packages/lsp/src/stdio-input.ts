import {
	closeSyncChannel,
	createSyncChannel,
	readSyncChannel,
	syncChannelAvailable,
	syncChannelStatus,
	writeSyncChannel
} from '@wasm-idle/core/sync-worker-channel';
import {
	createSharedByteQueue,
	SharedByteQueue,
	type SharedByteQueueDescriptor
} from '@wasm-idle/llvm-core/debug';
import { runWithSignalAndTimeout } from './lifecycle.js';

export type LspInputDescriptor = SharedByteQueueDescriptor | { channelUrl: string };

export function createLspInputStream() {
	let controller!: TransformStreamDefaultController<Uint8Array>;
	const pipe = new TransformStream<Uint8Array, Uint8Array>({
		start(current) {
			controller = current;
		}
	});
	const writer = pipe.writable.getWriter();
	return {
		descriptor: { stream: pipe.readable },
		write: (bytes: Uint8Array, signal?: AbortSignal) => {
			signal?.throwIfAborted();
			return writer.write(bytes);
		},
		end: () => {
			void writer.close().catch(() => {});
		},
		close: () => {
			// abort() alone can wait forever for a terminated worker to read again.
			controller.terminate();
		}
	};
}

/** js_of_ocaml servers yield between complete requests, without a Wasm stack. */
export async function createJsLspInput(options?: Parameters<typeof createLspInput>[0]) {
	options?.signal?.throwIfAborted();
	// Some browsers expose streams but cannot transfer their readable end to a worker.
	if (typeof TransformStream === 'function' && typeof structuredClone === 'function') {
		try {
			const probe = new ReadableStream({
				start(controller) {
					controller.close();
				}
			});
			structuredClone(probe, { transfer: [probe] });
			return createLspInputStream();
		} catch {
			/* Older hosts still support the shared or service worker channel. */
		}
	}
	return createLspInput(options);
}

export async function createLspInput(options?: {
	signal?: AbortSignal;
	startupTimeoutMs?: number;
}) {
	options?.signal?.throwIfAborted();
	if (typeof SharedArrayBuffer === 'function') {
		const descriptor = createSharedByteQueue(64 * 1024);
		const queue = new SharedByteQueue(descriptor);
		return {
			descriptor,
			write: queue.write.bind(queue),
			close: () => queue.close(),
			end: () => queue.close()
		};
	}
	const unavailable = () =>
		new Error(
			'This language server needs a controlling wasm-idle service worker or cross-origin isolation.'
		);
	let channelUrl = createSyncChannel();
	if (!channelUrl) {
		if (!globalThis.navigator?.serviceWorker) throw unavailable();
		await runWithSignalAndTimeout(
			(signal) =>
				new Promise<void>((resolve, reject) => {
					if (syncChannelAvailable()) return resolve();
					const stop = syncChannelStatus.subscribe((ready) => {
						if (ready) {
							stop();
							signal.removeEventListener('abort', cancel);
							resolve();
						}
					});
					const cancel = () => {
						stop();
						reject(signal.reason);
					};
					signal.addEventListener('abort', cancel, { once: true });
				}),
			{
				signal: options?.signal,
				timeoutMs: options?.startupTimeoutMs ?? 15_000,
				operationName: 'Language server input channel',
				timeoutError: unavailable
			}
		);
		channelUrl = createSyncChannel();
	}
	if (!channelUrl) throw unavailable();
	const url = channelUrl;
	return {
		descriptor: { channelUrl },
		async write(bytes: Uint8Array, signal?: AbortSignal) {
			signal?.throwIfAborted();
			// Each code unit is one byte. JSON-RPC writes header and body separately,
			// and an arbitrary transport write can split a UTF-8 code point.
			if (!bytes.length) return;
			const parts = [];
			for (let offset = 0; offset < bytes.length; offset += 8192) {
				parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
			}
			writeSyncChannel(url, parts.join(''));
		},
		end: () => writeSyncChannel(url, null),
		close: () => closeSyncChannel(url)
	};
}

export function openLspInput(descriptor: LspInputDescriptor) {
	if (!('channelUrl' in descriptor)) return new SharedByteQueue(descriptor);
	let chunk = '';
	let offset = 0;
	return {
		readBlocking(destination: Uint8Array) {
			if (!destination.length) return 0;
			if (chunk.length === offset) {
				const next = readSyncChannel(descriptor.channelUrl);
				if (next === null) return 0;
				chunk = next;
				offset = 0;
			}
			const length = Math.min(destination.length, chunk.length - offset);
			for (let i = 0; i < length; i++) destination[i] = chunk.charCodeAt(offset++);
			return length;
		}
	};
}
