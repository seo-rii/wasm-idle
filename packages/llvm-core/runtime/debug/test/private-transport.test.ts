import { expect, it } from 'vitest';
import { DebugPortStream } from '../src/dap-client.js';
import { PrivateDebugPipe } from '../src/worker/private-transport.js';

it('receives separate private chunks, preserves partial reads, and drains them before EOF', async () => {
	const channel = new MessageChannel();
	const a = new PrivateDebugPipe(channel.port1),
		b = new PrivateDebugPipe(channel.port2);
	try {
		const data = Uint8Array.of(1, 2, 3);
		expect(await a.write(data)).toBe(3);
		data.fill(99);
		expect(await b.read(2)).toEqual(Uint8Array.of(1, 2));
		await a.write(Uint8Array.of(4));
		a.close();
		expect(await b.read(1)).toEqual(Uint8Array.of(3));
		expect(await b.read(8)).toEqual(Uint8Array.of(4));
		expect(await b.read(8)).toBe(-2);
	} finally {
		a.close();
		b.close();
	}
});

it('resumes through memory growth, local interrupts, and timeouts', async () => {
	const channel = new MessageChannel(),
		b = new PrivateDebugPipe(channel.port1);
	try {
		const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 });
		const pending = b.readInto(memory, 12, 2);
		memory.grow(1);
		channel.port2.postMessage({ type: 'bytes', bytes: Uint8Array.of(42) });
		expect(await pending).toBe(1);
		expect(new Uint8Array(memory.buffer)[12]).toBe(42);
		const interrupted = b.read(2);
		b.interrupt();
		expect(await interrupted).toBe(-3);
		expect(await b.read(4, 1)).toBe(0);
	} finally {
		b.close();
		channel.port2.close();
	}
});

it('bounds unread messages and rejects malformed payloads', async () => {
	const channel = new MessageChannel(),
		b = new PrivateDebugPipe(channel.port1, 2);
	try {
		channel.port2.postMessage({ type: 'bytes', bytes: Uint8Array.of(1, 2, 3) });
		expect(await b.read(8)).toBe(-2);
	} finally {
		b.close();
		channel.port2.close();
	}
});

it('honors the peer window and preserves concurrent writes, byte ownership, and EOF', async () => {
	const { port1, port2 } = new MessageChannel();
	const sender = new PrivateDebugPipe(port1);
	const receiver = new PrivateDebugPipe(port2, 3);
	try {
		const source = Uint8Array.of(1, 2, 3, 4, 5, 6);
		let complete = false;
		const first = Promise.resolve(sender.write(source)).then((n) => {
			complete = true;
			return n;
		});
		const second = sender.write(Uint8Array.of(7, 8));
		source.fill(0);
		expect(await receiver.read(2)).toEqual(Uint8Array.of(1, 2));
		expect(complete).toBe(false);
		expect(await receiver.read(1)).toEqual(Uint8Array.of(3));
		expect(await first).toBe(6);
		for (const byte of [4, 5, 6]) expect(await receiver.read(1)).toEqual(Uint8Array.of(byte));
		expect(await second).toBe(2);
		sender.close();
		for (const byte of [7, 8]) expect(await receiver.read(1)).toEqual(Uint8Array.of(byte));
		expect(await receiver.read(10)).toBe(-2);
	} finally {
		sender.close();
		receiver.close();
	}
});

it('wakes writers on peer close and on abort while the native target is paused', async () => {
	for (const stop of ['close', 'abort']) {
		const { port1, port2 } = new MessageChannel();
		const sender = new DebugPortStream(port1);
		const receiver = new PrivateDebugPipe(port2, 2);
		const controller = new AbortController();
		try {
			await sender.write(Uint8Array.of(1, 2));
			const waiting = sender.write(Uint8Array.of(3), controller.signal);
			const rejected = expect(waiting).rejects.toThrow(
				stop === 'abort' ? 'input cancelled' : 'closed'
			);
			if (stop === 'abort') controller.abort(new Error('input cancelled'));
			else receiver.close();
			await rejected;
			if (stop === 'abort') {
				expect(await receiver.read(2)).toEqual(Uint8Array.of(1, 2));
				expect(await receiver.read(1)).toBe(-2);
			}
		} finally {
			sender.close();
			receiver.close();
		}
	}
});
