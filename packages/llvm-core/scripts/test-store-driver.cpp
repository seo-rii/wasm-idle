// A stand-alone console application. All four threads see identical
// pointer values and compete for the very same 1,024 atomic locations.
#include <cstdint>
#include <cstdio>
#include <thread>
#include <vector>
#include <barrier>
#include <atomic>

extern "C" void write_values(std::atomic<uint32_t>*, uint32_t, uint32_t);
extern "C" void write_distinct(uint32_t*, uint32_t);
extern "C" void write_counter(volatile uint32_t*, uint32_t);
extern "C" void update_counter(uint32_t*);

int main() {
    std::vector<uint32_t> data(100000);
    auto* first = data.data();
    std::vector<std::atomic<uint32_t>> shared(1024);
    std::barrier ready(4);
    std::thread writers[4];
    for (unsigned t = 0; t < 4; ++t) {
        writers[t] = std::thread([&,t] {
            ready.arrive_and_wait();
            write_values(shared.data(), t, 32768);
            ready.arrive_and_wait();
            write_distinct(first, t);
        });
    }
    for (auto& writer : writers) writer.join();
    for (auto& v : shared) if (v.load()) return 4;
    for (auto v : data) if (v) return 1;
    write_counter(first, 1000000);
    if (first[98765]) return 2;
    update_counter(first);
    if (first[0] != 752 || first[128] != 77) return 3;
    std::puts("Four writers, one pointer. Counter restored. Final values 752 and 77.");
}
