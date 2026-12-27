// Immutable, height-balanced sequence of slices into recorded blocks.
// Only the current version uses parent links for address -> rank. Old versions
// are read through child links alone, including in the local Python reader.
export const pageSize = 50;
type Table = [size: number, height: number, leftOrBlock: number, rightOrOffset: number];
export class Sequence<Row> {
	readonly blocks: Row[][] = [];
	readonly tables: Table[] = [[0, 0, 0, 0]];
	private parents: number[] = [];
	private owners = new Map<number, [number, number]>();
	private keys: number[][] = [];
	private leaf(block: number, offset: number, length: number) {
		if (!length) return 0;
		const id = this.tables.push([length, 0, block, offset]) - 1;
		const keys = this.keys[block];
		if (keys?.length)
			for (let i = 0; i < length; i++)
				if (keys[offset + i]) this.owners.set(keys[offset + i], [id, i]);
		return id;
	}
	length(id: number) {
		return this.tables[id][0];
	}
	private height(id: number) {
		return this.tables[id][1];
	}
	private branch(a: number, b: number) {
		if (!a || !b) return a || b;
		const id =
			this.tables.push([
				this.length(a) + this.length(b),
				1 + Math.max(this.height(a), this.height(b)),
				a,
				b
			]) - 1;
		this.parents[a] = this.parents[b] = id;
		return id;
	}
	private balance(a: number, b: number) {
		if (this.height(a) > this.height(b) + 1) {
			const [, , l, r] = this.tables[a];
			if (this.height(l) >= this.height(r)) return this.branch(l, this.branch(r, b));
			const [, , x, y] = this.tables[r];
			return this.branch(this.branch(l, x), this.branch(y, b));
		}
		if (this.height(b) > this.height(a) + 1) {
			const [, , l, r] = this.tables[b];
			if (this.height(r) >= this.height(l)) return this.branch(this.branch(a, l), r);
			const [, , x, y] = this.tables[l];
			return this.branch(this.branch(a, x), this.branch(y, r));
		}
		return this.branch(a, b);
	}
	join(a: number, b: number): number {
		if (!a || !b) return a || b;
		if (this.height(a) > this.height(b) + 1) {
			const [, , l, r] = this.tables[a];
			return this.balance(l, this.join(r, b));
		}
		if (this.height(b) > this.height(a) + 1) {
			const [, , l, r] = this.tables[b];
			return this.balance(this.join(a, l), r);
		}
		return this.branch(a, b);
	}
	split(id: number, at: number): [number, number] {
		if (!at) return [0, id];
		const [size, height, l, r] = this.tables[id];
		if (at === size) return [id, 0];
		if (at < 0 || at > size) throw new Error('Invalid sequence split');
		if (!height) return [this.leaf(l, r, at), this.leaf(l, r + at, size - at)];
		if (at < this.length(l)) {
			const [a, b] = this.split(l, at);
			return [a, this.join(b, r)];
		}
		const [a, b] = this.split(r, at - this.length(l));
		return [this.join(l, a), b];
	}
	private build(ids: number[], from = 0, to = ids.length): number {
		if (from === to) return 0;
		if (from + 1 === to) return ids[from];
		const mid = Math.floor((from + to) / 2);
		return this.branch(this.build(ids, from, mid), this.build(ids, mid, to));
	}
	fromBlocks(blocks: number[], keys: number[] = []) {
		return this.build(
			blocks.map((block, i) => {
				const length = this.blocks[block].length;
				if (keys.length) this.keys[block] = keys.slice(i * pageSize, i * pageSize + length);
				return this.leaf(block, 0, length);
			})
		);
	}
	insert(rows: Row[], keys: number[] = []) {
		const blocks: number[] = [];
		for (let i = 0; i < rows.length; i += pageSize)
			blocks.push(this.blocks.push(rows.slice(i, i + pageSize)) - 1);
		return this.fromBlocks(blocks, keys);
	}
	locate(root: number, index: number) {
		if (index < 0 || index >= this.length(root)) throw new Error('Invalid collection index');
		let entry = this.tables[root];
		while (entry[1]) {
			const left = this.length(entry[2]);
			if (index < left) entry = this.tables[entry[2]];
			else {
				index -= left;
				entry = this.tables[entry[3]];
			}
		}
		return { block: entry[2], offset: entry[3] + index };
	}
	rank(root: number, key: number) {
		const owner = this.owners.get(key);
		if (!owner) return -1;
		let [child, index] = owner;
		while (child !== root) {
			const parent = this.parents[child];
			if (!parent) return -1;
			const [, , l, r] = this.tables[parent];
			if (child === r) index += this.length(l);
			child = parent;
		}
		return index;
	}
	change(root: number, edits: Map<number, Row>) {
		// Visit each dirty leaf just once. Unchanged subtrees retain their IDs.
		const indices = [...edits.keys()].sort((a, b) => a - b);
		let cursor = 0;
		const update = (id: number, start: number): number => {
			const [size, height, l, r] = this.tables[id];
			const end = start + size;
			if (cursor >= indices.length || indices[cursor] >= end) return id;
			if (height) return this.branch(update(l, start), update(r, start + this.length(l)));
			const block = this.blocks[l].slice(r, r + size);
			while (cursor < indices.length && indices[cursor] < end) {
				const i = indices[cursor++];
				block[i - start] = edits.get(i)!;
			}
			return this.insert(block, this.keys[l]?.slice(r, r + size));
		};
		return update(root, 0);
	}
	// Each rewritten next pointer ends a run. Join only those runs, preserving
	// links internal to each untouched interval, including across page boundaries.
	reorder(root: number, first: number, links: Map<number, number>, added: number, key: number) {
		const cuts = [...links.keys()]
			.filter((k) => k !== key)
			.map((k) => {
				const i = this.rank(root, k);
				if (i < 0) throw new Error('Unknown sequence link');
				return i + 1;
			})
			.sort((a, b) => a - b);
		const size = this.length(root);
		if (cuts.at(-1) !== size) cuts.push(size);
		const runs = new Map<number, [number, number]>();
		let rest = root,
			prev = 0;
		for (const cut of cuts) {
			if (cut === prev) continue;
			const [part, suffix] = this.split(rest, cut - prev);
			const head = this.locate(part, 0),
				tail = this.locate(part, cut - prev - 1);
			const last = this.keys[tail.block][tail.offset];
			runs.set(this.keys[head.block][head.offset], [part, links.get(last) ?? 0]);
			rest = suffix;
			prev = cut;
		}
		if (added) runs.set(key, [added, links.get(key) ?? 0]);
		let result = 0;
		while (first) {
			const run = runs.get(first);
			if (!run) throw new Error('Invalid sequence link');
			runs.delete(first);
			result = this.join(result, run[0]);
			first = run[1];
		}
		if (runs.size) throw new Error('Incomplete sequence links');
		return result;
	}
}
