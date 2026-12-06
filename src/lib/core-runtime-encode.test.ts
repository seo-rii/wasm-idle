import { expect, it } from 'vitest';
import { readOct, readUint8 } from '../../packages/core/src/runtime-encode.js';

it('reads within the supplied view and preserves its backing store', () => {
	const view = Uint8Array.of(1, 2, 3, 4, 5).subarray(1, 4);
	const bytes = readUint8(view, 1, 2);
	expect([...bytes]).toEqual([3, 4]);
	bytes[0] = 7;
	expect(view[1]).toBe(7);
	expect(readUint8(view, 3, 0)).toHaveLength(0);
	expect(() => readUint8(view, 1, 3)).toThrow(RangeError);
});

it('requires integral byte offsets and lengths', () => {
	const view = Uint8Array.of(1, 2, 3).subarray(1);
	for (const invalid of [NaN, Infinity, 0.5]) {
		expect(() => readUint8(view, invalid, 1)).toThrow(RangeError);
		expect(() => readUint8(view, 0, invalid)).toThrow(RangeError);
	}
});

it('decodes the signed base-256 markers emitted by GNU tar', () => {
	expect(readOct(Uint8Array.of(0x80, 0, 0, 0, 0, 0x80, 0, 0), 0, 8)).toBe(8388608);
	expect(readOct(new Uint8Array(12).fill(0xff), 0, 12)).toBe(-1);
});
