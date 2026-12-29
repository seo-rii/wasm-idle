// No recording headers, callbacks or custom pointer types. Compile this
// translation unit with the same ABI for an ordinary and a recorded run.
#include <cstdint>
#include <atomic>

extern "C" void write_values(std::atomic<uint32_t>* base, uint32_t lane, uint32_t count) {
    for (uint32_t step = 0; step < count; ++step) {
        uint32_t index = (step * 37u) % 1024u;
        const auto value = (lane + 1) * 1000000u + step;
        base[index] = value;
        base[index].exchange(0);
        base[index].store(0, std::memory_order_release);
    }
}

// Plain pointers supplied to each thread. Distinct scalar objects avoid a
// C++ data race while sharing exactly the same base and page.
extern "C" void write_distinct(uint32_t* base, uint32_t lane) {
    for (uint32_t i = 0; i < 4096; ++i) {
        const auto at = (i % 256) * 4 + lane;
        base[at] = i+1;
        base[at] = 0;
        base[at] = 0;
    }
}

extern "C" void write_counter(volatile uint32_t* base, uint32_t count) {
    for (uint32_t i=1; i<=count; ++i) base[98765] = i;
    base[98765] = 0;
    base[98765] = 0;
}

extern "C" void update_counter(uint32_t* base) {
    uint32_t expected = 21;
    __atomic_compare_exchange_n(base, &expected, 7, false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST);
    __atomic_compare_exchange_n(base, &expected, 7, false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST);
    __atomic_fetch_add(base, 8, __ATOMIC_RELAXED);
    __atomic_fetch_sub(base, 16, __ATOMIC_ACQ_REL);
    __atomic_fetch_and(base, 255, __ATOMIC_SEQ_CST);
    __atomic_fetch_xor(base, 15, __ATOMIC_SEQ_CST);
    __atomic_fetch_or(base, 512, __ATOMIC_SEQ_CST);
    base[128] = 77;
}
