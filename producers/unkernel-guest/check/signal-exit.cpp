// The emulator's own diagnostic must not count against the program's stderr limit.
#include <cfenv>
#include <cstdio>
#include <sys/resource.h>

int main() {
	struct rlimit core;
	if (getrlimit(RLIMIT_CORE, &core)) return 2;
	printf("core %lu %lu\n", core.rlim_cur, core.rlim_max);
	fflush(stdout);

	// A program can print the same text as QEMU. Preserve these bytes exactly.
	fputs("qemu: uncaught target signal 8 (Arithmetic exception) - core dumped\n", stderr);
	fflush(stderr);
	if (feenableexcept(FE_DIVBYZERO) < 0) return 2;
	double one = 1;
	asm volatile("divsd %1, %0" : "+x"(one) : "x"(0.0));
	return 3;
}
