import {
	closeSyncChannel,
	readSyncChannel,
	resetSyncChannel,
	syncChannelUrl,
	writeSyncChannel
} from './syncWorkerChannel';
import { isSharedBufferBackedView } from './sharedBuffer';

const SEQUENCE_INDEX = 0;
const LENGTH_INDEX = 1;
const HEADER_BYTES = Int32Array.BYTES_PER_ELEMENT * 2;
const EOF_LENGTH = -1;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

type StdinBuffer = ArrayBufferLike | Int32Array;

const controlViewOf = (buffer: StdinBuffer) =>
	buffer instanceof Int32Array ? buffer : new Int32Array(buffer);

const payloadViewOf = (control: Int32Array) =>
	new Uint8Array(
		control.buffer,
		control.byteOffset + HEADER_BYTES,
		control.byteLength - HEADER_BYTES
	);

const splitChunk = (input: string, maxBytes: number) => {
	const bytes = new Uint8Array(maxBytes);
	const { read, written } = encoder.encodeInto(input, bytes);
	if (input.length > 0 && read === 0) {
		throw new RangeError('Stdin buffer payload cannot fit the next UTF-8 character');
	}
	return {
		bytes: bytes.subarray(0, written),
		rest: input.slice(read)
	};
};

export function prepareStdinBuffer<T extends ArrayBufferLike>(buffer: T): T {
	if (buffer instanceof ArrayBuffer) resetSyncChannel(buffer);
	return buffer;
}

export function flushPendingMessageStdin(
	state: { pendingInput: string[]; pendingEof: boolean; waitingForInput: boolean },
	worker: Pick<Worker, 'postMessage'> | undefined,
	runId: number
) {
	while (state.pendingInput[0] === '') state.pendingInput.shift();
	if (!worker || !state.waitingForInput || (!state.pendingInput.length && !state.pendingEof))
		return;
	const chunk = state.pendingInput.shift() ?? null;
	state.waitingForInput = false;
	if (chunk === null) state.pendingEof = false;
	worker.postMessage({ control: 'stdin', runId, chunk });
}

export const flushQueuedStdin = (queue: string[], buffer: StdinBuffer) => {
	if (!queue.length) return false;

	const control = controlViewOf(buffer);
	const channel = syncChannelUrl(control.buffer);
	if (channel) {
		writeSyncChannel(channel, queue.shift()!);
		return true;
	}
	const payload = payloadViewOf(control);
	const next = queue[0];
	const { bytes, rest } = splitChunk(next, payload.length);

	payload.fill(0);
	payload.set(bytes);
	Atomics.store(control, LENGTH_INDEX, bytes.length);
	Atomics.add(control, SEQUENCE_INDEX, 1);
	Atomics.notify(control, SEQUENCE_INDEX);

	if (rest) {
		queue[0] = rest;
	} else {
		queue.shift();
	}

	return true;
};

export const readBufferedStdin = (buffer: StdinBuffer) => {
	const control = controlViewOf(buffer);
	const length = Atomics.load(control, LENGTH_INDEX);
	if (length === EOF_LENGTH) return null;
	const payload = payloadViewOf(control);
	return decoder.decode(payload.slice(0, length));
};

export const bufferedSequence = (buffer: StdinBuffer) =>
	Atomics.load(controlViewOf(buffer), SEQUENCE_INDEX);

export const waitForBufferedSequenceChange = (
	buffer: StdinBuffer,
	sequence: number,
	timeoutMs = 5000,
	signal?: AbortSignal
) =>
	new Promise<string | null>((resolve, reject) => {
		const startedAt = Date.now();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const cleanup = () => {
			if (timer !== undefined) clearTimeout(timer);
			signal?.removeEventListener('abort', abort);
		};
		const abort = () => {
			cleanup();
			reject(signal?.reason ?? new Error('Buffered wait aborted'));
		};
		if (signal?.aborted) {
			abort();
			return;
		}
		signal?.addEventListener('abort', abort, { once: true });
		const poll = () => {
			if (bufferedSequence(buffer) !== sequence) {
				cleanup();
				resolve(readBufferedStdin(buffer));
				return;
			}
			if (Date.now() - startedAt >= timeoutMs) {
				cleanup();
				reject(new Error('Timed out waiting for buffered value'));
				return;
			}
			timer = setTimeout(poll, 10);
		};
		poll();
	});

export const flushBufferedEof = (buffer: StdinBuffer) => {
	const control = controlViewOf(buffer);
	const channel = syncChannelUrl(control.buffer);
	if (channel) {
		writeSyncChannel(channel, null);
		return;
	}
	const payload = payloadViewOf(control);
	payload.fill(0);
	Atomics.store(control, LENGTH_INDEX, EOF_LENGTH);
	Atomics.add(control, SEQUENCE_INDEX, 1);
	Atomics.notify(control, SEQUENCE_INDEX);
};

export const waitForBufferedStdin = (
	buffer: Int32Array | null | undefined,
	requestInput: () => void
) => {
	if (!buffer) return null;
	if (!isSharedBufferBackedView(buffer)) {
		const url = syncChannelUrl(buffer.buffer);
		if (!url) return null;
		requestInput();
		return readSyncChannel(url);
	}
	const sequence = Atomics.load(buffer, SEQUENCE_INDEX);
	requestInput();
	while (true) {
		const result = Atomics.wait(buffer, SEQUENCE_INDEX, sequence, 100);
		if (result === 'not-equal') {
			return readBufferedStdin(buffer);
		}
	}
};

export const resetBufferedStdin = (buffer: StdinBuffer) => {
	const control = controlViewOf(buffer);
	closeSyncChannel(control.buffer);
	const payload = payloadViewOf(control);
	payload.fill(0);
	Atomics.store(control, SEQUENCE_INDEX, 0);
	Atomics.store(control, LENGTH_INDEX, 0);
};
