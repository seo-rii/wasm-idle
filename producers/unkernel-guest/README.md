# unkernel guest programs

Static aarch64 Linux programs that `@wasm-idle/unkernel` runs inside its guest.

- `qemu-x86_64` is QEMU 11.0.5's user-mode emulator with `qemu-checkpoint.patch`,
  `qemu-fast-user.patch`, `qemu-judge-signals.patch`, `qemu-simd-exceptions.patch`,
  `qemu-x87-exceptions.patch`, `qemu-judge-processes.patch` and `qemu-mmx.patch`.
- The optional metered build adds `qemu-durante.patch` after saving the regular
  emulator. Both builds use the same launcher.
- `guest-run` (`guest-run.c`) starts the emulator as the program's user, connects a run's
  streams to it and passes on its exit status. It stays root itself, so the program cannot
  stop it.

`prebuilt/` holds the results with their license notice. To rebuild them on x86-64 Linux:

```sh
python3 build.py          # compares the result with the digests in inputs.lock.json
python3 build.py --update # replaces prebuilt/ and the digests
```

The build needs Python 3.10 or newer, `tar` with xz support, a native C compiler,
`pkg-config` and about 2 GiB of disk space. QEMU configures its Python environment offline,
so install `pip`, `setuptools` and `wheel` in the build environment first.

The script downloads the pinned QEMU source, Zig, Ninja and Alpine packages to
`.cache/unkernel-guest` and checks each against its digest. After an update, set the new
digests in `packages/unkernel/src/asset-lock.ts`. Update the compressed delta's
digest and filename and the metered ELF's size and digest in
`packages/unkernel/src/durante.ts` as well.

Then compare the emulator with a real processor. The programs in `check/` print what
random instruction sequences, floating-point operations, faults, signals, changing code
and threads do, and the script runs them on both. `isolation.cpp` runs only in the guest,
because it kills every process of its user.

```sh
node scripts/prepare-unkernel-assets.mjs
node scripts/verify-unkernel-guest.mjs # needs an x86-64 computer with g++
```

## qemu-durante.patch

This implements Durante v1 work accounting in QEMU for the guest's x86-64 program.
The translator emits an instruction charge at each block's entry and a separate
charge before REP MOVS and REP STOS change the count register. A long REP that
resumes with the resume flag set keeps its original charge. The emulator can stop
before the first I/O on a budget overrun. It still waits for the host to resume
the checkpoint so that the runner can reuse it.

Before taking the boot snapshot, the Worker creates a 32-byte file in the control
directory with a decimal budget or `-` for count-only runs. QEMU reads it and shares
the mapping across threads and forks. Four little-endian 64-bit words hold the
instruction count, requested MOVS and STOS bytes and status flags. The Worker reads
them separately from program output after exit.

`inputs.lock.json` pins the **complete** metered ELF. To keep the optional download
small, `prebuilt/qemu-x86_64-durante.gz` stores a delta from the regular ELF.
After decompression it contains a signed 32-bit displacement per 256-byte block,
then the word differences in little-endian order. Add each difference modulo
2³² to the word at the displaced address in the original. The build checks the
committed delta and the browser checks the reconstructed ELF.

```sh
node scripts/prepare-unkernel-assets.mjs --durante
node scripts/verify-unkernel-guest.mjs --durante
```

## qemu-checkpoint.patch

`-checkpoint DIR` stops the emulator before the first action of the program that the
outside could notice or that depends on the time of the run. `linux-user/checkpoint.c` has
the list of system calls that may run before that. One of them returns a random number:
glibc's `malloc` asks for a static 8-byte key once, only to find double frees. A program
that fills a static variable with the same `getrandom` call before its first `malloc` is
taken for it and gets the same number in every run. At the checkpoint, the emulator

1. writes `ready` to `DIR/events` and waits for `DIR/resume`,
2. translates the blocks named there, if any, and waits again (`guest-run warm`),
3. otherwise connects `DIR/stdin`, `DIR/stdout` and `DIR/stderr` and continues
   (`guest-run resume`).

When the program ends, the emulator writes the addresses of all blocks it translated to
`DIR/blocks`.

## qemu-fast-user.patch

The guest kernel translates the emulator's aarch64 code once more, to WebAssembly. There,
a memory access, a call and an indirect jump each cost far more than arithmetic. The
patch makes generated code for x86-64 programs use fewer of them. It is only meant for
this pair of processors.

- The x86 registers, the flags and the instruction pointer stay in fixed aarch64 registers
  across blocks. Only calls that read or change them, faults and system calls write them
  back.
- Jumps within a process go directly to translated code, also from one page to another.
  Generated code looks up the targets of returns and other indirect jumps. Only backward
  and indirect jumps look for a pending signal.
- SSE arithmetic, comparisons and conversions run as single aarch64 instructions. This
  needs the default rounding mode, a set inexact flag and ordinary operands. All other
  cases call QEMU's software floating point as before.
- 64-bit divisions, `pmovmskb` and 16-byte loads and stores are inline as well.
- `rep movs` and `rep stos` copy whole ranges, page by page.
- The symbols of the program are only read for QEMU's logs.

The patch also corrects several differences between QEMU 11.0.5 and x86-64 Linux.

- A signal handler starts with the direction flag clear and the initial x87, SSE and AVX
  state. The signal frame retains the interrupted state for the handler and for return.
- The emulator logs an uncaught signal only with `-d guest_errors`. The program's
  standard error and its output limit cover only the bytes the program writes.
- Faults on 16-byte stores are reported as stores.
- When both operands of an SSE add, subtract, multiply or divide are NaNs, the first
  operand supplies the result's sign and payload. The x87 rules stay unchanged.
- With denormals-are-zero (DAZ) enabled, SSE min and max use signed zero for a
  subnormal operand in both the comparison and the result. Ties and unordered
  comparisons still select the second operand.

## qemu-judge-signals.patch

Aonohako binary jobs reject thread-directed signal calls. The runner passes
`-deny-thread-signals` to return `EPERM` for `tkill`, `tgkill` and `rt_tgsigqueueinfo` in
those jobs. Ordinary runs and jobs with `allowThreadSignals: true` keep Linux behavior.
The option only affects the emulated program's system calls.

## qemu-judge-processes.patch

Aonohako binary jobs allow threads and reject child processes. The runner passes
`-deny-processes` to make `fork`, `vfork` and `clone` without `CLONE_THREAD` return
`EPERM` in the emulator. Ordinary runs and jobs with `allowProcesses: true` can fork.
This flag controls emulated process creation only.

## qemu-simd-exceptions.patch

Programs can unmask floating-point exceptions with `feenableexcept` or by writing MXCSR.
When a SIMD operation raises one of those exceptions, Linux reports `SIGFPE` at the
faulting instruction. The signal frame contains the original operands and the updated
exception flags. A handler can mask the exception in that frame to retry the instruction.

Integer divide errors and floating-point exceptions share signal delivery. The handler
sees the x86 trap number in `REG_TRAPNO` (0 for integer division, 16 for x87 and 19 for
SIMD) and can correct the saved operands before returning.

Only translation blocks with an exception unmasked check for traps. Each instruction
collects its own exceptions separately from the sticky flags. This also handles a second
fault of the same kind. Restoring MXCSR with `ldmxcsr`, `fxrstor` or `xrstor` ends the
block so subsequent instructions use the new masks.

## qemu-mmx.patch

MMX shares the x87 register file. A successful MMX write sets the sign and exponent
of the destination to all ones. If a packed conversion raises `SIGFPE`, the handler
sees MMX mode and the original destination. Converting integers from memory to an
XMM register leaves the x87 stack and tags alone. The same holds when a memory
operand faults before an MMX instruction can complete. `EMMS` resets TOP to zero
and marks all eight registers empty.

With one value on the x87 stack, a faulting MMX store reports TOP 7 on the
tested Aonohako host and TOP 0 on some CI hosts. Both retain the same tag
byte (0x80). The guest check requires TOP 7 for both MOVQ and MOVD stores.
The load fault and all other system checks still compare directly with the host.

## qemu-x87-exceptions.patch

The x87 unit reports an unmasked exception at the next waiting instruction, including
`fwait`. The signal frame records both that instruction and the x87 operation that raised
the exception. Non-waiting instructions can inspect, mask or clear pending exceptions.

For x87 add, subtract, multiply and divide, invalid operands and division by zero can
leave the original stack in place. Range exceptions use the x87 exponent adjustment.
The C1 bit tells the handler when rounding increased the magnitude at 24, 53 or 64 bits
of precision. Restoring the control and status words updates pending exceptions before
the program resumes.

Loading an operand and rounding to an integer keep the full x87 precision, even when
arithmetic results use a 24-bit or 53-bit significand. Square root and conversion
instructions also report the rounding direction in C1. An unmasked invalid or range
exception during a store leaves the destination and stack in place. An inexact store
alone still writes the rounded value and performs the requested pop.

`FPREM` and `FPREM1` keep the full significand through every partial remainder.
When C2 clears, C0, C3 and C1 contain the low three bits of the quotient. `FPREM`
truncates that quotient toward zero and `FPREM1` rounds it to the nearest integer,
breaking ties toward even. An unmasked invalid operation or denormal operand
leaves the dividend in ST(0) for the signal handler.
