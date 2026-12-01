import { expect, it } from 'vitest';
import { readUint8 } from '../../packages/core/src/runtime-encode.js';

it('reads within the supplied view and preserves its backing store', () => {
	const view = Uint8Array.of(1, 2, 3, 4, 5).subarray(1, 4);
	const bytes = readUint8(view, 1, 2);
	expect([...bytes]).toEqual([3, 4]);
	bytes[0] = 7;
	expect(view[1]).toBe(7);
	expect(readUint8(view, 3, 0)).toHaveLength(0);
	expect(() => readUint8(view, 1, 3)).toThrow(RangeError);
});
