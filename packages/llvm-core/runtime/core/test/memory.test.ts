import { describe, expect, it, vi } from 'vitest';

import Memory from '../src/memory.js';

describe('Memory', () => {
	it('reads and writes numeric, byte, and string values', () => {
		const memory = new Memory(new WebAssembly.Memory({ initial: 1 }));

		memory.write8(0, 0x7f);
		memory.write32(4, 0x89abcdef);
		memory.write64(8, 0x01234567, 0x76543210);
		expect(memory.writeStr(16, 'core')).toBe(5);

		expect(memory.read8(0)).toBe(0x7f);
		expect(memory.read32(4)).toBe(0x89abcdef);
		expect(memory.read32(8)).toBe(0x01234567);
		expect(memory.read32(12)).toBe(0x76543210);
		expect(memory.readStr(16, 4)).toBe('core');
		expect(memory.read8(20)).toBe(0);
	});

	it('writes compiler arguments and bytes in a non-isolated worker', () => {
		vi.stubGlobal('SharedArrayBuffer', undefined);
		try {
			const memory = new Memory(new WebAssembly.Memory({ initial: 1 }));
			memory.writeStr(0, 'clang');
			memory.write(6, Uint8Array.of(42));
			expect(memory.readStr(0, 5)).toBe('clang');
			expect(memory.read8(6)).toBe(42);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('refreshes its views after WebAssembly memory grows', () => {
		const wasmMemory = new WebAssembly.Memory({ initial: 1 });
		const memory = new Memory(wasmMemory);
		const originalBuffer = memory.buffer;

		wasmMemory.grow(1);
		expect(originalBuffer.byteLength).toBe(0);

		memory.check();
		memory.write8(65_536, 42);

		expect(memory.buffer).toBe(wasmMemory.buffer);
		expect(memory.read8(65_536)).toBe(42);
	});

	it('writes byte strings through the last available byte and rejects overflow before writing', () => {
		const memory = new Memory(new WebAssembly.Memory({ initial: 1 }));
		const end = memory.u8.length;
		const bytes = '\x00\xff\u0101\u{1f642}';
		expect(memory.write(end - 5, bytes)).toBe(5);
		expect([...memory.u8.subarray(end - 5)]).toEqual([0, 255, 1, 61, 66]);
		expect(() => memory.write(end - 1, 'ab')).toThrow(RangeError);
		expect(memory.read8(end - 1)).toBe(66);
		expect(memory.write(end, '')).toBe(0);
	});
});
