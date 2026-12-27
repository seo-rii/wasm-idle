import type { OperatorFrame, OperatorMember } from './operator-trace.js';

// The compiler and both replay transports share this block size. It is a
// storage unit, not a limit on the number of elements a user can inspect.
export const pageSize = 50;
const inlineSize = 16;
const containers = {
	vector: { tag: -4100, mode: 'sequence' },
	map: { tag: -4101, mode: 'map' },
	string: { tag: -4102, mode: 'string' },
	array: { tag: -4103, mode: 'sequence' },
	deque: { tag: -4104, mode: 'sequence' },
	list: { tag: -4105, mode: 'sequence' },
	forward_list: { tag: -4106, mode: 'sequence' },
	set: { tag: -4107, mode: 'set' },
	multiset: { tag: -4108, mode: 'sequence' },
	unordered_set: { tag: -4109, mode: 'set' },
	unordered_map: { tag: -4110, mode: 'map' }
} as const;
type Container = keyof typeof containers;
export type Collection = `std::${Container}`;
const names = Object.keys(containers) as Container[];
const tag = {
	root: -4000,
	number: -4004,
	boolean: -4005,
	character: -4006,
	unknown: -4007,
	end: -4008,
	finish: -4009,
	wide: -4010,
	high: -4011,
	result: -4012,
	reuse: -4013,
	history: -4014
} as const;
export const collectionStart = tag.root;
export function collectionType(spelling: string): Collection | undefined {
	const t = spelling
		.replace(/^(?:const |class |struct )+/u, '')
		.replace(/\s*&&?$/u, '')
		.replace(/^std::(?:__\w+::)?/u, '');
	if (t === 'string' || /^basic_string<char(?:,.*)?>$/u.test(t)) return 'std::string';
	const name = t.slice(0, t.indexOf('<')) as Container;
	if (t.endsWith('>') && Object.hasOwn(containers, name)) return `std::${name}`;
}

// Only use const public interfaces. Each complete outer block is compared
// bit-for-bit with the preceding capture at the same address. Unchanged blocks
// cost one import call and one history reference regardless of element count.
function specialization(name: Container) {
	const { tag: kind, mode } = containers[name];
	const type =
		name === 'array'
			? 'std::array<T,N>'
			: name === 'string'
				? 'std::basic_string<char,C,A>'
				: 'std::' + name + '<T,Rest...>';
	const params =
		name === 'array'
			? 'class T,__SIZE_TYPE__ N'
			: name === 'string'
				? 'class C,class A'
				: 'class T,class...Rest';
	const length = name === 'forward_list' ? 'std::distance(v.begin(),v.end())' : 'v.size()';
	const visit =
		mode === 'map'
			? 'out.read(item.first); out.read(item.second);'
			: mode === 'string'
				? 'out.put(' + tag.character + ',(unsigned char)item);'
				: name === 'vector'
					? 'out.read<T>(item);'
					: 'out.read(item);';
	return `
template<${params}> struct __wi_view<${type}> {
    static constexpr bool collection=true;
    static void read(const ${type}& v,__wi_writer& out) {
        out.begin(${kind},(double)${length});
        for (const auto& item:v) {
            ${visit}
            out.next();
        }
        out.end();
    }
};`;
}

export function collectionHelpers() {
	return `
#include <vector>
#include <string>
#include <map>
#include <array>
#include <deque>
#include <list>
#include <forward_list>
#include <set>
#include <unordered_set>
#include <unordered_map>
#include <iterator>
template<class T> struct __wi_view;
struct __wi_word { double value; int kind; int padding; };
using __wi_block=std::vector<__wi_word>;
using __wi_history=std::vector<__wi_block>;
struct __wi_writer {
    __wi_history *history;
    __wi_block scratch;
    __SIZE_TYPE__ block=0;
    int depth=0, count=0;
    template<class T> void read(const T& value){__wi_view<T>::read(value,*this);}
    void put(int kind,double value) {scratch.push_back({value,kind,0});}
    void begin(int kind,double size) {
        if(depth++==0) __wi_emit(kind,size);
        else put(kind,size);
    }
    void next(){if(depth==1 && ++count==${pageSize})flush();}
    void flush() {
        if(!count)return;
        if(history && history->size()<=block)history->resize(block+1);
        auto *prior=history ? &(*history)[block]:nullptr;
        if(prior && prior->size()==scratch.size() &&
           __builtin_memcmp(prior->data(),scratch.data(),scratch.size()*sizeof(__wi_word))==0)
            __wi_emit(${tag.reuse},count);
        else {
            for(const auto& word:scratch)__wi_emit(word.kind,word.value);
            if(prior)prior->swap(scratch);
        }
        scratch.clear();
        ++block;
        count=0;
    }
    void end() {
        if(--depth==0){
            flush();
            if(history) history->resize(block);
            __wi_emit(${tag.end},0);
        } else put(${tag.end},0);
    }
};
template<class T> struct __wi_view {
    static constexpr bool collection=false;
    static void read(const T& x,__wi_writer& out) {
        if constexpr (__is_same(T,char)) out.put(${tag.character},(unsigned char)x);
        else if constexpr (__is_same(T,bool)) out.put(${tag.boolean},x);
        else if constexpr (__is_integral(T) && sizeof(T)==8) {
            out.put(${tag.wide},(unsigned int)x);
            out.put(${tag.high},(double)(x>>32));
        } else if constexpr (__is_arithmetic(T) || __is_enum(T)) out.put(${tag.number},(double)x);
        else out.put(${tag.unknown},0);
    }
};
${names.map(specialization).join('\n')}
template<class C> static inline void __wi_capture(const C& v) {
    static std::map<__UINTPTR_TYPE__,__wi_history> history;
    auto address=(__UINTPTR_TYPE__)__builtin_addressof(v);
    __wi_emit(${tag.root},address);
    auto& prior=history[address];
    __wi_emit(${tag.history},(__UINTPTR_TYPE__)__builtin_addressof(prior));
    __wi_writer out{&prior};
    out.read(v);
    __wi_emit(${tag.finish},0);
}
template<class T,class... C> static inline void __wi_nested(const T& v,const C&... roots) {
    if constexpr (__wi_view<T>::collection) {
        const void* address=__builtin_addressof(v);
        if(((address!=__builtin_addressof(roots)) && ...)) {
            __wi_emit(${tag.result},0);
            __wi_writer out{nullptr};
            out.read(v);
            __wi_emit(${tag.finish},0);
        }
    }
}
template<class... C> static inline void __wi_changed(int id,const C&... roots) {
    (__wi_capture(roots),...);
    __wi_emit(id,0);
}
template<class T,class... C> static inline T& __wi_changed_ref(int id,T& value,const C&... roots) {
    (__wi_capture(roots),...);
    if constexpr (__is_arithmetic(T)) __wi_emit(id,(double)value);
    else { __wi_nested(value,roots...); __wi_emit(id,0); }
    return value;
}
template<class T,class... C> static inline T __wi_changed_value(int id,T value,const C&... roots) {
    __wi_changed_ref(id,value,roots...);
    return value;
}
`;
}

export function showByte(n: number) {
	const byte = n & 255;
	if (byte === 39) return "'\\''";
	if (byte >= 127 || byte < 32) return "'\\x" + byte.toString(16).padStart(2, '0') + "'";
	return "'" + (byte === 92 ? '\\\\' : String.fromCharCode(byte)) + "'";
}

const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

// Nested collections are linked by immutable version numbers. A recorded
// frame contains a size and an opaque handle, never a large descendant tree.
type Atom = string | number | { value: string; size: number; ref: number };
type Row = Atom | [string, Atom];
type Version = { size: number; blocks: number[] };
type Node = {
	name: Container;
	size: number;
	blocks: number[];
	rows: Row[];
	key?: string;
	bytes: number[];
};
function unwrap(atom: Atom) {
	return typeof atom === 'object' ? atom.value : atom;
}
function item(row: Row, index: number): OperatorMember {
	const value = Array.isArray(row) ? row[1] : row;
	const name = Array.isArray(row) ? row[0] : '[' + index + ']';
	return typeof value === 'object'
		? {
				name,
				value: value.value,
				children: [{ name: 'size', value: value.size, page: value.ref }]
			}
		: { name, value };
}

export class CollectionPages {
	readonly blocks: Row[][] = [];
	readonly versions: Version[] = [];
	/** Flat inline snapshots do not need a worker during replay. */
	hasPages = false;
	read(ref: number, start: number, count: number): OperatorMember[] {
		const node = this.versions[ref];
		if (
			!node ||
			!Number.isSafeInteger(start) ||
			!Number.isSafeInteger(count) ||
			start < 0 ||
			count <= 0
		)
			return [];
		const result: OperatorMember[] = [];
		for (let i = start; i < Math.min(node.size, start + count); i++) {
			const rows = this.blocks[node.blocks[Math.floor(i / pageSize)]];
			result.push(item(rows[i % pageSize], i));
		}
		return result;
	}
	// Compare only replaced blocks. A key can move to another block after
	// insertion, so match all changed keyed rows by name, never by position.
	diff(oldRef: number, newRef: number) {
		const a = this.versions[oldRef],
			b = this.versions[newRef];
		const before: OperatorMember[] = [],
			after: OperatorMember[] = [];
		for (let n = 0; n < Math.max(a.blocks.length, b.blocks.length); n++) {
			if (a.blocks[n] === b.blocks[n]) continue;
			before.push(...this.read(oldRef, n * pageSize, pageSize));
			after.push(...this.read(newRef, n * pageSize, pageSize));
		}
		return { before, after };
	}
}

export function collectionReader(pages: CollectionPages) {
	// A stack address may be reused by different C++ specializations. Match
	// reuse markers to the exact history bucket used by the writer.
	let history = 0;
	const latest = new Map<number, number>();
	let savedBlocks = 0,
		savedVersions = 0;
	const previews = new Map<number, number[]>();
	const stack: Node[] = [];
	let address = 0,
		low = 0;
	let result:
		| { address: number; type: Collection; view: { value: string; children: OperatorMember[] } }
		| undefined;
	const byTag = new Map<number, Container>(names.map((n) => [containers[n].tag, n]));

	function flush(node: Node) {
		if (!node.rows.length) return;
		node.blocks.push(pages.blocks.push(node.rows) - 1);
		node.rows = [];
	}
	function append(node: Node, atom: Atom) {
		const mode = containers[node.name].mode;
		if (mode === 'map' && node.key === undefined) {
			node.key = '[' + unwrap(atom) + ']';
			return;
		}
		if (mode === 'set') node.key = '[' + unwrap(atom) + ']';
		node.rows.push(node.key === undefined ? atom : [node.key, atom]);
		node.key = undefined;
		if (node.rows.length === pageSize) flush(node);
	}
	function finish(node: Node) {
		flush(node);
		const { size, blocks, name } = node;
		const actual = blocks.length
			? (blocks.length - 1) * pageSize + pages.blocks[blocks.at(-1)!].length
			: 0;
		if (actual !== size) throw new Error('Incomplete container recording');

		const root = !stack.length;
		const parent = stack.at(-1);
		// String map keys are labels. Do not keep a byte tree per key.
		if (
			name === 'string' &&
			parent &&
			containers[parent.name].mode === 'map' &&
			parent.key === undefined
		) {
			pages.blocks.length -= blocks.length;
			append(parent, JSON.stringify(decoder.decode(Uint8Array.from(node.bytes))));
			return;
		}
		const oldRef = root && address !== -1 ? latest.get(history) : undefined;
		const old = oldRef === undefined ? undefined : pages.versions[oldRef];
		const same = old?.size === size && blocks.every((b, i) => b === old.blocks[i]);
		const ref = same ? oldRef! : pages.versions.push({ size, blocks }) - 1;
		if (root && address !== -1) latest.set(history, ref);

		const map = containers[name].mode === 'map';

		let value: string;
		if (name === 'string') {
			// String keys need their complete spelling. Ordinary previews are short.
			if (root && address !== -1) previews.set(history, node.bytes);
			const raw = decoder.decode(Uint8Array.from(node.bytes));
			value = JSON.stringify(raw + (node.bytes.length < size ? '…' : ''));
		} else {
			const head = pages.blocks[blocks[0]]?.slice(0, 6) ?? [];
			const entries = head.map((row) =>
				Array.isArray(row)
					? (map ? row[0].slice(1, -1) + ': ' : '') + unwrap(row[1])
					: unwrap(row)
			);
			if (size > head.length) entries.push('…');
			const joined = entries.join(', ');
			value =
				(map ? '{' : '[') +
				(joined.length <= 144 ? joined : joined.slice(0, 143) + '…') +
				(map ? '}' : ']');
		}
		if (parent) {
			append(parent, { value, size, ref });
			return;
		}
		const children: OperatorMember[] =
			size > inlineSize
				? [{ name: 'size', value: size, page: ref }]
				: [{ name: 'size', value: size }, ...pages.read(ref, 0, size)];
		if (address !== -1 && (size > inlineSize || children.some((row) => row.children)))
			pages.hasPages = true;
		result = { address, type: ('std::' + name) as Collection, view: { value, children } };
	}
	return function accept(kind: number, value: number) {
		if (kind === tag.root || kind === tag.result) {
			address = kind === tag.root ? value : -1;
			savedBlocks = pages.blocks.length;
			savedVersions = pages.versions.length;
			stack.length = 0;
			result = undefined;
			return;
		}
		if (kind === tag.history) {
			history = value;
			return;
		}
		if (kind === tag.finish) {
			if (stack.length || !result) throw new Error('Incomplete container trace');
			if (address === -1) {
				// An intermediate expression only displays its preview. The
				// owning collection already holds the inspectable version.
				pages.blocks.length = savedBlocks;
				pages.versions.length = savedVersions;
			}
			return result;
		}
		const name = byTag.get(kind);
		if (name) {
			stack.push({ name, size: value, blocks: [], rows: [], bytes: [] });
			return;
		}
		const node = stack.at(-1);
		if (!node) throw new Error('Invalid collection trace');
		switch (kind) {
			case tag.end:
				stack.pop();
				finish(node);
				break;
			case tag.reuse: {
				const old = latest.get(history);
				const block =
					old === undefined ? undefined : pages.versions[old].blocks[node.blocks.length];
				if (block === undefined || pages.blocks[block].length !== value)
					throw new Error('Invalid collection block');
				node.blocks.push(block);
				if (node.name === 'string' && node.bytes.length < 96)
					node.bytes.push(
						...(previews.get(history) ?? []).slice(
							node.bytes.length,
							Math.min(96, node.bytes.length + value)
						)
					);
				break;
			}
			case tag.number:
				append(node, Number.isFinite(value) ? value : String(value));
				break;
			case tag.boolean:
				append(node, String(!!value));
				break;
			case tag.character: {
				const parent = stack.at(-2);
				if (
					node.name === 'string' &&
					(node.bytes.length < 96 ||
						(parent &&
							['map', 'set'].includes(containers[parent.name].mode) &&
							parent.key === undefined))
				)
					node.bytes.push(value);
				append(node, showByte(value));
				break;
			}
			case tag.wide:
				low = value;
				break;
			case tag.high:
				append(node, String((BigInt(value) << 32n) + BigInt(low)));
				break;
			case tag.unknown:
				append(node, '?');
				break;
			default:
				throw new Error('Unknown collection token');
		}
	};
}
export function elementChanges(
	before: OperatorFrame,
	after: OperatorFrame,
	pages: CollectionPages
) {
	const changes: string[] = [];
	function compare(path: string, previous?: OperatorMember[], current?: OperatorMember[]) {
		if (!previous || !current || previous === current || changes.length >= 8) return;

		const container = current[0]?.name === 'size' && previous[0]?.name === 'size';
		const a = previous[0]?.page,
			b = current[0]?.page;
		if (a !== undefined && b !== undefined) {
			if (a === b) return;
			const changed = pages.diff(a, b);
			previous = changed.before;
			current = changed.after;
		} else {
			if (a !== undefined) previous = pages.read(a, 0, Number(previous[0].value));
			if (b !== undefined) current = pages.read(b, 0, Number(current[0].value));
		}
		const byName = new Map(previous.map((m) => [m.name, m]));
		for (const member of current) {
			if (changes.length >= 8) return;
			const old = byName.get(member.name);
			byName.delete(member.name);
			const key = path + (member.name.startsWith('[') ? '' : '.') + member.name;
			if (old?.children && member.children) compare(key, old.children, member.children);
			else if (container && member.name.startsWith('[') && old?.value !== member.value)
				changes.push(key + ' ' + (old?.value ?? '∅') + ' → ' + member.value);
		}
		if (container) {
			for (const old of byName.values()) {
				if (changes.length >= 8) return;
				if (old.name.startsWith('['))
					changes.push(path + old.name + ' ' + old.value + ' → ∅');
			}
		}
	}
	for (const [name, fields] of Object.entries(after.members ?? {}))
		compare(name, before.members?.[name], fields);
	return changes.length ? changes : undefined;
}
