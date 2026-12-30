// Windows x64 data breakpoints for a lesson's own participating thread.
// A word may be shared by many such writers. No page permissions change,
// and no lock or debugger rendezvous spans a user store.
#pragma once
#include <windows.h>
#include <cstdint>

namespace operator_debug {
struct Span {
    size_t begin, end, width;
};
using Sink = void (*)(void*, size_t, size_t, uint64_t) noexcept;

inline uint64_t readWord(const void* address, size_t width) noexcept {
    switch (width) {
    case 1: return *static_cast<const volatile uint8_t*>(address);
    case 2: return *static_cast<const volatile uint16_t*>(address);
    case 4: return *static_cast<const volatile uint32_t*>(address);
    default: return *static_cast<const volatile uint64_t*>(address);
    }
}

class WordWatch final {
    // Windows requires a suspended thread for a valid CONTEXT. Only the
    // calling thread can request a watch, on its own thread handle. A
    // private helper installs it at open and restores it at close, outside
    // the writer body. Keep the helper until close to avoid allocating
    // cleanup resources in a low-memory situation.
    HANDLE owner = nullptr, helper = nullptr, start = nullptr, ready = nullptr;
    CONTEXT saved{};
    DWORD64 addresses[4]{}, control = 0;
    unsigned used = 0;
    bool armed = false;
    bool configure(bool enable) noexcept {
        if (SuspendThread(owner) == DWORD(-1)) return false;
        CONTEXT state{};
        state.ContextFlags = CONTEXT_DEBUG_REGISTERS;
        bool ok = GetThreadContext(owner, &state) != FALSE;
        if (ok && enable) {
            // Never share or displace slots used by an existing debugger.
            if (state.Dr7 & 0x20ff) ok = false;
            else {
                saved = state;
                state.Dr0 = addresses[0];
                state.Dr1 = addresses[1];
                state.Dr2 = addresses[2];
                state.Dr3 = addresses[3];
                state.Dr6 &= ~DWORD64(15);
                state.Dr7 = (state.Dr7 & ~DWORD64(0xffff0000)) | control;
            }
        } else if (ok) state = saved;
        if (ok) ok = SetThreadContext(owner, &state) != FALSE;
        ResumeThread(owner);
        return ok;
    }
    static DWORD WINAPI manage(void* opaque) noexcept {
        auto& self = *static_cast<WordWatch*>(opaque);
        self.armed = self.configure(true);
        SetEvent(self.ready);
        if (self.armed && WaitForSingleObject(self.start, INFINITE) == WAIT_OBJECT_0)
            self.armed = !self.configure(false);
        return 0;
    }
    void release() noexcept {
        if (helper) CloseHandle(helper);
        if (start) CloseHandle(start);
        if (ready) CloseHandle(ready);
        if (owner) CloseHandle(owner);
        helper = start = ready = owner = nullptr;
        used = 0;
        control = 0;
    }
public:
    WordWatch() = default;
    WordWatch(const WordWatch&) = delete;
    WordWatch& operator=(const WordWatch&) = delete;
    bool open(void* data, const Span* spans, size_t count) noexcept {
        if (!spans || !count || !data || helper || IsDebuggerPresent()) return false;
        used = 0;
        control = 0;
        for (auto& address : addresses) address = 0;
        for (size_t i = 0; i < count; ++i) {
            const auto& r = spans[i];
            const auto size = r.width;
            if (!size || (size & (size - 1)) || size > 8 || r.end <= r.begin ||
                (r.end - r.begin) % size || (reinterpret_cast<uintptr_t>(data)+r.begin) % size ||
                (r.end - r.begin) / size > 4 - used) return false;
            for (size_t p = r.begin; p < r.end; p += size) {
                const auto len = size == 8 ? 2 : size - 1;
                addresses[used] = reinterpret_cast<uintptr_t>(data) + p;
                control |= DWORD64(1) << (2 * used);
                control |= (1 + (len << 2)) << (16 + 4 * used);
                ++used;
            }
        }
        const auto process = GetCurrentProcess();
        if (!DuplicateHandle(process, GetCurrentThread(), process, &owner,
                THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT | THREAD_SET_CONTEXT, FALSE, 0))
            return false;
        ready = CreateEventW(nullptr, FALSE, FALSE, nullptr);
        start = CreateEventW(nullptr, FALSE, FALSE, nullptr);
        if (ready && start) helper = CreateThread(nullptr, 0, manage, this, 0, nullptr);
        if (helper && WaitForSingleObject(ready, INFINITE) == WAIT_OBJECT_0 && armed) return true;
        if (helper) WaitForSingleObject(helper, INFINITE);
        release();
        return false;
    }
    bool close() noexcept {
        if (!helper) return true;
        SetEvent(start);
        WaitForSingleObject(helper, INFINITE);
        release();
        return !armed;
    }
    bool handle(CONTEXT& state, unsigned char* base, Sink report, void* context) const noexcept {
        const auto hits = unsigned(state.Dr6 & 15);
        if (!hits || (state.Dr6 & 0xe000) || hits >= (1u << used)) return false;
        for (unsigned i = 0; i < used; ++i) {
            if (!(hits & (1u << i))) continue;
            const size_t encoding = (control >> (18 + 4 * i)) & 3;
            const size_t width = encoding == 2 ? 8 : encoding + 1;
            const auto address = addresses[i];
            // One aligned read per hit. A concurrent overwrite may already
            // be visible here, even though the instruction itself was caught.
            const uint64_t value = readWord(reinterpret_cast<const void*>(address), width);
            report(context, address - reinterpret_cast<uintptr_t>(base), width, value);
        }
        state.Dr6 &= ~DWORD64(hits);
        return true;
    }
};
} // namespace operator_debug
