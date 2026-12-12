import type { FileVersion, MemoryFileSystem } from '@wasm-idle/container';

export interface ShellEntry {
	path: string;
	type: 'file' | 'directory' | 'symlink';
	data?: Uint8Array;
	target?: string;
}
export interface ShellChange {
	path: string;
	before?: ShellEntry;
	after?: ShellEntry;
}
export interface ShellFilesystem {
	readdir(path: string): string[];
	entry(path: string): ShellEntry;
	put(entry: ShellEntry): void;
	remove(entry: ShellEntry): void;
}
/** A snapshot entry is immutable to both sides of the three-way merge. A VFS
 * token changes on every mutation, including writes through an open descriptor. */
const snapshots = new WeakMap<FileVersion, ShellEntry>();
export function containerFiles(fs: MemoryFileSystem): ShellFilesystem {
	return {
		readdir: (path) => fs.readdir(path),
		entry(path) {
			const { type } = fs.lstat(path);
			if (type === 'symlink') return { path, type, target: fs.readlink(path) };
			if (type === 'file') {
				const version = fs.captureFileVersion(path);
				const cached = snapshots.get(version);
				if (cached?.path === path) return cached;
				const entry = { path, type, data: fs.readFile(path) } as const;
				snapshots.set(version, entry);
				return entry;
			}
			if (type === 'directory') return { path, type };
			throw new Error('Unsupported shell workspace file type');
		},
		put(entry) {
			if (entry.type === 'directory') fs.mkdir(entry.path, { recursive: true });
			else if (entry.type === 'file') {
				fs.writeFile(entry.path, entry.data!);
				snapshots.set(fs.captureFileVersion(entry.path), entry);
			} else fs.symlink(entry.target!, entry.path);
		},
		remove(entry) {
			if (entry.type === 'directory') fs.rmdir(entry.path);
			else fs.unlink(entry.path);
		}
	};
}
export function readShellTree(fs: ShellFilesystem, roots: string[]) {
	const tree = new Map<string, ShellEntry>();
	let bytes = 0;
	const visit = (path: string, depth: number) => {
		if (depth > 128 || tree.size >= 16384)
			throw new Error('Shell filesystem entry limit exceeded');
		const entry = fs.entry(path);
		bytes += entry.data?.length ?? 0;
		if (bytes > 256 * 1024 * 1024) throw new Error('Shell workspace byte limit exceeded');
		tree.set(path, entry);
		if (entry.type === 'directory') {
			for (const child of fs.readdir(path)) {
				if (child !== '.' && child !== '..') visit(path + '/' + child, depth + 1);
			}
		}
	};
	for (const path of roots) visit(path, 0);
	return tree;
}
function equalEntry(a?: ShellEntry, b?: ShellEntry) {
	if (!a || !b) return a === b;
	if (a.type !== b.type || a.target !== b.target) return false;
	const x = a.data,
		y = b.data;
	if (x === y) return true;
	if (!x || !y || x.length !== y.length) return false;
	for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
	return true;
}
export function shellChanges(before: Map<string, ShellEntry>, after: Map<string, ShellEntry>) {
	const changes: ShellChange[] = [];
	for (const path of new Set([...before.keys(), ...after.keys()])) {
		const old = before.get(path),
			next = after.get(path);
		if (!equalEntry(old, next)) changes.push({ path, before: old, after: next });
	}
	return changes;
}
export function applyShellChanges(
	fs: ShellFilesystem,
	current: Map<string, ShellEntry>,
	changes: ShellChange[],
	roots: string[]
) {
	// Apply a three-way difference. Keep a concurrently edited file or nonempty
	// directory, and never traverse a symlink introduced by either participant.
	const proposed = new Map<string, ShellChange>();
	for (const change of changes) {
		const { path, before, after } = change;
		if (
			!roots.some((root) => path.startsWith(root + '/')) ||
			path
				.split('/')
				.slice(1)
				.some((part) => !part || part === '.' || part === '..' || part.includes('\0')) ||
			(before && before.path !== path) ||
			(after && after.path !== path) ||
			proposed.has(path)
		)
			throw new Error('Invalid shell workspace change');
		if (equalEntry(before, current.get(path))) proposed.set(path, change);
	}
	const next = new Map(current);
	const undo: (() => void)[] = [];
	try {
		const ordered = [...proposed.values()].sort((a, b) => a.path.length - b.path.length);
		for (const { path, before, after } of [...ordered].reverse()) {
			if (!before || (before.type === after?.type && before.type !== 'symlink')) continue;
			if (
				before.type === 'directory' &&
				fs.readdir(path).some((name) => name !== '.' && name !== '..')
			) {
				proposed.delete(path);
				continue;
			}
			fs.remove(before);
			next.delete(path);
			undo.push(() => fs.put(before));
		}
		for (const { path, after } of ordered) {
			if (!after || !proposed.has(path)) continue;
			const parent = next.get(path.slice(0, path.lastIndexOf('/')));
			if (parent?.type !== 'directory') continue;
			const before = next.get(path);
			fs.put(after);
			next.set(path, after);
			undo.push(() => {
				if (before) fs.put(before);
				else fs.remove(after);
			});
		}
	} catch (error) {
		for (const rollback of undo.reverse()) rollback();
		throw error;
	}
	return next;
}
