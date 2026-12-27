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
3. The first `run` continues from the checkpoint. Afterwards, another guest translates the
   code that this run needed, and is saved as well.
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

- `createUnkernelRunner({ assetBaseUrl, signal })` rejects when the browser lacks
  [JSPI](https://webassembly.org/features/) or a file differs from the version it needs.
- `runner.load(elf, { aonohako, signal, timeoutMs })` accepts static, non-PIE x86-64
  executables of up to 64 MiB. It resolves when the program is at its checkpoint.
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

### Judge jobs

`aonohako` reproduces the workspace, environment and limits of an Aonohako batch job.

| Option                | Default | Meaning                                                            |
| --------------------- | ------- | ------------------------------------------------------------------ |
| `workRoot`            | `/work` | `/work` or `/tmp`                                                  |
| `runId`               | random  | Unsigned 32-bit integer in `aonohako-run-<runId>`, fixed by `load` |
| `cpus`                | 1       | 1 to 16 guest CPUs. More than one needs COOP and COEP              |
| `addressSpaceMiB`     | none    | `RLIMIT_AS`, 512 to 4,160. Includes the emulator's own mappings    |
| `stackReserveMiB`     | 128     | 16 to 128 MiB for QEMU's main stack                                |
| `translationCacheMiB` | auto    | 1 to 128 MiB for QEMU's translated code                            |
| `allowThreadSignals`  | `false` | Allow the program to send signals to individual threads            |
| `stdinBytes`          | 64 MiB  | Larger preloaded input is rejected before the program starts       |
| `stdoutBytes`         | 8 MiB   | The run is rejected when the program writes more                   |
| `stdoutCaptureBytes`  | all     | Limit the stdout sent to callbacks and returned by the run         |
| `stderrBytes`         | 1 MiB   | The rest is dropped and `stderrTruncated` is set                   |

By default, the emulator rejects thread-directed signals as in Aonohako binary jobs.
This affects functions such as glibc's `raise()`. Setting `allowThreadSignals` to `true`
changes only the emulated job. Ordinary guest runs are unaffected.

QEMU reserves the main stack up front. For a program with a small stack and large
arrays, a smaller `stackReserveMiB` leaves more room within the same `addressSpaceMiB`.
Deep recursion or large local arrays may overflow a smaller stack. The setting leaves
`RLIMIT_STACK`, other threads' stacks and guest RAM unchanged.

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
`stderrTruncated` set. The guest is an emulator with 384 MiB of memory: use the judge for time and memory
measurements and for verdicts.

## Assets

The package holds only JavaScript. From a checkout, write the guest files to a directory
that your site serves at `assetBaseUrl`.

```sh
node scripts/prepare-unkernel-assets.mjs --out /path/to/public/unkernel
```

The files are about 22 MiB before HTTP compression. The package checks the kernel, the disk
image, the guest programs and the locale against its own digests. It imports the SDK's
JavaScript as an ordinary module, so serve that from an origin you trust. Another
origin must allow CORS.

Alpine, glibc's locale data and QEMU keep their own licenses. See `NOTICE.txt` in the
output directory and [`producers/unkernel-guest`](../../producers/unkernel-guest/README.md),
which builds the guest programs from source.
