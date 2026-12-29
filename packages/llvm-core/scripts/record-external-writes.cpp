// Windows x64. Build in the same directory as operator-write-stream.h.
// Pass a NEW output path and, optionally, the name of the lesson mapping.
// The reader never signals changes or requests an interval.
#define NOMINMAX
#include "operator-write-stream.h"
#include <cwchar>
#include <cstdio>

static constexpr size_t elements = 100000, target = 98765;
static constexpr size_t bytes = sizeof(uint32_t) * elements;

static void edit(volatile uint32_t* p) {
    for (uint32_t i = 1; i <= 1000000; ++i) p[target] = i;
    p[target] = 0; // restore
    p[target] = 0; // same value again
}

int wmain(int argc, wchar_t** argv) {
    if (argc < 2 || argc > 3) return 1;
    HANDLE file;
    if (argc == 3) {
        constexpr wchar_t prefix[] = L"Local\\StepLab-";
        if (std::wcsncmp(argv[2],prefix,sizeof(prefix)/sizeof(wchar_t)-1)) return 2;
        file = OpenFileMappingW(FILE_MAP_WRITE, FALSE, argv[2]);
    } else file = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, 0, bytes, nullptr);
    if (!file) return 3;
    void* data = MapViewOfFile(file, FILE_MAP_WRITE, 0, 0, bytes);
    CloseHandle(file);
    if (!data) return 4;
    operator_debug::Span live{0,bytes,sizeof(uint32_t)};
    operator_debug::PageRecording log;
    // The writer sets up its own dedicated view once. The original loop
    // receives the same pointer, with no callback or proxy in the loop.
    if (!log.open(argv[1], data, bytes, MEM_MAPPED, &live, 1)) return 5;
    edit(static_cast<volatile uint32_t*>(data));
    if (!log.close()) return 6;
    if (!UnmapViewOfFile(data)) return 7;
    std::puts("1000002 scalar stores, including restoration and a repeated value");
}
