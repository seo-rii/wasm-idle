// Prints digests of what x86-64 instructions do. scripts/verify-unkernel-guest.mjs compares the
// output of the emulator with that of the processor.
//
//   echo FIRST_SEED SEEDS | ./instructions
//
// SPDX-License-Identifier: MIT
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <iterator>
#include <sys/mman.h>
#include <xmmintrin.h>

static uint64_t digest(const void *data, size_t size, uint64_t hash = 0xcbf29ce484222325) {
	for (size_t i = 0; i < size; i++)
		hash = (hash ^ static_cast<const uint8_t *>(data)[i]) * 0x100000001b3;
	return hash;
}

static uint64_t state;
static uint64_t random64() {
	state ^= state << 13;
	state ^= state >> 7;
	return state ^= state << 17;
}
static unsigned below(unsigned n) { return (random64() >> 20) % n; }
static bool one_in(unsigned n) { return below(n) == 0; }

// The registers and memory that a random sequence works on. RDI points here before and after.
struct Machine {
	uint64_t regs[16];
	uint64_t flags, pad;
	alignas(16) uint8_t xmm[16][16];
	uint8_t memory[4096];
};
static Machine machine;

enum { RAX, RCX, RDX, RBX, RSP, RBP, RSI, RDI, R13 = 13, R14, R15 };
enum { CF = 1, ZF = 2, SF = 4, OF = 8, PF = 16 };
constexpr int W = 8; // REX.W

static uint8_t *code;
static void emit(std::initializer_list<int> bytes) {
	for (int byte : bytes) *code++ = byte;
}
static void emit32(uint32_t value) {
	memcpy(code, &value, 4);
	code += 4;
}

// R15 is the base of the memory operands. The stack pointer keeps its meaning.
static int any_reg() {
	int reg = below(14);
	return reg < RSP ? reg : reg + 1;
}
static int reg_except_rax_rdx() {
	for (;;)
		if (int reg = any_reg(); reg != RAX && reg != RDX) return reg;
}
static void opcode(int prefix, int rex, int op, int reg, int base) {
	if (prefix) emit({prefix});
	emit({0x40 | rex | (reg >> 3) << 2 | base >> 3});
	if (op > 0xff) emit({op >> 8});
	emit({op});
}
// OP reg, rm. A group's opcode extension takes the place of reg.
static void op_rr(int rex, int op, int reg, int rm, int prefix = 0) {
	opcode(prefix, rex, op, reg, rm);
	emit({0xc0 | (reg & 7) << 3 | (rm & 7)});
}
static void op_rm(int rex, int op, int reg, int prefix = 0, int align = 1) {
	opcode(prefix, rex, op, reg, R15);
	emit({0x80 | (reg & 7) << 3 | (R15 & 7)});
	emit32(below(4000 / align) * align);
}

static void define_flags() { op_rr(W, 0x39, R14, R13); }
// Sometimes copy flags that the last instruction defined to registers.
static void read_flags(int flags) {
	static const uint8_t condition[] = {2, 4, 8, 0, 10};
	for (int i = 0; i < 5; i++)
		if (flags >> i & 1 && one_in(3)) op_rr(0, 0x0f90 + condition[i], 0, any_reg());
}

static void integer_operation(int w) {
	switch (below(16)) {
	case 0: case 1: case 2: { // add or adc sbb and sub xor cmp, also for 8 and 16 bits
		int op = below(8), prefix = 0, form = one_in(2) ? 1 : 3;
		int size = below(5);
		if (size < 2) w = 0;
		if (size == 0) form--;
		if (size == 1) prefix = 0x66;
		if (one_in(3)) op_rm(w, op * 8 + form, any_reg(), prefix);
		else op_rr(w, op * 8 + form, any_reg(), any_reg(), prefix);
		break;
	}
	case 3: // The same with a constant
		if (one_in(2)) {
			op_rr(w, 0x83, below(8), any_reg());
			emit({static_cast<int>(random64() & 0xff)});
		} else {
			op_rr(w, 0x81, below(8), any_reg());
			emit32(random64());
		}
		break;
	case 4: // mov
		if (one_in(3)) op_rr(w, 0x8b, any_reg(), any_reg());
		else op_rm(w, one_in(2) ? 0x8b : 0x89, any_reg());
		break;
	case 5: { // movzx movsx
		int op = 0x0fb6 + below(2) + 8 * below(2);
		if (one_in(2)) op_rr(w, op, any_reg(), any_reg());
		else op_rm(w, op, any_reg());
		break;
	}
	case 6: { // lea
		int reg = any_reg(), base = any_reg(), index = any_reg();
		emit({0x40 | w | (reg >> 3) << 2 | (index >> 3) << 1 | base >> 3, 0x8d});
		emit({0x84 | (reg & 7) << 3});
		emit({static_cast<int>(below(4) << 6) | (index & 7) << 3 | (base & 7)});
		emit32(random64());
		break;
	}
	case 7: // cmov setcc
		if (one_in(2)) op_rr(w, 0x0f40 + below(16), any_reg(), any_reg());
		else op_rr(0, 0x0f90 + below(16), 0, any_reg());
		break;
	case 8: { // Shifts and rotates. The overflow flag is only defined for one bit.
		int op = below(7), size = below(4), count = 1 + below(size == 0 ? 7 : size == 1 ? 15 : 31);
		if (op == 6) op = 7;
		int defined = op < 4 ? CF : CF | ZF | SF | PF;
		if (one_in(3)) {
			op_rr(w, 0xd3, op, any_reg());
		} else {
			op_rr(size < 2 ? 0 : w, size == 0 ? 0xc0 : 0xc1, op, any_reg(), size == 1 ? 0x66 : 0);
			emit({count});
			if (count == 1) defined |= OF;
		}
		read_flags(defined);
		define_flags();
		break;
	}
	case 9: // imul mul
		if (one_in(2)) op_rr(w, 0x0faf, any_reg(), any_reg());
		else op_rr(w, 0xf7, 4 + below(2), any_reg());
		read_flags(CF | OF);
		define_flags();
		break;
	case 10: // not neg inc dec
		if (one_in(2)) op_rr(w, 0xf7, 2 + below(2), any_reg());
		else op_rr(w, 0xff, below(2), any_reg());
		break;
	case 11: { // div, with a divisor that is not 0
		int divisor = reg_except_rax_rdx();
		op_rr(w, 0x83, 1, divisor);
		emit({1});
		op_rr(0, 0x31, RDX, RDX);
		op_rr(w, 0xf7, 6, divisor);
		define_flags();
		break;
	}
	case 12: { // idiv by up to 127 or its negative, without an overflow
		int divisor = reg_except_rax_rdx();
		op_rr(w, 0x83, 4, divisor);
		emit({0x7f});
		op_rr(w, 0x83, 1, divisor);
		emit({1});
		if (one_in(2)) op_rr(w, 0xf7, 3, divisor);
		op_rr(w, 0xd1, 7, RAX);
		emit({0x40 | w, 0x99});
		op_rr(w, 0xf7, 7, divisor);
		define_flags();
		break;
	}
	case 13: { // push pop
		int first = any_reg(), second = any_reg();
		emit({0x40 | first >> 3, 0x50 | (first & 7), 0x40 | second >> 3, 0x50 | (second & 7)});
		first = any_reg(), second = any_reg();
		emit({0x40 | first >> 3, 0x58 | (first & 7), 0x40 | second >> 3, 0x58 | (second & 7)});
		break;
	}
	case 14: { // Branches, which end a translated block, to the next or over a few instructions
		if (one_in(2)) {
			emit({0xeb, 0});
			break;
		}
		emit({static_cast<int>(0x70 + below(16)), 0});
		uint8_t *branch = code;
		for (int i = 1 + below(3); i; i--) op_rr(W, one_in(2) ? 0x01 : 0x31, any_reg(), any_reg());
		branch[-1] = code - branch;
		define_flags();
		break;
	}
	default: { // popcnt tzcnt lzcnt, bt bts btr btc
		if (one_in(2)) {
			int op = below(3);
			static const int ops[] = {0x0fb8, 0x0fbc, 0x0fbd};
			op_rr(w, ops[op], any_reg(), any_reg(), 0xf3);
			read_flags(op ? CF | ZF : ZF);
		} else {
			op_rr(w, 0x0fa3 | below(4) << 3, any_reg(), any_reg());
			read_flags(CF);
		}
		define_flags();
	}
	}
}

static void vector_operation(int w) {
	// padd* psub* pand* por pxor pcmp* punpck* pmul* pmadd* pmin* pmax* psad* pavg* pack* ps*l* psr*
	static const uint8_t ops[] = {
		0xd4, 0xfe, 0xfd, 0xfc, 0xfb, 0xfa, 0xf9, 0xf8, 0xef, 0xeb, 0xdb, 0xdf, 0x74, 0x75, 0x76,
		0x64, 0x65, 0x66, 0x60, 0x61, 0x62, 0x6c, 0x68, 0x69, 0x6a, 0x6d, 0xf4, 0xd5, 0xe5, 0xe4,
		0xf5, 0xda, 0xde, 0xea, 0xee, 0xf6, 0xe0, 0xe3, 0x63, 0x6b, 0x67, 0xf3, 0xd3, 0xf2, 0xe2};
	switch (below(6)) {
	case 0: case 1:
		op_rr(0, 0x0f00 | ops[below(std::size(ops))], below(16), below(16), 0x66);
		break;
	case 2: { // movups movupd movss movsd movaps movapd movdqa movdqu
		static const uint8_t prefixes[] = {0, 0x66, 0xf3, 0xf2};
		static const uint8_t moves[] = {0x10, 0x11, 0x28, 0x29, 0x6f, 0x7f};
		int op = below(6), prefix = prefixes[op < 2 ? below(4) : op < 4 ? below(2) : 1 + below(2)];
		bool aligned = op >= 2 && prefix != 0xf3;
		op_rm(0, 0x0f00 | moves[op], below(16), prefix, aligned ? 16 : 1);
		break;
	}
	case 3: // movd movq
		op_rr(w, one_in(2) ? 0x0f6e : 0x0f7e, below(16), any_reg(), 0x66);
		break;
	case 4: // pmovmskb movmskpd
		op_rr(0, one_in(2) ? 0x0fd7 : 0x0f50, any_reg(), below(16), 0x66);
		break;
	default: // pshufd
		op_rr(0, 0x0f70, below(16), below(16), 0x66);
		emit({static_cast<int>(random64() & 0xff)});
	}
}

static void random_sequence(uint8_t *entry) {
	code = entry;
	emit({0x53, 0x55, 0x41, 0x54, 0x41, 0x55, 0x41, 0x56, 0x41, 0x57, 0x57});
	auto each_register = [](int mov, int movaps) {
		for (int i = 0; i < 16; i++) {
			emit({0x40 | (i >> 3) << 2, 0x0f, movaps, 0x87 | (i & 7) << 3});
			emit32(offsetof(Machine, xmm) + 16 * i);
		}
		for (int i = 0; i < 16; i++) {
			if (i == RSP || i == RDI) continue;
			emit({0x48 | (i >> 3) << 2, mov, 0x87 | (i & 7) << 3});
			emit32(8 * i);
		}
	};
	each_register(0x8b, 0x28);
	emit({0x48, 0x8b, 0x7f, 8 * RDI});
	define_flags();
	for (int i = 5 + below(60); i; i--) {
		if (one_in(5)) vector_operation(W * below(2));
		else integer_operation(W * below(2));
	}
	emit({0x57, 0x48, 0x8b, 0x7c, 0x24, 8}); // push rdi; mov rdi, [rsp + 8]
	each_register(0x89, 0x29);
	emit({0x58, 0x48, 0x89, 0x47, 8 * RDI});
	emit({0x9c, 0x58, 0x48, 0x89, 0x87}); // pushfq; pop rax; mov [rdi + flags], rax
	emit32(offsetof(Machine, flags));
	emit({0x5f, 0x41, 0x5f, 0x41, 0x5e, 0x41, 0x5d, 0x41, 0x5c, 0x5d, 0x5b, 0xc3});
}

static void sequences(int first, int count) {
	static const uint64_t edges[] = {0, 1, 2, 0x7f, 0x80, 0xff, 0x7fff, 0x8000, 0xffff, 0x7fffffff,
		0x80000000, 0xffffffff, 0x100000000, INT64_MAX, 1ull << 63, ~0ull, ~1ull};
	// A page of code that changes all the time also tests that old translations go away.
	auto buffer = static_cast<uint8_t *>(mmap(nullptr, 1 << 16, PROT_READ | PROT_WRITE | PROT_EXEC,
		MAP_PRIVATE | MAP_ANONYMOUS, -1, 0));
	for (int seed = first; seed < first + count; seed++) {
		state = seed * 0x9e3779b97f4a7c15 + 1;
		uint64_t hash = 0;
		for (uint8_t &byte : machine.memory) byte = random64();
		for (int i = 0; i < 40; i++) {
			uint8_t *entry = buffer + below(200) * 16;
			random_sequence(entry);
			for (uint64_t &reg : machine.regs) reg = one_in(3) ? edges[below(17)] : random64();
			for (int runs = 1 + below(3); runs; runs--) {
				machine.regs[R15] = reinterpret_cast<uint64_t>(machine.memory);
				reinterpret_cast<void (*)(Machine *)>(entry)(&machine);
				machine.regs[R15] = machine.regs[RSP] = 0;
				machine.flags &= 0x8c5;
				hash = digest(&machine, sizeof(machine), hash);
			}
		}
		printf("seed %d %016lx\n", seed, hash);
	}
}

template <class T> struct Name;
template <> struct Name<double> {
	using Bits = uint64_t;
	static constexpr Bits sign = 1ull << 63, infinity = 0x7ff0000000000000, normal = 1ull << 52;
};
template <> struct Name<float> {
	using Bits = uint32_t;
	static constexpr Bits sign = 1u << 31, infinity = 0x7f800000, normal = 1u << 23;
};

// OP with all pairs of operands, for all rounding modes, with FTZ and DAZ, and with and without the
// inexact flag, which decides whether the emulator can use the host's arithmetic.
template <class T, class F>
static void floating_point(const char *name, F operation, bool with_daz = true) {
	using Bits = typename Name<T>::Bits;
	constexpr Bits normal = Name<T>::normal, infinity = Name<T>::infinity;
	auto bits = [](T value) { return __builtin_bit_cast(Bits, value); };
	const Bits operands[] = {0, 1, normal - 1, normal, normal + 1, normal * 2 - 1, normal * 2,
		normal * 30, infinity / 2, bits(0.1), bits(0.5), bits(1), bits(1.5), bits(3), bits(1e10),
		bits(2147483647), bits(2147483648), bits(9.2e18), bits(9223372036854775808.), bits(1.1e19),
		infinity - 1, infinity - normal, infinity, infinity + 1, infinity | normal / 2};
	uint64_t hash = 0;
	for (unsigned mode = 0; mode < 32; mode++) {
		if (mode & 8 && !with_daz) continue;
		unsigned csr = 0x1f80 | (mode & 3) << 13 | (mode & 4 ? 0x8000 : 0) | (mode & 8 ? 0x40 : 0) |
			(mode & 16 ? 0x20 : 0);
		for (unsigned i = 0; i < 4 * std::size(operands) * std::size(operands); i++) {
			Bits a = operands[i / 4 % std::size(operands)] | (i & 1 ? Name<T>::sign : 0);
			Bits b = operands[i / 4 / std::size(operands)] | (i & 2 ? Name<T>::sign : 0);
			// The emulator does not choose between two NaNs like the processor.
			if ((a & ~Name<T>::sign) > infinity && (b & ~Name<T>::sign) > infinity) continue;
			struct {
				alignas(16) Bits x[16 / sizeof(T)], y[16 / sizeof(T)];
				uint64_t integer;
				uint32_t csr, pad;
			} values = {};
			for (unsigned j = 0; j < std::size(values.x); j++) {
				values.x[j] = j & 1 ? bits(1.25) : a;
				values.y[j] = j & 1 ? bits(3.5) : b;
			}
			__m128 x = _mm_load_ps(reinterpret_cast<float *>(values.x));
			__m128 y = _mm_load_ps(reinterpret_cast<float *>(values.y));
			_mm_setcsr(csr);
			operation(x, y, values.integer);
			values.csr = _mm_getcsr();
			_mm_setcsr(0x1f80);
			_mm_store_ps(reinterpret_cast<float *>(values.x), x);
			hash = digest(&values, sizeof(values), hash);
		}
	}
	printf("%s %016lx\n", name, hash);
}
#define SSE(type, instruction, ...) \
	floating_point<type>(instruction, [](__m128 &x, __m128 &y, uint64_t &) { \
		asm volatile(instruction " %1, %0" : "+x"(x) : "x"(y)); \
	} __VA_OPT__(,) __VA_ARGS__)
#define ARITHMETIC(name, ...) \
	SSE(double, name "sd" __VA_OPT__(,) __VA_ARGS__); \
	SSE(double, name "pd" __VA_OPT__(,) __VA_ARGS__); \
	SSE(float, name "ss" __VA_OPT__(,) __VA_ARGS__); \
	SSE(float, name "ps" __VA_OPT__(,) __VA_ARGS__)
#define TO_INTEGER(type, instruction) \
	floating_point<type>(instruction, [](__m128 &x, __m128 &, uint64_t &integer) { \
		uint32_t half; \
		asm volatile(instruction " %1, %0" : "=r"(integer) : "x"(x)); \
		asm volatile(instruction " %1, %0" : "=r"(half) : "x"(x)); \
		integer = integer * 31 + half; \
	})
#define FROM_INTEGER(type, instruction) \
	floating_point<type>(instruction, [](__m128 &x, __m128 &y, uint64_t &) { \
		asm volatile(instruction "q %1, %0" : "+x"(x) : "r"(_mm_cvtsi128_si64(_mm_castps_si128(y)))); \
		asm volatile(instruction "l %1, %0" : "+x"(y) : "r"(_mm_cvtsi128_si32(_mm_castps_si128(y)))); \
		x = _mm_unpacklo_ps(x, y); \
	})
#define COMPARE(type, instruction) \
	floating_point<type>(instruction, [](__m128 &x, __m128 &y, uint64_t &integer) { \
		/* The jump ends the block that knows how the flags are stored. */ \
		asm volatile(instruction " %1, %2\n jmp 1f\n 1: pushfq\n popq %0" \
			: "=r"(integer) : "x"(y), "x"(x)); \
		integer &= 0x8d5; \
	})

int main() {
	int first, count;
	if (scanf("%d %d", &first, &count) != 2) return 2;
	sequences(first, count);
	ARITHMETIC("add");
	ARITHMETIC("sub");
	ARITHMETIC("mul");
	ARITHMETIC("div");
	// With DAZ, the emulator returns a denormal operand instead of 0.
	ARITHMETIC("min", false);
	ARITHMETIC("max", false);
	ARITHMETIC("sqrt");
	COMPARE(double, "ucomisd");
	COMPARE(double, "comisd");
	COMPARE(float, "ucomiss");
	COMPARE(float, "comiss");
	SSE(double, "cvtsd2ss");
	SSE(float, "cvtss2sd");
	TO_INTEGER(double, "cvttsd2si");
	TO_INTEGER(double, "cvtsd2si");
	TO_INTEGER(float, "cvttss2si");
	TO_INTEGER(float, "cvtss2si");
	FROM_INTEGER(double, "cvtsi2sd");
	FROM_INTEGER(float, "cvtsi2ss");
}
