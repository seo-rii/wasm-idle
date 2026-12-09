# Rebuilding the browser Haskell compiler

GHC provides a browser-hosted compiler driver, a root filesystem builder and a browser test in the same source tree. A candidate for replacing the historical GHC 9.14 playground is GHC `10.1.20261130`, built with the native Haskell integer backend. The build host runs the cross compiler once to compile a driver that links the WebAssembly GHC library. Chromium loads that library, type-checks the user's program, compiles it to GHC bytecode and evaluates it locally. [Pinned upstream driver and test](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/testsuite/tests/ghc-api-browser)

## Build inputs for Linux x86-64

| Input                           | Binary identity (SHA-256)                                                                                                                                                                                               | Build and source                                                                                                                                                                                                |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GHC native-bignum cross bindist | [wasm32-wasi-ghc-native.tar.xz](https://github.com/haskell-wasm/ghc-wasm-bindists/releases/download/20261206T191511/wasm32-wasi-ghc-native.tar.xz) · `54a3938e43f6905299ed3826564e60546d9b2e805cd1ed0a252c239af101dd49` | [Job 2733759](https://gitlab.haskell.org/ghc/ghc/-/jobs/2733759) · [GHC 56abdcf4](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e)                                                     |
| WASI SDK 29                     | [wasi-sdk.tar.gz](https://github.com/haskell-wasm/ghc-wasm-bindists/releases/download/20251219T213239/wasi-sdk.tar.gz) · `fa1b236d847fa6ab5abecb08b8c1807178818f68b33029845eb15157d5bdbe47`                             | [Job 2368960](https://gitlab.haskell.org/haskell-wasm/wasi-sdk/-/jobs/2368960) · [WASI SDK 881f679e](https://gitlab.haskell.org/haskell-wasm/wasi-sdk/-/tree/881f679eed49fad24fe56609c1fea54f97580b37)          |
| WebAssembly libffi overlay      | [libffi-wasm ZIP](https://github.com/haskell-wasm/ghc-wasm-bindists/releases/download/20250310T060803/libffi-wasm) · `526f4672ef732a5d29cc560bdd19809f2149a3338f295a2ad4d9d4da38a5234b`                                 | [Job 2133780](https://gitlab.haskell.org/haskell-wasm/libffi-wasm/-/jobs/2133780) · [libffi-wasm e2dbdd8d](https://gitlab.haskell.org/haskell-wasm/libffi-wasm/-/tree/e2dbdd8ded953e7a4df42c192da65ab36b9f0345) |

These digests come from the pinned toolchain manifest. The mirror records the original CI jobs and their successful job pages identify the source commits. The GHC job log records `--bignum=native` and builds `libHSghc-10.1-c9e7-ghc10.1.20261130.so`. The GHC bindist alone is 487,478,880 bytes compressed and expands to a 4,256,409,600-byte tar stream. Allow space for a separate installation and a temporary copy of its target libraries. [Tool manifest](https://github.com/haskell-wasm/ghc-wasm-meta/blob/6900cbe85411a6ee8a0b39b6696f224356b1f134/autogen.json) · [Mirror records](https://github.com/haskell-wasm/ghc-wasm-bindists/blob/34c5dbcc4b14e9dc1b4a8c6b65b8b2d45db79e5b/meta.json) · [GHC build log](https://gitlab.haskell.org/ghc/ghc/-/jobs/2733759/raw)

The three complete downloads matched the digests above. Selecting 3,211 of the 16,793 GHC archive paths (614 MiB) supplied the statically linked x86-64 Linux host compiler, the target package registrations and the nonprofiling `libHSghc-10.1-c9e7-ghc10.1.20261130.so` (244,953,514 bytes). All three loader files in the bindist were byte-identical to the pinned GHC sources. The SDK's Clang reported 21.1.8 and the configured host compiler reported 10.1.20261130. The distributed target files `GHC/Version.dyn_hi` and `libHSghc-boot-10.1-2226-ghc10.1.20261130.so` both contain the complete GHC revision `56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e`. The target's generated `settings` names `ghc-10.1-c9e7`, `base-4.23.0.0-efaa` and `ghc-internal-10.100.0-365b` and enables the interpreter.

## Build and exercise the driver

1. On Linux x86-64, install the pinned tools in an isolated prefix using the layout in `ghc-wasm-meta`'s `setup.sh` with `FLAVOUR=native`. Verify downloaded artifacts against its `autogen.json`. The WASI SDK gets the libffi headers and libraries before GHC is configured. Source the installed `env` and ensure its `wasm32-wasi-clang`, `wasm32-wasi-ghc`, `wasm32-wasi-ghc-pkg`, `wasm-opt` and Node modules are available. [Installer](https://github.com/haskell-wasm/ghc-wasm-meta/blob/6900cbe85411a6ee8a0b39b6696f224356b1f134/setup.sh)
2. Check out GHC commit `56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e` with its pinned submodules and set `GHC_SRC` to the absolute checkout path. Use a fresh scratch directory for the following commands. Upstream's script removes its working copy of the driver, prunes library files and writes `rootfs.tar.zst`. Set `CHROMIUM` to the absolute executable path for an installed Chromium. [Upstream build script](https://github.com/ghc/ghc/blob/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/testsuite/tests/ghc-api-browser/playground001.sh)

```bash
set -eu
export TEST_HC="$(command -v wasm32-wasi-ghc)"
export TEST_CC="$(command -v wasm32-wasi-clang)"
export GHC_PKG="$(command -v wasm32-wasi-ghc-pkg)"
export CHROMIUM
test -x "$CHROMIUM"
test "$("$TEST_HC" --numeric-version)" = 10.1.20261130
test "$(git -C "$GHC_SRC" rev-parse HEAD)" = 56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e
driver="$GHC_SRC/testsuite/tests/ghc-api-browser"
scratch="$(mktemp -d)"
cd "$scratch"
cp "$driver"/playground001.* "$driver/index.html" "$GHC_SRC/.gitlab/hello.hs" .
cp "$GHC_SRC"/utils/jsffi/{dyld,post-link,prelude}.mjs .
launch="$(node -p 'JSON.stringify({executablePath: process.env.CHROMIUM})')"
./playground001.sh "$launch" > actual.stdout
diff -u playground001.stdout actual.stdout
```

The expected stdout is `main = putStrLn "hello world"`: the test program invokes the GHC parser in the browser and prints its parsed module. The demo HTML fetches editor assets, a WASI shim and the extractor from external hosts. For an offline release, use local, versioned copies and verify the candidate with the network disconnected after assets load. In wasm-idle's Worker, check `myMain('/tmp/hslib/lib')`, the runtime's actual dynamic-library search directory, repeated runs, diagnostics and stdin. Its existing Chromium stdin case supplies `68\n` and expects `main=73`. Update the Haskell runtime lock, loader transformations and legal files together after the new bytes pass. [Upstream browser fixture](https://github.com/ghc/ghc/blob/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/testsuite/tests/ghc-api-browser/index.html) · [Worker](../src/lib/playground/worker/haskell.ts) · [Browser stdin case](../src/lib/playground/stdin.playwright.test.ts) · [Packaging](../scripts/sync-wasm-haskell.mjs)

## Candidate verification

The December 2026 verification used a two-core Linux host and the pinned WASI SDK with its libffi overlay. A nonprofiling executable built with `wasm32-wasi-ghc -O0 -package ghc-bignum` printed `GHC.Num.Backend.backendName` followed by the value of `div ((2^(257::Int)+17)*(2^(129::Int)+33)) (97::Integer)`. Both Node 24 WASI and Chromium 158.0.8127.18 running the project's locked `@bjorn3/browser_wasi_shim` 0.4.2 returned exit 0. The browser used local assets with no stderr. Both outputs matched the following independent integer result.

```text
native
1624824997789463060300166602067777888948053968778604696595349058016044216539342587980047980968057915921664522027351
```

| Tested artifact                                                               |      Bytes | SHA-256                                                            |
| ----------------------------------------------------------------------------- | ---------: | ------------------------------------------------------------------ |
| Integer probe executable                                                      |  1,580,088 | `4228567904fd32b513797138bb06affbd44b2b0886c55bac89c3e82f5652f613` |
| Upstream `playground001.hs` compiled with `-package ghc -shared -dynamic -O2` |     56,058 | `b2c17bf48a960fe9bcfae2d51638620e121cf55dda1a987f882111695311be1a` |
| Locally packed candidate `rootfs.tar.zst` (zstd level 3)                      | 68,935,179 | `cb2e5bf4d317864ecf720b9797da408529542a70a5fe548ced8ee0e396c1933b` |
| Compact validation rootfs (zstd level 8)                                      | 56,514,110 | `a000cb90042ed59ee87f4dbbb59184964416c74f9de57ba7d69e3834edf3e932` |
| Compact rootfs with browser paths in the package database                     | 56,514,007 | `236b3d81828f1a145f3731318c2f4d0f7533ece145b84c6ed8134d9492e64b4a` |
| Candidate browser loader assembled with wasm-idle                             |    106,640 | `17429d600fe5edbdfb0f3520ace9af67066b6a8fd1460ce9695607b9971b8a18` |
| Archive extractor decompressed from wasm-idle                                 |  1,240,004 | `e13ebb15ca0971f6629a6313bc043c532dd9be3a0e6bb0b7f8a395de835ad0c0` |

The local rootfs uses the driver's nonprofiling profile. It retains dynamic interfaces and shared libraries, omits static archives and profiling variants, unregisters `Cabal` and `Cabal-syntax` and removes their library directories. The driver is `/tmp/libplayground001.so`. Its library search directories are `/tmp/clib` and `/tmp/hslib/lib/wasm32-wasi-ghc-10.1.20261130-c9e7`, with `/tmp/hslib/lib` passed to `myMain`.

The first compact archive contains 388,547,608 regular-file bytes. Its only payload change from the level-3 archive removes the optional WebAssembly `name` section from `libHSghc-10.1-c9e7-ghc10.1.20261130.so`. Copy the eight-byte Wasm header and all encoded sections other than the custom section named exactly `name`. This removed 22,240,181 bytes and yielded SHA-256 `cb03e070207a0dbbccf094520f965bee0ba06a0c9373e4d6f9457fb04fb5e9c5`. All 12 retained sections matched byte for byte, including code, exports and dynamic-linking metadata. Pack the resulting `tmp` tree with `tar -cf - tmp | zstd -T1 -8 -o rootfs.tar.zst`.

The path-corrected archive has 388,543,507 regular-file bytes. Each compact archive is under 64 MiB compressed. The application's default per-asset limit is 128 MiB, and the worker enforces 384 MiB for extracted file contents. The first Worker run initialized the compiler but encountered a literal `/tmp/hslib/lib/../lib/` component while loading the `ghc-bignum` shared library. In a fresh copy of the package database, replace all 177 occurrences of `${pkgroot}/../lib/` with `${pkgroot}/` in the registrations. Set both library directory fields in `system-cxx-std-lib-1.0.conf` to `/tmp/clib`. Run the candidate's `wasm32-wasi-ghc-pkg --no-user-package-db --global-package-db="$PWD/tmp/hslib/lib/package.conf.d" recache` before repacking. These changes affect the package database only. Reproducing the exact archive digest also requires normalizing tar metadata, generated package caches and configuration paths in `targets/default.target`.

The [candidate loader builder](../scripts/haskell-candidate/build-loader.mjs) verifies all three upstream JavaScript files and the complete WASI shim package against pinned SHA-256 receipts. It also verifies the eleven source modules, four exported entry points and four external Node imports in esbuild's output. Two independent builds produced the loader digest above. Use a fresh output path.

```sh
node scripts/haskell-candidate/build-loader.mjs "$GHC_SRC/utils/jsffi" "$SHIM_PACKAGE_DIR" "$ASSET_DIR/dyld.mjs"
```

The candidate loader sets the WASI environment variable `LIBRARY_PATH=/tmp/clib`. GHC then locates each extra library in its actual runtime directory. Without the search path, GHC's fallback drops the extension of `libdl.so`, retains its existing `lib` prefix, then generates the name `liblibdl.so` and emits a warning. The worker test rejects a recurrence. [GHC library lookup](https://github.com/ghc/ghc/blob/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/compiler/GHC/Linker/Loader.hs#L1306-L1359) · [System-library fallback](https://github.com/ghc/ghc/blob/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/compiler/GHC/Linker/Loader.hs#L1645-L1646)

### Run the candidate in the wasm-idle worker

Place the path-corrected archive, the **assembled** loader and the decompressed `bsdtar.wasm` in `ASSET_DIR`. Use the pinned GHC tree's `.gitlab/hello.hs` as the parser sample. With the project's JavaScript dependencies and Playwright Chromium installed, run the following from the repository root.

```sh
node scripts/probe-haskell-browser-worker.mjs "$ASSET_DIR" \
  /tmp/hslib/lib/wasm32-wasi-ghc-10.1.20261130-c9e7 "$GHC_SRC/.gitlab/hello.hs"
```

The probe serves the candidate files on loopback, computes their receipts and runs the repository's Haskell worker with its extraction quota and pinned browser WASI shim. Set `WASM_IDLE_CHROMIUM_EXECUTABLE` to use an existing Chromium installation. The probe waits up to six minutes per operation so a slow start can be measured. The application normally allows 60 seconds each for asset loading and startup and combines those deadlines. [Application timeouts](../packages/core/src/execution.ts) · [Haskell startup](../src/lib/playground/haskell.ts)

On Chromium 158.0.8127.18, the worker with the pinned WASI shim became ready in **11.1 seconds** on the test machine. The earlier run took 96.7 seconds. The worker now reserves bounded extra capacity when extracting a large file so repeated writes can reuse its storage. An independent run of the shipped 9.14 runtime with this change passed stdin, diagnostic and recovery checks. The following operations passed in order within the same worker.

| Operation                                                | Observed result                                                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| First request after startup, using `-package ghc-bignum` | The interpreted program printed `native` and the expected 115-digit integer.                                        |
| Execute the upstream parser sample with `-package ghc`   | The program printed `main = putStrLn "hello world"`. The parser produced no diagnostics or shared-library warnings. |
| Read standard input                                      | With `68\n` supplied on stdin, the program printed `main=73`.                                                       |
| Compile an invalid program                               | Structured diagnostic for `Main.hs`, line 1, column 23, with GHC error 83865 in stderr.                             |
| Run a new program after the type error                   | The same worker printed `42`.                                                                                       |

Before the package-database correction, the cold integer query sought a literal `/tmp/hslib/lib/../lib/…` path. Running a simpler program first could mask the failure. The probe starts with the integer query to cover that regression. These tests ran directly through the worker. Other browsers and the complete application UI were outside the measured sample.

| Loader source   | SHA-256                                                            |
| --------------- | ------------------------------------------------------------------ |
| `dyld.mjs`      | `8b19edade7351b5662cd3e94613f50ff1b1a873d795fca40118c7c982f9e0d56` |
| `post-link.mjs` | `51ac4bc2018002fdd482cede7aae7321f57d5edc02542faad8c7beedc6d321e2` |
| `prelude.mjs`   | `23b7b0432a3b9ff0b96212faa8af3060129b6478e00eadd2f4a9200f6753a32d` |

## Target inventory

The 2,198 regular files comprise 1,996 dynamic Haskell interfaces, 102 headers, 49 Wasm shared libraries, 44 package registrations and seven configuration/cache files. There are no symlinks. The 49 libraries comprise the driver, five native libraries below and 43 Haskell libraries. The virtual registration `system-cxx-std-lib` selects the SDK's C++ libraries. The transitive `dylink.0` load graph contains 40 modules including the driver. The nine libraries outside that initial graph are `ghc-bignum`, `ghc-compact`, `haddock-api`, `haddock-library`, `haskeline`, `integer-gmp`, `parsec`, `template-haskell-quasiquoter` and `xhtml`. Interpreting user imports can load them later.

The `ghc-internal` registration exposes `GHC.Internal.Bignum.Backend.Native` and declares no extra GMP library. The `integer-gmp` registration describes a Haskell compatibility API. Its dependencies are `base`, `ghc-internal` and `ghc-prim`. A scan of all 49 modules found no `__gmpn_`, `__gmpz_`, `__gmpq_`, `__gmpf_`, `__gmp_version` or `__gmp_bits_per_limb` markers. This evidence establishes the integer backend exercised by the probe. Embedded third-party objects still need a license inventory for distribution.

The candidate also contains code and data with notices beyond the Cabal declarations. The `text` Wasm library contains simdutf symbols and Unicode case-mapping exports. The `ghc-internal` Wasm contains the complete 15,922-byte uppercase and 15,657-byte lowercase bitmaps reconstructed from Unicode 17.0.0's scalar ranges. These match at offsets 26,631,257 and 26,647,180 respectively. The notice file includes the simdutf terms, the Unicode 17 data notices and Unicode License v3. [Pinned text sources](https://github.com/haskell/text/tree/423fd981e576bd17a8b5fa48d0ad6b9a0c370e77/simdutf) · [GHC generated character data](https://github.com/ghc/ghc/blob/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/ghc-internal/src/GHC/Internal/Unicode/Char/DerivedCoreProperties.hs) · [Unicode 17.0.0 data](https://github.com/unicode-org/unicodetools/blob/5fe4e2819a7bdac113783532da0cb473c1519e17/unicodetools/data/ucd/17.0.0/DerivedCoreProperties.txt)

Four native libraries came from the checked WASI SDK archive and one from the checked libffi overlay. The SDK source pins LLVM `abacb164cdfb155c778c9fd197682353415bce5b` and wasi-libc `951e93b336cb0ffac3ab2874640b70ed854fdf27`. The libffi job used WASI SDK 25 to compile its own generated C sources. Its direct successor adds the project's MIT notice and changes CI/Cabal files. The generator, C source and headers are byte-identical between those revisions. [SDK submodule pins](https://gitlab.haskell.org/haskell-wasm/wasi-sdk/-/tree/881f679eed49fad24fe56609c1fea54f97580b37/src) · [libffi build recipe](https://gitlab.haskell.org/haskell-wasm/libffi-wasm/-/blob/e2dbdd8ded953e7a4df42c192da65ab36b9f0345/.gitlab-ci.yml) · [libffi license commit and diff](https://gitlab.haskell.org/haskell-wasm/libffi-wasm/-/commit/788aec0a4ca936c3e6c706e010c979a3c4eea2d6)

| File in `/tmp/clib` |     Bytes | SHA-256                                                            |
| ------------------- | --------: | ------------------------------------------------------------------ |
| `libc.so`           |   535,060 | `718467ba38b80574313738274a707fdd38632ce28f0e11761c0e94c98e9e2a4f` |
| `libdl.so`          |       537 | `5ad2eb87ba37db2adb4d61978cdb4c925d71add2ea15bb48621524cf2a2ad359` |
| `libc++.so`         |   770,290 | `8bfa9c2e80e1924b6e9e5239d6194edffd8827109f63d5cebca19e71bf40c8b9` |
| `libc++abi.so`      |   163,122 | `42406559b8aea6cb3a37c28ffbd03c6bafeb7026044a20b1a36f20ba20b7cb03` |
| `libffi.so`         | 5,333,076 | `a5562e97e6b522bfdfb6311fc25e19f1c06cf9c6eeb920bc7bfdf2526d0a62be` |

The 44 Cabal registrations declare BSD-3-Clause for 36 packages and BSD-2-Clause for seven. The registration and Cabal file for `ghc-toolchain` omit the license field. The table records the installed versions and source directories at the pinned compiler revision, including its exact submodule commits. The [candidate third-party notices](haskell-native-notices.txt) reproduce the package and repository notices, selected embedded components, and the native library, loader, shim and extractor notices. Matching texts are grouped with each source URL and checksum. [GHC license](https://github.com/ghc/ghc/blob/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/LICENSE) · [GHC library tree and submodule pins](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries)

<details>
<summary>All 44 installed Haskell package registrations and source revisions</summary>

| Package                      | Version    | Declared license | Source                                                                                                                                          |
| ---------------------------- | ---------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| array                        | 0.5.8.0    | BSD-3-Clause     | [9f583ee3](https://gitlab.haskell.org/ghc/packages/array/-/tree/9f583ee3469f18b555aa619b6dbe908414296c22)                                       |
| base                         | 4.23.0.0   | BSD-3-Clause     | [libraries/base](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/base)                                       |
| binary                       | 0.8.9.3    | BSD-3-Clause     | [68fb6e0a](https://gitlab.haskell.org/ghc/packages/binary/-/tree/68fb6e0ad784f2385a4ff2f2e26b3ad70787f24d)                                      |
| bytestring                   | 0.12.2.0   | BSD-3-Clause     | [d984ad00](https://gitlab.haskell.org/ghc/packages/bytestring/-/tree/d984ad00644c0157bad04900434b9d36f23633c5)                                  |
| containers                   | 0.8.1      | BSD-3-Clause     | [953428ad](https://gitlab.haskell.org/ghc/packages/containers/-/tree/953428ad079d5708df696442f9bdeaccd1acfc6c)                                  |
| deepseq                      | 1.5.2.0    | BSD-3-Clause     | [9e6fc277](https://gitlab.haskell.org/ghc/packages/deepseq/-/tree/9e6fc27711766141e63d0743919d9605783dbecb)                                     |
| directory                    | 1.3.10.1   | BSD-3-Clause     | [82d5cfb2](https://gitlab.haskell.org/ghc/packages/directory/-/tree/82d5cfb2c597fa0bb67175c47b682dee1d24ee7a)                                   |
| exceptions                   | 0.10.12    | BSD-3-Clause     | [4bbf7ce6](https://gitlab.haskell.org/ghc/packages/exceptions/-/tree/4bbf7ce6b03c89f3afcdb0ef57505967069bf117)                                  |
| file-io                      | 0.2.0      | BSD-3-Clause     | [fc4f656f](https://gitlab.haskell.org/ghc/packages/file-io/-/tree/fc4f656f64f905aae833fbce55e0eb738f363fff)                                     |
| filepath                     | 1.5.4.0    | BSD-3-Clause     | [4657d344](https://gitlab.haskell.org/ghc/packages/filepath/-/tree/4657d3445cc5f280af051dc04942e2683a1a7b44)                                    |
| ghc                          | 10.1       | BSD-3-Clause     | [compiler](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/compiler)                                                   |
| ghc-bignum                   | 1.4        | BSD-3-Clause     | [libraries/ghc-bignum](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/ghc-bignum)                           |
| ghc-boot                     | 10.1       | BSD-3-Clause     | [libraries/ghc-boot](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/ghc-boot)                               |
| ghc-boot-th                  | 10.1       | BSD-3-Clause     | [libraries/ghc-boot-th](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/ghc-boot-th)                         |
| ghc-compact                  | 0.1.0.0    | BSD-3-Clause     | [libraries/ghc-compact](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/ghc-compact)                         |
| ghc-experimental             | 10.100.0   | BSD-3-Clause     | [libraries/ghc-experimental](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/ghc-experimental)               |
| ghc-heap                     | 10.1       | BSD-3-Clause     | [libraries/ghc-heap](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/ghc-heap)                               |
| ghc-internal                 | 10.100.0   | BSD-3-Clause     | [libraries/ghc-internal](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/ghc-internal)                       |
| ghc-platform                 | 0.1.0.0    | BSD-3-Clause     | [libraries/ghc-platform](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/ghc-platform)                       |
| ghc-prim                     | 0.14.0     | BSD-3-Clause     | [libraries/ghc-prim](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/ghc-prim)                               |
| ghc-toolchain                | 0.1.0.0    | Unspecified      | [utils/ghc-toolchain](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/utils/ghc-toolchain)                             |
| ghci                         | 10.1       | BSD-3-Clause     | [libraries/ghci](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/ghci)                                       |
| haddock-api                  | 2.30.0     | BSD-2-Clause     | [utils/haddock/haddock-api](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/utils/haddock/haddock-api)                 |
| haddock-library              | 1.12.0     | BSD-2-Clause     | [utils/haddock/haddock-library](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/utils/haddock/haddock-library)         |
| haskeline                    | 0.8.4.1    | BSD-3-Clause     | [0df466d9](https://gitlab.haskell.org/ghc/packages/haskeline/-/tree/0df466d916f6f9ae7c9d94bd1454cf851d41d6e4)                                   |
| hpc                          | 0.7.0.2    | BSD-3-Clause     | [9d3e0308](https://gitlab.haskell.org/ghc/packages/hpc/-/tree/9d3e03082836acbeb82e460dc97213c618939f37)                                         |
| integer-gmp                  | 1.1        | BSD-3-Clause     | [libraries/integer-gmp](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/integer-gmp)                         |
| mtl                          | 2.3.2      | BSD-3-Clause     | [4b5080f4](https://gitlab.haskell.org/ghc/packages/mtl/-/tree/4b5080f43cbc372a437d5fecb144c7b75aadd86b)                                         |
| os-string                    | 2.0.8      | BSD-3-Clause     | [0425ac9b](https://gitlab.haskell.org/ghc/packages/os-string/-/tree/0425ac9bf6d1971e77123efc5f35532920c0c477)                                   |
| parsec                       | 3.1.18.0   | BSD-2-Clause     | [15f8a710](https://gitlab.haskell.org/ghc/packages/parsec/-/tree/15f8a71056a4e056881333d8b7ec32b6af6e92d9)                                      |
| pretty                       | 1.1.3.6    | BSD-3-Clause     | [c3a14693](https://gitlab.haskell.org/ghc/packages/pretty/-/tree/c3a1469306b35fa5d023dc570554f97f1a90435d)                                      |
| process                      | 1.6.30.0   | BSD-3-Clause     | [11fd247a](https://gitlab.haskell.org/ghc/packages/process/-/tree/11fd247ad33208da7a914acf15d4a09d64a6a4c4)                                     |
| rts                          | 1.0.3      | BSD-3-Clause     | [rts](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/rts)                                                             |
| semaphore-compat             | 2.0.1      | BSD-3-Clause     | [ebcb6850](https://gitlab.haskell.org/ghc/semaphore-compat/-/tree/ebcb68506e67de9c8190c0394e10c913593d85da)                                     |
| stm                          | 2.5.3.1    | BSD-3-Clause     | [8048fdc7](https://gitlab.haskell.org/ghc/packages/stm/-/tree/8048fdc77007a8c37156218a2429feb7f23d945c)                                         |
| system-cxx-std-lib           | 1.0        | BSD-3-Clause     | [mk/system-cxx-std-lib-1.0.conf.in](https://github.com/ghc/ghc/blob/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/mk/system-cxx-std-lib-1.0.conf.in) |
| template-haskell             | 2.25.0.0   | BSD-3-Clause     | [libraries/template-haskell](https://github.com/ghc/ghc/tree/56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e/libraries/template-haskell)               |
| template-haskell-lift        | 0.1.0.0    | BSD-2-Clause     | [296c16e8](https://gitlab.haskell.org/ghc/template-haskell-lift/-/tree/296c16e83a6e4430c01a84ca835ff878b6309458)                                |
| template-haskell-quasiquoter | 0.1.0.0    | BSD-2-Clause     | [a4681eff](https://gitlab.haskell.org/ghc/template-haskell-quasiquoter/-/tree/a4681eff47985e081342fd9351f73d84f5429550)                         |
| text                         | 2.1.4      | BSD-2-Clause     | [423fd981](https://gitlab.haskell.org/ghc/packages/text/-/tree/423fd981e576bd17a8b5fa48d0ad6b9a0c370e77)                                        |
| time                         | 1.15       | BSD-2-Clause     | [507f5084](https://gitlab.haskell.org/ghc/packages/time/-/tree/507f50844802f1469ba6cadfeefd4e3fecee0416)                                        |
| transformers                 | 0.6.3.0    | BSD-3-Clause     | [0d615bc2](https://gitlab.haskell.org/ghc/packages/transformers/-/tree/0d615bc2457d5d2c695dcfdb902d88c1225beff3)                                |
| unix                         | 2.8.8.0    | BSD-3-Clause     | [303cb828](https://gitlab.haskell.org/ghc/packages/unix/-/tree/303cb8281dbc50f62461c2238667018c43debb42)                                        |
| xhtml                        | 3000.4.1.0 | BSD-3-Clause     | [6303822a](https://gitlab.haskell.org/ghc/packages/xhtml/-/tree/6303822a6f908ad870df7c8729512c6fbd2313d5)                                       |

</details>

## Integer backend and redistribution

GHC 9.14.2 Hadrian accepts `--bignum=native`. The explicit selection overrides the flavour default. Hadrian passes `bignum-native` to the target `ghc-internal` Cabal build, whose `bignum-gmp` branch enables the GMP C wrappers. The toolchain's prebuilt `9.14` flavour selects GMP; upstream's `native` flavour tracks its development compiler. A backend change therefore requires newly built target libraries. Also check the final combined target payload independently, including other libraries that can introduce GMP. A native Linux build tool can have different dependencies. [9.14.2 command-line parser](https://github.com/ghc/ghc/blob/4639fd4387874d24e236db0ed3ed9e8642455677/hadrian/src/CommandLine.hs#L283-L284) · [Flavour selection](https://github.com/ghc/ghc/blob/4639fd4387874d24e236db0ed3ed9e8642455677/hadrian/src/Settings.hs#L46-L50) · [Target package settings](https://github.com/ghc/ghc/blob/4639fd4387874d24e236db0ed3ed9e8642455677/hadrian/src/Settings/Packages.hs#L240-L265) · [Cabal conditions](https://github.com/ghc/ghc/blob/4639fd4387874d24e236db0ed3ed9e8642455677/libraries/ghc-internal/ghc-internal.cabal.in#L387-L417)

For the rebuilt target, record the integer backend reported by `GHC.Num.Backend.backendName` and exercise large `Integer` arithmetic in Chromium. Keep the linker inputs and inspect the target's libraries, including embedded objects and GMP symbols. Collect the corresponding versions, source, notices, patches and build commands for the driver, target package database, system libraries, loader and extractor before pruning the distribution. If the target still bundles GMP under LGPLv3, preserve the corresponding GMP source and, for a statically linked library, the application code or objects and instructions needed to recombine it with a modified GMP. Verify relinking on the same target. [GHC CI backend check](https://github.com/ghc/ghc/blob/4639fd4387874d24e236db0ed3ed9e8642455677/.gitlab/ci.sh#L695-L698) · [GNU MP terms](https://gmplib.org/manual/Copying.html) · [LGPLv3 §4](https://www.gnu.org/licenses/lgpl-3.0.html#section4)

The original browser merge request's successful Wasm job lists only its trace among retained artifacts. Its native-bignum job was manual. The archived 9.14 rootfs remains identified separately. The candidate notice file covers the identified components. The historical extractor used mutable build inputs, and the full set of embedded objects and their attributions still needs verification before distributing a replacement. [Original pipeline](https://gitlab.haskell.org/ghc/ghc/-/pipelines/116967) · [Historical runtime inventory](../static/wasm-haskell/THIRD_PARTY_NOTICES.md)
