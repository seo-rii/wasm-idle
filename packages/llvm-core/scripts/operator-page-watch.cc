// Optional, local Windows x64 Node addon. No process or pointer arguments.
// V8 owns the allocation. Keep the original backing store alive through
// teardown even if the callback causes WebAssembly.Memory.grow().
#include <node.h>
#include <v8-wasm.h>
#include <cstring>
#include <memory>
#include <new>
#include "operator-page-watch.h"

namespace {
using namespace v8;
using operator_debug::Span;
struct Entry {
    uint32_t address, width, low, high;
};
static_assert(sizeof(Entry) == 16);
struct History {
    static constexpr size_t capacity = 131072;
    // Reserve one summary slot per potential overflow page. Windows
    // provides demand-zero storage. Never walk this index at delivery.
    std::unique_ptr<Entry[]> data;
    uint32_t* slots;
    size_t used = 0;
    explicit History(size_t pages) :
        data(new(std::nothrow) Entry[capacity+pages]),
        slots(static_cast<uint32_t*>(VirtualAlloc(nullptr, pages*sizeof(uint32_t),
            MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE))) {}
    ~History() { if (slots) VirtualFree(slots, 0, MEM_RELEASE); }
    static void add(void* ctx, size_t p, size_t width, uint64_t bits) noexcept {
        auto& h = *static_cast<History*>(ctx);
        if (h.used < capacity) {
            h.data[h.used++] = {uint32_t(p), uint32_t(width), uint32_t(bits), uint32_t(bits >> 32)};
            return;
        }
        // Width zero encodes a final-value range and its omitted count.
        uint32_t& index = h.slots[p/4096];
        if (!index) {
            index = uint32_t(h.used);
            h.data[h.used++] = {uint32_t(p), 0, uint32_t(width), 1};
        } else {
            Entry& range = h.data[index];
            const size_t end = size_t(range.address) + range.low;
            if (p < range.address) range.address = uint32_t(p);
            range.low = uint32_t((end > p+width ? end : p+width) - range.address);
            if (range.high != UINT32_MAX) ++range.high;
        }
    }
};

void Capture(const FunctionCallbackInfo<Value>& args) {
    Isolate* isolate = args.GetIsolate();
    auto fail = [isolate](const char* reason) {
        isolate->ThrowException(Exception::Error(
            String::NewFromUtf8(isolate, reason).ToLocalChecked()));
    };
    if (args.Length() != 3 || !args[0]->IsWasmMemoryObject() ||
        !args[1]->IsFloat64Array() || !args[2]->IsFunction())
        return fail("Expected Wasm memory, live ranges and a synchronous host callback");
    Local<WasmMemoryObject> memory = args[0].As<WasmMemoryObject>();
    auto backing = memory->Buffer()->GetBackingStore();
    const size_t length = backing->ByteLength();
    if (backing->IsShared() || !length || length > 0x100000000ULL)
        return fail("Page observation requires private wasm32 memory");
    auto layout = args[1].As<Float64Array>();
    const size_t n = layout->Length() / 3;
    if (!n || layout->Length() != n*3 || n > length)
        return fail("Invalid page observation ranges");
    // Snapshot metadata only. JS cannot change the registered data pages
    // or their stride by mutating the layout inside the callback.
    std::unique_ptr<double[]> values(new(std::nothrow) double[n*3]);
    std::unique_ptr<Span[]> spans(new(std::nothrow) Span[n]);
    if (!values || !spans || layout->CopyContents(values.get(), n*3*sizeof(double)) != n*3*sizeof(double))
        return fail("Cannot snapshot live ranges");
    for (size_t i = 0; i < n*3; ++i) {
        double d = values[i];
        if (!(d >= 0 && d <= length) || size_t(d) != d) return fail("Invalid range value");
    }
    for (size_t i = 0; i < n; ++i) {
        spans[i] = {size_t(values[i*3]), size_t(values[i*3+1]), size_t(values[i*3+2])};
    }
    History history((length+4095)/4096);
    operator_debug::PageWatch watch;
    if (!history.data || !history.slots || !watch.open(backing->Data(), length, MEM_PRIVATE,
            spans.get(), n, History::add, &history))
        return fail("Cannot arm Wasm page observation in this process");
    auto result = args[2].As<Function>()->Call(isolate->GetCurrentContext(),
        Undefined(isolate), 0, nullptr);
    const bool ok = watch.close();
    if (result.IsEmpty()) return;
    if (!ok) return fail("Could not restore page observation state");
    if (memory->Buffer()->GetBackingStore()->Data() != backing->Data() ||
        memory->Buffer()->ByteLength() != length)
        return fail("Wasm memory grew during host page observation");
    auto output = ArrayBuffer::New(isolate, history.used * sizeof(Entry));
    if (history.used)
        std::memcpy(output->Data(), history.data.get(), history.used * sizeof(Entry));
    args.GetReturnValue().Set(Uint32Array::New(output, 0, history.used * 4));
}
} // namespace

NODE_MODULE_INIT() {
    NODE_SET_METHOD(exports, "observeHostPages", Capture);
}
