// Read only the selected live words following a hardware wake. No thread
// in the observed program needs to signal the observer. A fast overwrite or
// restoration can occur between two observations. No writer ID is available.
#pragma once
#include "operator-word-watch.h"
#include "operator-line-wait.h"

namespace operator_debug {
class LineObserver final {
    struct Item {
        size_t offset, width;
        uint64_t before;
    };
    struct Lane {
        LineObserver* parent;
        HANDLE worker;
        size_t line, count;
        Item items[OP_LINE_BYTES];
    };
    Lane lanes[OP_LINE_LIMIT]{};
    size_t count = 0;
    unsigned char* data = nullptr;
    Sink report = nullptr;
    void* context = nullptr;
    SRWLOCK publication = SRWLOCK_INIT;
    HANDLE ready = nullptr;
    volatile LONG starting = 0, stopped = 0, failed = 0;

    static DWORD WINAPI receive(void* opaque) noexcept {
        auto& lane = *static_cast<Lane*>(opaque);
        auto& observer = *lane.parent;
        unsigned short_wakes = 0;
        // The caller may immediately store and restore a word on return from
        // open(). Wait for every new thread to run and arm its own line first.
        op_arm_line(observer.data + lane.items[0].offset);
        if (!InterlockedDecrement(&observer.starting)) SetEvent(observer.ready);
        // The signal itself can cause a context switch. Rearm before reading.
        for (;;) {
            const bool finish = InterlockedCompareExchange(&observer.stopped, 0, 0) != 0;
            // The first check closes the startup gap. The last check closes
            // the session at its explicit end, including a just-issued store.
            if (!finish) op_arm_line(observer.data + lane.items[0].offset);
            for (size_t i = 0; i < lane.count; ++i) {
                auto& item = lane.items[i];
                auto value = readWord(observer.data + item.offset, item.width);
                if (value == item.before) continue;
                // Count only empty, immediate returns against the CPU guard.
                short_wakes = 0;
                item.before = value;
                AcquireSRWLockExclusive(&observer.publication);
                observer.report(observer.context, item.offset, item.width, value);
                ReleaseSRWLockExclusive(&observer.publication);
            }
            if (finish) break;
            if (!op_wait_line(&short_wakes)) {
                InterlockedExchange(&observer.failed, 1);
                break;
            }
            if (short_wakes && !(short_wakes % 16)) SwitchToThread();
        }
        return 0;
    }

    bool reject() noexcept {
        close();
        return false;
    }

public:
    LineObserver() = default;
    LineObserver(const LineObserver&) = delete;
    LineObserver& operator=(const LineObserver&) = delete;
    ~LineObserver() { close(); }
    // The caller holds a live, stable backing store through close().
    bool open(void* base, size_t length, const Span* spans, size_t n,
              Sink sink, void* user) noexcept {
        if (data || !base || !spans || !n || !sink || !op_can_wait()) return false;
        stopped = 0;
        failed = 0;
        data = static_cast<unsigned char*>(base);
        report = sink;
        context = user;
        for (size_t i = 0; i < n; ++i) {
            const Span& r = spans[i];
            if (r.begin >= r.end || r.end > length || (i && spans[i-1].end > r.begin) ||
                !r.width || r.width > 8 || (r.width & (r.width - 1)) ||
                reinterpret_cast<uintptr_t>(data + r.begin) % r.width ||
                (r.end - r.begin) % r.width) return reject();
            for (size_t p = r.begin; p < r.end; p += r.width) {
                const auto line = reinterpret_cast<uintptr_t>(data + p) / OP_LINE_BYTES;
                if (!count || lanes[count-1].line != line) {
                    if (count == OP_LINE_LIMIT) return reject();
                    Lane& next = lanes[count++];
                    next.line = line;
                    next.parent = this;
                }
                auto& lane = lanes[count-1];
                lane.items[lane.count++] = {p, r.width, readWord(data + p, r.width)};
            }
        }
        ready = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        if (!ready) return reject();
        starting = static_cast<LONG>(count);
        for (size_t i = 0; i < count; ++i) {
            lanes[i].worker = CreateThread(nullptr, 0, receive, &lanes[i], 0, nullptr);
            if (!lanes[i].worker) return reject();
        }
        if (WaitForSingleObject(ready, INFINITE) != WAIT_OBJECT_0 || failed) return reject();
        return true;
    }
    bool close() noexcept {
        if (count) {
            InterlockedExchange(&stopped, 1);
            for (size_t i = 0; i < count; ++i) {
                HANDLE h = lanes[i].worker;
                if (h) {
                    WaitForSingleObject(h, INFINITE);
                    CloseHandle(h);
                    lanes[i].worker = nullptr;
                }
                lanes[i].count = 0;
            }
            count = 0;
        }
        if (ready) CloseHandle(ready);
        ready = nullptr;
        data = nullptr;
        return !failed;
    }
};
} // namespace operator_debug
