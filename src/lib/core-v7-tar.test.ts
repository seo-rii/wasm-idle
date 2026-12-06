import { expect, it, vi } from 'vitest';
import untar from '../../packages/core/src/runtime-tar.js';

it('extracts nonempty V7 headers without a ustar signature', () => {
	const archive = new Uint8Array(1536);
	const text = new TextEncoder();
	archive.set(text.encode('hello.txt'));
	for (const offset of [100, 108, 116, 136]) archive.set(text.encode('0000000'), offset);
	archive.set(text.encode('00000000002'), 124);
	archive.fill(32, 148, 156);
	const sum = archive.slice(0, 512).reduce((a, b) => a + b, 0);
	archive.set(text.encode(sum.toString(8).padStart(6, '0') + '\0 '), 148);
	archive.set(text.encode('hi'), 512);
	const addFile = vi.fn();
	untar(archive, { addFile, addDirectory: vi.fn() });
	expect(addFile).toHaveBeenCalledOnce();
	const [name, bytes] = addFile.mock.calls[0];
	expect(name).toBe('hello.txt');
	expect(new TextDecoder().decode(bytes)).toBe('hi');
});
