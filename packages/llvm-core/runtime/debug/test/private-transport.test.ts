import { expect, it } from 'vitest';
import { PrivateDebugPipe } from '../src/worker/private-transport.js';

it('receives separate private chunks, preserves partial reads, and drains them before EOF', async () => {
	const channel = new MessageChannel();
	const a = new PrivateDebugPipe(channel.port1),
		b = new PrivateDebugPipe(channel.port2);
	try {
		const data = Uint8Array.of(1, 2, 3);
		expect(a.write(data)).toBe(3);
		data.fill(99);
		expect(await b.read(2)).toEqual(Uint8Array.of(1, 2));
		a.write(Uint8Array.of(4));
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
