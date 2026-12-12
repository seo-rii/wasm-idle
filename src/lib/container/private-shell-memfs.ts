import type { ShellEntry } from './private-shell-files.js';

type StreamOp = (stream: { node: MemfsFileNode }, ...args: unknown[]) => unknown;
type NodeOps = {
	setattr(node: MemfsFileNode, attributes: { size?: number }): unknown;
};
type StreamOps = {
	write: StreamOp;
	msync: StreamOp;
	mmap: StreamOp;
};
export interface MemfsFileNode {
	mode: number;
	node_ops?: NodeOps;
	stream_ops?: StreamOps;
}

/**
 * The pinned emscripten MEMFS shares operation tables between open streams.
 * Observe those tables so a write through an old fd invalidates a snapshot even
 * after a rename. Never infer byte equality from mtime, size, or inode numbers.
 * Unknown backends and files with mapped storage always use the full read path.
 */
export function createMemfsSnapshotCache() {
	const snapshots = new WeakMap<MemfsFileNode, ShellEntry>();
	const observed = new WeakSet<NodeOps | StreamOps>();
	const mapped = new WeakSet<MemfsFileNode>();
	const observe = (node: MemfsFileNode) => {
		const { node_ops: metadata, stream_ops: operations } = node;
		if (
			!metadata?.setattr ||
			!operations?.write ||
			!operations.msync ||
			!operations.mmap ||
			mapped.has(node) ||
			Object.isFrozen(metadata) ||
			Object.isFrozen(operations)
		)
			return false;
		if (!observed.has(metadata)) {
			const original = metadata.setattr;
			metadata.setattr = function (file, attributes) {
				if (attributes.size !== undefined) snapshots.delete(file);
				return original.call(this, file, attributes);
			};
			observed.add(metadata);
		}
		if (!observed.has(operations)) {
			for (const name of ['write', 'msync', 'mmap'] as const) {
				const original = operations[name];
				operations[name] = function (stream, ...args) {
					snapshots.delete(stream.node);
					if (name === 'mmap') mapped.add(stream.node);
					return original.call(this, stream, ...args);
				};
			}
			observed.add(operations);
		}
		return true;
	};
	return {
		read(node: MemfsFileNode, path: string, read: () => Uint8Array): ShellEntry {
			const cached = snapshots.get(node);
			if (cached?.path === path) return cached;
			const entry = { path, type: 'file', data: read() } as const;
			if (observe(node)) snapshots.set(node, entry);
			return entry;
		},
		put(node: MemfsFileNode, entry: ShellEntry) {
			if (observe(node)) snapshots.set(node, entry);
		}
	};
}
