// Build-time LLVM pass for the owner's Windows x64 lesson translation unit.
// Record only scalar writes in the selected function. The writer and its
// pointers, atomic ordering and operands are left intact. No native hooks.
#include <llvm-c/Analysis.h>
#include <llvm-c/BitReader.h>
#include <llvm-c/BitWriter.h>
#include <llvm-c/Core.h>
#include <llvm-c/TargetMachine.h>
#include <llvm-c/Transforms/PassBuilder.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
#include <string_view>

namespace {
using V = LLVMValueRef;
using T = LLVMTypeRef;

[[noreturn]] void fail(const char* message) {
    std::fprintf(stderr, "Cannot record stores: %s\n", message);
    std::exit(1);
}

// Use the old value returned by the actual read-modify-write. Loading the
// destination again here could pick up a different thread's next operand.
V result(LLVMBuilderRef b, V op) {
    V arg = LLVMGetOperand(op, 1);
    switch (LLVMGetAtomicRMWBinOp(op)) {
    case LLVMAtomicRMWBinOpXchg: return arg;
    case LLVMAtomicRMWBinOpAdd: return LLVMBuildAdd(b, op, arg, "");
    case LLVMAtomicRMWBinOpSub: return LLVMBuildSub(b, op, arg, "");
    case LLVMAtomicRMWBinOpAnd: return LLVMBuildAnd(b, op, arg, "");
    case LLVMAtomicRMWBinOpOr: return LLVMBuildOr(b, op, arg, "");
    case LLVMAtomicRMWBinOpXor: return LLVMBuildXor(b, op, arg, "");
    case LLVMAtomicRMWBinOpNand: return LLVMBuildNot(b, LLVMBuildAnd(b, op, arg, ""), "");
    default: fail("unsupported atomic operation");
    }
}

unsigned width(T type) {
    switch (LLVMGetTypeKind(type)) {
    case LLVMFloatTypeKind: return 4;
    case LLVMDoubleTypeKind: return 8;
    case LLVMIntegerTypeKind: {
        unsigned bits = LLVMGetIntTypeWidth(type);
        if (bits == 8 || bits == 16 || bits == 32 || bits == 64) return bits / 8;
        break;
    }
    default: break;
    }
    fail("only 8/16/32/64-bit scalar stores are supported");
}

struct Hook {
    T type;
    V function;
    Hook(LLVMModuleRef module, const char* name, T ret, std::vector<T> params) {
        type = LLVMFunctionType(ret, params.data(), unsigned(params.size()), false);
        function = LLVMAddFunction(module, name, type);
        size_t length = 0;
        const auto assigned = LLVMGetValueName2(function, &length);
        if (std::string_view(assigned, length) != name)
            fail("reserved recording symbol already in use");
    }
    V call(LLVMBuilderRef builder, std::vector<V> args) {
        return LLVMBuildCall2(builder, type, function, args.data(), unsigned(args.size()), "");
    }
};

bool harmless(V op) {
    if (!LLVMIsAIntrinsicInst(op)) return false;
    size_t length = 0;
    const auto data = LLVMGetValueName2(LLVMGetCalledValue(op), &length);
    auto name = std::string_view(data, length);
    return name.find("llvm.lifetime.") == 0 || name.find("llvm.dbg.") == 0 ||
           name.find("llvm.assume") == 0 || name.find("llvm.expect.") == 0;
}

void instrument(LLVMContextRef ctx, LLVMModuleRef module, const char* name,
                unsigned index, uint64_t bytes, Hook& enter, Hook& emit, Hook& leave) {
    const auto fn = LLVMGetNamedFunction(module, name);
    if (!fn || !LLVMCountBasicBlocks(fn)) fail("expected a defined function, use its IR symbol");
    if (LLVMCountParams(fn) <= index || !bytes) fail("invalid argument index or buffer size");
    const auto base = LLVMGetParam(fn, index);
    if (LLVMGetTypeKind(LLVMTypeOf(base)) != LLVMPointerTypeKind ||
        LLVMGetPointerAddressSpace(LLVMTypeOf(base))) fail("the selected argument must be a data pointer");
    std::vector<V> writes, exits;
    for (auto block = LLVMGetFirstBasicBlock(fn); block; block = LLVMGetNextBasicBlock(block)) {
        for (auto op = LLVMGetFirstInstruction(block); op; op = LLVMGetNextInstruction(op)) {
            if (LLVMIsAStoreInst(op) || LLVMIsAAtomicRMWInst(op) || LLVMIsAAtomicCmpXchgInst(op)) {
                const auto dest = LLVMGetOperand(op, LLVMIsAStoreInst(op) ? 1 : 0);
                // Stack slots cannot alias a live pointer passed by the caller.
                if (!LLVMIsAAllocaInst(dest)) writes.push_back(op);
            }
            if (LLVMIsAReturnInst(op)) exits.push_back(op);
            if (LLVMIsAInvokeInst(op) || LLVMIsACallBrInst(op) || LLVMIsAResumeInst(op) ||
                (LLVMIsACallInst(op) && (LLVMIsTailCall(op) ||
                 !harmless(op)))) {
                auto text = LLVMPrintValueToString(op);
                std::fprintf(stderr, "Unsupported operation in %s: %s\n", name, text);
                LLVMDisposeMessage(text);
                fail("select a scalar leaf function without opaque calls, exceptions or bulk copies");
            }
        }
    }
    if (writes.empty() || exits.empty()) fail("no scalar writes or no normal return");
    auto b = LLVMCreateBuilderInContext(ctx);
    const auto u64 = LLVMInt64TypeInContext(ctx), u32 = LLVMInt32TypeInContext(ctx);
    LLVMPositionBuilderBefore(b, LLVMGetFirstInstruction(LLVMGetEntryBasicBlock(fn)));
    const auto session = enter.call(b, {LLVMBuildPtrToInt(b, base, u64, ""),
                                        LLVMConstInt(u64, bytes, false)});
    for (auto op : writes) {
        LLVMPositionBuilderBefore(b, LLVMGetNextInstruction(op));
        const bool store = LLVMIsAStoreInst(op), cas = LLVMIsAAtomicCmpXchgInst(op);
        const auto dest = LLVMGetOperand(op, store ? 1 : 0);
        if (LLVMGetPointerAddressSpace(LLVMTypeOf(dest))) fail("unsupported address space");
        const auto value = store ? LLVMGetOperand(op, 0) :
            cas ? LLVMGetOperand(op, 2) : result(b, op);
        const unsigned size = width(LLVMTypeOf(value));
        const auto bits = LLVMBuildBitCast(b, value, LLVMIntTypeInContext(ctx, size * 8), "");
        const auto raw = LLVMBuildZExtOrBitCast(b, LLVMBuildFreeze(b, bits, ""), u64, "");
        V length = LLVMConstInt(u32, size, false);
        if (cas) {
            const auto success = LLVMBuildExtractValue(b, op, 1, "");
            length = LLVMBuildSelect(b, success, length, LLVMConstNull(u32), "");
        }
        emit.call(b, {session, LLVMBuildPtrToInt(b, dest, u64, ""), raw, length});
    }
    for (auto op : exits) {
        LLVMPositionBuilderBefore(b, op);
        leave.call(b, {session});
    }
    LLVMDisposeBuilder(b);
    std::printf("%s: %zu scalar store sites\n", name, writes.size());
}
} // namespace

int main(int argc, char** argv) {
    if (argc < 6 || argc % 3) fail("expected input.bc, output.bc, symbol, pointer index and byte count");
    const auto ctx = LLVMContextCreate();
    LLVMMemoryBufferRef data = nullptr;
    LLVMModuleRef module = nullptr;
    char* error = nullptr;
    if (LLVMCreateMemoryBufferWithContentsOfFile(argv[1], &data, &error)) fail(error);
    if (LLVMParseBitcodeInContext2(ctx, data, &module)) fail("invalid LLVM bitcode");
    LLVMDisposeMemoryBuffer(data);
    if (std::strncmp(LLVMGetTarget(module), "x86_64-pc-windows-msvc", 22))
        fail("expected x64 Windows MSVC ABI");
    for (int i = 3; i < argc; i += 3) {
        const auto fn = LLVMGetNamedFunction(module, argv[i]);
        if (!fn || !LLVMCountBasicBlocks(fn)) fail("expected a defined function, use its IR symbol");
        for (int j = 3; j < i; j += 3)
            if (!std::strcmp(argv[j], argv[i])) fail("duplicate function");
        // Keep selected functions intact, even when main is in this file.
        const auto noinlineId = LLVMGetEnumAttributeKindForName("noinline", 8);
        LLVMRemoveEnumAttributeAtIndex(fn, LLVMAttributeFunctionIndex,
            LLVMGetEnumAttributeKindForName("alwaysinline", 12));
        LLVMAddAttributeAtIndex(fn, LLVMAttributeFunctionIndex,
            LLVMCreateEnumAttribute(ctx, noinlineId, 0));
    }
    LLVMInitializeX86TargetInfo();
    LLVMInitializeX86Target();
    LLVMInitializeX86TargetMC();
    LLVMTargetRef target = nullptr;
    if (LLVMGetTargetFromTriple(LLVMGetTarget(module), &target, &error)) fail(error);
    auto machine = LLVMCreateTargetMachine(target, LLVMGetTarget(module), "generic", "",
        LLVMCodeGenLevelDefault, LLVMRelocDefault, LLVMCodeModelDefault);
    if (!machine) fail("cannot create x64 target");
    auto options = LLVMCreatePassBuilderOptions();
    // Keep the program's scalar stores before optimizations could fuse them.
    if (auto e = LLVMRunPasses(module, "always-inline,function(mem2reg),cgscc(inline),function(sroa,simplifycfg)", machine, options))
        fail(LLVMGetErrorMessage(e));
    LLVMDisposePassBuilderOptions(options);
    LLVMDisposeTargetMachine(machine);
    const auto ptr = LLVMPointerTypeInContext(ctx, 0), none = LLVMVoidTypeInContext(ctx);
    const auto u64 = LLVMInt64TypeInContext(ctx), u32 = LLVMInt32TypeInContext(ctx);
    Hook enter(module, "operator_lesson_enter", ptr, {u64, u64});
    Hook emit(module, "operator_lesson_write", none, {ptr, u64, u64, u32});
    Hook leave(module, "operator_lesson_leave", none, {ptr});
    for (int i = 3; i < argc; i += 3)
        instrument(ctx, module, argv[i], unsigned(std::strtoul(argv[i+1], nullptr, 10)),
                   std::strtoull(argv[i+2], nullptr, 10), enter, emit, leave);
    if (LLVMVerifyModule(module, LLVMReturnStatusAction, &error)) fail(error);
    if (error) LLVMDisposeMessage(error);
    if (LLVMWriteBitcodeToFile(module, argv[2])) fail("cannot save verified bitcode");
    LLVMDisposeModule(module);
    LLVMContextDispose(ctx);
}
