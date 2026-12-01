# Run a cross-compiled x86 executable in the browser

Use Node 24 or newer, `tar`, and a GCC producer bundle with its trusted manifest SHA-256.
From the repository root, prepare the guest assets and start the example server.

```sh
node scripts/prepare-gcc-cross-unkernel.mjs
pnpm exec vite --config examples/gcc-cross/vite.config.mjs
```

Open `/examples/gcc-cross/`, supply the manifest URL and SHA-256, and compile with
**Static ELF executable** selected. Enter standard input and choose **Run compiled
executable**. The page displays stdout, stderr, and the exit status or signal.
**Cancel** stops the run and leaves the ELF available for download. See the
[GCC package guide](../../packages/gcc/README.md#connected-example-and-qualification)
for instructions on serving the compiler bundle.

Each run boots a fresh [unkernel](https://github.com/pithings/unkernel) guest with one CPU
and 384 MiB of memory. Alpine 3.24.4 runs the x86-64 ELF using QEMU 11.0.3. The guest has
no external network, persistent disk, or host directory mounts. Files created by the
program disappear when its Worker terminates. The runner accepts 64 KiB of UTF-8 stdin,
captures up to 1 MiB on each output stream, and terminates runs after 60 seconds including
guest startup.

## Hosting and verification

The preparation script checks the size and SHA-256 of each pinned download. To prepare
offline, pass `--from DIRECTORY` with files named `sdk.tgz`, `alpine.erofs`, and
`qemu-x86_64.apk`. For a static build, run the preparation step before building and
serve the resulting `unkernel/` directory from the example's origin. Use the isolation
headers in the Vite configuration. Cross-origin compiler bundles must allow CORS.

To exercise the form in Chromium with a real producer bundle, run the browser check
after preparing the guest assets.

```sh
node scripts/verify-gcc-cross-unkernel.mjs /path/to/gcc-toolchain.v1.json
```
