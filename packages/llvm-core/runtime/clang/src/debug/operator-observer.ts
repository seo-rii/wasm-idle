// Runtime helpers for Clang's trace-stores instrumentation. Only user
// operations explicitly armed by the AST planner collect write addresses.
export const observer = `
#include <algorithm>
#include <optional>
#include <type_traits>
using __wi_addr=__UINTPTR_TYPE__;
using __wi_size=__SIZE_TYPE__;
struct __wi_edge { __wi_addr id,next; };
struct __wi_tracking {
    std::unordered_map<__wi_addr,__wi_edge> links;
    std::unordered_map<__wi_addr,__wi_size> positions;
    std::unordered_map<__wi_addr,unsigned long long> dirty;
    __wi_addr base=0, limit=0, low=~__wi_addr(0), high=0;
    __wi_size stride=0, pos=0, size=0, linkOffset=0;
    __wi_addr before=0, added=0;
    bool usable=true, located=false, armed=false, ready=false;
    __wi_size valid=0;
    void include(__wi_addr a) {
        if(a<low)low=a;
        if(a>high)high=a;
    }
};
static __wi_tracking* __wi_active=nullptr;
#define __WI_PLAIN __attribute__((no_sanitize("coverage")))
static __WI_PLAIN void __wi_mark_store(void* ptr,__wi_size width) {
    auto* h=__wi_active;
    if(!h)return;
    auto a=(__wi_addr)ptr;
    if(h->base && (a<h->base || a>=h->limit))return;
    if(!h->base && (a<h->low || a>h->high))return;
    // Coverage also instruments the STL used by this recorder.
    __wi_active=nullptr;
    if(h->stride){
        for(auto p=a;p<a+width;p+=h->stride){
            auto start=h->base?p-(p-h->base)%h->stride:p;
            if(!h->base && !h->positions.count(start))continue;
            if(start>=h->limit && h->base)break;
            if(!h->dirty.count(start)){
                unsigned long long bits=0;
                __builtin_memcpy(&bits,(const void*)start,h->stride);
                h->dirty.emplace(start,bits);
            }
        }
    }else if(width==sizeof(__wi_addr) && h->links.count(a-h->linkOffset)){
        __wi_addr old=0;
        __builtin_memcpy(&old,ptr,sizeof(old));
        h->dirty.emplace(a-h->linkOffset,old);
    }
    __wi_active=h;
}
#define __WI_STORE(N) extern "C" __WI_PLAIN void __sanitizer_cov_store##N(void* p){ __wi_mark_store(p,N); }
__WI_STORE(1) __WI_STORE(2) __WI_STORE(4) __WI_STORE(8) __WI_STORE(16)
#undef __WI_STORE
#undef __WI_PLAIN

// In the bundled libc++ and release MSVC STL, forward iteration of a hash
// table or a linked list follows the node's leading next pointer. Check that
// representation against actual iterator advancement before using a link.
template<class It> static __wi_addr __wi_node(const It& it) {
    __wi_addr p=0;
#if defined(_LIBCPP_VERSION) || (defined(_MSVC_STL_VERSION) && !_ITERATOR_DEBUG_LEVEL)
    if constexpr(sizeof(It)==sizeof(p) && __is_trivially_copyable(It))
        __builtin_memcpy(&p,&it,sizeof(p));
#endif
    return p;
}
static __wi_addr __wi_next(__wi_addr node){
    __wi_addr next=0;
    __builtin_memcpy(&next,(const void*)node,sizeof(next));
    return next;
}
template<class C,class It> static __wi_addr __wi_id(const C& v,const It& it){
    if(it==v.end())return 0;
    if constexpr(__wi_view<C>::mapped)return (__wi_addr)__builtin_addressof(it->second);
    else return (__wi_addr)__builtin_addressof(*it);
}
template<class C,class It> static __wi_addr __wi_register(__wi_tracking& h,const C& v,It it) {
    using V=__wi_view<C>;
    auto id=__wi_id(v,it);
    if constexpr(V::chain){
#if defined(_LIBCPP_VERSION)
        if constexpr(V::linked)h.linkOffset=sizeof(__wi_addr);
#endif
        auto node=__wi_node(it);
        auto next=it;
        ++next;
        if(!node || __wi_next(node+h.linkOffset)!=__wi_node(next))h.usable=false;
        else {
            h.include(node+h.linkOffset);
            h.links[node]={id,__wi_node(next)};
        }
    }
    return id;
}
`;

export const observation = `
// A random-access adapter keeps std::sort instantiated in the observed TU.
// In particular, libc++ otherwise dispatches int* to prebuilt, uninstrumented
// routines. References, values and the comparator are the program's own.
template<class I> struct __wi_iterator {
    using traits=std::iterator_traits<I>;
    using value_type=typename traits::value_type;
    using difference_type=typename traits::difference_type;
    using pointer=typename traits::pointer;
    using reference=typename traits::reference;
    using iterator_category=std::random_access_iterator_tag;
    I i,origin;
    reference at(I it)const{
        // Deque addresses can move after insertion. Learn their current
        // rank on dereference instead of walking all segments before sort.
        auto* h=__wi_active;
        if(h && !h->base && h->stride) {
            __wi_active=nullptr;
            auto a=(__wi_addr)__builtin_addressof(*it);
            h->include(a);
            h->positions[a]=it-origin;
            __wi_active=h;
        }
        return *it;
    }
    reference operator*()const{return at(i);}
    reference operator[](difference_type n)const{return at(i+n);}
    __wi_iterator& operator++(){++i;return *this;}
    __wi_iterator& operator--(){--i;return *this;}
    __wi_iterator operator++(int){auto x=*this;++i;return x;}
    __wi_iterator operator--(int){auto x=*this;--i;return x;}
    __wi_iterator& operator+=(difference_type n){i+=n;return *this;}
    __wi_iterator& operator-=(difference_type n){i-=n;return *this;}
    __wi_iterator operator+(difference_type n)const{return {i+n,origin};}
    __wi_iterator operator-(difference_type n)const{return {i-n,origin};}
    friend __wi_iterator operator+(difference_type n,__wi_iterator it){return it+n;}
    difference_type operator-(__wi_iterator b)const{return i-b.i;}
    bool operator==(__wi_iterator b)const{return i==b.i;}
    bool operator!=(__wi_iterator b)const{return i!=b.i;}
    bool operator<(__wi_iterator b)const{return i<b.i;}
    bool operator>(__wi_iterator b)const{return i>b.i;}
    bool operator<=(__wi_iterator b)const{return i<=b.i;}
    bool operator>=(__wi_iterator b)const{return i>=b.i;}
};
template<class C,class I> static auto __wi_iter(C& root,I it) {
    using T=typename std::iterator_traits<I>::value_type;
    using V=__wi_view<C>;
    if constexpr(!V::random || (!V::flat && !__is_same(I,typename C::iterator)) ||
                 !std::is_base_of_v<std::random_access_iterator_tag,typename std::iterator_traits<I>::iterator_category>){
        if(__wi_active)__wi_active->armed=false;
        return it;
    }else if constexpr (__is_arithmetic(T)&&!__is_same(T,bool)) {
        if constexpr(__is_same(I,typename C::iterator))return __wi_iterator<I>{it,root.begin()};
        else return __wi_iterator<I>{it,it};
    }
    else return it;
}
template<class C> static auto& __wi_state(const C& v) {
    return __wi_histories<C>[(__wi_addr)__builtin_addressof(v)];
}
template<class C> static void __wi_storage(const C& v,__wi_tracking& h) {
    using V=__wi_view<C>;
    using T=typename C::value_type;
    h.base=h.limit=h.stride=0;
    if constexpr(V::flat){
        h.base=(__wi_addr)v.data();
        h.limit=h.base+v.size()*sizeof(T);
    }
    if constexpr(V::random && (__is_arithmetic(T)||__is_enum(T)) && sizeof(T)<=8 && !V::bits)
        h.stride=sizeof(T);
}
template<class C> struct __wi_watch {
    __wi_tracking* previous;
    __wi_tracking& state;
    explicit __wi_watch(const C& v):previous(__wi_active),state(__wi_state(v)){
        state.dirty.clear();
        state.armed=true;
        __wi_active=&state;
    }
    ~__wi_watch(){ if(__wi_active==&state)__wi_active=previous; }
};
template<class C> __wi_watch(const C&)->__wi_watch<C>;

// A second lookup must not invoke arbitrary user comparators or hashers.
template<class C> static constexpr bool __wi_builtin_key(){
    using K=typename C::key_type;
    if constexpr(!__is_arithmetic(K)&&!__is_same(K,std::string))return false;
    else if constexpr(__wi_view<C>::hashed)
        return __is_same(typename C::hasher,std::hash<K>) && __is_same(typename C::key_equal,std::equal_to<K>);
    else return __is_same(typename C::key_compare,std::less<K>) || __is_same(typename C::key_compare,std::greater<K>);
}
// Only keep a copy for keys with ordinary value semantics. The original
// subscript converts its argument once, including a side-effecting key.
template<int I,class C> static std::optional<typename C::key_type> __wi_key_slot;
template<int I,class C,class K> static decltype(auto) __wi_key(const C&,K&& key){
    using Key=typename C::key_type;
    if constexpr(__wi_builtin_key<C>()){
        if constexpr(__is_same(std::decay_t<K>,Key)){
            __wi_key_slot<I,C>.emplace(key);
            return static_cast<K&&>(key);
        }else{
            Key tmp(static_cast<K&&>(key));
            __wi_key_slot<I,C>.emplace(tmp);
            return tmp;
        }
    }else return static_cast<K&&>(key);
}
template<class C,class It> static void __wi_added(const C& v,It it){
    auto& h=__wi_state(v);
    if(it==v.end())return;
    h.added=__wi_register(h,v,it);
    h.before=__wi_id(v,++it);
    h.located=true;
}
template<class C> static void __wi_unlink_end(const C& v,bool front) {
    if constexpr(__wi_view<C>::linked || __wi_view<C>::forward){
        auto it=v.begin();
        if constexpr(__wi_view<C>::linked)if(!front){it=v.end();--it;}
        __wi_state(v).links.erase(__wi_node(it));
    }
}
template<class C,class Arg> static decltype(auto) __wi_erase_at(const C& v,Arg&& x){
    auto& h=__wi_state(v);
    using V=__wi_view<C>;
    using It=typename C::const_iterator;
    h.located=false;
    if constexpr(V::random){
        if constexpr(std::is_convertible_v<Arg,__wi_size>){
            h.pos=(__wi_size)x;
            h.located=true;
        }
    }else if constexpr(V::mapped || V::ordered || V::hashed || V::linked || V::forward){
        auto save=[&](It it){
            if(it==v.end())return;
            h.before=__wi_id(v,it);
            if constexpr(V::chain)h.links.erase(__wi_node(it));
            h.located=true;
        };
        if constexpr(std::is_convertible_v<Arg,It>) {
            It first=x;
            if constexpr(V::forward)++first;
            save(first);
        }
        else if constexpr(V::ordered || V::hashed){
            if constexpr(__wi_builtin_key<C>())save(v.find(x));
        }
    }
    return static_cast<Arg&&>(x);
}
`;
