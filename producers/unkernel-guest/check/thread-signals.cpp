// Aonohako denies thread-directed signals for binary submissions. Send only to this thread.
#include <cerrno>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <pthread.h>
#include <sys/syscall.h>
#include <unistd.h>

static volatile sig_atomic_t received;

static void check(const char *name, int error) {
	if (error == 0 && received == SIGUSR1) printf("%s delivered\n", name);
	else if (error == EPERM && !received) printf("%s denied\n", name);
	else exit(2);
	received = 0;
}

int main() {
	struct sigaction action = {};
	action.sa_handler = [](int signal) { received = signal; };
	if (sigaction(SIGUSR1, &action, nullptr)) return 2;

	long tid = syscall(SYS_gettid);
	if (tid < 0) return 2;
	check("tkill", syscall(SYS_tkill, tid, SIGUSR1) ? errno : 0);
	check("raise", raise(SIGUSR1) ? errno : 0);
	check("pthread_sigqueue", pthread_sigqueue(pthread_self(), SIGUSR1, {}));
}
