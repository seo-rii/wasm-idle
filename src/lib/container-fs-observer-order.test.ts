import { expect, it } from 'vitest';
import { MemoryFileSystem } from '../../packages/container/src/fs/memory.js';

it('reports the current mutation source to synchronous generation listeners', () => {
	const fs = new MemoryFileSystem();
	const observer = fs.observeMutations();
	const own = new Set(['editor']);
	const outside: boolean[] = [];
	const stop = fs.onGenerationChange(() => outside.push(observer.hasChangesOutside(own)));
	fs.withMutationSource('editor', () => fs.writeFile('file', Uint8Array.of(1)));
	fs.writeFile('file', Uint8Array.of(2));
	expect(outside).toEqual([false, true]);
	stop();
	observer.dispose();
});
