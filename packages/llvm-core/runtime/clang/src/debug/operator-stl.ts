import type { OperatorFrame, OperatorMember } from './operator-trace.js';

type View = Omit<OperatorMember, 'name'>;
export type Collection = 'std::vector' | 'std::map' | 'std::string';

// These messages share the import used by the scalar recorder. No pointers
// are dereferenced in JS and neither backend needs the STL implementation's ABI.
const tag = {
	root: -4000,
	vector: -4001,
	map: -4002,
	string: -4003,
	number: -4004,
	boolean: -4005,
	character: -4006,
	unknown: -4007,
	end: -4008,
	finish: -4009,
	wide: -4010,
	high: -4011,
	result: -4012
} as const;
export function collectionType(spelling: string): Collection | undefined {
	const type = spelling
		.replace(/^(?:const |class |struct )+/u, '')
		.replace(/\s*&&?$/u, '')
		.replace(/^std::(?:__\w+::)?/u, '');
	if (/^vector<.*>$/u.test(type)) return 'std::vector';
	if (/^map<.*>$/u.test(type)) return 'std::map';
	if (type === 'string' || /^basic_string<char(?:,.*)?>$/u.test(type)) return 'std::string';
}

// Emit a bounded, read-only walk. In particular a map is traversed by const
// iterator. Do not call a key's printer or perform an inserting lookup.
export function collectionHelpers() {
	return `
#include <vector>
#include <map>
#include <string>
template<class T> struct __wi_view {
    static constexpr bool collection=false;
    static void read(const T& x,int&,int) {
        if constexpr (__is_same(T,char))
            __wi_emit(${tag.character},(unsigned char)x);
        else if constexpr (__is_same(T,bool))
            __wi_emit(${tag.boolean},x);
        else if constexpr (__is_integral(T) && sizeof(T)==8) {
            __wi_emit(${tag.wide},(unsigned int)x);
            __wi_emit(${tag.high},(double)(x>>32));
        }
        else if constexpr (__is_arithmetic(T) || __is_enum(T)) __wi_emit(${tag.number},(double)x);
        else __wi_emit(${tag.unknown},0);
    }
};
template<class T,class A> struct __wi_view<std::vector<T,A>> {
    static constexpr bool collection=true;
    static void read(const std::vector<T,A>& v,int& left,int depth) {
        __wi_emit(${tag.vector},(double)v.size());
        for(__SIZE_TYPE__ i=0;i<v.size() && i<64 && depth<6 && left>0;i++) {
            --left;
            __wi_view<T>::read(v[i],left,depth+1);
        }
        __wi_emit(${tag.end},0);
    }
};
template<class K,class V,class C,class A> struct __wi_view<std::map<K,V,C,A>> {
    static constexpr bool collection=true;
    static void read(const std::map<K,V,C,A>& m,int& left,int depth) {
        __wi_emit(${tag.map},(double)m.size());
        int count=0;
        for(const auto& entry:m) {
            if(depth>=6 || left<2 || count++>=64)break;
            left-=2;
            __wi_view<K>::read(entry.first,left,depth+1);
            __wi_view<V>::read(entry.second,left,depth+1);
        }
        __wi_emit(${tag.end},0);
    }
};
template<class C,class A> struct __wi_view<std::basic_string<char,C,A>> {
    static constexpr bool collection=true;
    static void read(const std::basic_string<char,C,A>& s,int& left,int) {
        __wi_emit(${tag.string},(double)s.size());
        for(__SIZE_TYPE__ i=0;i<s.size() && i<64 && left>0;i++) {
            --left;
            __wi_emit(${tag.character},(unsigned char)s[i]);
        }
        __wi_emit(${tag.end},0);
    }
};
template<class C> static inline void __wi_capture(const C& v) {
    __wi_emit(${tag.root},(__UINTPTR_TYPE__)__builtin_addressof(v));
    int left=192;
    __wi_view<C>::read(v,left,0);
    __wi_emit(${tag.finish},0);
}
template<class T,class... C> static inline void __wi_nested(const T& v,const C&... roots) {
    if constexpr (__wi_view<T>::collection) {
        const void* address=__builtin_addressof(v);
        if(((address!=__builtin_addressof(roots)) && ...)) {
            __wi_emit(${tag.result},0);
            int left=192;
            __wi_view<T>::read(v,left,0);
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
export function collectionReader() {
	let address = 0;
	const tokens: [number, number][] = [];
	let index = 0;
	function read(depth: number): View {
		if (depth > 8 || index >= tokens.length) throw new Error('Invalid collection trace');
		const [kind, data] = tokens[index++];
		if (kind === tag.number) return { value: data };
		if (kind === tag.boolean) return { value: String(!!data) };
		if (kind === tag.character) return { value: showByte(data) };
		if (kind === tag.wide) {
			const [high, upper] = tokens[index++];
			if (high !== tag.high) throw new Error('Invalid integer trace');
			return { value: String((BigInt(upper) << 32n) + BigInt(data)) };
		}
		if (kind === tag.unknown) return { value: '?' };
		const isMap = kind === tag.map,
			isString = kind === tag.string;
		const children: OperatorMember[] = [{ name: 'size', value: data }];
		const bytes: number[] = [];
		let count = 0;
		while (tokens[index]?.[0] !== tag.end) {
			if (isString) bytes.push(tokens[index][1]);
			const key = isMap ? read(depth + 1).value : count;
			const item = read(depth + 1);
			children.push({ name: '[' + key + ']', ...item });
			count++;
		}
		index++;
		const more = count < data;
		const preview = isString
			? JSON.stringify(decoder.decode(Uint8Array.from(bytes)) + (more ? '…' : ''))
			: children
					.slice(1)
					.map((m) => (isMap ? m.name.slice(1, -1) + ': ' + m.value : m.value))
					.join(', ') + (more ? ', …' : '');
		if (more) children.push({ name: '…', value: '+' + (data - count) });
		return {
			value: isString
				? preview
				: (isMap ? '{' : '[') +
					(preview.length <= 144 ? preview : preview.slice(0, 143) + '…') +
					(isMap ? '}' : ']'),
			children
		};
	}
	return function accept(kind: number, value: number) {
		if (kind === tag.root || kind === tag.result) {
			address = kind === tag.root ? value : -1;
			tokens.length = 0;
			index = 0;
			return;
		}
		if (kind !== tag.finish) {
			if (tokens.length >= 1024) throw new Error('Collection trace too large');
			tokens.push([kind, value]);
			return;
		}
		const first = tokens[0]?.[0];
		const type: Collection | undefined =
			first === tag.vector
				? 'std::vector'
				: first === tag.string
					? 'std::string'
					: first === tag.map
						? 'std::map'
						: undefined;
		if (type) return { address, type, view: read(0) };
	};
}
export const collectionStart = tag.root;

/** Compare keys, not row positions. An insertion must not mark later map keys
 * changed. The bounded preview cannot prove that a hidden key disappeared. */
export function elementChanges(before: OperatorFrame, after: OperatorFrame) {
	const changes: string[] = [];
	function compare(path: string, previous?: OperatorMember[], current?: OperatorMember[]) {
		if (!previous || !current || previous === current || changes.length >= 8) return;
		const byName = new Map(previous.map((member) => [member.name, member]));
		const container = current[0]?.name === 'size' && previous[0]?.name === 'size';
		const hidden = previous.at(-1)?.name === '…';
		for (const member of current) {
			if (changes.length >= 8) return;
			const old = byName.get(member.name);
			byName.delete(member.name);
			const key = path + (member.name.startsWith('[') ? '' : '.') + member.name;
			if (old?.children && member.children) compare(key, old.children, member.children);
			else if (
				container &&
				member.name.startsWith('[') &&
				(!hidden || old) &&
				old?.value !== member.value
			)
				changes.push(key + ' ' + (old?.value ?? '∅') + ' → ' + member.value);
		}
		if (container && current.at(-1)?.name !== '…') {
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
