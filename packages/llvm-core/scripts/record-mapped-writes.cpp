// Two virtual views of one physical page. Both writers use ordinary scalar
// assignments to interleaved words on all 64 lines. Supply two new paths.
#define NOMINMAX
#include "operator-write-stream.h"
#include <thread>

static void edit(volatile unsigned* p, unsigned lane) {
    for (unsigned i = 0; i < 32768; ++i) {
        const auto at = i % 512 * 2 + lane;
        p[at] = (lane+1)*100000+i;
        p[at] = 0;
    }
}

int wmain(int argc, wchar_t** argv) {
    if (argc != 3) return 1;
    HANDLE file = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, 0, 4096, nullptr);
    if (!file) return 2;
    std::thread threads[2];
    bool ok[2]{};
    for (unsigned t = 0; t < 2; ++t) {
        threads[t] = std::thread([&,t] {
            operator_debug::MappedRecording<unsigned> writer;
            // This example watches every scalar in both views. No scanning
            // is needed to discover which of the 1024 elements just changed.
            auto* view = writer.open(argv[t+1], file, 0, 1024);
            if (!view) return;
            edit(view, t);
            ok[t] = writer.close();
        });
    }
    for (auto& thread : threads) thread.join();
    CloseHandle(file);
    return ok[0] && ok[1] ? 0 : 3;
}
