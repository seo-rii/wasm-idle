// Windows x64 only. Observe stores to this thread's own data mapping.
// The page mode needs one writer. Word mode supports shared pages. No user
// callbacks, heap allocation, or JS execution inside an exception handler.
#pragma once
#include <windows.h>
#include <cstdint>
#include <cstddef>

#include "operator-word-watch.h"

namespace operator_debug {
class PageWatch final {
    static constexpr size_t page = 4096;
    static constexpr DWORD trap = 0x100;
    // Registration is infrequent. There is no lock in the fault handler
    // or across the original instruction. A worker owns its private view.
    static inline SRWLOCK registry = SRWLOCK_INIT;
    struct Registration {
        Registration() { AcquireSRWLockExclusive(&registry); }
        ~Registration() { ReleaseSRWLockExclusive(&registry); }
    };
    static inline thread_local PageWatch* current = nullptr;
    static inline thread_local PageWatch* stepping = nullptr;
    static inline PageWatch* active = nullptr;
    static inline void* handler = nullptr;
    PageWatch* next = nullptr;
    PageWatch* localNext = nullptr;
    unsigned char* base = nullptr;
    void* allocation = nullptr;
    size_t limit = 0, first = 0, extent = 0;
    const Span* spans = nullptr;
    size_t count = 0;
    Sink sink = nullptr;
    void* userdata = nullptr;
    bool registered = false, failed = false, words = false, scalar = false;
    WordWatch selected;
    size_t at = 0, lo = 0, hi = 0, start = 0, size = 0;
    // One contiguous scalar or SIMD store plus both boundary elements.
    unsigned char before[7 + 64 + 7];

    bool protect(size_t off, size_t bytes, DWORD mode) noexcept {
        DWORD old = 0;
        return VirtualProtect(base + off, bytes, mode, &old) != FALSE;
    }
    size_t lower(size_t off) const noexcept {
        size_t left = 0, right = count;
        while (left < right) {
            const size_t mid = left + (right - left) / 2;
            if (spans[mid].end <= off) left = mid + 1;
            else right = mid;
        }
        return left;
    }
    bool watches(size_t aligned) const noexcept {
        size_t i = lower(aligned);
        return i < count && spans[i].begin < aligned + page;
    }
    // Compare page runs, not the bounding boxes of sparse registrations.
    // Leave a page between owners: one unaligned instruction must not
    // require two independent fault handlers to disarm neighboring pages.
    bool conflicts(const PageWatch& other) const noexcept {
        if (allocation != other.allocation) return false;
        size_t i = 0, j = 0;
        const auto a = reinterpret_cast<uintptr_t>(base);
        const auto b = reinterpret_cast<uintptr_t>(other.base);
        while (i < count && j < other.count) {
            const auto& left = spans[i];
            const auto& right = other.spans[j];
            if (((a + left.end + page - 1) & ~(page - 1)) < ((b + right.begin) & ~(page - 1))) ++i;
            else if (((b + right.end + page - 1) & ~(page - 1)) < ((a + left.begin) & ~(page - 1))) ++j;
            else return true;
        }
        return false;
    }
    size_t runEnd(size_t& i, size_t through) const noexcept {
        size_t end;
        do {
            end = (spans[i++].end + page - 1) & ~(page - 1);
        } while (i < through && (spans[i].begin & ~(page - 1)) <= end);
        return end;
    }
    // Query one region per coalesced run. A gap can belong to another
    // observer, or be inaccessible. Never probe it to validate the run.
    bool writable(DWORD kind) noexcept {
        MEMORY_BASIC_INFORMATION info{};
        if (!VirtualQuery(base, &info, sizeof(info)) || info.Type != kind ||
            info.State != MEM_COMMIT || !info.AllocationBase) return false;
        allocation = info.AllocationBase;
        for (size_t i = 0; i < count;) {
            const size_t begin = spans[i].begin & ~(page - 1);
            const size_t end = runEnd(i, count);
            if (!VirtualQuery(base + begin, &info, sizeof(info)) ||
                info.AllocationBase != allocation || info.BaseAddress != base + begin ||
                info.Type != kind || info.State != MEM_COMMIT ||
                info.Protect != PAGE_READWRITE || end - begin > info.RegionSize) return false;
        }
        return true;
    }
    bool setRanges(DWORD mode, size_t through) noexcept {
        bool ok = true;
        for (size_t i = 0; i < through;) {
            const size_t prior = i, begin = spans[i].begin & ~(page - 1);
            const size_t end = runEnd(i, through);
            if (protect(begin, end - begin, mode)) continue;
            if (mode == PAGE_READONLY) {
                setRanges(PAGE_READWRITE, prior);
                return false;
            }
            ok = false;
        }
        return ok;
    }
    static LONG CALLBACK fault(EXCEPTION_POINTERS* info) noexcept {
        PageWatch* self = current;
        if (!self) return EXCEPTION_CONTINUE_SEARCH;
        EXCEPTION_RECORD& ex = *info->ExceptionRecord;
        CONTEXT& regs = *info->ContextRecord;
        if (ex.ExceptionCode == EXCEPTION_SINGLE_STEP && self->words &&
            self->selected.handle(regs, self->base, self->sink, self->userdata))
            return EXCEPTION_CONTINUE_EXECUTION;
        if (ex.ExceptionCode == EXCEPTION_SINGLE_STEP && stepping) {
            self = stepping;
            regs.EFlags &= ~trap;
            stepping = nullptr;
            if (!self->protect(self->start, self->size, PAGE_READONLY)) self->failed = true;
            self->collect();
            return EXCEPTION_CONTINUE_EXECUTION;
        }
        if (self->words || ex.ExceptionCode != EXCEPTION_ACCESS_VIOLATION || ex.NumberParameters < 2 ||
            ex.ExceptionInformation[0] != 1 || (regs.EFlags & trap) || stepping)
            return EXCEPTION_CONTINUE_SEARCH;
        size_t off;
        for (;;) {
            off = ex.ExceptionInformation[1] - reinterpret_cast<uintptr_t>(self->base);
            if (off >= self->first && off < self->first + self->extent &&
                self->watches(off & ~(page - 1))) break;
            self = self->localNext;
            if (!self) return EXCEPTION_CONTINUE_SEARCH;
        }
        self->at = off;
        self->start = off & ~(page - 1);
        // Temporarily allow a straddling store on its second page only
        // when that page belongs to this observer.
        self->size = off + 64 > self->start + page &&
            self->watches(self->start + page) ? 2 * page : page;
        if (self->scalar) {
            // The writer promised one aligned element per instruction.
            // Looking at adjacent bytes here could attribute a concurrent
            // write through another mapped alias to this thread.
            self->size = page;
            if (!self->protect(self->start, page, PAGE_READWRITE))
                return EXCEPTION_CONTINUE_SEARCH;
            stepping = self;
            regs.EFlags |= trap;
            return EXCEPTION_CONTINUE_EXECUTION;
        }
        self->lo = off >= 7 ? off - 7 : 0;
        self->hi = off + 71 < self->limit ? off + 71 : self->limit;
        // Never sample an unrelated or inaccessible neighboring page.
        if (self->lo < self->start && !self->watches(self->start - page))
            self->lo = self->start;
        if (self->hi > self->start + page && !self->watches(self->start + page))
            self->hi = self->start + page;
        // Include the complete element containing an unaligned or subword write.
        for (size_t i = self->lo; i < self->hi; ++i) self->before[i-self->lo] = self->base[i];
        if (!self->protect(self->start, self->size, PAGE_READWRITE))
            return EXCEPTION_CONTINUE_SEARCH;
        stepping = self;
        regs.EFlags |= trap;
        return EXCEPTION_CONTINUE_EXECUTION;
    }
    void collect() noexcept {
        const size_t index = lower(at);
        if (scalar) {
            if (index == count || at < spans[index].begin) return;
            const auto& r = spans[index];
            if ((at-r.begin) % r.width) {
                failed = true;
                return;
            }
            sink(userdata, at, r.width, readWord(base+at, r.width));
            return;
        }
        for (size_t i = index; i < count && spans[i].begin < at + 64; ++i) {
            const auto& r = spans[i];
            size_t p = at <= r.begin ? r.begin : at - (at - r.begin) % r.width;
            for (; p < r.end && p < at + 64; p += r.width) {
                uint64_t value = 0;
                bool changed = false;
                for (size_t j = 0; j < r.width; ++j) {
                    const unsigned char b = base[p+j];
                    changed |= b != before[p+j-lo];
                    value |= uint64_t(b) << (j*8);
                }
                if (changed || (p <= at && at < p + r.width))
                    sink(userdata, p, r.width, value);
            }
        }
    }

public:
    PageWatch() = default;
    PageWatch(const PageWatch&) = delete;
    PageWatch& operator=(const PageWatch&) = delete;
    ~PageWatch() { close(); }

    bool open(void* data, size_t length, DWORD kind, const Span* regions, size_t n,
              Sink report, void* context, bool sharedWords = false,
              bool alignedScalarStores = false) noexcept {
        if (registered || !data || !report || !length || length > SIZE_MAX - 2*page ||
            (reinterpret_cast<uintptr_t>(data) & (page - 1)) || !regions || !n ||
            (kind != MEM_MAPPED && kind != MEM_PRIVATE)) return false;
        for (size_t i = 0; i < n; ++i) {
            const auto& r = regions[i];
            if (r.begin >= r.end || r.end > length || (i && regions[i-1].end > r.begin) ||
                !r.width || r.width > 8 || (r.width & (r.width - 1)) ||
                (r.end - r.begin) % r.width ||
                (alignedScalarStores && (sharedWords || (r.begin % r.width)))) return false;
        }
        if (current && (sharedWords || current->words)) return false;
        words = sharedWords;
        scalar = alignedScalarStores;
        base = static_cast<unsigned char*>(data);
        limit = length;
        spans = regions;
        count = n;
        first = regions[0].begin & ~(page-1);
        extent = ((regions[n-1].end + page-1) & ~(page-1)) - first;
        // Refuse code, guard pages, private copies of a mapped section, or
        // another reservation. Never change protections of unrelated data.
        Registration registration;
        if (!writable(kind)) return false;
        // VirtualQuery can see a temporarily writable page while another
        // thread is stepping an instruction. Check its registration too.
        for (PageWatch* w = active; w; w = w->next)
            if ((!words || !w->words) && conflicts(*w)) return false;
        sink = report;
        userdata = context;
        failed = false;
        if (!handler) handler = AddVectoredExceptionHandler(1, fault);
        if (!handler) return false;
        if (!(words ? selected.open(base, spans, count) : setRanges(PAGE_READONLY, count))) {
            if (!active && RemoveVectoredExceptionHandler(handler)) handler = nullptr;
            return false;
        }
        next = active;
        active = this;
        localNext = current;
        current = this;
        registered = true;
        return true;
    }
    bool close() noexcept {
        if (!registered) return !failed;
        Registration registration;
        PageWatch** local = &current;
        while (*local && *local != this) local = &(*local)->localNext;
        if (!*local) return false; // The owning thread must release the view.
        if (!(words ? selected.close() : setRanges(PAGE_READWRITE, count)) || stepping == this)
            failed = true;
        if (stepping == this) stepping = nullptr;
        *local = localNext;
        localNext = nullptr;
        PageWatch** link = &active;
        while (*link && *link != this) link = &(*link)->next;
        if (*link) *link = next;
        next = nullptr;
        registered = false;
        if (!active) {
            if (RemoveVectoredExceptionHandler(handler)) handler = nullptr;
            else failed = true;
        }
        return !failed;
    }
};
} // namespace operator_debug
