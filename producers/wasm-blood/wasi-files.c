// The POSIX file calls that Blood's std declares, implemented on WASI Preview 1.
//
// Blood's wasm32-wasip1 target links no libc and supports standard input and output only. The
// compiler itself needs files, so this object supplies them when the compiler is linked. The
// target uses the Darwin errno, O_* and AT_* numbers and the wasi-libc layout of struct stat.
#include <stdint.h>

#define WASI(name) \
	__attribute__((import_module("wasi_snapshot_preview1"), import_name(#name))) extern int wasi_##name

WASI(args_get)(char **, char *);
WASI(args_sizes_get)(uint32_t *, uint32_t *);
WASI(clock_time_get)(int, int64_t, uint64_t *);
WASI(environ_get)(char **, char *);
WASI(environ_sizes_get)(uint32_t *, uint32_t *);
WASI(fd_close)(int);
WASI(fd_fdstat_get)(int, void *);
WASI(fd_filestat_get)(int, void *);
WASI(fd_filestat_set_size)(int, uint64_t);
WASI(fd_pread)(int, const void *, int, uint64_t, uint32_t *);
WASI(fd_prestat_dir_name)(int, char *, uint32_t);
WASI(fd_prestat_get)(int, void *);
WASI(fd_pwrite)(int, const void *, int, uint64_t, uint32_t *);
WASI(fd_readdir)(int, void *, uint32_t, uint64_t, uint32_t *);
WASI(path_create_directory)(int, const char *, uint32_t);
WASI(path_filestat_get)(int, int, const char *, uint32_t, void *);
WASI(path_link)(int, int, const char *, uint32_t, int, const char *, uint32_t);
WASI(path_open)(int, int, const char *, uint32_t, int, uint64_t, uint64_t, int, int *);
WASI(path_readlink)(int, const char *, uint32_t, char *, uint32_t, uint32_t *);
WASI(path_remove_directory)(int, const char *, uint32_t);
WASI(path_rename)(int, const char *, uint32_t, int, const char *, uint32_t);
WASI(path_unlink_file)(int, const char *, uint32_t);
WASI(random_get)(void *, uint32_t);
__attribute__((import_module("wasi_snapshot_preview1"), import_name("proc_exit"), noreturn)) extern void
wasi_proc_exit(int);

// From Blood's runtime.
extern int *__errno_location(void);
extern void *__blood_environ;
extern int blood_main(int, void *, void *) __asm__("main");

enum {
	D_EIO = 5,
	D_EBADF = 9,
	D_EINVAL = 22,
	D_ENOTTY = 25,
	D_ERANGE = 34,
	O_ACCMODE = 3,
	O_NONBLOCK = 4,
	O_APPEND = 8,
	O_NOFOLLOW = 0x100,
	O_CREAT = 0x200,
	O_TRUNC = 0x400,
	O_EXCL = 0x800,
	O_DIRECTORY = 0x100000,
	AT_CWD = -2,
	AT_SYMLINK_NOFOLLOW = 0x20,
	AT_REMOVEDIR = 0x80,
	F_GETFL = 3,
	TYPE_CHARACTER_DEVICE = 2,
	TYPE_DIRECTORY = 3,
	TYPE_REGULAR = 4,
	TYPE_SYMLINK = 7
};

#define RIGHT_DATASYNC (1ull << 0)
#define RIGHT_READ (1ull << 1)
#define RIGHT_SEEK (1ull << 2)
#define RIGHT_TELL (1ull << 5)
#define RIGHT_WRITE (1ull << 6)
#define RIGHT_ALLOCATE (1ull << 8)
#define RIGHT_SET_SIZE (1ull << 22)
#define RIGHTS_ALL ((1ull << 29) - 1)
#define RIGHTS_WRITING (RIGHT_DATASYNC | RIGHT_WRITE | RIGHT_ALLOCATE | RIGHT_SET_SIZE)

// Darwin's number for each WASI errno. The names on the right are WASI's.
static const uint8_t darwin_errno[77] = {
	[2] = 13 /* acces */, [6] = 35 /* again */, [8] = 9 /* badf */, [10] = 16 /* busy */,
	[20] = 17 /* exist */, [22] = 27 /* fbig */, [27] = 4 /* intr */, [28] = 22 /* inval */,
	[31] = 21 /* isdir */, [32] = 62 /* loop */, [33] = 24 /* mfile */, [37] = 63 /* nametoolong */,
	[41] = 23 /* nfile */, [44] = 2 /* noent */, [48] = 12 /* nomem */, [51] = 28 /* nospc */,
	[52] = 78 /* nosys */, [54] = 20 /* notdir */, [55] = 66 /* notempty */, [58] = 45 /* notsup */,
	[63] = 1 /* perm */, [64] = 32 /* pipe */, [69] = 30 /* rofs */, [70] = 29 /* spipe */,
	[75] = 18 /* xdev */, [76] = 9 /* notcapable */,
};

static int fail_darwin(int code) {
	*__errno_location() = code;
	return -1;
}

// Returns 0 for WASI's success, or stores the Darwin errno and returns -1.
static int check(int error) {
	if (!error) return 0;
	int code = error < 77 ? darwin_errno[error] : 0;
	return fail_darwin(code ? code : D_EIO);
}

static uint32_t length(const char *text) {
	uint32_t n = 0;
	while (text[n]) n++;
	return n;
}

struct path {
	int dir;
	const char *text;
	uint32_t length;
};

// The descriptor of the "/" preopen, and the working directory without its leading slash.
static int root = 3;
static char cwd[1024];
static uint32_t cwd_length;

// Absolute paths and paths from the working directory resolve against the "/" preopen.
static struct path resolve(int dir, const char *text) {
	// linkat and renameat resolve two paths before they use either.
	static char joined[2][4096];
	static int next;
	struct path result = {dir == AT_CWD ? root : dir, text, 0};
	if (*text == '/') {
		result.dir = root;
		while (*text == '/') text++;
	} else if (dir == AT_CWD && cwd_length) {
		uint32_t n = length(text);
		if (cwd_length + n + 2 <= sizeof joined[0]) {
			char *out = joined[next ^= 1];
			uint32_t at = cwd_length;
			__builtin_memcpy(out, cwd, cwd_length);
			if (n) {
				out[at++] = '/';
				__builtin_memcpy(out + at, text, n);
				at += n;
			}
			out[at] = 0;
			text = out;
		}
	}
	result.text = *text ? text : ".";
	result.length = length(result.text);
	return result;
}

// The open(2) flags that each descriptor below 4096 was opened with, plus one so that zero means
// unknown. WASI hosts do not all report them back.
static uint8_t opened_with[4096];

int openat(int dir, const char *name, int flags, ...) {
	struct path path = resolve(dir, name);
	int open_flags = (flags & O_CREAT ? 1 : 0) | (flags & O_DIRECTORY ? 2 : 0) |
	                 (flags & O_EXCL ? 4 : 0) | (flags & O_TRUNC ? 8 : 0);
	int fd_flags = (flags & O_APPEND ? 1 : 0) | (flags & O_NONBLOCK ? 4 : 0);
	int access = flags & O_ACCMODE;
	uint64_t inheriting = RIGHTS_ALL, rights = RIGHTS_ALL;
	if (access == 0) rights &= ~RIGHTS_WRITING;
	if (access == 1) rights &= ~RIGHT_READ;
	if (flags & O_DIRECTORY) rights &= ~(RIGHTS_WRITING | RIGHT_READ | RIGHT_SEEK | RIGHT_TELL);
	struct {
		uint8_t type;
		uint16_t flags;
		uint64_t base, inheriting;
	} parent;
	if (check(wasi_fd_fdstat_get(path.dir, &parent))) return -1;
	// Some hosts report no inheriting rights at all and do not enforce them.
	if (parent.inheriting) {
		rights &= parent.inheriting;
		inheriting &= parent.inheriting;
	}
	int fd;
	if (check(wasi_path_open(path.dir, !(flags & O_NOFOLLOW), path.text, path.length, open_flags,
	                         rights, inheriting, fd_flags, &fd)))
		return -1;
	if ((uint32_t)fd < sizeof opened_with)
		opened_with[fd] = (flags & (O_ACCMODE | O_NONBLOCK | O_APPEND)) + 1;
	return fd;
}

int open(const char *name, int flags, ...) { return openat(AT_CWD, name, flags); }

int close(int fd) {
	if ((uint32_t)fd < sizeof opened_with) opened_with[fd] = 0;
	return check(wasi_fd_close(fd));
}

int fcntl(int fd, int command, ...) {
	if (command != F_GETFL) return 0;
	if ((uint32_t)fd < sizeof opened_with && opened_with[fd]) return opened_with[fd] - 1;
	struct {
		uint8_t type;
		uint16_t flags;
		uint64_t base, inheriting;
	} stat;
	if (check(wasi_fd_fdstat_get(fd, &stat))) return -1;
	return (stat.base & RIGHT_WRITE ? 2 : 0) | (stat.flags & 1 ? O_APPEND : 0) |
	       (stat.flags & 4 ? O_NONBLOCK : 0);
}

struct filestat {
	uint64_t device, inode;
	uint8_t type;
	uint64_t links, size, accessed, modified, changed;
};

static void to_stat(const struct filestat *from, uint64_t out[18]) {
	for (int i = 0; i < 18; i++) out[i] = 0;
	out[0] = from->device;
	out[1] = from->inode;
	out[2] = from->links ? from->links : 1;
	out[3] = from->type == TYPE_DIRECTORY          ? 0040755
	         : from->type == TYPE_REGULAR          ? 0100644
	         : from->type == TYPE_SYMLINK          ? 0120777
	         : from->type == TYPE_CHARACTER_DEVICE ? 0020620
	                                               : 0010600;
	out[6] = from->size;
	out[8] = (from->size + 511) / 512;
	const uint64_t times[] = {from->accessed, from->modified, from->changed};
	for (int i = 0; i < 3; i++) {
		out[9 + 2 * i] = times[i] / 1000000000;
		out[10 + 2 * i] = times[i] % 1000000000;
	}
}

int fstat(int fd, void *out) {
	struct filestat stat;
	if (check(wasi_fd_filestat_get(fd, &stat))) return -1;
	to_stat(&stat, out);
	return 0;
}

int fstatat(int dir, const char *name, void *out, int flags) {
	struct filestat stat;
	struct path path = resolve(dir, name);
	if (check(wasi_path_filestat_get(path.dir, !(flags & AT_SYMLINK_NOFOLLOW), path.text,
	                                 path.length, &stat)))
		return -1;
	to_stat(&stat, out);
	return 0;
}

int stat(const char *name, void *out) { return fstatat(AT_CWD, name, out, 0); }
int lstat(const char *name, void *out) { return fstatat(AT_CWD, name, out, AT_SYMLINK_NOFOLLOW); }

int64_t pread(int fd, void *data, uint32_t size, int64_t offset) {
	uint32_t vector[2] = {(uint32_t)data, size}, done;
	return check(wasi_fd_pread(fd, vector, 1, offset, &done)) ? -1 : (int64_t)done;
}

int64_t pwrite(int fd, const void *data, uint32_t size, int64_t offset) {
	uint32_t vector[2] = {(uint32_t)data, size}, done;
	return check(wasi_fd_pwrite(fd, vector, 1, offset, &done)) ? -1 : (int64_t)done;
}

int ftruncate(int fd, int64_t size) { return check(wasi_fd_filestat_set_size(fd, size)); }
int getentropy(void *out, uint32_t size) { return check(wasi_random_get(out, size)); }

// The files live in the host's memory for one invocation: nothing to flush, no owner or mode.
int fsync(int fd) { return 0; }
int fchmod(int fd, int mode) { return 0; }
int isatty(int fd) {
	fail_darwin(D_ENOTTY);
	return 0;
}
int usleep(uint32_t microseconds) { return 0; }

int mkdirat(int dir, const char *name, int mode) {
	struct path path = resolve(dir, name);
	return check(wasi_path_create_directory(path.dir, path.text, path.length));
}

int unlinkat(int dir, const char *name, int flags) {
	struct path path = resolve(dir, name);
	return check(flags & AT_REMOVEDIR
	                 ? wasi_path_remove_directory(path.dir, path.text, path.length)
	                 : wasi_path_unlink_file(path.dir, path.text, path.length));
}

int linkat(int from_dir, const char *from, int to_dir, const char *to, int flags) {
	struct path a = resolve(from_dir, from), b = resolve(to_dir, to);
	return check(wasi_path_link(a.dir, 0, a.text, a.length, b.dir, b.text, b.length));
}

int renameat(int from_dir, const char *from, int to_dir, const char *to) {
	struct path a = resolve(from_dir, from), b = resolve(to_dir, to);
	return check(wasi_path_rename(a.dir, a.text, a.length, b.dir, b.text, b.length));
}

int64_t readlinkat(int dir, const char *name, char *out, uint32_t size) {
	struct path path = resolve(dir, name);
	uint32_t done;
	int error = wasi_path_readlink(path.dir, path.text, path.length, out, size, &done);
	if (error == 52 || error == 58) {
		// A host without symbolic links: an existing entry is "not a link", not "not supported".
		struct filestat stat;
		error = wasi_path_filestat_get(path.dir, 0, path.text, path.length, &stat);
		if (!error) return fail_darwin(D_EINVAL);
	}
	return check(error) ? -1 : (int64_t)done;
}

int mkdir(const char *name, int mode) { return mkdirat(AT_CWD, name, mode); }
int unlink(const char *name) { return unlinkat(AT_CWD, name, 0); }
int rmdir(const char *name) { return unlinkat(AT_CWD, name, AT_REMOVEDIR); }
int link(const char *from, const char *to) { return linkat(AT_CWD, from, AT_CWD, to, 0); }
int rename(const char *from, const char *to) { return renameat(AT_CWD, from, AT_CWD, to); }
int64_t readlink(const char *name, char *out, uint32_t size) {
	return readlinkat(AT_CWD, name, out, size);
}

int64_t getcwd(char *out, uint32_t size) {
	if (size < cwd_length + 2) {
		fail_darwin(D_ERANGE);
		return 0;
	}
	out[0] = '/';
	__builtin_memcpy(out + 1, cwd, cwd_length);
	out[1 + cwd_length] = 0;
	return (int64_t)(uint32_t)out;
}

// Lists a directory as Darwin's 64-bit struct dirent. *base holds WASI's cookie of the next entry.
int64_t blood_wasi_getdirentries(int fd, char *out, uint32_t capacity, uint64_t *base) {
	enum { HEADER = 24, NAME = 21 };
	static char entries[32768];
	uint32_t size, from = 0, to = 0;
	if (check(wasi_fd_readdir(fd, entries, sizeof entries, *base, &size))) return -1;
	while (size - from >= HEADER) {
		uint64_t next, inode;
		uint32_t name_length;
		uint8_t type = entries[from + 20];
		__builtin_memcpy(&next, entries + from, 8);
		__builtin_memcpy(&inode, entries + from + 8, 8);
		__builtin_memcpy(&name_length, entries + from + 16, 4);
		if (size - from - HEADER < name_length) break;
		uint32_t record = (NAME + name_length + 1 + 3) & ~3u;
		if (to + record > capacity) break;
		char *entry = out + to;
		__builtin_memset(entry, 0, record);
		__builtin_memcpy(entry, &inode, 8);
		__builtin_memcpy(entry + 8, &next, 8);
		entry[16] = record;
		entry[17] = record >> 8;
		entry[18] = name_length;
		entry[19] = name_length >> 8;
		entry[20] = type == TYPE_DIRECTORY ? 4 : type == TYPE_REGULAR ? 8 : type == TYPE_SYMLINK ? 10 : 0;
		__builtin_memcpy(entry + NAME, entries + from + HEADER, name_length);
		to += record;
		from += HEADER + name_length;
		*base = next;
	}
	if (!to && size >= HEADER) return fail_darwin(D_EINVAL);
	return to;
}

// Blood's runtime calls this name for its clock on wasm32-wasip1.
int __wasi_clock_time_get(int id, int64_t precision, uint64_t *out) {
	return wasi_clock_time_get(id, precision, out);
}

static char *environment[1024];
static uint32_t environment_count;

// The runtime's own getenv is weak and finds nothing on WASI.
char *getenv(const char *name) {
	uint32_t n = length(name);
	for (uint32_t i = 0; i < environment_count; i++) {
		uint32_t j = 0;
		while (j < n && environment[i][j] == name[j]) j++;
		if (j == n && environment[i][n] == '=') return environment[i] + n + 1;
	}
	return 0;
}

// The host may preopen other directories before "/".
static void find_root(void) {
	for (int fd = 3; fd < 16; fd++) {
		struct {
			uint32_t tag, length;
		} preopen;
		char name[1];
		if (wasi_fd_prestat_get(fd, &preopen)) return;
		if (preopen.length == 1 && !wasi_fd_prestat_dir_name(fd, name, 1) && name[0] == '/') {
			root = fd;
			return;
		}
	}
}

static void set_cwd(const char *pwd) {
	if (!pwd) return;
	while (*pwd == '/') pwd++;
	while (pwd[cwd_length] && cwd_length < sizeof cwd - 1) {
		cwd[cwd_length] = pwd[cwd_length];
		cwd_length++;
	}
	while (cwd_length && cwd[cwd_length - 1] == '/') cwd_length--;
}

// The runtime's own _start is weak and passes no arguments. It walks argv and environ in 8-byte
// steps on every target, so both vectors hold 64-bit entries.
void _start(void) {
	static char *arguments[1024];
	static uint64_t argv[1024], envp[1024];
	static char argument_text[65536], environment_text[65536];
	uint32_t argc = 0, argument_bytes = 0, environment_bytes = 0;
	wasi_args_sizes_get(&argc, &argument_bytes);
	wasi_environ_sizes_get(&environment_count, &environment_bytes);
	if (argc > 1023 || argument_bytes > sizeof argument_text || environment_count > 1023 ||
	    environment_bytes > sizeof environment_text)
		wasi_proc_exit(71);
	wasi_args_get(arguments, argument_text);
	wasi_environ_get(environment, environment_text);
	for (uint32_t i = 0; i < argc; i++) argv[i] = (uint32_t)arguments[i];
	for (uint32_t i = 0; i < environment_count; i++) envp[i] = (uint32_t)environment[i];
	find_root();
	set_cwd(getenv("PWD"));
	__blood_environ = envp;
	int code = blood_main(argc, argv, envp);
	if (code) wasi_proc_exit(code);
}
