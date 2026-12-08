#define _POSIX_C_SOURCE 200809L
#include <assert.h>
#include <errno.h>
#include <stdio.h>
#include <poll.h>
#include <limits.h>
#include <time.h>
#include <unistd.h>

static int observed_timeout;

static int observe_poll(struct pollfd *fds, nfds_t count, int timeout) {
  assert(count == 1 && fds[0].events == POLLIN);
  observed_timeout = timeout;
  return poll(fds, count, timeout);
}
#define poll observe_poll

/* READINESS_SOURCE */

int main(void) {
  int descriptors[2];
  char value;
  struct timespec before, after;
  assert(pipe(descriptors) == 0);
  assert(write(descriptors[1], "x", 1) == 1);
  assert(wasm_idle_input_ready(descriptors[0], INT_MAX) == 1);
  assert(observed_timeout == INT_MAX / 1000 + (INT_MAX % 1000 != 0));
  assert(read(descriptors[0], &value, 1) == 1 && value == 'x');
  assert(clock_gettime(CLOCK_MONOTONIC, &before) == 0);
  assert(wasm_idle_input_ready(descriptors[0], 20000) == 0);
  assert(observed_timeout == 20);
  assert(clock_gettime(CLOCK_MONOTONIC, &after) == 0);
  long elapsed = (after.tv_sec - before.tv_sec) * 1000000000L +
                 after.tv_nsec - before.tv_nsec;
  assert(elapsed >= 10000000L); /* Preserve the idle polling boundary. */
  assert(write(descriptors[1], "y", 1) == 1);
  assert(wasm_idle_input_ready(descriptors[0], 1) == 1 && observed_timeout == 1);
  assert(read(descriptors[0], &value, 1) == 1 && value == 'y');
  assert(wasm_idle_input_ready(descriptors[0], 0) == 0 && observed_timeout == 0);
  assert(close(descriptors[1]) == 0);
  assert(wasm_idle_input_ready(descriptors[0], 20000) == 1); /* EOF */
  assert(close(descriptors[0]) == 0);
  assert(wasm_idle_input_ready(descriptors[0], 0) == -1 && errno == EBADF);
  puts("ready; idle timeout; subsequent input: passed");
  return 0;
}
