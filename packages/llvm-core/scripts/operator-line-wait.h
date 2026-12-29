// Windows x64, user mode. One hardware monitor per waiting logical processor.
// The monitored address must be live until arm returns. Only the observer
// touches these helpers, never the writer. A wake is a hint, not a store log.
#pragma once
#include <intrin.h>
#include <immintrin.h>

enum { OP_LINE_BYTES = 64 };
// Each active wait consumes one logical processor's monitor. Do not
// silently rotate through ranges: a sleeping line would lose notifications.
static inline unsigned op_line_capacity(void) {
    SYSTEM_INFO info;
    GetSystemInfo(&info);
    return info.dwNumberOfProcessors;
}
static inline int op_can_wait(void) {
    int r[4];
    __cpuidex(r, 0, 0);
    if (r[0] < 7) return 0;
    __cpuidex(r, 7, 0);
    if (!(r[2] & (1 << 5))) return 0;
    __cpuidex(r, 5, 0);
    return (r[0] & 65535) == OP_LINE_BYTES && (r[1] & 65535) == OP_LINE_BYTES;
}

#if defined(__clang__) || defined(__GNUC__)
#define OP_WAIT_TARGET __attribute__((target("waitpkg")))
#else
#define OP_WAIT_TARGET
#endif
static OP_WAIT_TARGET void op_arm_line(void* address) {
    _umonitor(address);
    _ReadWriteBarrier();
}

// A context switch, interrupt or OS cap may wake UMWAIT too. Quit if a VM
// repeatedly treats the instruction as a no-op. Request no periodic deadline.
// Normal scheduler interrupts also let an idle observer notice cancellation.
static OP_WAIT_TARGET int op_wait_line(unsigned* short_wakes) {
    const unsigned long long start = __rdtsc();
    _umwait(0, ~0ULL);
    if (__rdtsc() - start < 350) return ++*short_wakes < 512;
    *short_wakes = 0;
    return 1;
}
#undef OP_WAIT_TARGET
