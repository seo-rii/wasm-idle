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
