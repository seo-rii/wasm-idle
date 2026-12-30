// Linked only into an explicitly built recording executable. The compiler
// supplies numeric offsets and the actual values, never a memory reader.
#define NOMINMAX
#include "operator-write-stream.h"
#include <cerrno>
#include <cstdio>
#include <string>

namespace {
using operator_debug::WriteStream;
struct SavedError {
    DWORD error = GetLastError();
    int code = errno;
    ~SavedError() { errno = code; SetLastError(error); }
};
struct Run {
    uintptr_t base;
    uint64_t bytes;
    WriteStream out;
    bool complete = true;
};
std::atomic<uint64_t> serial{0};
void warn() noexcept {
    std::fputs("Operator recording incomplete. Check the destination and buffer bounds.\n", stderr);
}
}

// Each invocation has its own storage. A caller can start this executable
// outside any debugger. With no directory selected it produces no files.
extern "C" void* operator_lesson_enter(uintptr_t base, uint64_t bytes) noexcept {
    SavedError saved;
    constexpr auto key = L"OPERATOR_WRITE_DIR";
    const DWORD n = GetEnvironmentVariableW(key, nullptr, 0);
    if (n <= 1) return nullptr;
    try {
        std::wstring dir(n, L'\0');
        const auto size = GetEnvironmentVariableW(key, dir.data(), n);
        if (size && size < n && base && bytes && bytes <= UINTPTR_MAX - base) {
            dir.resize(size);
            auto run = std::make_unique<Run>();
            run->base = base;
            run->bytes = bytes;
            const auto path = dir + L"\\stores-" + std::to_wstring(GetCurrentProcessId()) +
                L"-" + std::to_wstring(GetCurrentThreadId()) + L"-" +
                std::to_wstring(serial.fetch_add(1, std::memory_order_relaxed)) + L".opwrites";
            if (run->out.open(path.c_str())) return run.release();
        }
    } catch (...) { /* Reporting must not throw through the lesson. */ }
    warn();
    return nullptr;
}

extern "C" void operator_lesson_write(void* opaque, uintptr_t address, uint64_t bits,
                                       uint32_t width) noexcept {
    auto* run = static_cast<Run*>(opaque);
    if (!run || !width || !run->complete) return; // A failed compare-exchange has width zero.
    if (address < run->base) {
        if (run->base - address < width) run->complete = false;
        return;
    }
    const auto at = address - run->base;
    if (at >= run->bytes) return;
    SavedError saved;
    run->complete = width <= run->bytes - at &&
        run->out.append(at, width, bits, WriteStream::Operand);
}

extern "C" void operator_lesson_leave(void* opaque) noexcept {
    if (!opaque) return;
    SavedError saved;
    std::unique_ptr<Run> run(static_cast<Run*>(opaque));
    if (!run->out.close(run->complete)) warn();
}
