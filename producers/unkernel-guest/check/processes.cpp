// Aonohako batch jobs allow threads but deny child processes.
#include <cerrno>
#include <cstdio>
#include <pthread.h>
#include <sys/wait.h>
#include <unistd.h>

static constexpr int childExit = 17;

static bool check(const char *name, pid_t child) {
	if (child < 0) {
		if (errno != EPERM) return false;
		printf("%s denied\n", name);
		return true;
	}
	int status = 0;
	pid_t waited;
	do {
		waited = waitpid(child, &status, 0);
	} while (waited < 0 && errno == EINTR);
	if (waited != child || !WIFEXITED(status) || WEXITSTATUS(status) != childExit) return false;
	printf("%s reaped\n", name);
	return true;
}

int main() {
	alarm(10);
	pid_t child = fork();
	if (child == 0) _exit(childExit);
	if (!check("fork", child)) return 2;

	child = vfork();
	if (child == 0) _exit(childExit);
	if (!check("vfork", child)) return 2;

	pthread_t thread;
	int token = 0;
	auto echo = [](void *arg) { return arg; };
	if (pthread_create(&thread, nullptr, echo, &token)) return 2;
	void *result = nullptr;
	if (pthread_join(thread, &result) || result != &token) return 2;
	alarm(0);
	puts("pthread joined");
}
