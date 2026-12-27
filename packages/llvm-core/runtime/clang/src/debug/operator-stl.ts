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
	history: -4014,
	index: -4015,
	access: -4016,
	put: -4017,
	tail: -4018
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
    static constexpr bool random=${['vector', 'string', 'array', 'deque'].includes(name)}, mapped=${mode === 'map'},
                          linked=${name === 'list'}, forward=${name === 'forward_list'},
                          ordered=${['map', 'set', 'multiset'].includes(name)};
    static void read(const ${type}& v,__wi_writer& out) {
        out.begin(${kind},(double)${length});
        for (const auto& item:v) {
            ${mode === 'map' ? 'out.locate(__builtin_addressof(item.second)); ' : ''}${visit}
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
struct __wi_history {
    std::vector<__wi_block> blocks;
    std::unordered_map<const void*,__SIZE_TYPE__> positions;
    __SIZE_TYPE__ size=0;
    bool ready=false;
};
template<class C> static std::map<__UINTPTR_TYPE__,__wi_history> __wi_histories;
struct __wi_writer {
    __wi_history *history;
    __wi_block scratch;
    __SIZE_TYPE__ block=0;
    int depth=0, count=0;
    template<class T> void read(const T& value){__wi_view<T>::read(value,*this);}
    void put(int kind,double value) {scratch.push_back({value,kind,0});}
    void locate(const void* p) {
        if(history && depth==1)history->positions.emplace(p,block*${pageSize}+count);
    }
    void begin(int kind,double size) {
        if(depth++==0){
            if(history) history->size=(__SIZE_TYPE__)size;
            __wi_emit(kind,size);
        }
        else put(kind,size);
    }
    void next(){if(depth==1 && ++count==${pageSize})flush();}
    void flush() {
        if(!count)return;
        if(history && history->blocks.size()<=block)history->blocks.resize(block+1);
        auto *prior=history ? &history->blocks[block]:nullptr;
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
            if(history) history->blocks.resize(block);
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
// The selector slots hold already evaluated arguments. A separate slot per
// AST node keeps v[v[i]] and v[i++] = v[j] independent.
enum __wi_action { __wi_full, __wi_read, __wi_put, __wi_push, __wi_pop,
                   __wi_tail, __wi_clear, __wi_query, __wi_insert };
struct __wi_selection { __SIZE_TYPE__ index=0; const void *mapped=nullptr; };
template<int I> static __wi_selection __wi_slot;
template<int I> static inline __SIZE_TYPE__ __wi_index(__SIZE_TYPE__ i) {
    __wi_slot<I>.index=i;
    return i;
}
struct __wi_edit {
    __wi_history& prior;
    const void* result;
    std::vector<__SIZE_TYPE__> path;
    __wi_writer out{nullptr};
    int kind=${tag.access};
    __SIZE_TYPE__ size=0;
    template<class T> void atom(const T& x) {
        // Buffer a single replacement (or a new suffix). Collection tokens
        // inside an edit are children of the synthetic delta, never new roots.
        out.depth=1;
        out.read(x);
    }
    template<class C> bool appendOrdered(const C& v) {
        if constexpr (__wi_view<C>::ordered) {
            if(!path.empty() || !result || v.size()!=prior.size+1)return false;
            const auto& last=*v.rbegin();
            if constexpr (__wi_view<C>::mapped) {
                if(__builtin_addressof(last.second)!=result)return false;
                prior.positions.emplace(result,prior.size);
                atom(last.first);
                atom(last.second);
            } else {
                if(__builtin_addressof(last)!=result)return false;
                atom(last);
            }
            kind=${tag.tail};
            size=v.size();
            return true;
        }
        return false;
    }
    template<__wi_action A,class T> bool select(const T& x) {
        if constexpr (A==__wi_read || A==__wi_query) {
            // The original expression supplies the scalar result. The saved
            // version already contains the corresponding element.
            return true;
        } else if constexpr (A==__wi_put) {
            kind=${tag.put};
            atom(x);
            return true;
        } else if constexpr (__wi_view<T>::collection) {
            using V=__wi_view<T>;
            kind=${tag.tail};
            if constexpr (A==__wi_insert) {
                if constexpr (V::ordered || V::mapped) {
                    if(x.size()!=prior.size)return appendOrdered(x);
                    if constexpr (V::mapped) {
                        auto it=prior.positions.find(result);
                        if(it==prior.positions.end())return false;
                        path.push_back(it->second);
                        kind=${tag.put};
                        atom(*static_cast<const typename T::mapped_type*>(result));
                    } else kind=${tag.access};
                    return true;
                }
            }
            else if constexpr (A==__wi_clear) return true;
            else if constexpr (V::random || V::linked) {
                size=x.size();
                if constexpr (A==__wi_push) {
                    if(!size || (path.empty() && size!=prior.size+1))return false;
                    atom(x.back());
                    return true;
                } else if constexpr (A==__wi_pop) {
                    return !path.empty() || size+1==prior.size;
                } else if constexpr (V::random && A==__wi_tail) {
                    if(!path.empty())return false;
                    for(auto i=prior.size;i<size;++i)atom(x[i]);
                    return true;
                }
            }
        }
        return false;
    }
    template<__wi_action A,int I,int... Rest,class C> bool select(const C& v) {
        if constexpr (__wi_view<C>::collection) {
            using V=__wi_view<C>;
            if constexpr (V::random) {
                const auto i=I==-1?0:I==-2?v.size()-1:__wi_slot<I>.index;
                if(i>=v.size())return false;
                path.push_back(i);
                return select<A,Rest...>(v[i]);
            } else if constexpr (V::mapped && I>=0) {
                // Address -> ordinal is built during the initial const walk.
                // No extra key comparisons or calls to operator[].
                if(!path.empty())return false;
                auto& slot=__wi_slot<I>;
                if constexpr (A==__wi_read && sizeof...(Rest)==0)slot.mapped=result;
                if(v.size()!=prior.size){
                    if constexpr(A==__wi_read && sizeof...(Rest)==0)return appendOrdered(v);
                    return false;
                }
                auto it=prior.positions.find(slot.mapped);
                if(it==prior.positions.end())return false;
                path.push_back(it->second);
                return select<A,Rest...>(*static_cast<const typename C::mapped_type*>(slot.mapped));
            } else if constexpr (V::linked && (I==-1 || I==-2)) {
                if(v.empty())return false;
                path.push_back(I==-1?0:v.size()-1);
                return select<A,Rest...>(I==-1?v.front():v.back());
            } else if constexpr (V::forward && I==-1) {
                if(v.empty())return false;
                path.push_back(0);
                return select<A,Rest...>(v.front());
            }
        }
        return false;
    }
    template<__wi_action A,int... Steps,class C> bool apply(const C& v) {
        if(!prior.ready)return false;
        if constexpr(!__wi_view<C>::forward && !__wi_view<C>::mapped &&
                     (A==__wi_query || A==__wi_read || A==__wi_put || sizeof...(Steps)>0)) {
            if(v.size()!=prior.size)return false;
        }
        if(!select<A,Steps...>(v))return false;
        if(kind!=${tag.access}) {
            // A later full observation must never reuse pre-edit words.
            const auto first=path.empty()?(size<prior.size?size:prior.size):path.front();
            if(kind==${tag.tail} && path.empty()) {
                if(prior.blocks.size()>first/${pageSize})prior.blocks.resize(first/${pageSize});
                prior.size=size;
                if constexpr (A==__wi_clear && __wi_view<C>::mapped)prior.positions.clear();
            } else if(first/${pageSize}<prior.blocks.size())prior.blocks[first/${pageSize}].clear();
        }
        for(auto i:path)__wi_emit(${tag.index},i);
        __wi_emit(kind,size);
        for(const auto& word:out.scratch)__wi_emit(word.kind,word.value);
        return true;
    }
};
template<__wi_action A=__wi_full,int... Steps,class C>
static inline bool __wi_capture(const C& v,const void* result=nullptr) {
    static_assert(__wi_view<C>::collection);
    auto address=(__UINTPTR_TYPE__)__builtin_addressof(v);
    auto& prior=__wi_histories<C>[address];
    __wi_emit(${tag.root},address);
    __wi_emit(${tag.history},(__UINTPTR_TYPE__)__builtin_addressof(prior));
    if constexpr (A!=__wi_full) {
        __wi_edit edit{prior,result};
        if(edit.apply<A,Steps...>(v)){
            __wi_emit(${tag.finish},0);
            return true;
        }
    }
    prior.positions.clear();
    __wi_writer out{&prior};
    out.read(v);
    prior.ready=true;
    __wi_emit(${tag.finish},0);
    return false;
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
template<__wi_action A=__wi_full,int... Steps,class... C>
static inline void __wi_changed(int id,const C&... roots) {
    (__wi_capture<A,Steps...>(roots),...);
    __wi_emit(id,0);
}
template<__wi_action A,class C,class T>
static inline const void* __wi_observed(const C& v,const T& x) {
    if constexpr(A==__wi_insert && (__wi_view<C>::ordered || __wi_view<C>::mapped)) {
        using It=typename C::iterator;
        if constexpr(__is_same(T,std::pair<It,bool>)) {
            if constexpr(__wi_view<C>::mapped)return __builtin_addressof(x.first->second);
            else return __builtin_addressof(*x.first);
        } else if constexpr(__is_same(T,It)) {
            if(x==v.end())return nullptr;
            if constexpr(__wi_view<C>::mapped)return __builtin_addressof(x->second);
            else return __builtin_addressof(*x);
        }
        return nullptr;
    } else return __builtin_addressof(x);
}
template<__wi_action A=__wi_full,int... Steps,class T,class... C>
static inline T& __wi_changed_ref(int id,T& value,const C&... roots) {
    bool incremental=true;
    ((incremental=__wi_capture<A,Steps...>(roots,__wi_observed<A>(roots,value)) && incremental),...);
    if constexpr (__is_arithmetic(T)) __wi_emit(id,(double)value);
    else { if(!incremental)__wi_nested(value,roots...); __wi_emit(id,0); }
    return value;
}
template<__wi_action A=__wi_full,int... Steps,class T,class... C>
static inline T __wi_changed_value(int id,T value,const C&... roots) {
    __wi_changed_ref<A,Steps...>(id,value,roots...);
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
// Pages are addressed through a persistent radix tree. A one-element edit
// copies one block and its ancestors, even for a million-element sequence.
export const fanout = 32;
type Version = {
	name: Container;
	size: number;
	root: number;
	depth: number;
	base?: number;
	first?: number;
	last?: number;
};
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
function byteValue(row: Row) {
	const s = String(row);
	if (s.startsWith("'\\x")) return parseInt(s.slice(3, 5), 16);
	return s.charCodeAt(s.length === 4 ? 2 : 1);
}
export class CollectionPages {
	readonly blocks: Row[][] = [];
	readonly tables: number[][] = [];
	readonly inline = new WeakMap<OperatorMember[], number>();
	readonly versions: Version[] = [];
	/** Counts actual payload rows, independent of machine speed. */
	readonly stats = { walks: 0, visited: 0, edits: 0, transmitted: 0 };
	hasPages = false;
	create(name: Container, size: number, blocks: number[]) {
		let depth = 0;
		while (blocks.length > fanout) {
			const next: number[] = [];
			for (let i = 0; i < blocks.length; i += fanout)
				next.push(this.tables.push(blocks.slice(i, i + fanout)) - 1);
			blocks = next;
			depth++;
		}
		return this.versions.push({ name, size, depth, root: this.tables.push(blocks) - 1 }) - 1;
	}
	blockAt(ref: number, block: number): number {
		const node = this.versions[ref];
		let table = node.root;
		for (let i = node.depth; i > 0; i--)
			table = this.tables[table][Math.floor(block / fanout ** i) % fanout];
		return this.tables[table][block % fanout];
	}
	private row(ref: number, index: number) {
		if (index < 0 || index >= this.versions[ref].size)
			throw new Error('Invalid collection index');
		return this.blocks[this.blockAt(ref, Math.floor(index / pageSize))][index % pageSize];
	}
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
		for (let i = start; i < Math.min(node.size, start + count); i++)
			result.push(item(this.row(ref, i), i));
		return result;
	}
	preview(ref: number) {
		const { name, size } = this.versions[ref];
		if (name === 'string') {
			const bytes = new Uint8Array(Math.min(96, size));
			for (let i = 0; i < bytes.length; i++) bytes[i] = byteValue(this.row(ref, i));
			return JSON.stringify(decoder.decode(bytes) + (size > bytes.length ? '…' : ''));
		}
		const map = containers[name].mode === 'map';
		const head = size ? this.blocks[this.blockAt(ref, 0)].slice(0, Math.min(size, 6)) : [];
		const entries = head.map((row) =>
			Array.isArray(row)
				? (map ? row[0].slice(1, -1) + ': ' : '') + unwrap(row[1])
				: unwrap(row)
		);
		if (size > head.length) entries.push('…');
		const joined = entries.join(', ');
		return (
			(map ? '{' : '[') +
			(joined.length <= 144 ? joined : joined.slice(0, 143) + '…') +
			(map ? '}' : ']')
		);
	}
	// Replace a contiguous range. Unchanged portions of a shortened sequence
	// remain shared. Appending overwrites slots outside the old logical size.
	private replace(ref: number, start: number, size: number, values: Row[]) {
		const old = this.versions[ref];
		if (size === old.size && values.length === 0) return ref;
		const node: Version = {
			...old,
			size,
			base: ref,
			first: start,
			last: Math.max(start + values.length, size < old.size ? old.size : 0)
		};
		const mark = this.tables.length;
		while (size > pageSize * fanout ** (node.depth + 1)) {
			node.root = this.tables.push([node.root]) - 1;
			node.depth++;
		}
		// Clone each table touched by this edit at most once.
		const copy = (id: number | undefined) =>
			id !== undefined && id >= mark
				? id
				: this.tables.push(id === undefined ? [] : this.tables[id].slice()) - 1;
		const limit = Math.max(
			start + values.length,
			size < old.size && size % pageSize ? size + 1 : 0
		);
		for (let i = start; i < limit;) {
			const block = Math.floor(i / pageSize);
			const base = block * pageSize;
			const rows =
				base < old.size
					? this.blocks[this.blockAt(ref, block)].slice(
							0,
							Math.min(pageSize, size - base)
						)
					: [];
			const end = Math.min(base + pageSize, start + values.length);
			for (; i < end; i++) rows[i - base] = values[i - start];
			let table = (node.root = copy(node.root));
			for (let j = node.depth; j > 0; j--) {
				const k = Math.floor(block / fanout ** j) % fanout;
				table = this.tables[table][k] = copy(this.tables[table][k]);
			}
			this.tables[table][block % fanout] = this.blocks.push(rows) - 1;
			i = base + pageSize;
		}
		return this.versions.push(node) - 1;
	}
	patch(ref: number, path: number[], kind: number, size: number, values: Row[]) {
		const parents: { ref: number; index: number; row: Row }[] = [];
		let selected: string | undefined;
		for (const index of path) {
			const row = this.row(ref, index);
			parents.push({ ref, index, row });
			const value = Array.isArray(row) ? row[1] : row;
			if (typeof value === 'object') {
				ref = value.ref;
				selected = value.value;
			}
		}
		if (kind === tag.access) return { ref: parents[0]?.ref ?? ref, selected };
		let value: Atom;
		if (kind === tag.tail) {
			const start = Math.min(this.versions[ref].size, size);
			if (size - start !== values.length) throw new Error('Invalid collection suffix');
			ref = this.replace(ref, start, size, values);
			const preview = this.preview(ref);
			const entry = values.at(-1);
			selected =
				Array.isArray(entry) && typeof entry[1] === 'object'
					? entry[1].value
					: entry && typeof entry === 'object' && !Array.isArray(entry)
						? entry.value
						: preview;
			value = { ref, size, value: preview };
		} else {
			const atom = values[0];
			if (!parents.length || values.length !== 1 || Array.isArray(atom))
				throw new Error('Invalid collection edit');
			value = atom;
			if (typeof atom === 'object') selected = atom.value;
		}
		while (parents.length) {
			const parent = parents.pop()!;
			const row = parent.row;
			if (Object.is(Array.isArray(row) ? row[1] : row, value)) {
				ref = parents[0]?.ref ?? parent.ref;
				break;
			}
			const next: Row = Array.isArray(row) ? [row[0], value] : value;
			const size = this.versions[parent.ref].size;
			ref = this.replace(parent.ref, parent.index, size, [next]);
			if (parents.length) value = { ref, size, value: this.preview(ref) };
		}
		return { ref, selected };
	}
	diff(oldRef: number, newRef: number) {
		const a = this.versions[oldRef],
			b = this.versions[newRef];
		if (b.base === oldRef) {
			// A suffix is all additions or removals. Only the first eight
			// paths can appear in the change list, even after clear().
			const start = b.first!,
				count = Math.min(8, b.last! - start);
			return {
				before: this.read(oldRef, start, count),
				after: this.read(newRef, start, count)
			};
		}
		const before: OperatorMember[] = [],
			after: OperatorMember[] = [];
		for (let n = 0; n < Math.ceil(Math.max(a.size, b.size) / pageSize); n++) {
			if (
				n * pageSize < Math.min(a.size, b.size) &&
				this.blockAt(oldRef, n) === this.blockAt(newRef, n)
			)
				continue;
			before.push(...this.read(oldRef, n * pageSize, pageSize));
			after.push(...this.read(newRef, n * pageSize, pageSize));
		}
		return { before, after };
	}
}
export function collectionReader(pages: CollectionPages) {
	let history = 0;
	const latest = new Map<number, number>();
	let savedBlocks = 0,
		savedVersions = 0,
		savedTables = 0;
	const stack: Node[] = [];
	const path: number[] = [];
	let delta = 0;
	let address = 0,
		low = 0;
	let result:
		| {
				address: number;
				type: Collection;
				selected?: string;
				view: { value: string; children: OperatorMember[] };
		  }
		| undefined;
	const byTag = new Map<number, Container>(names.map((n) => [containers[n].tag, n]));
	function publish(ref: number, selected?: string) {
		const { name, size } = pages.versions[ref];
		if (address !== -1) latest.set(history, ref);
		const children: OperatorMember[] =
			size > inlineSize
				? [{ name: 'size', value: size, page: ref }]
				: [{ name: 'size', value: size }, ...pages.read(ref, 0, size)];
		if (size <= inlineSize) pages.inline.set(children, ref);
		if (address !== -1 && (size > inlineSize || children.some((row) => row.children)))
			pages.hasPages = true;
		result = {
			address,
			type: ('std::' + name) as Collection,
			selected,
			view: { value: pages.preview(ref), children }
		};
	}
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
		if (node.rows.length === pageSize && !(delta && stack.length === 1)) flush(node);
	}
	function finish(node: Node) {
		flush(node);
		const { size, blocks, name } = node;
		const actual = blocks.length
			? (blocks.length - 1) * pageSize + pages.blocks[blocks.at(-1)!].length
			: 0;
		if (actual !== size) throw new Error('Incomplete container recording');
		const parent = stack.at(-1);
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
		const old = !parent && address !== -1 ? latest.get(history) : undefined;
		const same =
			old !== undefined &&
			pages.versions[old].size === size &&
			blocks.every((b, i) => b === pages.blockAt(old, i));
		const ref = same ? old : pages.create(name, size, blocks);
		if (parent) {
			const key = name === 'string' && containers[parent.name].mode === 'set';
			append(parent, {
				value: key
					? JSON.stringify(decoder.decode(Uint8Array.from(node.bytes)))
					: pages.preview(ref),
				size,
				ref
			});
		} else publish(ref);
	}
	return function accept(kind: number, value: number) {
		if (kind === tag.root || kind === tag.result) {
			address = kind === tag.root ? value : -1;
			savedBlocks = pages.blocks.length;
			savedVersions = pages.versions.length;
			savedTables = pages.tables.length;
			delta = 0;
			path.length = stack.length = 0;
			result = undefined;
			return;
		}
		if (kind === tag.history) {
			history = value;
			return;
		}
		if (kind === tag.index) {
			path.push(value);
			return;
		}
		if (kind === tag.access || kind === tag.put || kind === tag.tail) {
			delta = kind;
			// Synthetic parent lets the ordinary token decoder handle a nested
			// replacement or multiple appended values without a second parser.
			const base = latest.get(history);
			const mode =
				kind === tag.tail && !path.length && base !== undefined
					? pages.versions[base].name
					: 'vector';
			stack.push({ name: mode, size: value, blocks: [], rows: [], bytes: [] });
			return;
		}
		if (kind === tag.finish) {
			if (delta) {
				const base = latest.get(history);
				const payload = stack.pop();
				if (base === undefined || !payload) throw new Error('Missing collection baseline');
				const patch = pages.patch(base, path, delta, payload.size, payload.rows);
				pages.stats.edits++;
				pages.stats.transmitted += payload.rows.length;
				publish(patch.ref, patch.selected);
			}
			if (stack.length || !result) throw new Error('Incomplete container trace');
			if (address === -1) {
				pages.blocks.length = savedBlocks;
				pages.versions.length = savedVersions;
				pages.tables.length = savedTables;
			}
			return result;
		}
		const name = byTag.get(kind);
		if (name) {
			if (!stack.length) pages.stats.walks++;
			pages.stats.visited += value;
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
					old === undefined ? undefined : pages.blockAt(old, node.blocks.length);
				if (block === undefined || pages.blocks[block].length !== value)
					throw new Error('Invalid collection block');
				node.blocks.push(block);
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
					parent &&
					['map', 'set'].includes(containers[parent.name].mode) &&
					parent.key === undefined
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
		const a = previous[0]?.page ?? pages.inline.get(previous),
			b = current[0]?.page ?? pages.inline.get(current);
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
