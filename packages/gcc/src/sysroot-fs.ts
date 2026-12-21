import type { GccFileSystem, GccFileSystemNode } from './module-loader.js';
import { gccLinuxPathTooLong } from './plan.js';

/** Stat and seek need only the pinned size. Only a nonempty read needs the bytes. */
export type GccSysrootFile = Uint8Array | { readonly byteLength: number; read(): Uint8Array };
export type GccSysrootDirectory = Map<string, GccSysrootDirectory | GccSysrootFile>;

interface SysrootNode extends GccFileSystemNode {
	contents: GccSysrootDirectory | GccSysrootFile;
}

interface SysrootStream {
	node: SysrootNode;
	position: number;
}

// Emscripten errno values (wasi-libc numbering), as used by its own MEMFS and WORKERFS.
const EEXIST = 20,
	EINVAL = 28,
	ENOENT = 44,
	EROFS = 69;
const directoryMode = 0o40555,
	fileMode = 0o100444;

// Each stage starts with a fresh MEMFS. Open the newly created node directly to avoid
// looking up the full path again for the write and the workspace's stable timestamps.
export function writeGccWorkspaceFile(
	fs: GccFileSystem,
	path: string,
	bytes: Uint8Array,
	timestamp?: number
) {
	if (fs.create && fs.open && fs.write && fs.close) {
		let node: GccFileSystemNode | undefined;
		try {
			node = fs.create(path);
		} catch (error) {
			if (!(error instanceof fs.ErrnoError) || (error as { errno?: number }).errno !== EEXIST)
				throw error;
		}
		if (node) {
			const stream = fs.open(node, 'r+');
			try {
				fs.write(stream, bytes, 0, bytes.byteLength, 0, true);
			} finally {
				fs.close(stream);
			}
			if (timestamp === undefined) return;
			if (typeof node.atime === 'number' && typeof node.mtime === 'number')
				node.atime = node.mtime = timestamp;
			else fs.utime(path, timestamp, timestamp);
			return;
		}
	}
	// Reduced FS interfaces and existing paths retain writeFile's overwrite semantics.
	fs.writeFile(path, bytes, { canOwn: true });
	if (timestamp !== undefined) fs.utime(path, timestamp, timestamp);
}

// Emscripten 4 skips directory checks for dot components and trailing slashes.
export function requireGccDirectoryTraversal(fs: GccFileSystem) {
	const lookup = fs.lookupPath?.bind(fs);
	if (!lookup) return;
	fs.lookupPath = (path, options) => {
		if (path && gccLinuxPathTooLong(path)) throw new fs.ErrnoError(37); // ENAMETOOLONG
		if (path?.includes('/.')) {
			for (const dot of path.matchAll(/\/\.{1,2}(?=\/|$)/g)) {
				if (!dot.index) continue;
				// Follow intermediate mount points and links using this stage's own FS.
				const { node } = lookup(path.slice(0, dot.index), { follow: true });
				if (!node || (node.mode & 0o170000) !== 0o040000) throw new fs.ErrnoError(54); // ENOTDIR
			}
		}
		if (path?.endsWith('/') && !options?.parent) {
			// A trailing slash follows a final symlink and requires its target to exist.
			const result = lookup(path, { ...options, follow: true, noent_okay: false });
			if (!result.node || (result.node.mode & 0o170000) !== 0o040000)
				throw new fs.ErrnoError(54); // ENOTDIR
			return result;
		}
		return lookup(path, options);
	};
}

// The warm-up workspace contains only empty project include directories. Record the actual
// header and directory probes, including failed __has_include queries, so a later project
// can use the PCH only if those names still resolve the same way.
export function watchGccPchWorkspace(fs: GccFileSystem, paths: Map<string, number>) {
	const lookup = fs.lookupPath!.bind(fs);
	fs.lookupPath = (path, options) => {
		if (options?.parent || !path || (path.startsWith('/') && !path.startsWith('/workspace/')))
			return lookup(path, options);
		try {
			const result = lookup(path, options);
			paths.set(path, result.node?.mode ?? 0);
			return result;
		} catch (error) {
			paths.set(path, 0);
			throw error;
		}
	};
}

export function matchesGccPchWorkspace(fs: GccFileSystem, paths: ReadonlyMap<string, number>) {
	for (const [path, expected] of paths) {
		let mode = 0;
		try {
			mode = fs.lookupPath!(path, { follow: true }).node?.mode ?? 0;
		} catch (error) {
			if (!(error instanceof fs.ErrnoError)) throw error;
		}
		if (mode !== expected) return false;
	}
	return true;
}

/**
 * GCC accepts a .gch directory of variants. libcpp opens it, enumerates the variants,
 * opens the selected candidate and closes the directory before parsing more source.
 * Publish the candidate only during that scan. Opening a directory as an ordinary
 * header fails in GCC, and a direct request for its child never sees the cache bytes.
 */
export function mountGccPch(fs: GccFileSystem, directory: string, bytes: Uint8Array) {
	fs.mkdirTree(directory);
	const node = fs.lookupPath?.(directory).node;
	if (!node?.node_ops || !node.stream_ops)
		throw new Error('GCC PCH requires a compiler directory');
	const ops = node.node_ops as { readdir(node: GccFileSystemNode): string[] };
	const streams = node.stream_ops as { close?(stream: unknown): void };
	const path = directory + '/cached';
	let visible = false;
	node.node_ops = {
		...ops,
		readdir(dir: GccFileSystemNode) {
			if (!visible) {
				fs.writeFile(path, bytes, { canOwn: true });
				visible = true;
			}
			return ops.readdir(dir);
		}
	};
	node.stream_ops = {
		...streams,
		close(stream: unknown) {
			if (visible) {
				fs.unlink(path);
				visible = false;
			}
			streams.close?.(stream);
		}
	};
}

/** Build once per compiler; `files` and `directories` are already validated absolute paths. */
export function gccSysrootTree(
	files: ReadonlyMap<string, GccSysrootFile>,
	directories: Iterable<string>,
	root: string
): GccSysrootDirectory {
	const tree: GccSysrootDirectory = new Map();
	const byPath = new Map([[root, tree]]);
	function directory(path: string) {
		const cached = byPath.get(path);
		if (cached) return cached;
		let current = tree;
		for (const name of path.slice(root.length).split('/').filter(Boolean)) {
			let next = current.get(name);
			if (!next) current.set(name, (next = new Map()));
			current = next as GccSysrootDirectory;
		}
		byPath.set(path, current);
		return current;
	}
	for (const path of directories) directory(path);
	for (const [path, bytes] of files) {
		const slash = path.lastIndexOf('/');
		directory(path.slice(0, slash)).set(path.slice(slash + 1), bytes);
	}
	return tree;
}

/**
 * Expose the shared sysroot read-only in one tool's Emscripten FS. Copying every file into
 * MEMFS dominated the assembler/linker stages; nodes are now created only for paths the tool
 * looks up, and the read-only modes keep one tool from changing bytes seen by the next.
 * No `mmap` operation is provided: GCC maps files only to restore PCH, which the sysroot lacks.
 */
export function mountGccSysroot(
	FS: GccFileSystem,
	tree: GccSysrootDirectory,
	mountpoint: string,
	timestamp: number
) {
	// Include-path probing makes most lookups miss; reuse one error like MEMFS does.
	const missing = new FS.ErrnoError(ENOENT);
	const readOnly = () => {
		throw new FS.ErrnoError(EROFS);
	};
	const size = (node: SysrootNode) =>
		node.contents instanceof Map ? 4096 : node.contents.byteLength;
	const nodeOps = {
		getattr(node: SysrootNode) {
			const bytes = size(node);
			return {
				dev: 1,
				ino: node.id,
				mode: node.mode,
				nlink: 1,
				uid: 0,
				gid: 0,
				rdev: 0,
				size: bytes,
				atime: new Date(node.atime),
				mtime: new Date(node.mtime),
				ctime: new Date(node.ctime),
				blksize: 4096,
				blocks: Math.ceil(bytes / 4096)
			};
		},
		lookup(parent: SysrootNode, name: string) {
			const contents = (parent.contents as GccSysrootDirectory).get(name);
			if (contents === undefined) throw missing;
			return create(parent, name, contents);
		},
		readdir: (node: SysrootNode) => [
			'.',
			'..',
			...(node.contents as GccSysrootDirectory).keys()
		],
		setattr: readOnly,
		mknod: readOnly,
		rename: readOnly,
		unlink: readOnly,
		rmdir: readOnly,
		symlink: readOnly
	};
	const streamOps = {
		read(
			stream: SysrootStream,
			buffer: Uint8Array,
			offset: number,
			length: number,
			position: number
		) {
			const file = stream.node.contents;
			if (file instanceof Map) throw new FS.ErrnoError(31); // EISDIR
			if (!length || position >= file.byteLength) return 0;
			const bytes = file instanceof Uint8Array ? file : file.read();
			const chunk = bytes.subarray(position, position + length);
			buffer.set(chunk, offset);
			return chunk.byteLength;
		},
		llseek(stream: SysrootStream, offset: number, whence: number) {
			// SEEK_SET, SEEK_CUR or SEEK_END.
			const position =
				offset + (whence === 1 ? stream.position : whence === 2 ? size(stream.node) : 0);
			if (position < 0) throw new FS.ErrnoError(EINVAL);
			return position;
		}
	};
	function create(
		parent: SysrootNode | null,
		name: string,
		contents: GccSysrootDirectory | GccSysrootFile
	) {
		const node = FS.createNode(
			parent,
			name,
			contents instanceof Map ? directoryMode : fileMode,
			0
		) as SysrootNode;
		node.contents = contents;
		node.node_ops = nodeOps;
		node.stream_ops = streamOps;
		node.atime = node.mtime = node.ctime = timestamp;
		return node;
	}
	FS.mkdirTree(mountpoint);
	FS.mount({ mount: () => create(null, '/', tree) }, {}, mountpoint);
}
