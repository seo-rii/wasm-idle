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
**Cancel** stops the run and leaves the ELF available for download. For local development, serve the producer bundle from
`.cache/gcc-bundle/` and enter `/.cache/gcc-bundle/gcc-toolchain.v1.json` on the Vite origin.

The example loads GCC tools on first use and reuses the Worker while the manifest URL
and digest match. For repeated C++ builds with `#include <bits/stdc++.h>`, choose
**Precompile bits/stdc++.h for repeated C++ builds** once for the selected CPU and
optimization level. This can take several seconds and uses additional memory. GCC
reuses the header when the compilation settings and source allow it. Selecting a new
bundle or cancelling a compilation disposes the Worker and its prepared header.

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
serve the resulting `unkernel/` directory from the example's origin. Preparation extracts
the QEMU executable from the verified APK. Each guest runs the executable from a
read-only mount. Enable HTTP compression for the extensionless `unkernel/qemu-x86_64`
file as well as JavaScript and Wasm for smaller transfers. Use the isolation
headers in the Vite configuration. Cross-origin compiler bundles must allow CORS.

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
