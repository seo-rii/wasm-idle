import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { MemoryFileSystem } from '../../packages/container/src/fs/memory.js';

it('writes byte arrays from another realm and rejects other typed arrays', () => {
	const fs = new MemoryFileSystem();
	fs.writeFile('bytes', runInNewContext('Uint8Array.of(65, 66)'));
	expect([...fs.readFile('bytes')]).toEqual([65, 66]);
	expect(() => fs.writeFile('bytes', runInNewContext('Uint8ClampedArray.of(65)'))).toThrow();
});
