// Read-only observations of a lesson's existing shared data. One hardware
// wait per selected word, never a timer or a scan for changes. A series
// requires a pre-existing monotonic count of immutable, published entries.
#pragma once
#include "operator-write-stream.h"
#include "operator-line-observer.h"

namespace operator_debug {
class ExistingValues final {
    WriteStream file;
    LineObserver observer;
    const wchar_t* destination = nullptr;
    const unsigned char* base = nullptr;
    Span counter{};
    size_t offset = 0, width = 0, stride = 0, capacity = 0;
    uint64_t next = 0, saved = 0;
    bool active = false, complete = true, onEvent = false;

    void advance(uint64_t published) noexcept {
        // A range of slots, not a series of inferred values. A reset or a
        // count outside the mapping invalidates the entire recording.
        if (published < next || published > capacity) {
            complete = false;
            return;
        }
        std::atomic_thread_fence(std::memory_order_acquire);
        while (complete && next < published) {
            const size_t p = offset + next * stride;
            complete = file.append(p, width, readWord(base+p, width), WriteStream::Retained);
            if (complete) { ++next; ++saved; }
        }
    }
    static bool start(void* arg) noexcept {
        auto& r = *static_cast<ExistingValues*>(arg);
        if (!r.file.open(r.destination, r.stride ? WriteStream::Retained : WriteStream::Sample))
            return false;
        // Close the gap between snapshotting the existing prefix and the
        // observer arming. A later delivery of the same count is harmless.
        if (r.stride) r.advance(readWord(r.base+r.counter.begin, r.counter.width));
        return r.complete;
    }
    static void write(void* arg, size_t address, size_t bytes, uint64_t bits) noexcept {
        auto& r = *static_cast<ExistingValues*>(arg);
        if (!r.complete) return;
        if (r.stride) {
            r.advance(bits);
        } else {
            r.complete = r.file.append(address, bytes, bits, WriteStream::Sample);
            if (r.complete) ++r.saved;
        }
    }
    static bool valid(size_t width) noexcept {
        return width && width <= 8 && !(width & (width-1));
    }
    bool arm(const wchar_t* path, void* view, size_t bytes, size_t at, size_t size) noexcept {
        if (!path || !*path || !view || bytes > UINTPTR_MAX - reinterpret_cast<uintptr_t>(view) ||
            !valid(size) || at > bytes || bytes-at < size ||
            (reinterpret_cast<uintptr_t>(view)+at) % size) return false;
        destination = path;
        base = static_cast<unsigned char*>(view);
        saved = 0;
        complete = true;
        counter = {at, at + size, size};
        if (stride) {
            next = readWord(base + at, size);
            if (next > capacity) return false;
        }
        active = onEvent ? start(this) :
            observer.open(view, bytes, &counter, 1, write, this, start);
        destination = nullptr;
        if (!active) file.close(false);
        return active;
    }
public:
    enum class Delivery { Hardware, OnEvent };
    ExistingValues() = default;
    ExistingValues(const ExistingValues&) = delete;
    ExistingValues& operator=(const ExistingValues&) = delete;
    ~ExistingValues() { close(); }
    // The caller holds a stable readable view until close(). Never
    // register addresses in other processes. No page permission changes.
    bool sample(const wchar_t* path, void* view, size_t bytes, size_t address, size_t size) noexcept {
        if (active) return false;
        stride = 0;
        onEvent = false;
        return arm(path, view, bytes, address, size);
    }
    // Read one field in each newly appended record. Existing rows, padding
    // and unselected fields are never read. countOffset points to a release-
    // published 32- or 64-bit count. A circular or mutable log is not valid.
    bool follow(const wchar_t* path, void* view, size_t bytes,
                size_t countOffset, size_t countBytes,
                size_t first, size_t elementBytes, size_t recordStride,
                Delivery delivery = Delivery::Hardware) noexcept {
        if (active || !view || !valid(elementBytes) ||
            (countBytes != 4 && countBytes != 8) || countOffset > first ||
            first-countOffset < countBytes || recordStride < elementBytes ||
            recordStride % elementBytes || first > bytes || bytes-first < elementBytes ||
            (reinterpret_cast<uintptr_t>(view) + first) % elementBytes) return false;
        onEvent = delivery == Delivery::OnEvent;
        offset = first;
        stride = recordStride;
        width = elementBytes;
        capacity = 1 + (bytes-first-width)/stride;
        return arm(path, view, bytes, countOffset, countBytes);
    }
    // On machines without WAITPKG use existing consumer events such as
    // completion of an ordinary child process. Never schedule a scan.
    bool onPublication() noexcept {
        if (!active || !onEvent || !complete) return false;
        advance(readWord(base + counter.begin, counter.width));
        return complete;
    }
    bool close() noexcept {
        if (!active) return true;
        const bool ok = onEvent ? onPublication() : (observer.close() && complete);
        active = false;
        return file.close(ok) && ok;
    }
    // Read from the caller only after the observing thread has finished.
    uint64_t count() const noexcept { return active ? 0 : saved; }
};
} // namespace operator_debug
