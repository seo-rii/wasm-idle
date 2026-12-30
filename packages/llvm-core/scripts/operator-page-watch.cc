// Optional, local Windows x64 Node addon. No process or pointer arguments.
// V8 owns the allocation. Keep the original backing store alive through
// teardown even if the callback causes WebAssembly.Memory.grow().
#include <node.h>
#include <v8-wasm.h>
#include <cstring>
#include <memory>
#include <new>
#include "operator-page-watch.h"
#include "operator-line-observer.h"
#include "operator-word-port.h"

namespace {
using namespace v8;
using operator_debug::Span;
enum Mode { Pages, Words, Lines };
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
        data(pages ? new(std::nothrow) Entry[capacity+pages] : nullptr),
        slots(pages ? static_cast<uint32_t*>(VirtualAlloc(nullptr, pages*sizeof(uint32_t),
            MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE)) : nullptr) {}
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

// An awaited import can return to the event loop. Pin its memory and
// metadata until the recording is drained, cancelled or the Worker exits.
// Destroy the watch first so no fault can outlive its destination.
struct Session {
    Session* next = nullptr;
    Isolate* owner = nullptr;
    Global<Object> token;
    Global<WasmMemoryObject> memory;
    std::shared_ptr<BackingStore> backing;
    std::unique_ptr<Span[]> spans;
    size_t length;
    History history;
    bool privatePages = false;
    std::unique_ptr<operator_debug::WordPort> port;
    operator_debug::PageWatch watch;
    std::unique_ptr<operator_debug::LineObserver> lines;
    Session(size_t bytes, bool publish): length(bytes),
        history(publish ? 0 : (bytes+4095)/4096) {}
};
static thread_local Session* pending = nullptr;

void fail(Isolate* isolate, const char* reason) {
    isolate->ThrowException(Exception::Error(String::NewFromUtf8(isolate, reason).ToLocalChecked()));
}

void deliver(const FunctionCallbackInfo<Value>& args, Session& s) {
    Isolate* isolate = args.GetIsolate();
    if (s.lines && !s.lines->close()) return fail(isolate, "CPU wait returned repeatedly without blocking");
    if (!s.watch.close()) return fail(isolate, "Could not restore page observation state");
    auto memory = s.memory.Get(isolate);
    if (memory->Buffer()->GetBackingStore()->Data() != s.backing->Data() ||
        memory->Buffer()->ByteLength() != s.length)
        return fail(isolate, "Wasm memory grew during host page observation");
    const History& history = s.history;
    auto output = ArrayBuffer::New(isolate, history.used * sizeof(Entry));
    if (history.used)
        std::memcpy(output->Data(), history.data.get(), history.used * sizeof(Entry));
    auto rows = Uint32Array::New(output, 0, history.used * 4);
    if (s.lines) {
        // An anonymous cache-line sample never proves which worker wrote.
        if (!rows->DefineOwnProperty(isolate->GetCurrentContext(),
                String::NewFromUtf8Literal(isolate, "lineObserved"), True(isolate),
                PropertyAttribute(DontEnum | ReadOnly)).FromMaybe(false)) return;
    } else if (s.privatePages) {
        // A word request can outgrow the hardware. Keep the evidence type
        // truthful even when the caller chose a sparse subset.
        if (!rows->DefineOwnProperty(isolate->GetCurrentContext(),
                String::NewFromUtf8Literal(isolate, "pageObserved"), True(isolate),
                PropertyAttribute(DontEnum | ReadOnly)).FromMaybe(false)) return;
    }
    args.GetReturnValue().Set(rows);
}
void cleanup(void* value) {
    auto* session = static_cast<Session*>(value);
    auto** p = &pending;
    while (*p && *p != session) p = &(*p)->next;
    if (*p) *p = session->next;
    delete session;
}
void Finish(const FunctionCallbackInfo<Value>& args) {
    Isolate* isolate = args.GetIsolate();
    auto** p = &pending;
    while (*p && ((*p)->owner != isolate || (*p)->token.Get(isolate) != args.Data()))
        p = &(*p)->next;
    if (!*p) return fail(isolate, "Page observation has already ended");
    std::unique_ptr<Session> session(*p);
    *p = session->next;
    node::RemoveEnvironmentCleanupHook(isolate, cleanup, session.get());
    deliver(args, *session);
}

void observe(const FunctionCallbackInfo<Value>& args, bool deferred) {
    Isolate* isolate = args.GetIsolate();
    const auto mode = args.Data().As<Int32>()->Value();
    const bool publish = mode == Words && deferred && args.Length() == 3;
    if (args.Length() != (deferred && !publish ? 2 : 3) || !args[0]->IsWasmMemoryObject() ||
        !args[1]->IsFloat64Array() || (!deferred && !args[2]->IsFunction()))
        return fail(isolate, "Expected Wasm memory, live ranges and a valid page callback");
    Local<WasmMemoryObject> memory = args[0].As<WasmMemoryObject>();
    auto backing = memory->Buffer()->GetBackingStore();
    const size_t length = backing->ByteLength();
    if ((mode == Pages && backing->IsShared()) || !length || length > 0x100000000ULL)
        return fail(isolate, "Page observation requires private wasm32 memory");
    auto layout = args[1].As<Float64Array>();
    const size_t n = layout->Length() / 3;
    if (!n || layout->Length() != n*3 || n > length)
        return fail(isolate, "Invalid page observation ranges");
    // Snapshot metadata only. JS cannot change the registered data pages
    // or their stride by mutating the layout inside the callback.
    std::unique_ptr<double[]> values(new(std::nothrow) double[n*3]);
    std::unique_ptr<Span[]> spans(new(std::nothrow) Span[n]);
    if (!values || !spans || layout->CopyContents(values.get(), n*3*sizeof(double)) != n*3*sizeof(double))
        return fail(isolate, "Cannot snapshot live ranges");
    for (size_t i = 0; i < n*3; ++i) {
        double d = values[i];
        if (!(d >= 0 && d <= length) || size_t(d) != d) return fail(isolate, "Invalid range value");
    }
    for (size_t i = 0; i < n; ++i) {
        spans[i] = {size_t(values[i*3]), size_t(values[i*3+1]), size_t(values[i*3+2])};
    }
    // Private Wasm memory belongs to this worker. Switch to the existing
    // sparse page observer if the selected words need more debug registers.
    // Never change the permissions of a shared backing store.
    size_t slots = 0;
    if (mode == Words) {
        for (size_t i = 0; i < n; ++i) {
            const auto& span = spans[i];
            if (!span.width || span.width > 8 || (span.width & (span.width-1)) ||
                span.begin >= span.end || span.begin % span.width || span.end % span.width)
                return fail(isolate, "Expected aligned scalar words");
            slots += (span.end - span.begin) / span.width;
        }
    }
    // A shared backing store must stay writable for every worker. Beyond
    // the hardware registers we can sample only the requested words after
    // a line wake. The port retains its lifetime ID, not a writer claim.
    const bool sampleLines = slots > 4 && backing->IsShared();
    std::unique_ptr<Session> s(new(std::nothrow) Session(length, publish));
    if (!s || (!publish && (!s->history.data || !s->history.slots)))
        return fail(isolate, "Cannot allocate the page history");
    s->privatePages = slots > 4 && !sampleLines;
    s->memory.Reset(isolate, memory);
    s->backing = std::move(backing);
    s->spans = std::move(spans);
    operator_debug::Sink sink = History::add;
    void* sinkData = &s->history;
    if (publish) {
        s->port.reset(new(std::nothrow) operator_debug::WordPort());
        if (!s->port || !s->port->open(isolate->GetCurrentContext(), args[2],
                    *s->backing, s->spans.get(), n, sampleLines) ||
                memory->Buffer()->ByteLength() != length)
            return fail(isolate, "Expected an active shared word port covering the watched addresses");
        sink = operator_debug::WordPort::publish;
        sinkData = s->port.get();
    }
    if (mode == Lines || sampleLines) {
        if (!op_can_wait()) return fail(isolate, "64-byte WAITPKG unavailable on this CPU");
        s->lines.reset(new(std::nothrow) operator_debug::LineObserver());
        if (!s->lines || !s->lines->open(s->backing->Data(), length, s->spans.get(), n,
                sink, sinkData))
            return fail(isolate, "Select aligned live 64-byte lines within the logical processor budget");
    } else if (!s->watch.open(s->backing->Data(), length, MEM_PRIVATE, s->spans.get(), n,
            sink, sinkData, mode == Words && !s->privatePages)) {
        return fail(isolate, mode == Words && !s->privatePages ?
            "Select up to four aligned data words on a worker with no active debugger" :
            "Cannot arm Wasm page observation in this worker");
    }
    if (deferred) {
        auto token = Object::New(isolate);
        Local<Function> finish;
        if (!Function::New(isolate->GetCurrentContext(), Finish, token).ToLocal(&finish)) return;
        s->owner = isolate;
        s->token.Reset(isolate, token);
        s->next = pending;
        pending = s.release();
        node::AddEnvironmentCleanupHook(isolate, cleanup, pending);
        args.GetReturnValue().Set(finish);
        return;
    }
    auto result = args[2].As<Function>()->Call(isolate->GetCurrentContext(),
        Undefined(isolate), 0, nullptr);
    if (!result.IsEmpty()) deliver(args, *s);
}
void Capture(const FunctionCallbackInfo<Value>& args) { observe(args, false); }
void Begin(const FunctionCallbackInfo<Value>& args) { observe(args, true); }
// Native promises can belong to another realm. Do not inspect then or
// Symbol.toStringTag on arbitrary externref values returned by the host.
void IsHostPromise(const FunctionCallbackInfo<Value>& args) {
    args.GetReturnValue().Set(args.Length() && args[0]->IsPromise());
}
} // namespace

NODE_MODULE_INIT() {
    auto* isolate = context->GetIsolate();
    auto install = [&](Mode mode, const char* name, const char* kind) {
        auto selector = Int32::New(isolate, mode);
        auto fn = Function::New(context, Capture, selector).ToLocalChecked();
        auto begin = Function::New(context, Begin, selector).ToLocalChecked();
        fn->Set(context, String::NewFromUtf8Literal(isolate, "begin"), begin).Check();
        if (mode == Lines) fn->Set(context, String::NewFromUtf8Literal(isolate, "lineCapacity"),
            Integer::NewFromUnsigned(isolate, op_line_capacity())).Check();
        if (kind) fn->Set(context, String::NewFromUtf8Literal(isolate, "mode"),
            String::NewFromUtf8(isolate, kind).ToLocalChecked()).Check();
        NODE_SET_METHOD(fn.As<Object>(), "isPromise", IsHostPromise);
        exports->Set(context, String::NewFromUtf8(isolate, name).ToLocalChecked(), fn).Check();
    };
    install(Pages, "observeHostPages", nullptr);
    install(Words, "observeHostWords", "words");
    install(Lines, "observeHostLines", "lines");
}
