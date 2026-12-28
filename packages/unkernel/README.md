# @wasm-idle/unkernel

Runs static x86-64 Linux executables in browser Workers. The guest is
[unkernel](https://github.com/pithings/unkernel) (Linux compiled to WebAssembly) with
QEMU's user-mode emulator. It pairs with the ELF output of
[`@wasm-idle/gcc`](../gcc/README.md).

```ts
import { createUnkernelRunner } from '@wasm-idle/unkernel';

// Boot early, for example while the compiler runs.
const runner = await createUnkernelRunner({ assetBaseUrl: '/unkernel/' });

const program = await runner.load(elf, { aonohako: {} });
const { exitCode, signal, stdout } = await program.run({ stdin: '3 4\n' });
await program.run({ stdin: '5 6\n' });

program.dispose();
runner.dispose();
```

## Snapshots

Booting Linux and translating a program's startup code take most of the time of a short
run, so each happens once.

1. `createUnkernelRunner` boots one guest and keeps a snapshot of it.
2. `load` starts the program in a clean guest. The emulator stops before the first action
   that could depend on a run: reading input, writing output, the clock, random numbers,
   a new process or thread, or a crash. Dynamic initialization that does none of these is
   already done. The guest is saved again at this checkpoint.
3. The first `run` continues from the checkpoint. If the emulator records translated
   blocks, another guest translates them ahead of time and saves an updated snapshot.
   If the record is empty, later runs reuse the checkpoint saved by `load`.
4. Every later `run` uses a guest that was restored ahead of time.

Each run gets its own copy of the guest. Files, processes and memory of one run never
reach another. The wall clock is current in every run. Values that Linux chooses when a
program starts, such as stack addresses, are the same in all runs of a loaded program.

Every guest has its own Worker, which ends with it. That frees the guest's memory and
stops a busy program at once. Usually three Workers exist: the active guest, the next one
and one that has only loaded the SDK. A loaded program keeps about 30 to 50 MiB until its
`dispose`. A program
whose snapshot exceeds 128 MiB is not kept and starts again for each run after the first.

## API

- `createUnkernelRunner({ assetBaseUrl, memoryMiB, durante, signal, timeoutMs })` rejects when the
  browser lacks [JSPI](https://webassembly.org/features/) or a file differs from the version
  it needs. Set `timeoutMs` here to allow more or less time for asset downloads and the first
  guest boot. Later calls to `load` and `run` have their own timeouts.
- `runner.load(elf, { aonohako, signal, timeoutMs })` accepts static, non-PIE x86-64
  executables. The size limit for both `runner.load` and `runner.run` is 32 MiB with
  `aonohako` and 64 MiB otherwise. Loading resolves when the program is at its checkpoint.
- `program.run({ stdin, signal, timeoutMs, onStarted, onStdout, onStderr })` resolves with
  `exitCode` or `signal` (its number) and the output. `stdin` is text, bytes or a
  `ReadableStream` of either, which is read when the program is ready for more. A
  callback that throws stops the run and rejects it with that error.
- `runner.run(elf, options)` loads and runs a program once. It keeps no snapshot.

Calls to one runner queue up. `timeoutMs` counts from the moment a call leaves the queue
and defaults to 60 seconds. After an abort or a timeout, the runner and its programs stay
usable.

Without `aonohako`, the program runs as an ordinary user with pipes for its streams, 64 KiB
of input and 1 MiB per output stream.

### Durante metering

Prepare the guest files with `node scripts/prepare-unkernel-assets.mjs --durante`.
Omitting `durante` or passing `false` keeps the original emulator, makes no metering
request and leaves the result unchanged. Enable it once per runner for both ordinary
and Aonohako runs.

```ts
const runner = await createUnkernelRunner({ assetBaseUrl: '/unkernel/', durante: true });
try {
	const { durante } = await runner.run(elf, { stdin: '3 4\n' });
	if (durante && durante.status !== 'unavailable') {
		console.log(durante.status, durante.work.toString());
	}
} finally {
	runner.dispose();
}
```

The QEMU backend uses the Durante v1 work formula. `work` is the sum of
`instructions`, `movsBytes` and `stosBytes`, all `bigint`. It charges guest x86-64
instructions on entry to each translated block and the requested bytes of REP MOVS
and REP STOS once per operation. Each run includes the startup prefix saved in its
snapshot. Translating blocks ahead of time adds no work.

Use `durante: { workBudget: 10_000_000n }` for a per-run limit. It accepts an
unsigned 64-bit `bigint` or a nonnegative safe integer, including zero. A charge that
takes work **above** the budget stops execution with exit code 123 and status
`work_budget_exceeded`. Child processes share the budget. A child that crosses it
stops the entire job, even if the parent is waiting in a system call.
The counts include the triggering charge. A normal application exit,
even with code 123, gives `complete`. A signal, counter overflow or invalid report
gives `unavailable` without counts.

Use this for local diagnostics. Block boundaries, faults and concurrent execution
can give different counts from native Durante. The report comes from the disposable
guest. Keep wall timeouts for blocked programs and use the judge for verdicts and CPU time.

The runner downloads an extra 84 KiB compressed delta once, checks its digest and
reconstructs the metered emulator from the regular one. It verifies the final digest
before starting any guest. A missing or mismatched file fails startup. Serve the
`.bin` as raw bytes without `Content-Encoding: gzip` and keep `DURANTE.txt` with it.

### Guest memory

Use `memoryMiB` on the runner to request a fixed amount of RAM for each Linux guest.
The range is 384 to 2,048 MiB. The setting applies to all CPUs, programs and snapshots
on that runner. If the browser cannot allocate that much, starting the guest fails.
Omitting the option keeps the SDK's usual fallback to smaller sizes when the initial
384 MiB allocation fails.

Guest RAM covers Linux, QEMU and the program. Several guests can exist at once during
a run. Increase it only when the browser has enough memory. For instance, a program
with a large zero-initialized global array may need more guest RAM even when it uses
only a few elements. The job's virtual address limit still applies separately.

### Judge jobs

`aonohako` reproduces the workspace, environment and limits of an Aonohako batch job.
The emulator and its reserved stack count toward `addressSpaceMiB`. A large
`std::vector::reserve` call can therefore fail sooner than on the native judge.

| Option                | Default | Meaning                                                            |
| --------------------- | ------- | ------------------------------------------------------------------ |
| `workRoot`            | `/work` | `/work` or `/tmp`                                                  |
| `runId`               | random  | Unsigned 32-bit integer in `aonohako-run-<runId>`, fixed by `load` |
| `cpus`                | 1       | 1 to 16 guest CPUs. More than one needs COOP and COEP              |
| `addressSpaceMiB`     | none    | `RLIMIT_AS`, 512 to 4,160. Includes the emulator's own mappings    |
| `stackReserveMiB`     | 128     | 8 to 128 MiB for QEMU's main stack                                 |
| `translationCacheMiB` | auto    | 1 to 128 MiB for QEMU's translated code                            |
| `allowProcesses`      | `false` | Allow the program to create child processes                        |
| `allowThreadSignals`  | `false` | Allow the program to send signals to individual threads            |
| `fileSizeBytes`       | 128 MiB | `RLIMIT_FSIZE` for each file, up to 1 GiB. Zero uses the default   |
| `stdinBytes`          | 64 MiB  | Larger preloaded input is rejected before the program starts       |
| `stdoutBytes`         | 8 MiB   | The run is rejected when the program writes more                   |
| `stdoutCaptureBytes`  | all     | Limit the stdout sent to callbacks and returned by the run         |
| `stderrBytes`         | 1 MiB   | The rest is dropped and `stderrTruncated` is set                   |

Judge jobs set both limits on core dumps to zero, as in Aonohako. On an unhandled signal,
`signal` reports the signal number and `stderr` preserves the program's own output.

By default, `fork()` and `vfork()` return `EPERM` in judge jobs. Programs can still
create threads. Set `allowProcesses` to `true` to run a program that needs child processes.

By default, the emulator rejects thread-directed signals as in Aonohako binary jobs.
This affects functions such as glibc's `raise()`. Setting `allowThreadSignals` to `true`
changes only the emulated job. Ordinary guest runs are unaffected.

QEMU reserves the main stack up front. For a program with a small stack and large
arrays, a smaller `stackReserveMiB` leaves more room within the same `addressSpaceMiB`.
Deep recursion or large local arrays may overflow a smaller stack. The setting leaves
`RLIMIT_STACK`, other threads' stacks and guest RAM unchanged.

Use Aonohako's `limits.workspace_bytes` for `fileSizeBytes` to match the soft and hard
limits on a single file. The server also checks the total workspace size separately.
Below 128 MiB the guest skips recording translated blocks so that writing the record
cannot trigger `SIGXFSZ`. Loaded programs still reuse their initial snapshot.

Set `stdoutCaptureBytes` to return a shorter prefix of stdout, from 0 to 8 MiB.
For example, `{ stdoutBytes: 8 << 20, stdoutCaptureBytes: 64 << 10 }` allows 8 MiB
of output and returns up to 64 KiB of complete UTF-8 characters. When output is
dropped, `stdoutTruncated` is true. Exceeding `stdoutBytes` still fails the run.

Standard error is captured independently up to the smaller of `stderrBytes` and
`stdoutBytes`. Use `stderrBytes: 0` to discard it. Dropped bytes set
`stderrTruncated` and do not count against stdout or fail the run.
`stdoutCaptureBytes` only affects stdout.

To match a specific Aonohako binary request, use its `limits.output_bytes` for
`stdoutBytes` and its `capture_limits.stdout_bytes` and `capture_limits.stderr_bytes`
for `stdoutCaptureBytes` and `stderrBytes`. For each omitted limit use 64 KiB.
For example, to reproduce the default server limits, pass
`{ stdoutBytes: 65536, stdoutCaptureBytes: 65536, stderrBytes: 65536 }`.
The server accepts explicit captures up to 8 MiB per stream. Unkernel also
accepts larger local `stderrBytes` settings up to 64 MiB.

The runner returns the captured program output on any exit, as in the judge's
execution logs. Aonohako only includes stderr in its verdict response when the
program exits with a nonzero code.

QEMU also reserves address space for translated code. By default it sizes this cache
from guest RAM. Setting `translationCacheMiB` to 16, for example, can leave more room
for large arrays without changing either the stack or the job's address limit.
A small cache may slow down programs that need to translate the same code again.

The default for preloaded input matches Aonohako's 64 MiB text field limit. A full
JSON request to the judge must also fit within 64 MiB, including the program and any
JSON escaping. Each queued run holds its own input. Set `stdinBytes: 8 << 20` to keep
the previous 8 MiB limit.

Preloaded input is a seekable read-only file, as in the judge. A stream is a pipe with a
total limit of 64 KiB. Output ends at the first invalid UTF-8, with `stdoutTruncated` or
`stderrTruncated` set. Use the judge for time and memory measurements and for verdicts.

## Assets

The package holds only JavaScript. From a checkout, write the guest files to a directory
that your site serves at `assetBaseUrl`.

```sh
node scripts/prepare-unkernel-assets.mjs --out /path/to/public/unkernel
```

When upgrading, use a fresh output directory if any existing file differs, including
`NOTICE.txt`. Point the new runner at that directory and keep the previous files available
until Workers using them have stopped.

The files are about 22 MiB before HTTP compression. The package checks the kernel, the disk
image, the guest programs and the locale against its own digests. It imports the SDK's
JavaScript as an ordinary module, so serve that from an origin you trust. Another
origin must allow CORS.

Alpine, glibc's locale data and QEMU keep their own licenses. See `NOTICE.txt` in the
output directory and [`producers/unkernel-guest`](../../producers/unkernel-guest/README.md),
which builds the guest programs from source.

### Named time zones

By default the guest uses UTC and supports POSIX rules such as `TZ=KST-9`. For names
such as `Asia/Seoul` or `America/New_York`, add `--time-zones` to the preparation
command and enable the archive when creating the runner.

```ts
const runner = await createUnkernelRunner({ assetBaseUrl: '/unkernel/', timeZones: true });
```

The runner fetches one additional 198 KiB archive, verifies its digest and mounts the
data read-only at `/usr/share/zoneinfo` for every program. The default time zone stays
UTC. A missing archive fails startup. Serve the `.bin` file as bytes without setting
`Content-Encoding: gzip` for its internal compression.

Preparation uses Python 3 and the workspace's pinned `fflate`. Offline installs with
`--from` also need `tzdata.deb` (Debian trixie `2026b-0+deb13u1`). Its copyright
notice is installed next to the archive. To check named zones and daylight saving
transitions with the Aonohako GCC bundle, prepare the default asset directory and run
`node scripts/verify-gcc-cross-unkernel.mjs <manifest> --time-zones`.

### Character conversions

The static glibc in the Aonohako GCC bundle still loads shared modules for conversions
such as EUC-KR, CP949 and UTF-16. Use `--iconv` to prepare the modules, then set
`iconv: true` when creating the runner. The option is independent of `timeZones`.

```ts
const runner = await createUnkernelRunner({ assetBaseUrl: '/unkernel/', iconv: true });
```

Enable this for programs built with the matching glibc 2.41 toolchain. Other versions
can fail inside `iconv_open`, including static binaries built on Debian 12. Leave the
option off for those programs. It defaults to off.

The runner fetches a separate 3.57 MiB archive and mounts the modules, their cache
and their shared library dependencies read-only under `/usr/lib/x86_64-linux-gnu`.
The same preparation tools and serving rules as for time zones apply. For `--from`,
supply `libc6.deb` (Debian trixie `libc6_2.41-12+deb13u6_amd64.deb`). Keep its
`.copyright` file with the archive. See `COPYING.LIB` and the corresponding
[Debian glibc source](https://snapshot.debian.org/package/glibc/2.41-12%2Bdeb13u6/).
Run `node scripts/verify-gcc-cross-unkernel.mjs <manifest> --iconv` with the
Aonohako bundle to check conversions and error handling.
