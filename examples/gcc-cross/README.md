# Run a cross-compiled x86 executable in the browser

Use Node 24 or newer, `tar`, and a GCC producer bundle with its trusted manifest SHA-256.
From the repository root, prepare the guest assets and start the example server.

```sh
node scripts/prepare-gcc-cross-unkernel.mjs
pnpm exec vite --config examples/gcc-cross/vite.config.mjs
```

Open `/examples/gcc-cross/`, supply the manifest URL and SHA-256, and compile with
**Static ELF executable** selected. Enter standard input and choose **Run compiled
executable**. To answer prompts as they appear, select **Enter input while running**
before starting. **Send line** submits the text with a newline and **End input**
closes stdin. Stdout and stderr appear as the guest writes them. The page displays
the exit status or signal when the program finishes. **Cancel** stops the run and leaves the ELF available for download. For local development, serve the producer bundle from
`.cache/gcc-bundle/` and enter `/.cache/gcc-bundle/gcc-toolchain.v1.json` on the Vite origin.

The example loads GCC tools on first use and reuses the Worker while the manifest URL
and digest match. For repeated C++ builds with `#include <bits/stdc++.h>`, choose
**Precompile bits/stdc++.h for repeated C++ builds** once for the selected CPU and
optimization level. This can take several seconds and uses additional memory. GCC
reuses the header when the compilation settings and source allow it. Selecting a new
bundle or cancelling a compilation disposes the Worker and its prepared header.

Each run boots a fresh [unkernel](https://github.com/pithings/unkernel) guest with one CPU
and 384 MiB of memory. Alpine 3.24.4 runs the x86-64 ELF using QEMU 11.0.5. The guest has
no external network, persistent disk, or host directory mounts. Files created by the
program disappear when its Worker terminates. The runner accepts 64 KiB of UTF-8 stdin,
captures up to 1 MiB on each output stream, and terminates runs after 60 seconds including
guest startup.

The example's `runElf(bytes, stdin, options)` accepts preloaded text or a
`ReadableStream<string | Uint8Array>`. Closing the stream sends EOF.
The optional `onStdout(text)` and `onStderr(text)` callbacks receive UTF-8
text incrementally. The completed result includes `stdout`, `stderr`,
`exitCode`, and `signal`.

## Hosting and verification

The preparation script checks the size and SHA-256 of each pinned download. To prepare
offline, pass `--from DIRECTORY` with files named `sdk.tgz`, `alpine.erofs`, and
`qemu-x86_64.apk`. For a static build, run the preparation step before building and
serve the resulting `unkernel/` directory from the example's origin. Preparation extracts
the QEMU executable from the verified APK. Each guest runs the executable from a
read-only mount. Enable HTTP compression for the `unkernel/qemu-x86_64-11.0.5`
file as well as JavaScript and Wasm for smaller transfers. Serve the example over HTTPS or localhost. The single-CPU kernel runs on an ordinary
page with JSPI. Cross-origin compiler bundles must allow CORS.

For static hosts that serve the compiler Wasm or sysroot uncompressed, prepare
gzip representations in the unpacked GCC bundle directory.

```sh
node scripts/prepare-gcc-cross-compressed.mjs /path/to/gcc-toolchain.v1.json "$TRUSTED_SHA256"
```

The command verifies the original runtime files, writes smaller `.wasm.gz` and
`sysroot.tar.gz` files alongside them, then prints the SHA-256 and path of
`gcc-toolchain.gzip.v1.json`.
Use that manifest URL and its printed digest in the example. The Worker checks
the decoded bytes against the original size and SHA-256 for each asset, including
on hosts that serve gzip without a `Content-Encoding` header. The alternate
manifest records the original qualification and has its own unverified status.
If a different generated manifest already exists, prepare a fresh copy of the
original bundle. Hosts already serving both assets with HTTP compression can
keep the original manifest.

To exercise the form in Chromium with a real producer bundle, run the browser check
after preparing the guest assets.

```sh
node scripts/verify-gcc-cross-unkernel.mjs /path/to/gcc-toolchain.v1.json
```

## Compiler qualification

Build the shared core and GCC host before running the following checks. The real
Chromium qualification loads their emitted package modules and Worker entry.

```sh
pnpm --dir packages/core build
pnpm --dir packages/gcc build

# Synthetic transport/filesystem/integrity tests; these are NOT evidence of a GCC port.
pnpm --dir packages/gcc test

# Required synthetic Chromium contract CI job (separate from Node-only workspace tests).
pnpm exec playwright-core install chromium
pnpm run test:browser:gcc-worker-contract

# Binary metadata/WebCrypto/Worker contract only; no compiler qualification claim.
WASM_IDLE_RUN_GCC_LINK_INPUTS_BROWSER=1 node --test scripts/gcc-link-inputs.browser.test.mjs

# Actual Wasm GCC in Chromium, then known baseline ELF programs run by Linux x86-64.
node scripts/verify-x86-cross-gcc.mjs \
  /path/to/gcc-toolchain.v1.json \
  /path/to/wasm-llvm/producer/gcc-browser/qualification \
  /path/to/new-results-directory

# Focused C/C++ multi-source suite: separate units, nested headers, failures and recovery.
node scripts/verify-x86-cross-gcc.mjs \
  /path/to/gcc-toolchain.v1.json \
  packages/gcc/test/multiple-sources \
  /path/to/new-multiple-source-results-directory

# Focused consumer CPU-profile regression suite using the same real Chromium Worker.
# Checks C/C++ feature macros, AVX2 integer SIMD, vectorization and FMA separation.
node scripts/verify-x86-cross-gcc.mjs \
  /path/to/gcc-toolchain.v1.json \
  packages/gcc/test/cpu-profiles \
  /path/to/new-cpu-profile-results-directory
```

The real acceptance path exercises `.ii`, ordinary C/C++, `bits/stdc++.h`, PBDS order
statistics, exception unwinding, dynamic-input AVX2/FMA and GCC pragma push/pop behavior,
assembly/disassembly checks, Worker cancellation, failed-output isolation and native
stdin/stdout. It records manifest, suite and output identities with stage measurements.
Keep its real-build report separate from the synthetic fixture test report.

## Optional isolated C++ compiler snapshot

Use this experiment when each C++ request needs its own guest. The browser boots
Debian once and runs GCC 12 until its C++ frontend has read a trusted header prefix
and is waiting for the request body. It captures the guest at that point. Each
`compile(body)` restores that same in-memory snapshot in a new guest, supplies the
body, returns x86-64 assembly, and stops the guest. With `worker: false` the handle
keeps the compiled kernel module from capture. Restores reuse that module with
independent guest memory. The regular example continues to
use its Wasm GCC Worker for compilation.

Prepare a Debian 12 (Bookworm) package tree for the compiler and another for the
target headers. On a machine with Bookworm arm64 and amd64 APT indexes, run the
following from the repository root. The two directories keep host and target files
with overlapping paths separate.

```sh
work=$(mktemp -d)
mkdir -p "$work/host-debs" "$work/target-debs" "$work/host" "$work/target"
(cd "$work/host-debs" && apt download g++-12-x86-64-linux-gnu:arm64 \
  libgcc-12-dev-amd64-cross libisl23:arm64 libmpc3:arm64 libmpfr6:arm64 \
  libgmp10:arm64 libzstd1:arm64)
(cd "$work/target-debs" && apt download libc6-dev:amd64 libstdc++-12-dev:amd64 linux-libc-dev:amd64)
for deb in "$work"/host-debs/*.deb; do dpkg-deb -x "$deb" "$work/host"; done
for deb in "$work"/target-debs/*.deb; do dpkg-deb -x "$deb" "$work/target"; done
node scripts/prepare-gcc-cross-unkernel.mjs
python3 scripts/prepare-gcc-snapshot-fixture.py "$work/host/usr" "$work/target" "$work/fixture" \
  --kernel examples/gcc-cross/public/unkernel/sdk/dist/unkernel.wasm
curl -fL https://github.com/pithings/unkernel/releases/download/v0.3.0-261130-3ef745b/debian.erofs \
  -o "$work/debian.erofs"
pnpm exec playwright-core install chromium
node scripts/verify-gcc-cross-snapshot.mjs "$work/fixture" "$work/debian.erofs"
```

The verifier checks the pinned guest image, serves the fixture on loopback, and
compares fresh and restored assembly byte for byte in Chromium. It also checks
compiler diagnostics and restores a source over 150 KiB after a rejected input. It
checks that the browser loads the kernel only once across capture and restores. It
prints the kernel path, encoded response bytes, request count, snapshot size and
timings for both paths. Restore timings start with the snapshot in browser memory.

The browser API lives in `isolated-compiler.mjs`. Pass the pinned unkernel web
SDK, the guest options from the verifier (including read-only `/tool` and
`/sysroot` mounts), and a namespace-scope C++ prefix to
`createIsolatedCppCompiler({ sdk, guestOptions, prefix })`. To use the smaller
kernel, serve the fixture's `kernel.wasm.gz` and set `guestOptions.kernel` to its
URL. The packer verifies the original kernel against the pinned SDK before gzip
compression. The SDK can open the gzip file directly on a static host. Fixtures
prepared without `--kernel` use the bundled Wasm file in the verifier.

Keep the guest assets and settings fixed while the handle is in use. Create a
new handle when changing them or the prefix. Values already expanded in the
prefix, such as `__TIME__`, retain their values at capture. The toolchain includes
the frontend and headers for `-std=gnu++20 -O2 -S`. The snapshot stays in memory for the lifetime of the
handle, and the regular example downloads none of these optional compiler assets.
