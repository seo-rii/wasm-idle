import { observer, observation } from './operator-observer.js';
import { Sequence, pageSize } from './operator-sequence.js';
import type { OperatorFrame, OperatorMember } from './operator-trace.js';

// The compiler and both replay transports share this block size. It is a
// storage unit, not a limit on the number of elements a user can inspect.
export { pageSize };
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
	tail: -4018,
	identity: -4019,
	before: -4020,
	splice: -4021,
	scatter: -4022,
	order: -4023,
	head: -4024,
	from: -4025,
	to: -4026,
	data: -4027,
	stride: -4028,
	alias: -4029,
	byId: -4030,
	child: -4031,
	owner: -4032,
	nestedId: -4033,
	probed: -4034,
	sample: -4035,
	verify: -4036,
	multiple: -4037,
	journal: -4038,
	writer: -4039,
	missed: -4040,
	passive: -4041,
	elementOrder: -4042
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

// During a full capture each complete outer block is compared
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
    static constexpr bool hashed=${name.startsWith('unordered')}, chain=hashed||linked||forward,
        bits=${name === 'vector' ? '__is_same(T,bool)' : 'false'},
        flat=${['vector', 'string', 'array'].includes(name)} && !bits;
    static void read(const ${type}& v,__wi_writer& out) {
        out.begin(${kind},(double)${length});
        out.prepare(v);
        for(auto it=v.begin();it!=v.end();++it) {
            const auto& item=*it;
            ${['vector', 'string', 'array'].includes(name) ? '' : name === 'deque' ? 'out.locate(v,__builtin_addressof(item));' : 'out.node(v,it);'}
            ${visit}
            out.next();
        }
        out.end();
    }
};`;
}

export function collectionHelpers(external = false, watch = false, threaded = false) {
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
#if defined(_WIN32)
#define __WI_LOCAL thread_local
#else
#define __WI_LOCAL
#endif
${observer}
struct __wi_history:__wi_tracking {
    __wi_addr registered=0;
    __wi_history* parent=nullptr;
    std::vector<__wi_block> blocks;
    __wi_block addedWords;
};
template<class C> static __WI_LOCAL std::map<__UINTPTR_TYPE__,__wi_history> __wi_histories;
template<class C> static auto& __wi_state(const C& v) {
    return __wi_histories<C>[(__wi_addr)__builtin_addressof(v)];
}
struct __wi_writer {
    __wi_history *history;
    __wi_block scratch;
    __SIZE_TYPE__ block=0;
    int depth=0, count=0;
    template<class T> void read(const T& value){__wi_view<T>::read(value,*this);}
    void put(int kind,double value) {scratch.push_back({value,kind,0});}
    // While the initial walk is in progress, index nested node addresses too.
    // Bind contiguous storage lazily when a subscript exposes a child.
    template<class C> void prepare(const C& v) {
        using V=__wi_view<C>;
        if constexpr(!V::flat && !V::bits){
            if(depth>1){
                auto& h=__wi_state(v);
                h.links.clear(); h.positions.clear(); h.usable=true;
                h.low=~__wi_addr(0);h.high=0;
                h.ready=true;
                if constexpr(V::forward)h.size=(__wi_size)scratch.back().value;
            }
        }
    }
    template<class C> void locate(const C&,const void* p) {
        if(depth>1)put(${tag.nestedId},(__wi_addr)p);
        if(history && depth==1){
            history->include((__wi_addr)p);
            history->positions.emplace((__wi_addr)p,block*${pageSize}+count);
            __wi_emit(${tag.identity},(__wi_addr)p);
        }
    }
    template<class C,class It> void node(const C& v,It it){
        if(history && depth==1)__wi_emit(${tag.identity},__wi_register(*history,v,it));
        else if(depth>1)put(${tag.nestedId},__wi_register(__wi_state(v),v,it));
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
        if(prior && block<history->valid && prior->size()==scratch.size() &&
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
            if(history){history->blocks.resize(block);history->valid=block;}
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
${observation}
${external ? externalObservers(watch, threaded) : ''}
// The selector slots hold already evaluated arguments. A separate slot per
// AST node keeps v[v[i]] and v[i++] = v[j] independent.
enum __wi_action { __wi_full, __wi_read, __wi_put, __wi_push, __wi_pop,
                   __wi_tail, __wi_clear, __wi_query, __wi_insert, __wi_erase, __wi_front_add, __wi_front_remove, __wi_sort, __wi_rehash };
struct __wi_selection { __SIZE_TYPE__ index=0; const void *mapped=nullptr; };
template<int I> static __WI_LOCAL __wi_selection __wi_slot;
template<int I> static inline __SIZE_TYPE__ __wi_index(__SIZE_TYPE__ i) {
    __wi_slot<I>.index=i;
    return i;
}
struct __wi_edit {
    __wi_history& prior;
    const void* result;
    bool keyed=false;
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
    // Structural changes identify a cut by iterator rank or by a stable node.
    template<class C> bool insertNode(const C& v) {
        using V=__wi_view<C>;
        if(!prior.located || v.size()!=prior.size+1)return false;
        if constexpr(V::hashed){
            if(!relink(v))return false;
        }else {
            kind=${tag.splice};
            __wi_emit(${tag.before},prior.before);
        }
        size=v.size();
        __wi_emit(${tag.identity},prior.added);
        return true;
    }
    template<class C,class It> bool inserted(const C& v,It it) {
        if(it==v.end())return false;
        __wi_added(v,it);
        if(!insertNode(v))return false;
        if constexpr(__wi_view<C>::mapped){
            atom(it->first);
            atom(it->second);
        }else atom(*it);
        return true;
    }
    template<class C> bool relink(const C& v){
        if(!prior.usable || !prior.armed)return false;
        // Erasure never uses this path. All watched nodes still exist.
        auto end=__wi_node(v.end());
        for(auto& change:prior.dirty){
            auto link=__wi_next(change.first+prior.linkOffset);
            if(link!=end && !prior.links.count(link))return false;
        }
        kind=${tag.order};
        if constexpr(__wi_view<C>::forward)size=prior.size;
        else size=v.size();
        __wi_emit(${tag.head},__wi_id(v,v.begin()));
        for(auto& change:prior.dirty){
            auto& edge=prior.links.at(change.first);
            const auto next=__wi_next(change.first+prior.linkOffset);
            if(next==change.second)continue;
            edge.next=next;
            __wi_emit(${tag.from},edge.id);
            __wi_emit(${tag.to},next==end?0:prior.links.at(next).id);
        }
        if(size>prior.size){
            __wi_emit(${tag.from},prior.added);
            __wi_emit(${tag.to},prior.before);
        }
        return true;
    }
    template<__wi_action A,class C> bool structure(const C& v) {
        using V=__wi_view<C>;
        if constexpr(V::forward) {
            if constexpr(A==__wi_sort)return relink(v);
            if constexpr(A==__wi_front_add || A==__wi_front_remove){
                path.push_back(0);
                if constexpr(A==__wi_front_add){
                    __wi_emit(${tag.identity},__wi_register(prior,v,v.begin()));
                    atom(v.front());
                }
            }else if constexpr(A==__wi_insert || A==__wi_erase){
                if(!prior.located)return false;
                __wi_emit(${tag.before},prior.before);
                if constexpr(A==__wi_insert){
                    __wi_emit(${tag.identity},prior.added);
                    out.scratch.swap(prior.addedWords);
                }
            }else return false;
            kind=${tag.splice};
            size=(A==__wi_front_add || A==__wi_insert)?prior.size+1:prior.size-1;
            return true;
        }
        else {
            size=v.size();
            if constexpr(A==__wi_sort || A==__wi_rehash) {
                if constexpr(V::chain)return relink(v);
                if constexpr(V::random){
                    if(!prior.armed || !prior.stride || size!=prior.size)return false;
                    kind=${tag.scatter};
                    for(const auto& saved:prior.dirty) {
                        auto index=prior.base?(saved.first-prior.base)/prior.stride:prior.positions.at(saved.first);
                        if(index>=size)return false;
                        if(__builtin_memcmp(&saved.second,(const void*)saved.first,prior.stride)==0)continue;
                        path.push_back(index);
                        atom(v[index]);
                    }
                    return true;
                }
                return false;
            }else if constexpr(A==__wi_front_add || A==__wi_front_remove) {
                kind=${tag.splice};
                path.push_back(0);
                if constexpr(A==__wi_front_add){
                    if(size!=prior.size+1)return false;
                    if constexpr(V::linked)__wi_emit(${tag.identity},__wi_register(prior,v,v.begin()));
                    atom(v.front());
                }
                return A==__wi_front_add || size+1==prior.size;
            }else if constexpr(A==__wi_erase){
                if(size==prior.size)return true;
                if(size>prior.size || !prior.located)return false;
                kind=${tag.splice};
                if constexpr(V::random)path.push_back(prior.pos);
                else __wi_emit(${tag.before},prior.before);
                return true;
            }else if constexpr(A==__wi_insert){
                if constexpr(V::random){
                    if(size==prior.size)return true;
                    if(!prior.located || size<prior.size || prior.pos>prior.size)return false;
                    kind=${tag.splice};
                    path.push_back(prior.pos);
                    for(auto i=prior.pos;i<prior.pos+size-prior.size;i++)atom(v[i]);
                    return true;
                }else {
                    if(size==prior.size){
                        if constexpr(V::mapped){
                            if(!result)return false;
                            keyed=true;
                            path.push_back((__wi_addr)result);
                            kind=${tag.put};
                            atom(*static_cast<const typename C::mapped_type*>(result));
                        }
                        return true;
                    }
                    if(!insertNode(v))return false;
                    out.scratch.swap(prior.addedWords);
                    return true;
                }
            }
            return false;
        }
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
            if constexpr (A==__wi_clear) return true;
            else if constexpr (V::random || V::linked) {
                size=x.size();
                if constexpr (A==__wi_push) {
                    if(!size || (path.empty() && size!=prior.size+1))return false;
                    if constexpr (V::linked) {
                        if(!path.empty())return false;
                        auto it=x.end();--it;
                        __wi_emit(${tag.identity},__wi_register(prior,x,it));
                    }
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
                    if constexpr(A==__wi_read && sizeof...(Rest)==0){
                        auto& key=__wi_key_slot<I,C>;
                        if constexpr(__wi_builtin_key<C>())if(key)return inserted(v,v.find(*key));
                    }
                    return false;
                }
                if(!slot.mapped)return false;
                keyed=true;
                path.push_back((__wi_addr)slot.mapped);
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
        if constexpr(A==__wi_insert || A==__wi_erase || A==__wi_front_add || A==__wi_front_remove || A==__wi_sort || A==__wi_rehash) {
            if(!structure<A>(v))return false;
        } else if(!select<A,Steps...>(v))return false;
        if(kind!=${tag.access}) {
            // A later full observation must never reuse pre-edit words.
            if(kind==${tag.splice} || kind==${tag.order} || kind==${tag.scatter} || keyed){
                prior.valid=0;
                if(kind!=${tag.put})prior.size=size;
            }else if(kind==${tag.tail} && path.empty()){
                const auto first=size<prior.size?size:prior.size;
                if(prior.valid>first/${pageSize})prior.valid=first/${pageSize};
                prior.size=size;
                if constexpr(A==__wi_clear)prior.links.clear();
            }else if(!path.empty() && path.front()/${pageSize}<prior.valid)
                prior.blocks[path.front()/${pageSize}].clear();
        }
        for(auto i:path){__wi_emit(keyed?${tag.byId}:${tag.index},i);keyed=false;}
        __wi_emit(kind,size);
        for(const auto& word:out.scratch)__wi_emit(word.kind,word.value);
        return true;
    }
};
template<__wi_action A=__wi_full,int... Steps,class C>
static inline bool __wi_capture(const C& v,const void* result=nullptr) {
    static_assert(__wi_view<C>::collection);
    auto address=(__UINTPTR_TYPE__)__builtin_addressof(v);
    auto& prior=__wi_state(v);
    if(__wi_active==&prior)__wi_active=nullptr;
#if __WI_WATCH_WRITES
    if constexpr(A==__wi_full || A==__wi_erase || A==__wi_clear || A==__wi_pop || A==__wi_front_remove || A==__wi_tail || (A==__wi_insert && __wi_view<C>::random))
        __wi_expire(prior,A!=__wi_full);
#endif
    __wi_storage(v,prior);
    ${external ? 'if constexpr(A!=__wi_full)__wi_track_buffer(v,prior);' : ''}
    __wi_emit(${tag.root},address);
    __wi_emit(${tag.history},(__UINTPTR_TYPE__)__builtin_addressof(prior));
    if(prior.base && prior.stride) {
        __wi_emit(${tag.data},prior.base);
        __wi_emit(${tag.stride},sizeof(typename C::value_type));
    }
    if constexpr (A!=__wi_full) {
        __wi_edit edit{prior,result};
        const bool applied=edit.apply<A,Steps...>(v);
        prior.armed=false;
        prior.located=false;
        if(applied){
            __wi_emit(${tag.finish},0);
            return true;
        }
    }
    prior.positions.clear();prior.links.clear();prior.usable=true;
    prior.low=~__wi_addr(0);prior.high=0;
    __wi_writer out{&prior};
    out.read(v);
    prior.ready=true;
    // Do not interpret the recorder's own baseline walk as program reads.
    ${external ? 'if constexpr(A==__wi_full)__wi_track_buffer(v,prior);' : ''}
    __wi_emit(${tag.finish},0);
    return false;
}
template<class T> static inline void __wi_store(const T& value) {
    __wi_emit(${tag.alias},(__wi_addr)__builtin_addressof(value));
    __wi_emit(${tag.put},0);
    __wi_writer out{nullptr};
    out.depth=1;
    out.read(value);
    for(const auto& w:out.scratch)__wi_emit(w.kind,w.value);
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
template<__wi_action A=__wi_full,int... Steps,class... C>
static inline void __wi_changed(int id,const C&... roots) {
    (__wi_capture<A,Steps...>(roots),...);
    __wi_emit(id,0);
}
template<__wi_action A,class C,class T>
static inline const void* __wi_observed(const C& v,const T& x) {
    using V=__wi_view<C>;
    using It=typename C::iterator;
    if constexpr((A==__wi_insert || A==__wi_erase) && V::random && __is_same(T,It)){
        auto& h=__wi_state(v);
        h.pos=x-v.begin();
        h.located=true;
        return nullptr;
    }else if constexpr(A==__wi_insert && (V::ordered || V::mapped || V::linked || V::hashed || V::forward)){
        auto observe=[&](It it)->const void*{
            if(it==v.end())return nullptr;
            auto& h=__wi_state(v);
            bool added=true;
            if constexpr(!V::forward)added=v.size()==h.size+1;
            if(added){
                __wi_added(v,it);
                __wi_writer out{nullptr};
                out.depth=1;
                if constexpr(V::mapped){out.read(it->first);out.read(it->second);}
                else out.read(*it);
                h.addedWords.swap(out.scratch);
            }
            return (const void*)__wi_id(v,it);
        };
        if constexpr(__is_same(T,std::pair<It,bool>))return observe(x.first);
        else if constexpr(__is_same(T,It))return observe(x);
        return nullptr;
    }else return __builtin_addressof(x);
}
template<__wi_action A=__wi_full,int... Steps,class T,class... C>
static inline T& __wi_changed_ref(int id,T& value,const C&... roots) {
    bool incremental=true;
    ((incremental=__wi_capture<A,Steps...>(roots,__wi_observed<A>(roots,value)) && incremental),...);
    ${external ? 'if constexpr(A==__wi_read && __is_arithmetic(T))(__wi_track_element(roots,value),...);' : ''}
#if __WI_WATCH_WRITES && defined(_WIN32)
    // An external producer may have no store callback. Check just the
    // address returned by this accessor, without evaluating the index again.
    if constexpr(A==__wi_read && __is_arithmetic(T)){
        __wi_checked(value);
    }
#endif
    if constexpr (A==__wi_read && __wi_view<std::remove_cv_t<T>>::collection) {
        if(incremental){
            // This is the reference returned by the real accessor. No selector
            // is evaluated twice, including map subscripts that insert a row.
            auto& h=__wi_state(value);
#if __WI_WATCH_WRITES
            ((h.parent=&__wi_state(roots)),...);
#endif
            __wi_storage(value,h);
            ${external ? '__wi_track_buffer(value,h);' : ''}
            if constexpr(!__wi_view<std::remove_cv_t<T>>::forward)h.size=value.size();
            h.ready=true;
            ((__wi_state(roots).valid=0),...);
            __wi_emit(${tag.owner},(__wi_addr)__builtin_addressof(value));
            if(h.base && h.stride){
                __wi_emit(${tag.data},h.base);
                __wi_emit(${tag.stride},sizeof(typename T::value_type));
            }
            __wi_emit(${tag.child},(__wi_addr)__builtin_addressof(h));
        }
    }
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

function externalObservers(watch: boolean, threaded: boolean) {
	return `
#define __WI_WATCH_WRITES ${watch ? 1 : 0}
// At an opaque call boundary inspect only registered mutable destinations.
// The owner supplies the element type even if the function accepts void*.
// Never probe a buffer's capacity, a neighbouring allocation or an arbitrary
// pointer merely because its type looks like a possible output argument.
struct __wi_region {
    __wi_history* history;
    __wi_addr owner,begin,end;
    __wi_size stride;
    bool flat;
    void (*read)(__wi_writer&,__wi_addr);
};
static __WI_LOCAL std::map<__wi_addr,__wi_region> __wi_regions;
#if __WI_WATCH_WRITES
static __WI_LOCAL std::map<__wi_addr,__wi_region> __wi_retained;
#if defined(__wasm__)
extern "C" __wi_addr __wi_writes(int,__wi_addr,__wi_size)
    __attribute__((import_module("wasm_idle_step"),import_name("writes")));
#elif defined(_WIN32)
static __wi_addr __wi_writes(int,__wi_addr,__wi_size);
static void __wi_pages(__wi_addr,__wi_size,bool);
#endif
// Install a live interval with its element width. 3 exchanges the pending
// table with a frozen batch. 4 and 5 deliver an address and a copy of its
// observed bits. Updates arriving during delivery belong to the next batch.
static void __wi_resize_watch(const __wi_region& r,__wi_size size){
    if(!r.flat)return;
    __wi_writes(16+(int)r.stride,r.begin,size);
#if defined(_WIN32)
    __wi_pages(r.begin,size,true);
#endif
}
// Retire handles before any later opaque call can inspect a destroyed
// object, removed node, or a child whose position has been invalidated.
static void __wi_expire(__wi_history& h, bool keepBuffer){
    for(auto it=__wi_retained.begin();it!=__wi_retained.end();){
        auto* node=it->second.history;
        if(keepBuffer && node==&h && it->second.flat){++it;continue;}
        while(node && node!=&h)node=node->parent;
        if(!node){++it;continue;}
        __wi_regions.erase(it->first);
        __wi_resize_watch(it->second,0);
        it=__wi_retained.erase(it);
    }
}
static void __wi_forget(__wi_history& h){
    __wi_expire(h,false);
    h.parent=nullptr;
    if(h.registered){
        auto it=__wi_regions.find(h.registered);
        if(it!=__wi_regions.end() && it->second.history==&h)__wi_regions.erase(it);
        h.registered=0;
    }
}
// A watch covers a live buffer, including addresses before and after the
// pointer passed to the callee. Its lifetime ends at destruction or relocation.
struct __wi_lifetime {
    __wi_history& h;
    ~__wi_lifetime(){
        __wi_forget(h);
        h.ready=false;
    }
};

struct __wi_sample {
    unsigned long long bits;
    int source;
};
#if defined(_WIN32)
template<class T> static T& __wi_checked(T& value){
    if(!__wi_retained.empty())__wi_writes(1,(__wi_addr)__builtin_addressof(value),sizeof(T));
    return value;
}
#endif
static void __wi_poll(){
    if(__wi_retained.empty())return;
#if defined(_WIN32)
    for(const auto& pair:__wi_retained){
        const auto& r=pair.second;
        if(r.flat)__wi_pages(r.begin,r.end-r.begin,false);
    }
#endif
    __wi_writes(3,0,0);
    // Drain observations in insertion order, separately from the sorted
    // edit set below. A repeated store still belongs to the history.
    unsigned long long occurrence[3]={};
    while(auto a=__wi_writes(7,(__wi_addr)occurrence,sizeof(occurrence))){
        auto region=__wi_retained.upper_bound(a);
        if(region==__wi_retained.begin())continue;
        const auto& r=(--region)->second;
        if(!r.flat || a>=r.end || (a-r.begin)%r.stride)continue;
        __wi_emit(${tag.root},r.owner);
        __wi_emit(${tag.history},(__wi_addr)r.history);
        __wi_emit(${tag.writer},(double)occurrence[1]);
        if(occurrence[2])__wi_emit(${tag.elementOrder},(double)occurrence[2]);
        __wi_emit(${tag.journal},(a-r.begin)/r.stride);
        __wi_writer out{nullptr};
        out.depth=1;
        r.read(out,(__wi_addr)occurrence);
        for(const auto& word:out.scratch)__wi_emit(word.kind,word.value);
        __wi_emit(${tag.finish},0);
    }
    if(auto missed=__wi_writes(8,0,0))__wi_emit(${tag.missed},missed);
    std::map<__wi_addr,__wi_sample> samples;
    while(auto p=__wi_writes(4,0,0)){
        auto& item=samples[p];
        const auto flags=__wi_writes(5,(__wi_addr)&item.bits,0);
        item.source=(flags&4)?${tag.passive}:(flags&1)?${tag.verify}:${tag.sample};
        if(flags&2)__wi_emit(${tag.multiple},1);
    }
    for(auto it=samples.begin();it!=samples.end();){
        const auto address=it->first;
        auto region=__wi_retained.upper_bound(address);
        if(region==__wi_retained.begin()){++it;continue;}
        const auto& r=(--region)->second;
        if(!r.flat || address>=r.end || r.begin!=r.history->base || r.end!=r.history->limit ||
           (address-r.begin)%r.stride){++it;continue;}
        const auto source=it->second.source;
        r.history->valid=0;
        __wi_emit(${tag.root},r.owner);
        __wi_emit(${tag.history},(__wi_addr)r.history);
        __wi_emit(${tag.data},r.begin);
        __wi_emit(${tag.stride},r.stride);
        __wi_emit(source,(address-r.begin)/r.stride);
        __wi_writer out{nullptr};
        out.depth=1;
        auto p=address;
        do {
            r.read(out,(__wi_addr)&it->second.bits);
            for(auto& word:out.scratch)__wi_emit(word.kind,word.value);
            out.scratch.clear();
            p+=r.stride;
            ++it;
        }while(it!=samples.end() && it->first==p && p<r.end && it->second.source==source);
        __wi_emit(${tag.finish},0);
    }
}
#endif
template<class T> static void __wi_region_for(__wi_history& h,__wi_addr owner,__wi_addr p,__wi_size n,bool flat){
    if constexpr(__is_arithmetic(T) && sizeof(T)<=8){
        if(!p || !n)return;
        __wi_regions.insert_or_assign(p,__wi_region{&h,owner,p,p+n*sizeof(T),sizeof(T),flat,
          [](__wi_writer& out,__wi_addr a){std::remove_cv_t<T> copy;__builtin_memcpy(&copy,(const void*)a,sizeof(T));out.read(copy);}});
    }
}
template<class C> static void __wi_track_buffer(const C& v,__wi_history& h){
    if constexpr(__wi_view<C>::flat){
        if(h.registered && (h.registered!=h.base || v.empty())){
#if __WI_WATCH_WRITES
            auto old=__wi_retained.find(h.registered);
            if(old!=__wi_retained.end() && old->second.history==&h){
                __wi_resize_watch(old->second,0);
                __wi_retained.erase(old);
            }
#endif
            auto it=__wi_regions.find(h.registered);
            if(it!=__wi_regions.end() && it->second.history==&h)__wi_regions.erase(it);
        }
        __wi_region_for<typename C::value_type>(h,(__wi_addr)__builtin_addressof(v),h.base,v.size(),true);
        h.registered=h.base;
#if __WI_WATCH_WRITES
        ${
			threaded
				? `if(h.base && !v.empty()){
            auto live=__wi_regions.find(h.base);
            if(live!=__wi_regions.end() && live->second.history==&h &&
               __wi_retained.emplace(h.base,live->second).second)
                __wi_resize_watch(live->second,h.limit-h.base);
        }`
				: ''
		}
        auto retained=__wi_retained.find(h.base);
        if(retained!=__wi_retained.end() && retained->second.history==&h && retained->second.end!=h.limit){
            retained->second.end=h.limit;
            __wi_resize_watch(retained->second,h.limit-h.base);
        }
#endif
    }
}
template<class C,class T> static void __wi_track_element(const C& v,T& element){
    if constexpr(!__wi_view<C>::flat && __is_arithmetic(T)){
        auto& h=__wi_state(v);
        __wi_region_for<T>(h,(__wi_addr)__builtin_addressof(v),(__wi_addr)__builtin_addressof(element),1,false);
    }
}
struct __wi_external {
    struct snapshot {
        __wi_region region;
        __wi_addr first;
        std::vector<unsigned char> bytes;
    };
    int site,remaining;
    __wi_size length=1;
    bool bytes;
    std::vector<__wi_addr> pointers;
    std::vector<snapshot> saved;
    bool opaque;
    __wi_external(int id,int args,bool byteCount,bool unknown):site(id),remaining(args),bytes(byteCount),opaque(unknown){
        if(!args)ready();
    }
    void save(const __wi_region& r,__wi_addr first,__wi_size size){
        __wi_emit(${tag.probed},size/r.stride);
        saved.push_back({r,first,std::vector<unsigned char>(size)});
        __builtin_memcpy(saved.back().bytes.data(),(const void*)first,size);
    }
    void ready(){
        // Function arguments can be evaluated in either order.
        if((remaining && --remaining) || !length)return;
        for(auto addr:pointers){
            auto it=__wi_regions.upper_bound(addr);
            if(it==__wi_regions.begin())continue;
            auto r=(--it)->second;
            if(addr>=r.end)continue;
            if(r.flat && (r.begin!=r.history->base || r.end!=r.history->limit))continue;
#if __WI_WATCH_WRITES
            if(opaque){
                if(__wi_retained.insert_or_assign(r.begin,r).second)
                    __wi_resize_watch(r,r.end-r.begin);
#if defined(_WIN32)
                if(r.flat)__wi_writes(9,addr,0);
#endif
                continue;
            }
#endif
            auto first=addr-(addr-r.begin)%r.stride;
            const auto available=r.end-addr;
            const auto n=bytes?std::min(length,available):std::min(length,available/r.stride)*r.stride;
            if(!n)continue;
            auto size=((addr-first+n+r.stride-1)/r.stride)*r.stride;
            save(r,first,size);
        }
#if __WI_WATCH_WRITES
        if(opaque)for(auto& item:__wi_retained){
            const auto& r=item.second;
            if(!r.flat)save(r,r.begin,r.stride);
        }
#endif
    }
    template<class T> decltype(auto) arg(T&& value){
        using U=std::remove_reference_t<T>;
        if constexpr(std::is_pointer_v<U> || std::is_array_v<U>)pointers.push_back((__wi_addr)value);
        else if constexpr(__is_arithmetic(U))pointers.push_back((__wi_addr)__builtin_addressof(value));
        ready();
        return static_cast<T&&>(value);
    }
    template<class T> decltype(auto) count(T&& n){
        if constexpr(__is_integral(std::remove_reference_t<T>))length=n>0?(__wi_size)n:0;
        else length=0;
        ready();
        return static_cast<T&&>(n);
    }
    ~__wi_external(){
        for(auto& entry:saved){
            const auto& r=entry.region;
            if(r.flat && (r.history->base!=r.begin || r.history->limit!=r.end))continue;
            __wi_writer out{nullptr};
            out.depth=1;
            for(__wi_size i=0;i<entry.bytes.size();i+=r.stride){
                auto a=entry.first+i;
                if(!__builtin_memcmp(entry.bytes.data()+i,(const void*)a,r.stride))continue;
                if(out.scratch.empty()){
                    r.history->valid=0;
                    __wi_emit(${tag.root},r.owner);
                    __wi_emit(${tag.history},(__wi_addr)r.history);
                    if(r.flat){
                        __wi_emit(${tag.data},r.begin);
                        __wi_emit(${tag.stride},r.stride);
                    }
                }
                if(r.flat)__wi_emit(${tag.index},(a-r.begin)/r.stride);
                else __wi_emit(${tag.byId},a);
                r.read(out,a);
            }
            if(!out.scratch.empty()){
                __wi_emit(r.flat?${tag.scatter}:${tag.put},0);
                for(auto& word:out.scratch)__wi_emit(word.kind,word.value);
                __wi_emit(${tag.finish},0);
            }
        }
        if(site>=0)__wi_emit(site,0);
    }
};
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
// Each version is a root into the shared sequence. Only the direct edit
// metadata below is needed for comparing adjacent stops.
type Version = {
	name: Container;
	size: number;
	root: number;
	indices?: number[];
	shift?: number;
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
	ids?: number[];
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
export class CollectionPages extends Sequence<Row> {
	readonly versions: Version[] = [];
	readonly inline = new WeakMap<OperatorMember[], number>();
	readonly stats = {
		walks: 0,
		visited: 0,
		edits: 0,
		transmitted: 0,
		links: 0,
		splices: 0,
		stores: 0,
		probed: 0,
		candidates: 0,
		spans: 0,
		verified: 0,
		recovered: 0,
		multiWriter: 0,
		writes: 0,
		skippedWrites: 0,
		checked: 0,
		discovered: 0
	};
	hasPages = false;
	create(name: Container, size: number, blocks: number[], keys: number[] = []) {
		return this.versions.push({ name, size, root: this.fromBlocks(blocks, keys) }) - 1;
	}
	blockAt(ref: number, block: number) {
		return this.locate(this.versions[ref].root, block * pageSize).block;
	}
	row(ref: number, index: number) {
		const { block, offset } = this.locate(this.versions[ref].root, index);
		return this.blocks[block][offset];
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
		const head = Array.from({ length: Math.min(size, 6) }, (_, i) => this.row(ref, i));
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
	private version(base: number, root: number, meta: Partial<Version>) {
		const old = this.versions[base];
		if (root === old.root) return base;
		return (
			this.versions.push({ name: old.name, size: this.length(root), root, base, ...meta }) - 1
		);
	}
	private replace(ref: number, start: number, size: number, values: Row[], ids: number[] = []) {
		const old = this.versions[ref];
		if (size === old.size && values.length === 0) return ref;
		const root =
			size === old.size
				? this.change(old.root, new Map([[start, values[0]]]))
				: this.join(this.split(old.root, start)[0], this.insert(values, ids));
		return this.version(ref, root, {
			first: start,
			last: Math.max(start + values.length, size < old.size ? old.size : 0)
		});
	}
	splice(ref: number, at: number, size: number, values: Row[], ids: number[]) {
		const old = this.versions[ref];
		const removed = old.size + values.length - size;
		if (removed < 0 || at < 0 || at + removed > old.size) throw new Error('Invalid splice');
		const [left, rest] = this.split(old.root, at);
		const right = this.split(rest, removed)[1];
		const root = this.join(this.join(left, this.insert(values, ids)), right);
		this.stats.splices++;
		return this.version(ref, root, {
			first: at,
			last: Math.max(old.size, size),
			shift: size - old.size
		});
	}
	scatter(ref: number, path: number[], values: Row[]) {
		if (path.length !== values.length) throw new Error('Invalid store log');
		this.stats.stores += values.length;
		if (!values.length) return ref;
		const edits = new Map<number, Row>();
		path.forEach((index, i) => edits.set(index, values[i]));
		return this.version(ref, this.change(this.versions[ref].root, edits), {
			indices: path
				.slice()
				.sort((a, b) => a - b)
				.slice(0, 8)
		});
	}
	relink(ref: number, head: number, edges: Map<number, number>, values: Row[], ids: number[]) {
		if (!edges.size && !ids.length) return ref;
		const old = this.versions[ref];
		const root = this.reorder(old.root, head, edges, this.insert(values, ids), ids[0] ?? 0);
		this.stats.links += edges.size;
		const first = ids.length ? this.rank(root, ids[0]) : 0;
		return this.version(ref, root, {
			first,
			last: first + 8,
			shift: ids.length
		});
	}
	patch(
		ref: number,
		path: number[],
		kind: number,
		size: number,
		values: Row[],
		ids: number[] = []
	) {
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
			ref = this.replace(ref, start, size, values, ids);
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
			if (b.indices)
				return {
					before: b.indices.map((i) => item(this.row(oldRef, i), i)),
					after: b.indices.map((i) => item(this.row(newRef, i), i))
				};
			// Keyed rows keep their labels when shifted. Positional rows show
			// the before/after values of the first eight affected indices.
			if (b.shift !== undefined && ['map', 'set'].includes(containers[b.name].mode)) {
				const shift = b.shift;
				return {
					before: this.read(oldRef, b.first!, Math.max(0, Math.min(8, -shift))),
					after: this.read(newRef, b.first!, Math.max(0, Math.min(8, shift)))
				};
			}
			// A suffix is all additions or removals. Only the first eight
			// paths can appear in the change list, even after clear().
			const start = b.first!,
				count = Math.min(8, b.last! - start);
			return {
				before: this.read(oldRef, start, count),
				after: this.read(newRef, start, count)
			};
		}
		// One opaque call can write several disjoint arguments. Fold those
		// replacement paths before diffing so e.g. swap never scans all pages.
		const dirty = new Set<number>();
		let cursor = newRef;
		while (cursor !== oldRef) {
			const edit = this.versions[cursor];
			if (edit.base === undefined || edit.shift !== undefined || edit.size !== a.size) break;
			if (edit.indices) for (const index of edit.indices) dirty.add(index);
			else if (edit.first !== undefined && edit.last === edit.first + 1)
				dirty.add(edit.first);
			else break;
			cursor = edit.base;
		}
		if (cursor === oldRef) {
			const indices = [...dirty].sort((x, y) => x - y).slice(0, 8);
			return {
				before: indices.map((i) => item(this.row(oldRef, i), i)),
				after: indices.map((i) => item(this.row(newRef, i), i))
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
export function collectionReader(
	pages: CollectionPages,
	onWrite?: (
		type: Collection,
		address: number,
		index: number,
		writer: number,
		value: string | number,
		elementOrder: number
	) => void
) {
	let writer = 0,
		elementOrder = 0;
	let history = 0;
	const latest = new Map<number, number>();
	let savedBlocks = 0,
		savedVersions = 0,
		savedTables = 0;
	const stack: Node[] = [];
	const path: number[] = [];
	let delta = 0;
	const locations = new Map<number, { address: number; data: number; stride: number }>();
	// Each child handle identifies one live accessor, independently of the
	// immutable version stored in earlier frames. Node keys survive reordering.
	const parents = new Map<number, { parent: number; index: number; key?: number }>();
	const ids: number[] = [],
		edges = new Map<number, number>();
	let head = 0,
		from = 0,
		before: number | undefined,
		alias = false;
	let location = { address: 0, data: 0, stride: 0 };
	let address = 0,
		low = 0;
	let result:
		| {
				address: number;
				type: Collection;
				selected?: string;
				ancestors: ReturnType<typeof viewOf>[];
				view: { value: string; children: OperatorMember[] };
		  }
		| undefined;
	const byTag = new Map<number, Container>(names.map((n) => [containers[n].tag, n]));
	function publish(ref: number, selected?: string) {
		// Propagate a changed child up just its ancestor chain. Never mutate
		// the rows used by previous steps or walk the child's siblings.
		let current = history;
		let next = ref;
		let target = address;
		const ancestors: {
			address: number;
			type: Collection;
			view: { value: string; children: OperatorMember[] };
		}[] = [];
		// An outer std::array and its first child may have the same
		// address and display type. Publish the outer view last even on reads.
		while (address !== -1 && parents.has(current)) {
			const { parent, index, key } = parents.get(current)!;
			const root = latest.get(parent)!;
			const v = pages.versions[root];
			const i = key === undefined ? index : pages.rank(v.root, key);
			if (i < 0 || i >= v.size) break;
			const row = pages.row(root, i);
			const child = Array.isArray(row) ? row[1] : row;
			if (typeof child !== 'object' || child.ref !== latest.get(current)) break;
			const atom = { ref: next, size: pages.versions[next].size, value: pages.preview(next) };
			const updated =
				next === child.ref ? root : pages.patch(root, [i], tag.put, 0, [atom]).ref;
			latest.set(current, next);
			ancestors.push(viewOf(next, target));
			next = updated;
			current = parent;
			target = locations.get(parent)!.address;
		}
		if (address !== -1) {
			latest.set(current, next);
			if (!alias) locations.set(history, location);
		}
		result = { ...viewOf(next, target), selected, ancestors };
	}
	function viewOf(ref: number, address: number) {
		const { name, size } = pages.versions[ref];

		const children: OperatorMember[] =
			size > inlineSize
				? [{ name: 'size', value: size, page: ref }]
				: [{ name: 'size', value: size }, ...pages.read(ref, 0, size)];
		if (size <= inlineSize) pages.inline.set(children, ref);
		if (address !== -1 && (size > inlineSize || children.some((row) => row.children)))
			pages.hasPages = true;
		return {
			address,
			type: ('std::' + name) as Collection,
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
		const ref = same ? old : pages.create(name, size, blocks, parent ? node.ids : ids);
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
		if (kind === tag.root || kind === tag.result || kind === tag.alias) {
			ids.length = 0;
			edges.clear();
			before = undefined;
			head = 0;
			alias = kind === tag.alias;
			location = { address: value, data: 0, stride: 0 };
			address = kind === tag.root ? value : -1;
			savedBlocks = pages.blocks.length;
			savedVersions = pages.versions.length;
			savedTables = pages.tables.length;
			delta = 0;
			path.length = stack.length = 0;
			result = undefined;
			if (alias) {
				for (const [key, loc] of locations) {
					const base = latest.get(key)!;
					const v = pages.versions[base];
					const index = loc.stride
						? (value - loc.data) / loc.stride
						: pages.rank(v.root, value);
					if (!Number.isInteger(index) || index < 0 || index >= v.size) continue;
					history = key;
					address = loc.address;
					path.push(index);
					break;
				}
			}
			return;
		}
		if (kind === tag.writer) {
			writer = value;
			elementOrder = 0;
			return;
		}
		if (kind === tag.elementOrder) {
			elementOrder = value;
			return;
		}
		if (kind === tag.missed) {
			pages.stats.skippedWrites += value;
			return;
		}
		if (kind === tag.multiple) {
			pages.stats.multiWriter += value;
			return;
		}
		if (kind === tag.probed) {
			pages.stats.probed += value;
			return;
		}
		if (alias && !path.length) return;
		if (kind === tag.data) {
			location.data = value;
			return;
		}
		if (kind === tag.stride) {
			location.stride = value;
			return;
		}
		if (kind === tag.nestedId) {
			const current = stack.at(-1)!;
			(current.ids ??= []).push(value);
			return;
		}
		if (kind === tag.owner) {
			location = { address: value, data: 0, stride: 0 };
			return;
		}
		if (kind === tag.child) {
			const base = latest.get(history)!;
			const v = pages.versions[base];
			const keyed =
				containers[v.name].mode === 'map' ||
				['list', 'forward_list', 'deque'].includes(v.name);
			const index = keyed ? pages.rank(v.root, location.address) : path[0];
			if (index >= 0 && index < v.size && value !== history) {
				const row = pages.row(base, index);
				const atom = Array.isArray(row) ? row[1] : row;
				if (typeof atom === 'object') {
					parents.set(value, {
						parent: history,
						index,
						key: keyed ? location.address : undefined
					});
					latest.set(value, atom.ref);
					locations.set(value, location);
				}
			}
			return;
		}
		if (kind === tag.identity) {
			ids.push(value);
			return;
		}
		if (kind === tag.before) {
			before = value;
			return;
		}
		if (kind === tag.head) {
			head = value;
			return;
		}
		if (kind === tag.from) {
			from = value;
			return;
		}
		if (kind === tag.to) {
			edges.set(from, value);
			return;
		}
		if (kind === tag.byId) {
			const index = pages.rank(pages.versions[latest.get(history)!].root, value);
			if (index < 0) throw new Error('Unknown collection element');
			path.push(index);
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
		if (
			kind === tag.access ||
			kind === tag.put ||
			kind === tag.tail ||
			kind === tag.splice ||
			kind === tag.scatter ||
			kind === tag.sample ||
			kind === tag.verify ||
			kind === tag.journal ||
			kind === tag.passive ||
			kind === tag.order
		) {
			delta = kind;
			// Synthetic parent lets the ordinary token decoder handle a nested
			// replacement or multiple appended values without a second parser.
			const base = latest.get(history);
			const mode =
				(kind === tag.splice || kind === tag.order || kind === tag.tail) &&
				!path.length &&
				base !== undefined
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
				let patch: { ref: number; selected?: string };
				const old = pages.versions[base];
				if (delta === tag.journal) {
					const item = payload.rows[0];
					if (
						payload.rows.length !== 1 ||
						(typeof item !== 'string' && typeof item !== 'number')
					)
						throw new Error('Bad write value');
					pages.stats.writes++;
					onWrite?.(
						('std::' + old.name) as Collection,
						address,
						payload.size,
						writer,
						item,
						elementOrder
					);
					return;
				}
				if (delta === tag.splice || delta === tag.order) {
					const at =
						before === undefined
							? path[0]
							: before === 0
								? old.size
								: pages.rank(old.root, before);
					const ref =
						delta === tag.splice
							? pages.splice(base, at, payload.size, payload.rows, ids)
							: pages.relink(base, head, edges, payload.rows, ids);
					if (pages.versions[ref].size !== payload.size)
						throw new Error('Mismatched collection size');
					const entry = payload.rows[0];
					patch = {
						ref,
						selected:
							Array.isArray(entry) && typeof entry[1] === 'object'
								? entry[1].value
								: undefined
					};
				} else if (delta === tag.sample || delta === tag.verify || delta === tag.passive) {
					const start = payload.size;
					if (
						!Number.isSafeInteger(start) ||
						start < 0 ||
						start + payload.rows.length > old.size
					)
						throw new Error('Invalid observed write');
					if (delta === tag.passive) pages.stats.checked += payload.rows.length;
					else if (delta === tag.verify) pages.stats.verified += payload.rows.length;
					else pages.stats.candidates += payload.rows.length;
					pages.stats.spans++;
					const changed: Row[] = [];
					for (const [i, row] of payload.rows.entries()) {
						if (Object.is(pages.row(base, start + i), row)) continue;
						path.push(start + i);
						changed.push(row);
					}
					if (delta === tag.passive) pages.stats.discovered += changed.length;
					if (delta === tag.verify) pages.stats.recovered += changed.length;
					payload.rows = changed;
					patch = { ref: pages.scatter(base, path, changed) };
				} else if (delta === tag.scatter)
					patch = { ref: pages.scatter(base, path, payload.rows) };
				else patch = pages.patch(base, path, delta, payload.size, payload.rows, ids);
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
