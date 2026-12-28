# Run a cross-compiled x86 executable in the browser

Use Node 24 or newer, `ar`, `tar` with xz support, and a GCC producer bundle with its
trusted manifest SHA-256.
From the repository root, prepare the guest assets and start the example server.

```sh
node scripts/prepare-unkernel-assets.mjs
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

[`@wasm-idle/unkernel`](../../packages/unkernel/README.md) runs the ELF in an
[unkernel](https://github.com/pithings/unkernel) guest with 384 MiB of memory and one CPU
by default. The first run boots Alpine 3.24.4 and starts the program under QEMU 11.0.5.
Further runs restore a snapshot, so each starts from the same clean guest without booting
again. The guest has no external network, persistent disk, or host directory mounts. Files
created by the program disappear after its run.
Runs time out after 60 seconds including
guest startup. The default runner accepts 64 KiB of stdin and captures up to 1 MiB
on each output stream. The Aonohako profile below has separate limits.

The page keeps one runner and one loaded program. See the package for the API, its limits
and how the snapshots work.

## Optional Durante metering

To enable metering, prepare the guest assets with
`node scripts/prepare-unkernel-assets.mjs --durante`. Select **Measure work with Durante**
before choosing **Run compiled executable**. The checkbox is off by default. Only a
metered run requests the 84 KiB patch for the existing emulator. You can switch modes without
recompiling. Switching discards the current guest and program snapshots.

After a run, the page shows the QEMU metering status, instruction count, bytes
requested by REP MOVS and REP STOS, and total work. An incomplete measurement
shows only the status. The [runner API](../../packages/unkernel/README.md#durante-metering)
also accepts an optional work budget.

## The Aonohako profile

Select **Aonohako** in the compiler menu and choose a language standard. C defaults
to C11 and C++ to C++17. The reference bundle supports C90, C99, C11, C17 and C23,
and C++03, C++11, C++14, C++17, C++20, C++23 and C++26. Precompiling
`bits/stdc++.h` uses the selected C++ standard.

Use **Work root** and **Compile directory ID** to replay a source path. **Build time**
sets the UTC clock for `__DATE__` and `__TIME__`. **Source file time** can set a
different modification time for `__TIMESTAMP__`. Enter times as whole Unix seconds.
Blank fields use a fresh random ID and the current time, with the file time defaulting
to the build time.

After compiling, set **Run directory ID** to repeat a guest path or leave it blank
for a random ID. Change **Guest CPUs** and **Address space (MiB)** to run the same ELF
under different limits. Each run gets a fresh guest. Changes to the work root and
other compiler settings apply on the next build.

Set `MANIFEST` and `TRUSTED_SHA256` to the original Aonohako GCC 16.2.0 manifest and
its trusted digest. Set `TYPE_I_IMAGE` to the local Linux amd64 judge image with
digest `sha256:fc294e0e3a9399a404d5a6651bfe6b2b4b6fa71c75e628932ba37553d75cc06a`.
Use a case-sensitive filesystem. These commands copy only the selected directories,
link inputs and notices from the image. If you already have a readable image root,
set `headers` to it and skip the extraction.

```sh
headers=$(mktemp -d)
python3 scripts/gcc_aonohako_headers.py |
  docker run --rm -i --pull=never --network=none --read-only --platform=linux/amd64 \
    --user 0:0 --workdir / --entrypoint /usr/bin/tar "$TYPE_I_IMAGE" \
    --hard-dereference --dereference --verbatim-files-from -cf - -T - |
  tar --no-same-owner -C "$headers" -xf -
python3 scripts/prepare-gcc-aonohako.py "$MANIFEST" "$TRUSTED_SHA256" "$headers" .cache/gcc-aonohako
```

The offline packer verifies the original manifest, tools, inventory and archive.
It checks the sorted SHA-256 inventory of all 6,012 image files, including aliases
and notices, then writes a new directory in the original delivery format. Use the
**printed SHA-256** and new URL in the form. Older zlib/testlib overlays need to be
rebuilt. The generated manifest records the image and starts as unverified.

Serve the whole output directory with a GCC host that supports `sysrootPacks`.
The base archive contains an internal index of names, sizes and aliases.
`sysroot-files.json` describes the complete filesystem across the four archives.
For the pinned type-i image, the gzip files have the following sizes.

| Archive                    | Downloaded when                                             |     Size |
| -------------------------- | ----------------------------------------------------------- | -------: |
| `sysroot.tar.gz`           | The compiler starts                                         | 14.21 MB |
| `sysroot-gcc14.tar.gz`     | A tool reads a C++ header unique to the GCC 14 installation |  1.94 MB |
| `sysroot-libraries.tar.gz` | A tool reads an additional static library or startup object |  0.28 MB |
| `sysroot-stdcxxexp.tar.gz` | A tool reads `libstdc++exp.a`                               |  3.21 MB |

The ordinary Aonohako C and C++ link commands use only the base archive.
Selecting the C++14 language standard still uses GCC 16 and its headers.
Checking for a header with `__has_include` also uses the base index. The first
read of deferred bytes downloads the corresponding archive once per compiler
and restarts the interrupted tool. To serve offline, cache all four archives
and the other manifest assets. Existing single-archive bundles still work.

The compiler sees the image's include trees, including Linux UAPI and multiarch
headers, plus the static inputs selected by the producer. Search probes can see
paths such as `<zstd.h>`, `.tmp/../Main.c` and `/lib/x86_64-linux-gnu/libm.a`.
The driver still uses its original static link command. Distributing a header
does not add a corresponding library flag. The image's private documentation and
common licenses remain in the archive for distribution.

After preparing the guest assets, run
`node scripts/verify-gcc-cross-unkernel.mjs ".cache/gcc-aonohako/$(basename "$MANIFEST")"`
to exercise both the default and Aonohako configurations in Chromium.

The JavaScript APIs also work separately. Pass `aonohako: {}` to
[`createCrossGccWorker`](../../packages/gcc/README.md#aonohako-reference-jobs)
for compiler defaults. Pass `aonohako: { workRoot: '/work', runId: 42 }` to
[`runner.load`](../../packages/unkernel/README.md#judge-jobs) to run in
`/work/aonohako-run-42/box`. `workRoot` may also be `/tmp`. Without a `runId`, the package
picks a random unsigned 32-bit integer for the loaded program. The guest creates its own
home, cache and temporary directories, sets the judge's thread limits and
`ONLINE_JUDGE=1`, and mounts the glibc `C.utf8` locale read-only. The unprivileged user
(UID/GID 65532) runs the root-owned regular file `Main` with mode `0555`. The guest allows
64 file descriptors and 128 MiB per file.

This example requests two guest CPUs and a 512 MiB virtual address space.

```js
const program = await runner.load(elf, { aonohako: { cpus: 2, addressSpaceMiB: 512 } });
const result = await program.run({ stdin });
```

- `cpus` accepts integers from 1 to 16 and defaults to 1. Multiple CPUs require
  cross-origin isolation. For local development, run
  `pnpm exec vite --config examples/gcc-cross/vite.config.mjs --mode isolated`.
  This sets `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp`. The API rejects an unavailable CPU
  count. This setting selects virtual CPUs and does not reproduce the judge's CPU quota.
- `stackReserveMiB` on a job selects 8 to 128 MiB for the emulated main stack. Keep
  the 128 MiB default for programs with deep recursion or large local arrays.
- `translationCacheMiB` on a job selects 1 to 128 MiB for QEMU's translated code.
  A smaller cache can free up address space for arrays at the cost of repeated translation.
  Omit it to keep QEMU's automatic sizing.
- `addressSpaceMiB` sets both soft and hard `RLIMIT_AS` in MiB. Omit it or clear the
  input for unlimited address space. The range of 512 to 4,160 MiB follows the
  Aonohako batch C/C++ rule `max(512, memoryMB + 64)`. The limit includes QEMU's
  mappings and the reserved stack (128 MiB by default), so a large allocation can fail earlier in the
  browser. Guest RAM defaults to 384 MiB. Use the judge for resource measurements and verdicts.

The package API also accepts a fixed RAM size for the whole runner. For example,
`createUnkernelRunner({ assetBaseUrl, memoryMiB: 640 })` asks for 640 MiB per Linux
guest. This leaves the job's virtual address limit unchanged.

Preloaded input is a seekable read-only file, including for empty input. Programs
can use `mmap`, `pread` and `fseek`. Interactive input uses a pipe with a total limit of
64 KiB. The text preview preserves a leading UTF-8 BOM and stops at the first invalid
or incomplete character.

## Hosting and verification

The preparation script checks the size and SHA-256 of each pinned download. To prepare
offline, pass `--from DIRECTORY` with files named `sdk.tgz`, `alpine.erofs`
and `libc-bin.deb` (Debian trixie `libc-bin_2.41-12+deb13u6_amd64.deb`).
Preparation installs the 12 locale files with the Debian notice at
`unkernel/C.utf8/copyright`. For a static build, run the preparation step before building and
serve the resulting `unkernel/` directory from the example's origin. The guest programs come
from [`producers/unkernel-guest`](../../producers/unkernel-guest/README.md). Enable HTTP
compression for the `unkernel/qemu-x86_64.*` file as well as JavaScript and Wasm for
smaller transfers. Serve the example over HTTPS or localhost. The single-CPU kernel runs on an ordinary
page with JSPI. Cross-origin compiler bundles must allow CORS.

For static hosts that serve the compiler Wasm or sysroot uncompressed, prepare
gzip representations in the unpacked GCC bundle directory.

```sh
node scripts/prepare-gcc-cross-compressed.mjs /path/to/gcc-toolchain.v1.json "$TRUSTED_SHA256"
```

The command verifies the original runtime files, writes smaller `.wasm.gz` and
`.tar.gz` files (including optional sysroot packs) alongside them, then prints the SHA-256 and path of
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
node scripts/prepare-unkernel-assets.mjs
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

To try the Aonohako settings with the snapshot, use the header root prepared above.
The GCC 12 assembly snapshot uses only the pinned zlib and testlib headers. You can
also prepare those inputs separately.

```sh
inputs=$(mktemp -d)
headers="$inputs/headers"
mkdir -p "$headers/usr/local/include"
curl -fL https://deb.debian.org/debian/pool/main/z/zlib/zlib1g-dev_1.3.dfsg+really1.3.1-1+deb13u1_amd64.deb \
  -o "$inputs/zlib-dev.deb"
echo "88ebb839a7a54c97dceb647e2a2bfa2451d6f440801ceef3d56f654022637eb9  $inputs/zlib-dev.deb" | sha256sum --check - &&
  dpkg-deb -x "$inputs/zlib-dev.deb" "$headers"
curl -fL https://raw.githubusercontent.com/MikeMirzayanov/testlib/1e4e8a24c79c6bad3becbdb5a332ffc352b7d5dd/testlib.h \
  -o "$headers/usr/local/include/testlib.h"
```

Prepare and verify the snapshot from the repository root.

```sh
pnpm --dir packages/core build
pnpm --dir packages/gcc build
python3 scripts/prepare-gcc-snapshot-fixture.py "$work/host/usr" "$work/target" "$work/judge-fixture" \
  --aonohako-headers "$headers" --kernel examples/gcc-cross/public/unkernel/sdk/dist/unkernel.wasm
node scripts/verify-gcc-cross-snapshot.mjs "$work/judge-fixture" "$work/debian.erofs" --aonohako
```

Both `createIsolatedCppCompiler` and `compileFreshCpp` accept the same `aonohako`
options as the GCC Worker, plus a top-level `standard` (`c++17` by default).
The snapshot fixes the directory and inputs at capture. Recreate it to select another
job. GCC maps the include file used for input to the job's `Main.cpp` for source-location
macros. This path still uses GCC 12 and emits assembly. Include depth, the prefix and
the compiler version can affect the result. Use the GCC 16.2 reference Worker for ELF
comparisons.
