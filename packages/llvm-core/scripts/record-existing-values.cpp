// Example: host a fresh local mapping and give the reader a read-only view.
// The producer can run independently. Press Enter after the producer exits.
#define NOMINMAX
#include "operator-retained-values.h"
#include <cstdio>
#include <cwchar>
#include <iterator>

int wmain(int argc, wchar_t** argv) {
    constexpr size_t bytes = 4096 + 1000002 * 8;
    constexpr wchar_t prefix[] = L"Local\\OperatorSeries-";
    if ((argc != 3 && argc != 4) || std::wcsncmp(argv[1], prefix, std::size(prefix)-1)) return 1;
    const bool atExit = argc == 4 && !std::wcscmp(argv[2], L"-");
    if (!atExit && !op_can_wait()) return 77;
    HANDLE file = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE,
                                    0, DWORD(bytes), argv[1]);
    if (!file) return 2;
    const bool fresh = GetLastError() != ERROR_ALREADY_EXISTS;
    void* view = fresh ? MapViewOfFile(file, FILE_MAP_READ, 0, 0, bytes) : nullptr;
    // Keep the named handle alive until the independent producer has opened it.
    if (!view) { CloseHandle(file); return 3; }

    operator_debug::ExistingValues latest, series;
    if (!atExit && !latest.sample(argv[2], view, bytes, 0, 4)) return 4;
    using Delivery = operator_debug::ExistingValues::Delivery;
    if (argc == 4 && !series.follow(argv[3], view, bytes, 64, 4, 4100, 4, 8,
                atExit ? Delivery::OnEvent : Delivery::Hardware)) return 5;
    std::puts("ready");
    std::fflush(stdout);
    const int end = std::getchar();
    CloseHandle(file);
    const bool ok = latest.close();
    if (!series.close()) return 6;
    if (!ok || end == EOF) return 6;
    std::printf("%llu %llu\n", latest.count(), series.count());
    return UnmapViewOfFile(view) ? 0 : 7;
}
