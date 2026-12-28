/*
 * Starts a program detached from the host's session and connects a later session to it.
 *
 *   guest-run start DIR USER [--fsize BYTES] COMMAND [ARGUMENT...]
 *   guest-run resume DIR [STDIN_FILE]
 *   guest-run warm DIR
 *
 * A session of the host does not survive a snapshot, but guest processes do. "start" runs
 * COMMAND as USER with FIFOs for its output and returns once COMMAND writes "ready" to
 * DIR/events (qemu-checkpoint.patch does this before the program's first visible action). A
 * supervisor waits for COMMAND. It stays root, so that the program cannot signal it.
 * "resume" lets it continue, connects this process's standard streams to it and ends the way
 * COMMAND ended. COMMAND reads a pipe, or STDIN_FILE after it has received this standard input.
 *
 * After the first run, DIR/blocks holds QEMU's record of the code it translated. "warm" passes
 * such a record from standard input to a program that is still ready and returns once QEMU has
 * translated the code ahead and the program is ready again.
 *
 * If COMMAND ends before it is ready, "start" prints the event ("exit CODE" or "signal NUMBER"),
 * copies the messages to standard error and returns 1.
 *
 * SPDX-License-Identifier: MIT
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <libgen.h>
#include <poll.h>
#include <pwd.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

static void fail(const char *what)
{
	fprintf(stderr, "guest-run: %s: %s\n", what, strerror(errno));
	_exit(125);
}

static int open_file(const char *path, int flags)
{
	int fd;
	do
		fd = open(path, flags | O_CLOEXEC);
	while (fd < 0 && errno == EINTR);
	if (fd < 0)
		fail(path);
	return fd;
}

static ssize_t read_some(int fd, char *buffer, size_t size)
{
	ssize_t length;
	do
		length = read(fd, buffer, size);
	while (length < 0 && errno == EINTR);
	return length;
}

static int write_all(int fd, const char *data, size_t size)
{
	while (size) {
		ssize_t written = write(fd, data, size);
		if (written < 0) {
			if (errno == EINTR)
				continue;
			return -1;
		}
		data += written;
		size -= written;
	}
	return 0;
}

static void move_fd(int from, int to)
{
	if (dup2(from, to) < 0)
		fail("dup2");
	if (from != to)
		close(from);
}

/* A FIFO's write end opens without blocking only while it has a reader. */
static int open_output(const char *name)
{
	int hold = open_file(name, O_RDWR);
	int fd = open_file(name, O_WRONLY);
	close(hold);
	return fd;
}

static int report(int events, int messages)
{
	char buffer[4096];
	ssize_t length = read_some(events, buffer, sizeof(buffer));
	if (length == 6 && !memcmp(buffer, "ready\n", 6))
		return 0;
	if (length > 0)
		write_all(1, buffer, length);
	while ((length = read_some(messages, buffer, sizeof(buffer))) > 0)
		write_all(2, buffer, length);
	return 1;
}

static void become(const struct passwd *user)
{
	if (initgroups(user->pw_name, user->pw_gid) || setgid(user->pw_gid) || setuid(user->pw_uid))
		fail(user->pw_name);
}

static void end_all(const struct passwd *user)
{
	pid_t pid = fork();
	if (pid < 0)
		fail("fork");
	if (pid == 0) {
		become(user);
		kill(-1, SIGKILL);
		_exit(0);
	}
	while (waitpid(pid, NULL, 0) < 0 && errno == EINTR)
		;
}

static void supervise(pid_t child, const struct passwd *user)
{
	char event[32];
	int status, fd;
	while (waitpid(child, &status, 0) != child)
		if (errno != EINTR)
			fail("waitpid");
	/* The host creates "stdin" when it resumes the program. Before that, "start" still reads. */
	if (access("stdin", F_OK) == 0) {
		/* Whatever the program left running must not keep its output open. */
		end_all(user);
		close(1);
		close(2);
	}
	if (WIFSIGNALED(status))
		snprintf(event, sizeof(event), "signal %d\n", WTERMSIG(status));
	else
		snprintf(event, sizeof(event), "exit %d\n", WEXITSTATUS(status));
	fd = open_file("events", O_WRONLY);
	write_all(fd, event, strlen(event));
	_exit(0);
}

static int start(const char *directory, const char *name, char **command, rlim_t file_size)
{
	const struct passwd *user = getpwnam(name);
	int cwd = open_file(".", O_RDONLY | O_DIRECTORY);
	int messages, events, output, errors;
	pid_t pid;
	if (!user || user->pw_uid == 0)
		fail(name);
	if (chdir(directory))
		fail(directory);
	messages = open_file("stderr", O_RDONLY | O_NONBLOCK);
	pid = fork();
	if (pid < 0)
		fail("fork");
	if (pid > 0) {
		events = open_file("events", O_RDONLY);
		return report(events, messages);
	}
	close(messages);
	output = open_output("stdout");
	errors = open_output("stderr");
	move_fd(open_file("/dev/null", O_RDONLY), 0);
	move_fd(output, 1);
	move_fd(errors, 2);
	setsid();
	pid = fork();
	if (pid < 0)
		fail("fork");
	if (pid > 0)
		supervise(pid, user);
	/* The program may signal its own process group. */
	setsid();
	if (fchdir(cwd))
		fail("fchdir");
	become(user);
	/* Limit only the program. The supervisor and input writer have their own files. */
	if (file_size) {
		struct rlimit limit = { file_size, file_size };
		if (setrlimit(RLIMIT_FSIZE, &limit))
			fail("setrlimit(RLIMIT_FSIZE)");
	}
	execv(command[0], command);
	fail(command[0]);
	return 125;
}

/* Give the program a regular file, which it can seek and map, as the judge does. */
static void store_input(const char *file)
{
	char buffer[65536], *path = strdup(file);
	struct stat parent;
	ssize_t length;
	int fd;
	if (!path || stat(dirname(path), &parent))
		fail(file);
	fd = open(file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0400);
	if (fd < 0 || fchown(fd, parent.st_uid, parent.st_gid))
		fail(file);
	while ((length = read_some(0, buffer, sizeof(buffer))) > 0)
		if (write_all(fd, buffer, length))
			fail(file);
	if (length < 0)
		fail("standard input");
	close(fd);
	free(path);
	if (symlink(file, "stdin"))
		fail("stdin");
}

/* Returns 0 at the end of the stream. */
static int copy_output(int from, int to)
{
	char buffer[65536];
	ssize_t length = read_some(from, buffer, sizeof(buffer));
	if (length < 0)
		return errno == EAGAIN;
	return length > 0 && write_all(to, buffer, length) == 0;
}

/* DIR must be a restored copy that has not resumed yet. */
static int warm(const char *directory)
{
	char buffer[65536];
	ssize_t length;
	int resume;
	if (chdir(directory) || unlink("blocks"))
		fail(directory);
	resume = open_file("resume", O_WRONLY);
	while ((length = read_some(0, buffer, sizeof(buffer))) > 0)
		if (write_all(resume, buffer, length))
			fail("resume");
	close(resume);
	return report(open_file("events", O_RDONLY), open_file("stderr", O_RDONLY | O_NONBLOCK));
}

static void end_like(const char *event)
{
	int number;
	if (sscanf(event, "exit %d", &number) == 1)
		_exit(number);
	if (sscanf(event, "signal %d", &number) == 1) {
		struct rlimit none = { 0, 0 };
		setrlimit(RLIMIT_CORE, &none);
		signal(number, SIG_DFL);
		raise(number);
	}
	fprintf(stderr, "guest-run: unexpected event: %s\n", event);
	_exit(125);
}

static int resume(const char *directory, const char *file)
{
	static char input[65536];
	size_t start = 0, end = 0;
	char event[32] = "";
	int feed = -1;
	enum { OUTPUT, ERRORS, EVENTS, SOURCE, FEED };
	struct pollfd fds[5];
	if (chdir(directory))
		fail(directory);
	signal(SIGPIPE, SIG_IGN);
	fds[OUTPUT] = (struct pollfd){ open_file("stdout", O_RDONLY | O_NONBLOCK), POLLIN };
	fds[ERRORS] = (struct pollfd){ open_file("stderr", O_RDONLY | O_NONBLOCK), POLLIN };
	fds[EVENTS] = (struct pollfd){ open_file("events", O_RDONLY | O_NONBLOCK), POLLIN };
	fds[SOURCE] = (struct pollfd){ -1, POLLIN };
	fds[FEED] = (struct pollfd){ -1, POLLOUT };
	if (file) {
		store_input(file);
	} else {
		umask(0);
		if (mkfifo("stdin", 0644))
			fail("stdin");
	}
	close(open_file("resume", O_WRONLY));
	if (!file) {
		feed = open_file("stdin", O_WRONLY);
		fcntl(feed, F_SETFL, O_NONBLOCK);
	}
	while (fds[OUTPUT].fd >= 0 || fds[ERRORS].fd >= 0 || !event[0]) {
		fds[SOURCE].fd = feed >= 0 && start == end ? 0 : -1;
		/* Without pending input, this still reports a closed read end. */
		fds[FEED].fd = feed;
		fds[FEED].events = start < end ? POLLOUT : 0;
		if (poll(fds, 5, -1) < 0) {
			if (errno == EINTR)
				continue;
			fail("poll");
		}
		for (int i = OUTPUT; i <= ERRORS; i++)
			if (fds[i].fd >= 0 && fds[i].revents && !copy_output(fds[i].fd, i + 1)) {
				close(fds[i].fd);
				fds[i].fd = -1;
			}
		if (fds[EVENTS].fd >= 0 && fds[EVENTS].revents & POLLIN) {
			ssize_t length = read_some(fds[EVENTS].fd, event, sizeof(event) - 1);
			event[length > 0 ? length : 0] = 0;
			if (length > 0)
				fds[EVENTS].fd = -1;
		}
		if (feed < 0)
			continue;
		if (fds[SOURCE].fd >= 0 && fds[SOURCE].revents) {
			ssize_t length = read_some(0, input, sizeof(input));
			start = 0;
			end = length > 0 ? length : 0;
			if (length <= 0) {
				close(feed);
				feed = -1;
				continue;
			}
		}
		if (start < end) {
			ssize_t written = write(feed, input + start, end - start);
			if (written > 0)
				start += written;
			else if (written < 0 && errno != EAGAIN && errno != EINTR)
				fds[FEED].revents = POLLERR;
		}
		if (fds[FEED].fd >= 0 && fds[FEED].revents & POLLERR) {
			/* The program closed its input. Closing ours tells the host. */
			close(feed);
			close(0);
			feed = -1;
		}
	}
	end_like(event);
	return 125;
}

int main(int argc, char **argv)
{
	if (argc >= 5 && !strcmp(argv[1], "start")) {
		if (strcmp(argv[4], "--fsize"))
			return start(argv[2], argv[3], argv + 4, 0);
		if (argc >= 7 && argv[5][0] >= '0' && argv[5][0] <= '9') {
			char *end;
			unsigned long bytes = strtoul(argv[5], &end, 10);
			if (!*end && bytes && bytes <= (1UL << 30))
				return start(argv[2], argv[3], argv + 6, bytes);
		}
	}
	if ((argc == 3 || argc == 4) && !strcmp(argv[1], "resume"))
		return resume(argv[2], argv[3]);
	if (argc == 3 && !strcmp(argv[1], "warm"))
		return warm(argv[2]);
	fputs("Usage: guest-run start DIR USER [--fsize BYTES] COMMAND [ARGUMENT...]\n"
	      "       guest-run resume DIR [STDIN_FILE]\n"
	      "       guest-run warm DIR\n", stderr);
	return 125;
}
