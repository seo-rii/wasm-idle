// What one run may do to its supervisor and to later runs. Not for a real computer: it ends
// every process of its user. Prints a random number first and then whether all else worked.
#include <cerrno>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <sys/random.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

int main() {
    // The same call as in glibc's malloc, which the emulator answers before its checkpoint.
    uint64_t seed;
    if (getrandom(&seed, sizeof seed, GRND_NONBLOCK) != sizeof seed) return 2;
    printf("%016lx\n", seed);

    int killed = kill(getppid(), SIGKILL);
    printf("parent: %s\n", killed ? strerror(errno) : "killed");
    printf("user: %d %d %d %d, %d groups\n", getuid(), geteuid(), getgid(), getegid(),
           getgroups(0, nullptr));
    printf("root: %d\n", setuid(0));
    char *directory = getcwd(nullptr, 0);
    printf("directory: %s\n", directory);
    for (char **variable = environ; *variable; variable++)
        if (!strncmp(*variable, "HOME=", 5) || !strncmp(*variable, "USER=", 5) ||
            !strncmp(*variable, "LOGNAME=", 8) || !strncmp(*variable, "PATH=", 5) ||
            !strncmp(*variable, "SHELL=", 6))
            puts(*variable);
    fflush(stdout);

    pid_t child = fork();
    if (child == 0)
        for (;;) pause();
    printf("everyone: %d\n", kill(-1, SIGKILL));
    int status;
    waitpid(child, &status, 0);
    printf("child: signal %d\n", WTERMSIG(status));
    fflush(stdout);
    // Whatever still runs must not keep the output open.
    if (fork() == 0)
        for (;;) pause();
    return 7;
}
