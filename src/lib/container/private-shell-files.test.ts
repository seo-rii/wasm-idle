import { describe, expect, it, vi } from 'vitest';
import { createMemfsSnapshotCache } from './private-shell-memfs';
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

describe('incremental shell snapshots', () => {
	it('does not copy unchanged contents even when another file advances the VFS generation', () => {
		const { disk, tree, fs } = fixture();
		const read = vi.spyOn(disk, 'readFile');
		const first = tree();
		expect(read).toHaveBeenCalledOnce();
		disk.writeFile('/workspace/sibling', bytes('same size'));
		read.mockClear();
		const second = readShellTree(containerFiles(disk), roots);
		expect(read).toHaveBeenCalledOnce();
		expect(second.get('/workspace/src/source')).toBe(first.get('/workspace/src/source'));
		const fd = disk.open('/workspace/src/source', { write: true });
		disk.pwrite(fd, bytes('new'), 0);
		disk.close(fd);
		const changed = shellChanges(second, tree());
		expect(changed).toHaveLength(1);
		expect(changed[0].path).toBe('/workspace/src/source');
		expect(new TextDecoder().decode(changed[0].before?.data)).toBe('old');
		expect(new TextDecoder().decode(changed[0].after?.data)).toBe('new');
		const third = tree();
		read.mockClear();
		applyShellChanges(
			fs,
			third,
			[
				{
					path: '/workspace/src/source',
					before: third.get('/workspace/src/source'),
					after: { type: 'file', path: '/workspace/src/source', data: bytes('put') }
				}
			],
			roots
		);
		expect(tree().get('/workspace/src/source')?.data).toEqual(bytes('put'));
		expect(read).not.toHaveBeenCalled();
	});

	it('invalidates the changed MEMFS inode on write, truncation and mapped writes', () => {
		const cache = createMemfsSnapshotCache();
		const node = {
			mode: 0o100644,
			stream_ops: { write: vi.fn(), msync: vi.fn(), mmap: vi.fn() },
			node_ops: { setattr: vi.fn() }
		};
		const other = { ...node };
		const read = vi.fn(() => bytes('abc'));
		const first = cache.read(node, '/a', read);
		const sibling = cache.read(other, '/b', read);
		expect(cache.read(node, '/a', read)).toBe(first);
		node.stream_ops.write({ node });
		const modified = cache.read(node, '/a', read);
		expect(modified).not.toBe(first);
		expect(cache.read(other, '/b', read)).toBe(sibling);
		node.node_ops.setattr(node, { size: 2 });
		const resized = cache.read(node, '/a', read);
		expect(resized).not.toBe(modified);
		node.stream_ops.msync({ node });
		expect(cache.read(node, '/a', read)).not.toBe(resized);
		node.stream_ops.mmap({ node });
		expect(cache.read(node, '/a', read)).not.toBe(cache.read(node, '/a', read));
		expect(cache.read(other, '/renamed', read).path).toBe('/renamed');
	});

	it('does not trust unrecognized MEMFS backends', () => {
		const cache = createMemfsSnapshotCache();
		const node = { mode: 0o100644 };
		const read = vi.fn(() => bytes('abc'));
		expect(cache.read(node, '/a', read)).not.toBe(cache.read(node, '/a', read));
	});
});
