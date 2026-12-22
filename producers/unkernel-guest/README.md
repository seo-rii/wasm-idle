# unkernel guest programs

Two static aarch64 Linux programs that `@wasm-idle/unkernel` runs inside its guest.

- `qemu-x86_64` is QEMU 11.0.5's user-mode emulator with `qemu-checkpoint.patch`.
- `guest-run` (`guest-run.c`) starts the emulator, connects a run's streams to it and
  passes on its exit status.

`prebuilt/` holds the results with their license notice. To rebuild them on x86-64 Linux:

```sh
python3 build.py          # compares the result with the digests in inputs.lock.json
python3 build.py --update # replaces prebuilt/ and the digests
```

The build needs Python 3 (tested with 3.13), `tar` with xz support, a native C compiler and about
2 GiB of disk space. It downloads the pinned QEMU source, Zig, Ninja and Alpine packages to
`.cache/unkernel-guest` and checks each against its digest. After an update, set the new
digests in `packages/unkernel/src/asset-lock.ts`.

## The patch

`-checkpoint DIR` stops the emulator before the first action of the program that the
outside could notice or that depends on the time of the run. `linux-user/checkpoint.c` has
the list of system calls that may run before that. At the checkpoint, the emulator

1. writes `ready` to `DIR/events` and waits for `DIR/resume`,
2. translates the blocks named there, if any, and waits again (`guest-run warm`),
3. otherwise connects `DIR/stdin`, `DIR/stdout` and `DIR/stderr` and continues
   (`guest-run resume`).

When the program ends, the emulator writes the addresses of all blocks it translated to
`DIR/blocks`.

The patch also looks up the targets of indirect branches in generated code instead of a
call into C, which makes returns and virtual calls cheaper for every program.
