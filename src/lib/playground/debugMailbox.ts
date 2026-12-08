import {
	createWasmIdleSharedBuffer,
	isSharedArrayBufferAvailable,
	isSharedBufferBackedView
} from './sharedBuffer';

import {
	closeSyncChannel,
	readSyncChannel,
	resetSyncChannel,
	syncChannelAvailable,
	syncChannelUrl,
	writeSyncChannel
} from './syncWorkerChannel';

export function requireDebugCommandTransport(label: string) {
	if (!isSharedArrayBufferAvailable() && !syncChannelAvailable()) {
		throw new Error(
			`${label} debugging requires a controlling terminal service worker or SharedArrayBuffer.`
		);
	}
}

const HEADER_BYTES = 16;
const COMMAND_BYTES = 65_536;
const MAX_QUEUED_COMMANDS = 64;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/** One published command plus a bounded UI queue; consumption wakes the next producer write. */
export class DebugCommandMailbox {
	readonly buffer = createWasmIdleSharedBuffer(HEADER_BYTES + COMMAND_BYTES);
	private queued: Uint8Array[] = [];
	private published = false;
	private closed = false;
	constructor(private readonly label = 'Lua') {
		this.reset();
	}

	reset() {
		this.queued = [];
		this.published = false;
		this.closed = false;
		const header = new Int32Array(this.buffer, 0, 4);
		if (isSharedBufferBackedView(header)) header.fill(0);
		else resetSyncChannel(this.buffer);
	}

	send(command: string) {
		if (this.closed) throw new Error(`${this.label} debugger is closed.`);
		const bytes = encoder.encode(command);
		if (!bytes.length || bytes.length > COMMAND_BYTES) {
			throw new RangeError(
				`${this.label} debugger commands must contain 1–${COMMAND_BYTES} UTF-8 bytes.`
			);
		}
		if (this.queued.length >= MAX_QUEUED_COMMANDS)
			throw new Error(`${this.label} debugger command queue is full.`);
		this.queued.push(bytes);
		this.publish();
	}

	flush() {
		this.published = false;
		this.publish();
	}

	private publish() {
		if (this.closed || !this.queued.length) return;
		const header = new Int32Array(this.buffer, 0, 4);
		if (!isSharedBufferBackedView(header)) {
			if (this.published) return;
			writeSyncChannel(this.buffer, decoder.decode(this.queued[0]));
			this.queued.shift();
			this.published = true;
			return;
		}
		if (Atomics.load(header, 1) !== 0) return;
		const bytes = this.queued.shift()!;
		new Uint8Array(this.buffer, HEADER_BYTES, bytes.length).set(bytes);
		Atomics.store(header, 1, bytes.length);
		Atomics.add(header, 0, 1);
		Atomics.notify(header, 0);
	}

	close() {
		if (this.closed) return;
		this.closed = true;
		this.queued = [];
		const header = new Int32Array(this.buffer, 0, 4);
		if (!isSharedBufferBackedView(header)) {
			closeSyncChannel(this.buffer);
			return;
		}
		Atomics.store(header, 2, 1);
		Atomics.add(header, 0, 1);
		Atomics.notify(header, 0);
	}
}

// A trace hook can run at every source line. Bound idle HTTP polling while the program runs.
const nextNonblockingPoll = new WeakMap<ArrayBufferLike, number>();

export function readDebugCommand(
	buffer: ArrayBufferLike,
	blocking: boolean,
	onConsumed: () => void,
	label = 'Lua'
): string | null {
	const header = new Int32Array(buffer, 0, 4);
	if (buffer.byteLength !== HEADER_BYTES + COMMAND_BYTES) {
		throw new Error(`Invalid ${label} debugger command buffer.`);
	}
	if (!isSharedBufferBackedView(header)) {
		if (!blocking && performance.now() < (nextNonblockingPoll.get(buffer) ?? 0)) return '';
		const url = syncChannelUrl(buffer);
		if (!url) throw new Error(`Invalid ${label} debugger command channel.`);
		const command = readSyncChannel(url, blocking);
		if (command) onConsumed();
		if (command === '') nextNonblockingPoll.set(buffer, performance.now() + 40);
		else nextNonblockingPoll.delete(buffer);
		return command;
	}
	for (;;) {
		const sequence = Atomics.load(header, 0);
		if (Atomics.load(header, 2)) return null;
		const size = Atomics.load(header, 1);
		if (size < 0 || size > COMMAND_BYTES)
			throw new Error(`Invalid ${label} debugger command length.`);
		if (size) {
			// Browser TextDecoder rejects shared views; copy while this slot is owned by the reader.
			const command = decoder.decode(new Uint8Array(buffer, HEADER_BYTES, size).slice());
			Atomics.store(header, 1, 0);
			onConsumed();
			return command;
		}
		if (!blocking) return '';
		Atomics.wait(header, 0, sequence);
	}
}
