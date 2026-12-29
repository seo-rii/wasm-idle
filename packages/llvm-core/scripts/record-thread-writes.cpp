// Four writers share the very same 4 KiB array. No store-order lock or
// post-store reread. Pass four distinct NEW .opwrites file paths.
#define NOMINMAX
#include "operator-write-stream.h"
#include <array>
#include <thread>

constexpr unsigned writers = 4, count = 100000;
alignas(4096) static std::atomic<unsigned> cells[1024]{};
static_assert(sizeof(cells) == 4096);

int wmain(int argc, wchar_t** argv) {
    if (argc != writers + 1) return 1;
    HANDLE ready = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (!ready) return 2;
    std::array<std::thread, writers> threads;
    std::array<bool, writers> result{};
    std::atomic<unsigned> opened{0};
    for (unsigned t = 0; t < writers; ++t) {
        threads[t] = std::thread([&, t] {
            operator_debug::WriteStream log;
            bool ok = log.open(argv[t+1]);
            if (++opened == writers) SetEvent(ready);
            if (WaitForSingleObject(ready, 30000) != WAIT_OBJECT_0) ok = false;
            // All writers repeatedly contend on the same 256 positions
            // spanning 64 cache lines. The operand includes the writer ID.
            for (unsigned i = 0; ok && i < count; ++i)
                ok = log.store(cells, (i * 37u % 256u) * 4u, (t+1) * 1000000u + i);
            result[t] = log.close(ok) && ok;
        });
    }
    for (auto& thread : threads) thread.join();
    CloseHandle(ready);
    for (bool ok : result) if (!ok) return 3;
    return 0;
}
