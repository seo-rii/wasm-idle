// Numeric lesson recordings for Windows x64. Each writer owns a new file.
// Two bounded batches, one I/O thread and no timer, global store lock or
// in-handler allocation. If storage falls behind, only this producer waits.
#pragma once
#include "operator-page-watch.h"
#include <atomic>
#include <cstring>
#include <memory>
#include <new>
#include <type_traits>
#include <vector>
#include <algorithm>

namespace operator_debug {
class WriteStream final {
    struct Header {
        char magic[8];
        uint32_t header, stride, process, thread;
        uint64_t reserved;
    };
    struct Row {
        uint64_t offset, bits;
        uint32_t width, evidence;
    };
    struct Footer {
        char magic[8];
        uint64_t count;
    };
    static_assert(sizeof(Header) == 32 && sizeof(Row) == 24 && sizeof(Footer) == 16);
    static constexpr DWORD capacity = 2048;
    struct Batch {
        DWORD used = 0;
        Row rows[capacity];
    };
    std::unique_ptr<Batch[]> blocks;
    HANDLE file = INVALID_HANDLE_VALUE, worker = nullptr;
    HANDLE ready[2]{}, available[2]{};
    DWORD owner = 0;
    unsigned current = 0;
    uint64_t written = 0;
    uint32_t observation = 0;
    SRWLOCK sampleLock = SRWLOCK_INIT;
    bool complete = true, failed = false;

    bool output(const void* data, DWORD n) noexcept {
        auto* p = static_cast<const unsigned char*>(data);
        while (n) {
            DWORD sent = 0;
            if (!WriteFile(file, p, n, &sent, nullptr) || !sent) return false;
            n -= sent;
            p += sent;
        }
        return true;
    }
    static DWORD WINAPI consume(void* arg) noexcept {
        auto& self = *static_cast<WriteStream*>(arg);
        for (unsigned slot = 0;; slot ^= 1) {
            if (WaitForSingleObject(self.ready[slot], INFINITE) != WAIT_OBJECT_0) return 1;
            const auto& batch = self.blocks[slot];
            if (!batch.used) break;
            if (!self.failed) {
                if (self.output(batch.rows, DWORD(batch.used * sizeof(Row))))
                    self.written += batch.used;
                else self.failed = true;
            }
            // Drain even on an I/O error so the producer can finish and
            // close reports failure. Never seal an incomplete recording.
            if (!SetEvent(self.available[slot])) return 1;
        }
        return 0;
    }
    bool handoff() noexcept {
        if (!SetEvent(ready[current])) return false;
        current ^= 1;
        HANDLE events[] = {available[current], worker};
        if (WaitForMultipleObjects(2, events, FALSE, INFINITE) != WAIT_OBJECT_0) return false;
        blocks[current].used = 0;
        return true;
    }
    void release() noexcept {
        if (worker) CloseHandle(worker);
        worker = nullptr;
        for (unsigned i = 0; i < 2; ++i) {
            if (ready[i]) CloseHandle(ready[i]);
            if (available[i]) CloseHandle(available[i]);
            ready[i] = available[i] = nullptr;
        }
        if (file != INVALID_HANDLE_VALUE) CloseHandle(file);
        file = INVALID_HANDLE_VALUE;
        blocks.reset();
        owner = 0;
    }
public:
    enum Evidence : uint32_t { Operand = 1, Page = 2, Word = 3, Sample = 4, Retained = 5 };
    WriteStream() = default;
    WriteStream(const WriteStream&) = delete;
    WriteStream& operator=(const WriteStream&) = delete;
    ~WriteStream() { close(); }
    bool active() const noexcept { return worker != nullptr; }
    // Use a distinct path for each run and writer. Never overwrite a file.
    bool open(const wchar_t* path, uint32_t readerKind = 0) noexcept {
        if (active() || !path || !*path ||
            (readerKind && readerKind != Sample && readerKind != Retained)) return false;
        observation = readerKind;
        file = CreateFileW(path, GENERIC_WRITE, FILE_SHARE_READ, nullptr, CREATE_NEW,
                           FILE_ATTRIBUTE_NORMAL | FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
        if (file == INVALID_HANDLE_VALUE) return false;
        owner = GetCurrentThreadId();
        current = 0;
        written = 0;
        complete = true;
        failed = false;
        Header h{{'O','P','W','R','I','T','E','1'},sizeof(Header),sizeof(Row),
                  GetCurrentProcessId(),owner,observation};
        blocks.reset(new(std::nothrow) Batch[2]);
        if (!blocks || GetFileType(file) != FILE_TYPE_DISK || !output(&h, sizeof(h))) {
            release();
            return false;
        }
        for (unsigned i = 0; i < 2; ++i) {
            ready[i] = CreateEventW(nullptr, FALSE, FALSE, nullptr);
            // Slot zero already belongs to the producer.
            available[i] = CreateEventW(nullptr, FALSE, i != 0, nullptr);
            if (!ready[i] || !available[i]) {
                release();
                return false;
            }
        }
        worker = CreateThread(nullptr, 0, consume, this, 0, nullptr);
        if (!worker) release();
        return active();
    }
    bool append(uint64_t offset, size_t width, uint64_t bits, Evidence evidence) noexcept {
        if (!active()) return false;
        if (observation != Sample)
            return GetCurrentThreadId() == owner && appendRow(offset, width, bits, evidence);
        // Several waiting lanes may report anonymous changes into the same
        // reader file. This lock is never held by the observed writer.
        AcquireSRWLockExclusive(&sampleLock);
        const bool ok = appendRow(offset, width, bits, evidence);
        ReleaseSRWLockExclusive(&sampleLock);
        return ok;
    }
private:
    bool appendRow(uint64_t offset, size_t width, uint64_t bits, Evidence evidence) noexcept {
        if (!complete) return false;
        if (!width || width > 8 || (width & (width-1)) || offset > UINT64_MAX-width ||
            (width < 8 && (bits >> (width*8))) ||
            (observation ? evidence != observation :
             (evidence != Page && evidence != Word && evidence != Operand))) {
            complete = false;
            return false;
        }
        auto& batch = blocks[current];
        batch.rows[batch.used++] = {offset, bits, uint32_t(width), evidence};
        if (batch.used == capacity) {
            const auto error = GetLastError();
            complete = handoff();
            SetLastError(error);
        }
        return complete;
    }
public:
    // For a single shared *virtual* address across threads. Record the
    // actual operand instead of reading a potentially overwritten word.
    template<class T> bool store(std::atomic<T>* base, size_t index, T value,
                                 std::memory_order order = std::memory_order_relaxed) noexcept {
        static_assert(std::is_integral_v<T> && sizeof(T) <= 8 &&
                      std::atomic<T>::is_always_lock_free && sizeof(std::atomic<T>) == sizeof(T));
        if (!active() || GetCurrentThreadId() != owner || !complete) return false;
        if (observation || !base || index >= SIZE_MAX/sizeof(T) ||
            (order != std::memory_order_relaxed && order != std::memory_order_release &&
             order != std::memory_order_seq_cst)) {
            complete = false;
            return false;
        }
        base[index].store(value, order);
        uint64_t bits = 0;
        std::memcpy(&bits, &value, sizeof(T));
        return append(index*sizeof(T), sizeof(T), bits, Operand);
    }
    bool close(bool seal = true) noexcept {
        if (!worker) return true;
        if (blocks[current].used && !handoff()) complete = false;
        // A zero-sized batch terminates the consumer after all queued rows.
        SetEvent(ready[current]);
        WaitForSingleObject(worker, INFINITE);
        DWORD status = 1;
        const bool ok = GetExitCodeThread(worker, &status) && status == 0 && complete && !failed;
        Footer end{{'O','P','E','N','D','0','0','1'},written};
        const bool saved = ok && seal && output(&end, sizeof(end)) && FlushFileBuffers(file);
        release();
        return saved;
    }
};

// For unmodified scalar stores to an exclusively owned view of the data.
// Other threads can map the same file separately. Never protect a virtual
// page that another writer is also using.
class PageRecording final {
    WriteStream stream;
    PageWatch watch;
    size_t origin = 0;
    DWORD owner = 0;
    static void record(void* arg, size_t p, size_t n, uint64_t bits) noexcept {
        auto& self = *static_cast<PageRecording*>(arg);
        self.stream.append(self.origin+p, n, bits, WriteStream::Page);
    }
public:
    PageRecording() = default;
    PageRecording(const PageRecording&) = delete;
    PageRecording& operator=(const PageRecording&) = delete;
    ~PageRecording() { close(); }
    bool open(const wchar_t* path, void* data, size_t length, DWORD kind,
              const Span* spans, size_t n, size_t byteOffset = 0) noexcept {
        if (owner || length > SIZE_MAX-byteOffset || !stream.open(path)) return false;
        origin = byteOffset;
        if (watch.open(data, length, kind, spans, n, record, this, false, true)) {
            owner = GetCurrentThreadId();
            return true;
        }
        stream.close(false);
        return false;
    }
    bool close() noexcept {
        if (owner && owner != GetCurrentThreadId()) return false;
        owner = 0;
        const bool ok = watch.close();
        return stream.close(ok) && ok;
    }
};

// A separate view per writer of the same local lesson file mapping.
// Use ordinary aligned writes of one element each. Concurrent writers
// must target different elements for the post-store values to be reliable.
template<class T> class MappedRecording final {
    static_assert(std::is_integral_v<T> && sizeof(T) <= 8);
    PageRecording recording;
    std::vector<Span> spans;
    T* data = nullptr;
    DWORD owner = 0;
public:
    MappedRecording() = default;
    MappedRecording(const MappedRecording&) = delete;
    MappedRecording& operator=(const MappedRecording&) = delete;
    ~MappedRecording() { close(); }

    // An empty selection covers all elements. Each observer protects only
    // its own virtual pages, even when several writers share a physical page.
    T* open(const wchar_t* path, HANDLE mapping, size_t byteOffset, size_t elements,
            std::vector<size_t> selected = {}) {
        if (data || !mapping || !elements || elements > (SIZE_MAX-byteOffset)/sizeof(T))
            return nullptr;
        const size_t length = elements*sizeof(T);
        spans.clear();
        if (selected.empty()) spans.push_back({0, length, sizeof(T)});
        else {
            std::sort(selected.begin(), selected.end());
            if (selected.back() >= elements) return nullptr;
            selected.erase(std::unique(selected.begin(), selected.end()), selected.end());
            for (size_t i : selected) {
                const size_t begin = i*sizeof(T);
                if (!spans.empty() && spans.back().end == begin) spans.back().end += sizeof(T);
                else spans.push_back({begin, begin+sizeof(T), sizeof(T)});
            }
        }
        T* view = static_cast<T*>(MapViewOfFile(mapping, FILE_MAP_WRITE,
            DWORD(byteOffset >> 32), DWORD(byteOffset), length));
        if (!view) return nullptr;
        if (!recording.open(path, view, length, MEM_MAPPED, spans.data(), spans.size(), byteOffset)) {
            UnmapViewOfFile(view);
            return nullptr;
        }
        owner = GetCurrentThreadId();
        data = view;
        return data;
    }
    bool close() noexcept {
        if (!data) return true;
        if (owner != GetCurrentThreadId()) return false;
        const bool ok = recording.close();
        const bool unmapped = UnmapViewOfFile(data) != FALSE;
        data = nullptr;
        owner = 0;
        return ok && unmapped;
    }
};
} // namespace operator_debug
