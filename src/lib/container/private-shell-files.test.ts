import { describe, expect, it } from 'vitest';
import { MemoryFileSystem } from '@wasm-idle/container';
import {
	applyShellChanges,
	containerFiles,
	readShellTree,
	shellChanges
} from './private-shell-files';

const roots = ['/workspace'];
const bytes = (text: string) => new TextEncoder().encode(text);
function fixture() {
	const disk = new MemoryFileSystem(),
		fs = containerFiles(disk);
	disk.mkdir('/workspace/src');
	disk.writeFile('/workspace/src/source', bytes('old'));
	return { disk, tree: () => readShellTree(fs, roots), fs };
}

describe('GNU Bash workspace exchange', () => {
	it('keeps an editor-created sibling when the shell removes its directory', () => {
		const { fs, tree, disk } = fixture(),
			previous = tree();
		const guest = new Map(previous);
		guest.delete('/workspace/src');
		guest.delete('/workspace/src/source');
		disk.writeFile('/workspace/src/new', bytes('editor'));
		const after = applyShellChanges(fs, tree(), shellChanges(previous, guest), roots);
		expect([...after.keys()]).toEqual(['/workspace', '/workspace/src', '/workspace/src/new']);
		expect(new TextDecoder().decode(disk.readFile('/workspace/src/new'))).toBe('editor');
	});
	it('keeps an editor symlink and never follows it when applying stale descendants', () => {
		const { fs, tree, disk } = fixture(),
			previous = tree();
		const guest = new Map(previous);
		const path = '/workspace/src/insert';
		guest.set(path, { path, type: 'file', data: bytes('shell') });
		disk.unlink('/workspace/src/source');
		disk.rmdir('/workspace/src');
		disk.symlink('/tmp', '/workspace/src');
		applyShellChanges(fs, tree(), shellChanges(previous, guest), roots);
		expect(disk.readdir('/tmp')).toEqual([]);
	});
	it('rolls back removed contents when a later replacement exceeds the quota', () => {
		const disk = new MemoryFileSystem({ maxBytes: 12 });
		const fs = containerFiles(disk);
		const a = '/workspace/a',
			b = '/workspace/b';
		disk.writeFile(a, bytes('backup'));
		const previous = readShellTree(fs, roots),
			guest = new Map(previous);
		guest.delete(a);
		guest.set(b, { path: b, type: 'file', data: new Uint8Array(20) });
		expect(() =>
			applyShellChanges(fs, previous, shellChanges(previous, guest), roots)
		).toThrow();
		expect(new TextDecoder().decode(disk.readFile(a))).toBe('backup');
		expect(disk.readdir('/workspace')).toEqual(['a']);
	});
});
