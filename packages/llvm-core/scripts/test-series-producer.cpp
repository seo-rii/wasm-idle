// Ordinary example producer. Its output is either a single changing
// measurement or the measurement plus an application-owned history.
// No recording dependencies, write notifications or per-entry waits.
#define NOMINMAX
#include <windows.h>
#include <cstdint>
#include <cwchar>
#include <iterator>

int wmain(int argc, wchar_t** argv) {
    constexpr size_t rows = 1000002, bytes = 4096 + rows * 8;
    constexpr wchar_t prefix[] = L"Local\\OperatorSeries-";
    if (argc != 3 || std::wcsncmp(argv[1], prefix, std::size(prefix)-1)) return 1;
    const bool series = !std::wcscmp(argv[2], L"series");
    if (!series && std::wcscmp(argv[2], L"single")) return 2;
    HANDLE file = OpenFileMappingW(FILE_MAP_WRITE, FALSE, argv[1]);
    if (!file) return 3;
    auto* out = static_cast<uint32_t*>(MapViewOfFile(file, FILE_MAP_WRITE, 0, 0, bytes));
    CloseHandle(file);
    if (!out) return 4;
    volatile uint32_t& latest = out[0];
    if (series) {
        for (uint32_t i = 0; i < rows; ++i) {
            const uint32_t v = i < 1000000 ? i+1 : 0;
            latest = v;
            out[1024 + 2*i] = 7;
            out[1024 + 2*i + 1] = v;
            __atomic_store_n(out + 16, i+1, __ATOMIC_RELEASE);
        }
    } else {
        for (uint32_t i = 1; i <= 1000000; ++i) latest = i;
        latest = 0;
        latest = 0;
    }
    return UnmapViewOfFile(out) ? 0 : 5;
}
