// Windows x64 only. Observe stores to this thread's own data mapping.
// The mapping must have one writer while this object is active. No user
// callbacks, heap allocation, or JS execution inside an exception handler.
#pragma once
#include <windows.h>
#include <cstdint>
#include <cstddef>

namespace operator_debug {
struct Span {
    size_t begin, end, width;
};
using Sink = void (*)(void*, size_t, size_t, uint64_t) noexcept;

class PageWatch final {
    static constexpr size_t page = 4096;
    static constexpr DWORD trap = 0x100;
    static inline volatile LONG busy = 0;
    static inline thread_local PageWatch* current = nullptr;
    unsigned char* base = nullptr;
    size_t limit = 0, first = 0, extent = 0;
    const Span* spans = nullptr;
    size_t count = 0;
    Sink sink = nullptr;
    void* userdata = nullptr;
    void* handler = nullptr;
    bool step = false, failed = false;
    size_t at = 0, lo = 0, hi = 0, start = 0, size = 0;
    // One contiguous scalar or SIMD store plus both boundary elements.
    unsigned char before[7 + 64 + 7];

    bool protect(size_t off, size_t bytes, DWORD mode) noexcept {
        DWORD old = 0;
        return VirtualProtect(base + off, bytes, mode, &old) != FALSE;
    }
    static LONG CALLBACK fault(EXCEPTION_POINTERS* info) noexcept {
        PageWatch* self = current;
        if (!self) return EXCEPTION_CONTINUE_SEARCH;
        EXCEPTION_RECORD& ex = *info->ExceptionRecord;
        CONTEXT& regs = *info->ContextRecord;
        if (ex.ExceptionCode == EXCEPTION_SINGLE_STEP && self->step) {
            regs.EFlags &= ~trap;
            self->step = false;
            if (!self->protect(self->start, self->size, PAGE_READONLY)) self->failed = true;
            self->collect();
            return EXCEPTION_CONTINUE_EXECUTION;
        }
        if (ex.ExceptionCode != EXCEPTION_ACCESS_VIOLATION || ex.NumberParameters < 2 ||
            ex.ExceptionInformation[0] != 1 || (regs.EFlags & trap) || self->step)
            return EXCEPTION_CONTINUE_SEARCH;
        const auto off = ex.ExceptionInformation[1] - reinterpret_cast<uintptr_t>(self->base);
        if (off < self->first || off >= self->first + self->extent)
            return EXCEPTION_CONTINUE_SEARCH;
        self->at = off;
        self->start = off & ~(page - 1);
        // Include a possible second page of a straddling store.
        self->size = off + 64 > self->start + page &&
            self->start + page < self->first + self->extent ? 2 * page : page;
        self->lo = off >= 7 ? off - 7 : 0;
        self->hi = off + 71 < self->limit ? off + 71 : self->limit;
        // Read only bytes belonging to this allocation, including the
        // complete element containing an unaligned or subword write.
        for (size_t i = self->lo; i < self->hi; ++i) self->before[i-self->lo] = self->base[i];
        if (!self->protect(self->start, self->size, PAGE_READWRITE))
            return EXCEPTION_CONTINUE_SEARCH;
        self->step = true;
        regs.EFlags |= trap;
        return EXCEPTION_CONTINUE_EXECUTION;
    }
    void collect() noexcept {
        size_t left = 0, right = count;
        while (left < right) {
            const size_t mid = left + (right - left) / 2;
            if (spans[mid].end <= at) left = mid + 1;
            else right = mid;
        }
        for (size_t i = left; i < count && spans[i].begin < at + 64; ++i) {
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
              Sink report, void* context) noexcept {
        if (handler || !data || !report || !length || length > SIZE_MAX - 2*page ||
            (reinterpret_cast<uintptr_t>(data) & (page - 1)) || !regions || !n ||
            (kind != MEM_MAPPED && kind != MEM_PRIVATE)) return false;
        for (size_t i = 0; i < n; ++i) {
            const auto& r = regions[i];
            if (r.begin >= r.end || r.end > length || (i && regions[i-1].end > r.begin) ||
                !r.width || r.width > 8 || (r.width & (r.width - 1)) ||
                (r.end - r.begin) % r.width) return false;
        }
        base = static_cast<unsigned char*>(data);
        limit = length;
        spans = regions;
        count = n;
        first = regions[0].begin & ~(page-1);
        extent = ((regions[n-1].end + page-1) & ~(page-1)) - first;
        // Refuse code, guard pages, private copies of a mapped section, or
        // another reservation. Never change protections of unrelated data.
        MEMORY_BASIC_INFORMATION info{};
        if (!VirtualQuery(base, &info, sizeof(info)) || info.Type != kind ||
            info.State != MEM_COMMIT || info.Protect != PAGE_READWRITE ||
            reinterpret_cast<uintptr_t>(base) - reinterpret_cast<uintptr_t>(info.BaseAddress) >
                info.RegionSize || length > info.RegionSize -
                (reinterpret_cast<uintptr_t>(base) - reinterpret_cast<uintptr_t>(info.BaseAddress))) return false;
        if (InterlockedCompareExchange(&busy, 1, 0)) return false;
        sink = report;
        userdata = context;
        failed = step = false;
        current = this;
        handler = AddVectoredExceptionHandler(1, fault);
        if (handler && protect(first, extent, PAGE_READONLY)) return true;
        if (handler) RemoveVectoredExceptionHandler(handler);
        handler = nullptr;
        current = nullptr;
        InterlockedExchange(&busy, 0);
        return false;
    }
    bool close() noexcept {
        if (!handler) return !failed;
        if (!protect(first, extent, PAGE_READWRITE) || step) failed = true;
        if (!RemoveVectoredExceptionHandler(handler)) failed = true;
        handler = nullptr;
        current = nullptr;
        InterlockedExchange(&busy, 0);
        return !failed;
    }
};
} // namespace operator_debug
