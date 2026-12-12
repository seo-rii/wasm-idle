// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { createWasiClockPoll, wasiStringImports } from '../../packages/core/src/wasi-host.js';

it('uses the same UTF-8 snapshot for argv/env lengths, pointers and data after memory growth', () => {
	const memory = new WebAssembly.Memory({ initial: 1 });
	const args = ['한💻', ''];
	const imports = wasiStringImports(() => memory.buffer, args, ['K=한']);
	args[0] = 'changed';
	expect(imports.args_sizes_get(0, 4)).toBe(0);
	expect(imports.environ_sizes_get(8, 12)).toBe(0);
	memory.grow(1);
	expect(imports.args_get(16, 64)).toBe(0);
	expect(imports.environ_get(24, 73)).toBe(0);
	expect([...new Uint32Array(memory.buffer, 0, 7)]).toEqual([2, 9, 1, 6, 64, 72, 73]);
	expect(new TextDecoder().decode(new Uint8Array(memory.buffer, 64, 15))).toBe('한💻\0\0K=한\0');
});

it('suspends a WASI clock, retaining userdata but reacquiring the memory view', async () => {
	const memory = new WebAssembly.Memory({ initial: 1 });
	const view = new DataView(memory.buffer);
	view.setBigUint64(0, 0xfedcba9876543210n, true);
	view.setUint32(16, 1, true);
	view.setBigUint64(24, 10000000n, true);
	const fallback = vi.fn(() => 44);
	const poll = createWasiClockPoll(() => memory.buffer, fallback);
	expect(poll(0, 64, 2, 96)).toBe(44);
	view.setUint8(8, 1);
	expect(poll(0, 64, 1, 96)).toBe(44);
	view.setUint8(8, 0);
	const done = poll(0, 64, 1, 96);
	expect(done).toBeInstanceOf(Promise);
	memory.grow(1);
	expect(await done).toBe(0);
	const result = new DataView(memory.buffer);
	expect(result.getBigUint64(64, true)).toBe(0xfedcba9876543210n);
	expect(result.getUint32(96, true)).toBe(1);
	result.setUint16(40, 1, true);
	result.setBigUint64(24, 0n, true);
	expect(poll(0, 64, 1, 96)).toBe(0);
});
it('cancels long timer waits without publishing an event', async () => {
	const memory = new ArrayBuffer(128);
	new DataView(memory).setBigUint64(24, 0xffffffffffffffffn, true);
	const controller = new AbortController();
	const done = createWasiClockPoll(() => memory, undefined, controller.signal)(0, 64, 1, 96);
	controller.abort(new Error('cancel timer'));
	await expect(done).rejects.toThrow('cancel timer');
	expect(new DataView(memory).getUint32(96, true)).toBe(0);
});
