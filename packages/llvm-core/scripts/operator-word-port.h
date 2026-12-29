// Publisher for the live OperatorWritePort in operator-writes.ts. Only V8
// shared buffers supplied by the recording host can receive observations.
#pragma once
#include <node.h>
#include <windows.h>
#include <memory>
#include "operator-word-watch.h"

namespace operator_debug {
class WordPort final {
    static constexpr size_t header = 3, words = 14, capacity = 131072;
    static constexpr LONG hit = 4, anonymous = 8;
    LONG flags = hit;
    struct Buffer {
        std::shared_ptr<v8::BackingStore> owner;
        volatile LONG* data = nullptr;
        bool pin(v8::Local<v8::Value> value, size_t count) {
            if (!value->IsInt32Array()) return false;
            auto view = value.As<v8::Int32Array>();
            if (view->ByteOffset() || view->Length() != count) return false;
            owner = view->Buffer()->GetBackingStore();
            if (!owner->IsShared() || owner->ByteLength() != count * sizeof(LONG)) return false;
            data = static_cast<volatile LONG*>(owner->Data());
            return data != nullptr;
        }
    };
    Buffer queue, live, dirty;
    LONG writer = 0;
    size_t start = 0;

public:
    bool open(v8::Local<v8::Context> context, v8::Local<v8::Value> port,
              const v8::BackingStore& memory, const Span* spans, size_t count,
              bool sampleLines = false) {
        flags = sampleLines ? hit | anonymous : hit;
        if (!port->IsObject() || !memory.IsShared()) return false;
        auto object = port.As<v8::Object>();
        auto get = [&](const char* name, v8::Local<v8::Value>& value) {
            auto key = v8::String::NewFromUtf8(context->GetIsolate(), name).ToLocalChecked();
            return object->Get(context, key).ToLocal(&value);
        };
        v8::Local<v8::Value> id, first, last, q, l, d;
        if (!get("writer", id) || !id->IsInt32() || !get("start", first) ||
            !first->IsUint32() || !get("end", last) || !last->IsNumber() ||
            !get("queue", q) || !get("live", l) || !get("dirty", d)) return false;
        writer = id.As<v8::Int32>()->Value();
        start = first.As<v8::Uint32>()->Value();
        const double end = last.As<v8::Number>()->Value();
        if (writer < 3 || !(end > start && end <= memory.ByteLength()) ||
            size_t(end) != end || spans[0].begin < start || spans[count-1].end > end)
            return false;
        if (!queue.pin(q, header + words * capacity) || !live.pin(l, 2) ||
            !dirty.pin(d, (size_t(end)-start + 131071) / 131072)) return false;
        // No destination may overlap the watched words or another control
        // buffer. Only the backing stores are accessed in the trap handler.
        const void* data = memory.Data();
        return queue.data != data && live.data != data && dirty.data != data &&
            queue.data != live.data && queue.data != dirty.data && live.data != dirty.data &&
            InterlockedCompareExchange(live.data, 0, 0) == 1;
    }
    static void publish(void* opaque, size_t address, size_t width, uint64_t bits) noexcept {
        auto& self = *static_cast<WordPort*>(opaque);
        if (!InterlockedCompareExchange(self.live.data, 0, 0)) return;
        auto* q = self.queue.data;
        const auto slot = uint32_t(InterlockedIncrement(q)) - 1u;
        if (slot < capacity) {
            auto* out = q + header + slot * words;
            out[1] = LONG(address);
            out[2] = LONG(width);
            out[3] = LONG(bits);
            out[4] = LONG(bits >> 32);
            out[9] = self.flags; // Transport ID need not identify the writer.
            InterlockedExchange(out, self.writer);
        } else {
            // Keep the final values available after detailed history fills.
            const size_t block = (address-self.start) / 4096;
            InterlockedOr(self.dirty.data + block / 32, LONG(1u << (block % 32)));
            InterlockedExchange(self.live.data + 1, 1);
        }
    }
};
} // namespace operator_debug
