// Prints what a program sees of faults, signals, string instructions, changing code and threads.
// scripts/verify-unkernel-guest.mjs compares the output of the emulator with that of the processor.
//
// SPDX-License-Identifier: MIT
#include <atomic>
#include <csetjmp>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <stdexcept>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <thread>
#include <ucontext.h>
#include <unistd.h>
#include <vector>

static uint64_t digest(const void *data, size_t size, uint64_t hash = 0xcbf29ce484222325) {
	for (size_t i = 0; i < size; i++)
		hash = (hash ^ static_cast<const uint8_t *>(data)[i]) * 0x100000001b3;
	return hash;
}

// Four pages of data with inaccessible pages around them.
constexpr size_t page = 4096, data_size = 4 * page;
static uint8_t *data;

static void fill() {
	for (size_t i = 0; i < data_size; i++) data[i] = i * 37 + (i >> 8);
}
// Addresses change from run to run.
static uint64_t relative(uint64_t value) {
	uint64_t base = reinterpret_cast<uint64_t>(data) - page;
	return value - base < data_size + 2 * page ? 0x1000000 + value - base : value;
}

// RUN(TEXT) executes instructions with the registers of `in` and leaves them in `out`. When one
// faults, they come from the signal handler instead.
struct Registers {
	uint64_t rax, rbx, rcx, rdx, rsi, rdi, rbp, r8, r9, r10, r11, r12, r13, r14, r15, flags;
};
extern "C" {
Registers in, out;
uint64_t kept[6], start;
void enter_run();
void leave_run();
}
asm(R"(
	.macro each_register op
	\op rax, 0; \op rbx, 8; \op rcx, 16; \op rdx, 24; \op rsi, 32; \op rdi, 40; \op rbp, 48
	\op r8, 56; \op r9, 64; \op r10, 72; \op r11, 80; \op r12, 88; \op r13, 96; \op r14, 104
	\op r15, 112
	.endm
	.macro each_kept op
	\op rbx, 0; \op rbp, 8; \op r12, 16; \op r13, 24; \op r14, 32; \op r15, 40
	.endm
	.macro save reg, offset
	mov %\reg, kept+\offset(%rip)
	.endm
	.macro restore reg, offset
	mov kept+\offset(%rip), %\reg
	.endm
	.macro load reg, offset
	mov in+\offset(%rip), %\reg
	.endm
	.macro store reg, offset
	mov %\reg, out+\offset(%rip)
	.endm
enter_run:
	each_kept save
	pop start(%rip)
	push start(%rip)
	movq in(%rip), %xmm3
	each_register load
	add $127, %r8
	ret
leave_run:
	each_register store
	pushfq
	pop out+120(%rip)
	each_kept restore
	cld
	ret
)");
// Clang cannot emit a naked lambda. Keep each instruction sequence in a static function.
#define RUN(text) \
	do { \
		struct Step { \
			__attribute__((naked)) static void run() { asm("call enter_run\n" text "\njmp leave_run"); } \
		}; \
		Step::run(); \
	} while (false)

static sigjmp_buf escape;
static siginfo_t info;
static uint64_t fault_ip, fault_xmm3;
static volatile sig_atomic_t fault_trap, fault_top, fault_tags;
static unsigned resume_after; // Length of the instruction to skip

static void on_fault(int, siginfo_t *what, void *context) {
	auto &machine = static_cast<ucontext_t *>(context)->uc_mcontext;
	greg_t *regs = machine.gregs;
	info = *what;
	fault_ip = regs[REG_RIP];
	fault_trap = regs[REG_TRAPNO];
	fault_top = (machine.fpregs->swd >> 11) & 7;
	fault_tags = machine.fpregs->ftw & 0xff;
	memcpy(&fault_xmm3, &machine.fpregs->_xmm[3], 8);
	out = {};
	static const int order[] = {REG_RAX, REG_RBX, REG_RCX, REG_RDX, REG_RSI, REG_RDI, REG_RBP,
		REG_R8, REG_R9, REG_R10, REG_R11, REG_R12, REG_R13, REG_R14, REG_R15, REG_EFL};
	auto values = reinterpret_cast<uint64_t *>(&out);
	for (int i = 0; i < 16; i++) values[i] = regs[order[i]];
	if (!resume_after) siglongjmp(escape, 1);
	regs[REG_RIP] += resume_after;
	regs[REG_RAX] = 0x1234;
	regs[REG_R12] ^= 0xff;
}

// Returns whether RUN ended without a fault.
template <class F> __attribute__((noinline)) static bool completes(F run) {
	if (sigsetjmp(escape, 1)) return false;
	run();
	return true;
}

static void print_registers(const char *name) {
	printf("%s:", name);
	out.flags &= 0x4c5; // CF PF ZF SF DF
	for (int i = 0; i < 16; i++) printf(" %lx", relative(reinterpret_cast<uint64_t *>(&out)[i]));
	puts("");
}
static void print_fault(const char *name) {
	uint64_t address = reinterpret_cast<uint64_t>(info.si_addr), ip = fault_ip - start;
	if (ip > page) ip = relative(fault_ip);
	printf("signal %d code %d address %lx ip %lx xmm3 %lx ", info.si_signo, info.si_code,
		address == fault_ip ? ip : relative(address), ip, fault_xmm3);
	print_registers(name);
}

static void try_to(const char *name, void (*run)()) {
	if (completes(run)) print_registers(name);
	else print_fault(name);
}
#define TRY(name, text) try_to(name, [] { RUN(text); })

static void set(uint64_t rsi, uint64_t rdi, uint64_t rcx, uint64_t rax, uint64_t rdx) {
	auto values = reinterpret_cast<uint64_t *>(&in);
	for (int i = 0; i < 16; i++) values[i] = 0x1111111111111111u * i;
	in.rsi = rsi, in.rdi = rdi, in.rcx = rcx, in.rax = rax, in.rdx = rdx;
}

static void memory_faults() {
	uint64_t first = reinterpret_cast<uint64_t>(data), hole = first + data_size;
	fill();
	set(hole, 5, 1, 2, 3);
	TRY("load", "mov (%rsi), %rax");
	TRY("compare", "cmp (%rsi), %rdi");
	TRY("after other changes", "inc %r12; add %r13, %rcx; mov (%rsi), %rax; inc %r13");
	TRY("flags of a compare", "cmp %rcx, %rax; mov (%rsi), %rax");
	TRY("vector load", "movups -8(%rsi), %xmm3");
	TRY("vector store", "movups %xmm3, (%rsi)");
	TRY("store across", "mov %rax, -4(%rsi)");
	TRY("push", "mov %rsp, out(%rip); lea 8(%rsi), %rsp; push %rax; mov out(%rip), %rsp");
	TRY("string", "mov %rsi, %rdi; sub $20, %rdi; mov %rdi, %rsi; sub $80, %rsi; mov $40, %ecx; "
				  "inc %r9; rep movsb; inc %r10");
	resume_after = 3;
	RUN("mov (%rsi), %rax");
	resume_after = 0;
	print_registers("resumed");
	set(first, 5, 1, 2, 3);
	TRY("misaligned load", "movaps 1(%rsi), %xmm3");
	TRY("misaligned store", "movaps %xmm3, 8(%rsi)");
	TRY("misaligned operand", "addps 4(%rsi), %xmm3");
	TRY("across pages", "movups %xmm3, 4089(%rsi); movups 4091(%rsi), %xmm3; movq %xmm3, %rax");
	TRY("null", "xor %esi, %esi; mov (%rsi), %rax");
	TRY("jump to data", "jmp *%rsi");
	TRY("jump to null", "xor %esi, %esi; jmp *%rsi");
	TRY("illegal", "ud2");
	TRY("privileged", "hlt");
	TRY("breakpoint", "int3");
	printf("data %016lx\n", digest(data, data_size));
}

static void divisions() {
	static const uint64_t values[] = {0, 1, 2, 3, 7, 100, 0x7fffffff, 0x80000000, 0xffffffff,
		0x123456789abcdef0, INT64_MAX, 1ull << 63, ~0ull, ~0ull - 6, 0xffffffff80000000};
	uint64_t hash = 0;
	int faults = 0;
	auto check = [&](auto divide) {
		for (uint64_t divisor : values)
			for (uint64_t low : values)
				for (uint64_t high : {0ull, 1ull, 6ull, ~0ull, 1ull << 31}) {
					set(divisor, 0, 0, low, high);
					// Overflows, and divisions by 0
					if (!completes(divide)) {
						faults += info.si_signo == SIGFPE && info.si_code == FPE_INTDIV &&
								fault_trap == 0 && fault_ip == start;
					}
					out.flags = 0;
					hash = digest(&out, sizeof(out), hash);
				}
	};
	check([] { RUN("div %rsi"); });
	check([] { RUN("idiv %rsi"); });
	check([] { RUN("div %esi"); });
	check([] { RUN("idiv %esi"); });
	check([] { RUN("div %si"); });
	check([] { RUN("idiv %sil"); });
	printf("divisions %016lx, %d faults\n", hash, faults);
}

// All results of a string instruction for many lengths, distances and faults.
template <class F> static void string_instruction(const char *name, int size, F run) {
	uint64_t first = reinterpret_cast<uint64_t>(data), hash = 0;
	auto check = [&](uint64_t from, uint64_t to, uint64_t count) {
		fill();
		set(first + from, first + to, count, 0x8182838485868788, 7);
		info = {};
		completes(run);
		uint64_t result[] = {out.rcx, relative(out.rsi), relative(out.rdi), out.rax,
			out.flags & 0x4c5, uint64_t(info.si_signo), relative(uint64_t(info.si_addr))};
		// The flags of a comparison that faults are not those of the processor.
		if (info.si_signo) result[4] = 0;
		hash = digest(result, sizeof(result), hash);
		hash = digest(data, data_size, hash);
	};
	for (int count : {0, 1, 3, 15, 16, 17, 31, 100, 300}) check(5000, 9001, count);
	for (int distance : {1, 2, 7, 8, 15, 16, 24, 63, 65, -1, -3, -8, -16, -40})
		check(2 * page, 2 * page + distance, 300);
	check(page - 8, 2 * page - 13, 700);                   // Over several pages
	check(256, data_size - 40 * size - 1, 100);            // The destination ends in a hole
	check(data_size - 33 * size - (size > 1), 512, 100);   // The source does
	check(data_size - 8, data_size - 16, 100);             // Both do
	check(33 * size, 40 * size + 1, 100);                  // Also downwards
	mprotect(data + 2 * page, page, PROT_READ);
	for (int count : {10, 100}) {
		info = {};
		set(first, first + 2 * page - 20 * size, count, 0x5152535455565758, 7);
		completes(run);
		hash = digest(&info.si_signo, sizeof(int), digest(&out.rcx, 8, hash));
	}
	mprotect(data + 2 * page, page, PROT_READ | PROT_WRITE);
	printf("%s %016lx\n", name, hash);
}
#define STRING(size, text) string_instruction(text, size, [] { RUN(text); })

static void strings() {
	STRING(1, "rep movsb");
	STRING(2, "rep movsw");
	STRING(4, "rep movsl");
	STRING(8, "rep movsq");
	STRING(1, "rep stosb");
	STRING(2, "rep stosw");
	STRING(4, "rep stosl");
	STRING(8, "rep stosq");
	STRING(1, "std; rep movsb");
	STRING(8, "std; rep movsq");
	STRING(4, "std; rep stosl");
	STRING(1, "repe cmpsb");
	STRING(1, "repne scasb");
	STRING(8, "rep lodsq");
}

static void changing_code() {
	constexpr int all = PROT_READ | PROT_WRITE | PROT_EXEC;
	auto code = static_cast<uint8_t *>(
		mmap(nullptr, 5 * page, all, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0));
	auto write = [](uint8_t *at, int value) { // mov eax, value; ret
		*at = 0xb8;
		memcpy(at + 1, &value, 4);
		at[5] = 0xc3;
	};
	uint64_t sum = 0;
	auto call = [&](uint8_t *at) {
		int result = 0;
		if (!completes([&] { result = reinterpret_cast<int (*)()>(at)(); }))
			result = info.si_signo * 100 + (fault_ip - reinterpret_cast<uint64_t>(code));
		sum = sum * 31 + result;
	};

	for (int i = 0; i < 300; i++) {
		write(code, i);
		call(code);
	}
	printf("same place %016lx\n", sum);

	// Another page jumps here.
	uint8_t *target = code + page + 100, *jump = code + 200;
	int distance = target - (jump + 5);
	*jump = 0xe9;
	memcpy(jump + 1, &distance, 4);
	for (int i = 0; i < 100; i++) {
		write(target, i);
		call(jump);
		call(jump);
		mprotect(code + page, page, PROT_READ);
		call(jump);
		mprotect(code + page, page, PROT_READ | PROT_EXEC);
		call(jump);
		munmap(code + page, page);
		call(jump);
		mmap(code + page, page, all, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
	}
	printf("other page %016lx\n", sum);

	for (int round = 0; round < 4; round++) {
		for (int i = 0; i < 500; i++) write(code + 2 * page + 8 * i, i * 7 + round);
		for (int i = 0; i < 3000; i++) call(code + 2 * page + i * 13 % 500 * 8);
	}
	printf("many targets %016lx\n", sum);

	// xor eax, eax; mov byte [rip + 1], VALUE; mov eax, 1; ret
	uint8_t self[] = {0x31, 0xc0, 0xc6, 0x05, 1, 0, 0, 0, 0, 0xb8, 1, 0, 0, 0, 0xc3};
	for (int i = 0; i < 20; i++) {
		self[8] = i;
		memcpy(code + 3 * page, self, sizeof(self));
		call(code + 3 * page);
	}
	printf("own block %016lx\n", sum);

	uint8_t *across = code + 3 * page - 2;
	for (int i = 0; i < 40; i++) {
		write(across, i * 0x01010101);
		call(across);
		across[3] ^= 0x55;
		call(across);
	}
	mprotect(code + 3 * page, page, PROT_NONE);
	call(across);
	printf("across pages %016lx\n", sum);
	munmap(code, 5 * page);
}

static void traced_steps() {
	static std::atomic<int> steps;
	struct sigaction action = {}, old;
	action.sa_handler = [](int) { steps++; };
	sigaction(SIGTRAP, &action, &old);
	for (int count = 1; count < 8; count++) {
		set(0, 0, count, 0, 0);
		RUN("pushfq; orq $0x100, (%rsp); popfq\n"
			"1: add %rcx, %rax; call 2f; dec %rcx; jnz 1b; jmp 3f\n"
			"2: add $2, %rax; ret\n"
			"3: pushfq; andq $~0x100, (%rsp); popfq");
		printf("traced %d steps, %lu\n", steps.exchange(0), out.rax);
	}
	sigaction(SIGTRAP, &old, nullptr);
}

struct SignalFP {
	sig_atomic_t mxcsr, cwd, xmm3;
};
static volatile SignalFP saved_fp, handler_fp;

// Keep the compiler from using XMM registers before we see the handler's initial state.
__attribute__((target("general-regs-only")))
static void on_fp_signal(int, siginfo_t *, void *context) {
	uint16_t cwd;
	asm volatile("stmxcsr %0; fnstcw %1; movd %%xmm3, %2"
		: "=m"(handler_fp.mxcsr), "=m"(cwd), "=m"(handler_fp.xmm3));
	handler_fp.cwd = cwd;
	auto fp = static_cast<ucontext_t *>(context)->uc_mcontext.fpregs;
	saved_fp.mxcsr = fp->mxcsr;
	saved_fp.cwd = fp->cwd;
	saved_fp.xmm3 = fp->_xmm[3].element[0];
}

static void signal_fp_state() {
	struct sigaction action = {}, old;
	action.sa_sigaction = on_fp_signal;
	action.sa_flags = SA_SIGINFO;
	if (sigaction(SIGUSR1, &action, &old)) exit(2);

	// Send the signal directly so no library call can change XMM3 on either side of it.
	pid_t pid = getpid();
	long tid = syscall(SYS_gettid);
	const uint32_t mxcsr = 0xdfa0;
	const uint16_t cwd = 0x077f;
	uint32_t old_mxcsr, returned_mxcsr, returned_xmm3;
	uint16_t old_cwd, returned_cwd;
	long call = SYS_tgkill;
	asm volatile("stmxcsr %0; fnstcw %1" : "=m"(old_mxcsr), "=m"(old_cwd));
	asm volatile("ldmxcsr %4; fldcw %5; movd %6, %%xmm3\n"
				 "syscall\n"
				 "stmxcsr %1; fnstcw %2; movd %%xmm3, %3"
		: "+a"(call), "=m"(returned_mxcsr), "=m"(returned_cwd), "=m"(returned_xmm3)
		: "m"(mxcsr), "m"(cwd), "r"(0x12345678), "D"(pid), "S"(tid), "d"(SIGUSR1)
		: "rcx", "r11", "xmm3", "cc", "memory");
	asm volatile("ldmxcsr %0; fldcw %1" : : "m"(old_mxcsr), "m"(old_cwd));
	if (sigaction(SIGUSR1, &old, nullptr) || call) exit(2);
	printf("signal fp saved %x/%x/%x handler %x/%x/%x returned %x/%x/%x\n",
		unsigned(saved_fp.mxcsr), unsigned(saved_fp.cwd), unsigned(saved_fp.xmm3),
		unsigned(handler_fp.mxcsr), unsigned(handler_fp.cwd), unsigned(handler_fp.xmm3),
		returned_mxcsr, unsigned(returned_cwd), returned_xmm3);
}

static void simd_exceptions() {
	// MXCSR bits 0 to 5 identify the exceptions. Their masks are seven bits higher.
	static constexpr struct {
		const char *name;
		double left, right;
		unsigned unmask, sticky = 0;
	} cases[] = {
		{"divide by zero", 1, 0, 4}, {"invalid", 0, 0, 1},
		{"overflow", 0x1p1023, 0.5, 8}, {"underflow", 0x1p-1022, 3, 16},
		{"inexact", 1, 3, 32}, {"exact", 1, 2, 32}, {"masked", 1, 0, 0},
		{"sticky exact", 1, 2, 4, 4}, {"sticky divide by zero", 1, 0, 4, 4}
	};
	static volatile sig_atomic_t current = -1;
	static struct {
		volatile sig_atomic_t code, trap, at_ip, operands, mxcsr;
	} fault;
	struct sigaction action = {}, old;
	action.sa_flags = SA_SIGINFO;
	action.sa_sigaction = [](int, siginfo_t *what, void *context) {
		if (current < 0) _exit(2); // The retry must complete.
		const auto &test = cases[current];
		current = -1;
		auto &machine = static_cast<ucontext_t *>(context)->uc_mcontext;
		auto fp = machine.fpregs;
		fault.code = what->si_code;
		fault.trap = machine.gregs[REG_TRAPNO];
		fault.at_ip = what->si_addr == reinterpret_cast<void *>(machine.gregs[REG_RIP]);
		fault.operands = !memcmp(&fp->_xmm[0], &test.left, 8) &&
						 !memcmp(&fp->_xmm[1], &test.right, 8);
		fault.mxcsr = fp->mxcsr;
		fp->mxcsr |= 0x1f80; // Retry the same instruction with all exceptions masked.
	};
	if (sigaction(SIGFPE, &action, &old)) exit(2);
	uint32_t original;
	asm volatile("stmxcsr %0" : "=m"(original));
	for (size_t i = 0; i < std::size(cases); i++) {
		const auto &test = cases[i];
		const uint32_t mode = (0x1f80 & ~(test.unmask << 7)) | test.sticky;
		uint32_t after;
		uint64_t result;
		fault = {};
		current = i;
		asm volatile("ldmxcsr %2; movsd %3, %%xmm0; movsd %4, %%xmm1\n"
					 "divsd %%xmm1, %%xmm0\n"
					 "movq %%xmm0, %0; stmxcsr %1; ldmxcsr %5"
			: "=m"(result), "=m"(after)
			: "m"(mode), "m"(test.left), "m"(test.right), "m"(original)
			: "xmm0", "xmm1", "memory");
		current = -1;
		printf("divsd %s code %d trap %d at ip %d operands %d mxcsr %x -> %x result %016lx\n",
			test.name, fault.code, fault.trap, fault.at_ip, fault.operands, unsigned(fault.mxcsr),
			after, result);
	}
	if (sigaction(SIGFPE, &old, nullptr)) exit(2);
}

static void mmx_state() {
	static struct {
		volatile sig_atomic_t code, top, tags, kept;
	} fault;
	struct sigaction action = {}, old;
	action.sa_flags = SA_SIGINFO;
	action.sa_sigaction = [](int, siginfo_t *what, void *context) {
		if (fault.code) _exit(2);
		auto fp = static_cast<ucontext_t *>(context)->uc_mcontext.fpregs;
		fault.code = what->si_code;
		fault.top = (fp->swd >> 11) & 7;
		fault.tags = fp->ftw & 0xff;
		// FLD1 placed 1 in physical register 7. Only a successful conversion may replace it.
		const long double one = 1;
		fault.kept = !memcmp(&fp->_st[(7 - fault.top) & 7], &one, 10);
		fp->mxcsr |= 0x1f80;
	};
	if (sigaction(SIGFPE, &action, &old)) exit(2);
	uint32_t original;
	uint16_t cwd;
	asm volatile("stmxcsr %0; fnstcw %1" : "=m"(original), "=m"(cwd));
	alignas(16) _libc_fpstate after;
	const float invalid[] = {42, 0x1p31f};
	alignas(16) const double inexact[] = {1.75, -2.75};
	for (bool truncate : {false, true}) {
		const uint32_t mode = truncate ? 0x0f80 : 0x1f00;
		fault = {};
#define MMX_CONVERT(op, src) \
		asm volatile("fninit; fld1; ldmxcsr %1; " op ", %%mm7; fxsave64 %0; " \
					 "emms; fninit; fldcw %3; ldmxcsr %4" \
			: "=m"(after) : "m"(mode), "m"(src), "m"(cwd), "m"(original) \
			: "st", "mm7", "xmm2", "memory")
		if (truncate) MMX_CONVERT("cvttpd2pi %2", inexact);
		else MMX_CONVERT("movq %2, %%xmm2; cvtps2pi %%xmm2", invalid);
#undef MMX_CONVERT
		uint64_t bits;
		memcpy(&bits, after._st[7].significand, 8);
		printf("mmx %s code %d top %d tags %x kept %d result %04x:%016lx\n",
			truncate ? "cvttpd2pi" : "cvtps2pi", fault.code, fault.top, unsigned(fault.tags),
			fault.kept, unsigned(after._st[7].exponent), bits);
	}
	if (sigaction(SIGFPE, &old, nullptr)) exit(2);

	// Only register sources enter MMX mode. A memory conversion leaves the x87 stack alone.
	const uint64_t pair = 0x0000000100000002;
	alignas(16) _libc_fpstate single, both;
	asm volatile("fninit; fld1; cvtpi2ps %3, %%xmm0; fxsave64 %0; "
				 "cvtpi2pd %3, %%xmm1; fxsave64 %1; movq %3, %%mm3; fxsave64 %2; "
				 "emms; fninit; fldcw %4; ldmxcsr %5"
		: "=m"(single), "=m"(both), "=m"(after)
		: "m"(pair), "m"(cwd), "m"(original)
		: "st", "mm3", "xmm0", "xmm1", "memory");
	printf("mmx m64 top/tags %u/%x %u/%x movq %u/%x exponent %04x\n",
		(single.swd >> 11) & 7u, single.ftw & 0xffu, (both.swd >> 11) & 7u,
		both.ftw & 0xffu, (after.swd >> 11) & 7u, after.ftw & 0xffu,
		unsigned(after._st[3].exponent));

	// EMMS also resets TOP when the last instruction used the x87 stack directly.
	asm volatile("fninit; fld1; emms; fxsave64 %0; fninit; fldcw %1"
		: "=m"(after) : "m"(cwd) : "st", "memory");
	printf("mmx emms top/tags %u/%x\n", (after.swd >> 11) & 7u, after.ftw & 0xffu);

	// Both the MOVQ memory store and the later integer writeback of MOVD can fault.
	auto memory_fault = [](const char *name, auto run) {
		if (completes(run)) exit(2);
		printf("mmx %s signal %d top/tags %d/%x\n", name, info.si_signo,
			fault_top, unsigned(fault_tags));
	};
	auto hole = data + data_size;
	memory_fault("movq load", [=] {
		asm volatile("fninit; fld1; movq (%0), %%mm7; emms" : : "r"(hole) : "st", "mm7", "memory");
	});
	memory_fault("movq store", [=] {
		asm volatile("fninit; fld1; movq %%mm7, (%0); emms" : : "r"(hole) : "st", "mm7", "memory");
	});
	memory_fault("movd store", [=] {
		asm volatile("fninit; fld1; movd %%mm7, (%0); emms" : : "r"(hole) : "st", "mm7", "memory");
	});
	asm volatile("fninit; fldcw %0; ldmxcsr %1" : : "m"(cwd), "m"(original) : "memory");
}

static void x87_exceptions() {
	static constexpr struct {
		const char *name;
		long double left, right;
		unsigned unmask;
	} cases[] = {
		{"divide by zero", 1, 0, 4}, {"invalid", 0, 0, 1},
		{"overflow", 0x1p16383L, 0.5L, 8}, {"underflow", 0x1p-16382L, 2, 16},
		{"round up", 1, 3, 32}, {"round down", 1, 7, 32}, {"exact", 1, 2, 32}
	};
	static volatile sig_atomic_t current = -1;
	static std::atomic<uint64_t> significand;
	static struct {
		volatile sig_atomic_t code, trap, at_ip, fip, operands, sw, tags, exponent;
	} fault;
	struct sigaction action = {}, old;
	action.sa_flags = SA_SIGINFO;
	action.sa_sigaction = [](int, siginfo_t *what, void *context) {
		if (current < 0) _exit(2);
		const auto &test = cases[current];
		current = -1;
		auto &machine = static_cast<ucontext_t *>(context)->uc_mcontext;
		auto fp = machine.fpregs;
		auto regs = machine.gregs;
		fault.code = what->si_code;
		fault.trap = regs[REG_TRAPNO];
		// RIP points at the waiting instruction, the saved x87 IP at the division.
		fault.at_ip = regs[REG_RIP] == regs[REG_R9] &&
					  what->si_addr == reinterpret_cast<void *>(regs[REG_RIP]);
		fault.fip = fp->rip == uint64_t(regs[REG_R8]);
		fault.sw = fp->swd;
		fault.tags = fp->ftw & 0xff;
		fault.operands = fault.tags == 0xc0 && !memcmp(&fp->_st[0], &test.right, 10) &&
						 !memcmp(&fp->_st[1], &test.left, 10);
		fault.exponent = fp->_st[0].exponent;
		uint64_t bits;
		memcpy(&bits, fp->_st[0].significand, 8);
		significand = bits;
		fp->cwd |= 0x3f;
		fp->swd &= ~0x80ff; // Clear the pending exception before resuming.
	};
	if (sigaction(SIGFPE, &action, &old)) exit(2);
	uint16_t original;
	asm volatile("fnstcw %0" : "=m"(original));
	const char *triggers[] = {"fwait", "fld1", "fnclex", "fnstsw/fwait"};
	for (size_t i = 0; i < std::size(cases); i++) {
		const auto &test = cases[i];
		const uint16_t control = 0x037f & ~test.unmask;
		for (size_t mode = 0; mode < std::size(triggers); mode++) {
			fault = {};
			significand = 0;
			current = i;
			uint16_t after;
#define X87_WAIT(before, op) \
	asm volatile("fninit; fldcw %1; fldt %2; fldt %3\n" \
				 "lea 1f(%%rip), %%r8; lea 2f(%%rip), %%r9\n" \
				 "1: fdivrp\n" before "\n2: " op "\nfnstsw %0; fninit; fldcw %4" \
		: "=m"(after) : "m"(control), "m"(test.left), "m"(test.right), "m"(original) \
		: "rax", "r8", "r9", "st", "st(1)", "st(2)", "memory")
			if (mode == 0) X87_WAIT("", "fwait");
			else if (mode == 1) X87_WAIT("", "fld1");
			else if (mode == 2) X87_WAIT("", "fnclex; fwait");
			else X87_WAIT("fnstsw %%ax", "fwait");
#undef X87_WAIT
			current = -1;
			// Only C1 is defined among the condition codes after division.
			printf("x87 %s/%s code %d trap %d at ip %d fip %d operands %d sw %x tags %x "
				   "st0 %04x:%016lx after %x\n",
				test.name, triggers[mode], fault.code, fault.trap,
				fault.at_ip, fault.fip, fault.operands, unsigned(fault.sw) & 0xbaff,
				unsigned(fault.tags), unsigned(fault.exponent), significand.load(), after & 0xbaffu);
		}
	}
	if (sigaction(SIGFPE, &old, nullptr)) exit(2);
}

static void x87_conversions() {
	uint16_t original, status;
	asm volatile("fnstcw %0" : "=m"(original));

	// With 24-bit precision the operands still load exactly, so cancellation leaves 2^-30.
	const uint16_t single = 0x007f;
	const double input = 1 + 0x1p-30;
	double loaded, difference;
	asm volatile("fninit; fldcw %3; fldl %4; fstpl %0; fld1; fchs; faddl %4; fstpl %1; "
				 "fnstsw %2; fninit; fldcw %5"
		: "=m"(loaded), "=m"(difference), "=m"(status)
		: "m"(single), "m"(input), "m"(original) : "st", "memory");
	printf("x87 load %a difference %a sw %x\n", loaded, difference, status & 0xbaffu);

	// Capture C1, TOP and the pending exceptions before another waiting instruction.
	// An unmasked invalid or range exception must leave the destination and TOP intact.
	static constexpr struct {
		long double input;
		unsigned unmask;
	} cases[] = {
		{1.75L, 32}, {-1.75L, 0}, {0x1p40L, 1}, {0x1p200L, 8}, {0x1p-200L, 16},
		{0x1.ffffffp-127L, 16}, {0x1.0000018p0L, 0}
	};
	for (const auto &test : cases) {
		const uint16_t control = 0x037f & ~test.unmask;
		uint32_t result;
#define X87_STORE(op) \
		result = 0x12345678; \
		asm volatile("fninit; fldcw %2; fldt %3; " #op " %0; fnstsw %1; fninit; fldcw %4" \
			: "+m"(result), "=m"(status) : "m"(control), "m"(test.input), "m"(original) \
			: "st", "memory"); \
		printf("x87 " #op " result %08x sw %x\n", result, status & 0xbaffu)
		X87_STORE(fistpl);
		X87_STORE(fisttpl);
		X87_STORE(fstps);
#undef X87_STORE
	}

	for (const long double value : {-1.L, 1.75L, 2.L, 16777217.L}) {
		const uint16_t control = single & ~1;
		long double result;
#define X87_UNARY(op) \
		asm volatile("fninit; fldcw %2; fldt %3; " #op "; fnstsw %1; fnclex; fstpt %0; " \
					 "fninit; fldcw %4" \
			: "=m"(result), "=m"(status) : "m"(control), "m"(value), "m"(original) \
			: "st", "memory"); \
		printf("x87 " #op " result %La sw %x\n", result, status & 0xbaffu)
		X87_UNARY(fsqrt);
		X87_UNARY(frndint);
#undef X87_UNARY
	}
}

static void x87_remainders() {
	uint16_t original;
	asm volatile("fnstcw %0" : "=m"(original));
	static constexpr struct {
		long double dividend, divisor;
		uint16_t control;
	} cases[] = {
		{5.L, 2.L, 0x037f}, {7.L, 2.L, 0x037f}, // Nearest even rounds in both directions.
		{0.5L, 0.1L, 0x007f}, {-0.75L, 0.1L, 0x027f},
		{0x1.0123456789abcdefp170L, 0.1L, 0x007f}, // Multiple partial remainders.
		{7.L, 0.L, 0x037e}, {1.L, 0x1p-16400L, 0x037d}
	};
	for (const auto &test : cases) {
		long double result;
		uint16_t status;
		// Stop on a pending exception or when C2 clears. Read the quotient bits
		// before storing the result, since the store can change C1.
#define X87_REMAINDER(op) \
		asm volatile("fninit; fldt %2; fldt %3; fldcw %4; 1: " #op "; fnstsw %%ax; " \
					 "test $0x80, %%ax; jnz 2f; test $0x400, %%ax; jnz 1b; " \
					 "2: fnclex; fstpt %0; fninit; fldcw %5" \
			: "=m"(result), "=a"(status) \
			: "m"(test.divisor), "m"(test.dividend), "m"(test.control), "m"(original) \
			: "st", "st(1)", "cc", "memory"); \
		printf("x87 " #op " result %La sw %x\n", result, status & (status & 0x80 ? 0xb8ffu : 0xffffu))
		X87_REMAINDER(fprem);
		X87_REMAINDER(fprem1);
#undef X87_REMAINDER
	}
}

// Signals come at any time and must not change what the program has in registers.
static void timer_signals() {
	static std::atomic<int> ticks;
	struct sigaction action = {};
	action.sa_flags = SA_RESTART;
	action.sa_handler = [](int) {
		char text[64];
		snprintf(text, sizeof(text), "%f", ticks++ * 1.5);
	};
	sigaction(SIGALRM, &action, nullptr);
	itimerval timer = {{0, 2000}, {0, 2000}};
	setitimer(ITIMER_REAL, &timer, nullptr);
	int wrong = 0;
	for (int round = 0; round < 1000 && (round < 5 || ticks < 100); round++) {
		set(5, 6, 3, 1, 4);
		RUN("mov $200000, %r14d; cvtsi2sd %rcx, %xmm3; xorps %xmm0, %xmm0; stc\n"
			"1: adc $0, %rax; addsd %xmm3, %xmm0; sub $1, %rax; xor %rcx, %rdx; xor %rcx, %rdx\n"
			"stc; dec %r14; jnz 1b\n"
			"cvttsd2si %xmm0, %r14");
		Registers expected = in;
		expected.r8 += 127;
		expected.r14 = 600000;
		wrong += memcmp(&expected, &out, offsetof(Registers, flags)) != 0;
	}
	// Not even a loop without calls or memory accesses may hold them up.
	int before = ticks;
	set(0, 0, 60000000, 0, 0);
	RUN("1: dec %rcx; jnz 1b");
	printf("timer: %d wrong, %s\n", wrong, ticks > before ? "interrupted" : "not interrupted");
	setitimer(ITIMER_REAL, &(timer = {}), nullptr);
}

static void threads() {
	std::atomic<long> shared = 0;
	for (int round = 0; round < 2; round++) {
		std::vector<std::thread> workers;
		for (int id = 1; id <= 6; id++)
			workers.emplace_back([&, id] {
				double x = id;
				for (int i = 0; i < 20000; i++) {
					shared += id;
					x = __builtin_sqrt(x * x + 1);
				}
				shared += static_cast<long>(x * 1000);
			});
		for (auto &worker : workers) worker.join();
	}
	printf("threads %ld\n", shared.load());
	fflush(stdout);
	pid_t child = fork();
	if (!child) _exit(shared & 0x3f);
	int status;
	waitpid(child, &status, 0);
	printf("child %x\n", status);
}

__attribute__((noinline)) static int deep(int depth) {
	volatile char space[256];
	space[depth & 0xff] = depth;
	if (!depth) throw std::runtime_error("deep");
	return deep(depth - 1) + space[depth & 0xff];
}

int main() {
	data = static_cast<uint8_t *>(mmap(nullptr, data_size + 2 * page, PROT_NONE,
			   MAP_PRIVATE | MAP_ANONYMOUS, -1, 0)) + page;
	mprotect(data, data_size, PROT_READ | PROT_WRITE);
	stack_t stack = {.ss_sp = malloc(65536), .ss_flags = 0, .ss_size = 65536};
	sigaltstack(&stack, nullptr);
	struct sigaction action = {};
	action.sa_sigaction = on_fault;
	action.sa_flags = SA_SIGINFO | SA_NODEFER | SA_ONSTACK;
	for (int signal : {SIGSEGV, SIGBUS, SIGFPE, SIGILL, SIGTRAP}) sigaction(signal, &action, nullptr);

	memory_faults();
	divisions();
	strings();
	changing_code();
	traced_steps();
	signal_fp_state();
	simd_exceptions();
	mmx_state();
	x87_exceptions();
	x87_conversions();
	x87_remainders();
	timer_signals();
	threads();
	int caught = 0;
	for (int i = 0; i < 300; i++) {
		try {
			deep(i % 50);
		} catch (const std::exception &) {
			caught++;
		}
	}
	printf("caught %d\n", caught);
	fflush(stdout);
	completes([] { deep(1 << 30); }); // Overflows the stack
	printf("overflow: signal %d\n", info.si_signo);
}
