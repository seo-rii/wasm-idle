# GNU MP in the historical Haskell browser runtime

The shipped Haskell root filesystem contains compiled GNU MP (GMP) code in `libHSghc-internal-9.1400.0-inplace-ghc9.14.0.20251031.so`. The installed GMP header and two functions in that module provide independent evidence for GMP 6.3.0. The original compiler's reported GHC revision is `d2b59f180ff4f290a138556c3a7f9570e45bc4ea`; its full source tree, any local patches, and the complete object files needed to relink this module remain unverified. [Runtime inventory and licensing](../static/wasm-haskell/THIRD_PARTY_NOTICES.md)

## Inspect the distributed bytes

From the repository root, run the offline inspection with Node.js, GNU tar and zstd installed.

```sh
node scripts/audit-haskell-gmp.mjs
```

The script verifies the root filesystem's locked SHA-256 before reading archive members. It compiles the shared library for WebAssembly metadata inspection without instantiating it. The inspected archive contains 1,992 regular files, including 41 shared libraries, 104 headers and 1,805 dynamic Haskell interfaces. It has no standalone libgmp and no files ending in `.o`, `.dyn_o`, `.a` or `.bc`. The shipped headers and interfaces alone do not provide the original inputs for relinking the combined library.

| Evidence                                  | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ghc-internal/include/ghc-gmp.h`          | GMP 6.3.0, 32-bit limbs and zero nail bits. The header contains its original LGPLv3-or-later / GPLv2-or-later notice.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Compiler settings embedded in that header | `/workspace/.ghc-wasm/wasi-sdk/bin/wasm32-wasi-clang` with `--target=wasm32-unknown-wasi -Wno-error=int-conversion -O3 -mcpu=lime1 -mreference-types -msimd128 -Qunused-arguments -fvisibility=hidden`.                                                                                                                                                                                                                                                                                                                                                                    |
| `ghc-internal/include/HsIntegerGmp.h`     | `GHC_GMP_INTREE=1` and `GHC_GMP_VERSION_MJ/MI/PL=6/1/2`. In the dated candidate GHC source, the in-tree branch writes these three literal version values without checking the GMP version. The build rules separately copy the generated in-tree GMP header into `ghc-gmp.h`. [Configure source](https://github.com/haskell-wasm/ghc/blob/50353478603ce7fc6b6cf38224f050c0efa28272/libraries/ghc-internal/configure.ac#L194-L222) · [Header selection](https://github.com/haskell-wasm/ghc/blob/50353478603ce7fc6b6cf38224f050c0efa28272/hadrian/src/Rules/Gmp.hs#L59-L83) |
| WebAssembly function-name section         | 148 defined function names start with `__gmp`. Function indices 484 and 489 are `__gmpn_mulmod_bknp1` and `__gmpn_sqrmod_bknp1`. The underlying routines occur in the 6.3.0 sources and are absent from the 6.1.2, 6.2.0 and 6.2.1 release sources inspected. The shared module contains no `__gmp_version` symbol or `6.3.0` version literal. [GNU source releases](https://ftp.gnu.org/gnu/gmp/)                                                                                                                                                                         |

## Compare the candidate GMP source

The candidate GHC submodule points to commit `01149ce3471128e9fe0feca607579981f4b64395`. This archive already includes both patches. The offline verifier compares its configured `gmp-h.in` template against the entire shipped header. All 84,421 bytes match, with SHA-256 `8ac972955bd9a8c29337389142385877996d1e660a07952a08daafe8bc97e3cf`. That match identifies the header and configuration. It cannot distinguish local changes to separate C implementation files that left the header intact. [GHC submodule pin](https://github.com/haskell-wasm/ghc/tree/50353478603ce7fc6b6cf38224f050c0efa28272/libraries/ghc-internal/gmp) · [GMP source archive and patches](https://gitlab.haskell.org/ghc/gmp-tarballs/-/tree/01149ce3471128e9fe0feca607579981f4b64395)

```sh
archive_dir=$(mktemp -d)
source_url=https://gitlab.haskell.org/ghc/gmp-tarballs/-/raw/01149ce3471128e9fe0feca607579981f4b64395
curl -fsSL "$source_url/gmp-6.3.0-nodoc.tar.xz" -o "$archive_dir/gmp-6.3.0-nodoc.tar.xz"
node scripts/audit-haskell-gmp.mjs --candidate "$archive_dir/gmp-6.3.0-nodoc.tar.xz"
```

The GNU release signature verified against the full signing-key fingerprint `343C2FF0FBEE5EC2EDBEF399F3599FF828C67298` pinned in GHC's source-packaging script. The following SHA-256 receipts identify the inputs and the patched source archive. [GNU source and detached signature](https://ftp.gnu.org/gnu/gmp/) · [GHC packaging script](https://gitlab.haskell.org/ghc/gmp-tarballs/-/blob/01149ce3471128e9fe0feca607579981f4b64395/build-nodoc-tarball)

| File                                         | SHA-256                                                            |
| -------------------------------------------- | ------------------------------------------------------------------ |
| `gmp-6.3.0.tar.xz`                           | `a3c2b80201b89e68616f4ad30bc66aee4927c3ce50e33929ca819d5c43538898` |
| `gmp-6.3.0.tar.xz.sig`                       | `94def8c1a731854de684689126046ec93589147abd4cd0025f12d741d323aa82` |
| `0001-Enable-building-for-wasm32-wasi.patch` | `73a0bcf00cd4110d678c36c59c14f537563a4e0b302740d49f228727e1a80389` |
| `gmpsrc.patch`                               | `f1af6ed279a5d960424083ef02e12d85b6f0943f89dc744526b4b17e64c94873` |
| `gmp-6.3.0-nodoc.tar.xz`                     | `5312838fe855512acfea6ea24197b8620643a823fe309dc6faceb3eee214f4f0` |

Rebuilding the candidate from the signed release requires removing `doc/` and applying the WASI patch to `errno.c` and `invalid.c`, then `gmpsrc.patch` to `Makefile.am`, `Makefile.in` and `configure`. After both patches, all 2,327 file and directory entries matched the archived source, including file contents, modes and link targets. The historical archive records member timestamp `1713225600`. Using that timestamp yields an identical uncompressed tar with SHA-256 `da597b8c2f0656be0bd34db8d60fc105b4e98f5e9c92713b73852767f7c8c69a`.

XZ Utils 5.4.1 with `-T+1 -9e` also reproduced the compressed file byte for byte.

To repeat the comparison, place the verified GNU tarball, both patches, and the GHC tarball in the same fresh directory and run the following there. Extraction excludes the release's documentation directly.

```sh
set -eu
tar -xJf gmp-6.3.0.tar.xz --exclude='gmp-6.3.0/doc'
patch -d gmp-6.3.0 -p1 < 0001-Enable-building-for-wasm32-wasi.patch
patch -d gmp-6.3.0 -p1 < gmpsrc.patch
tar --sort=name --mtime=@1713225600 --owner=0 --group=0 --numeric-owner -cf rebuilt.tar gmp-6.3.0
xz -dc gmp-6.3.0-nodoc.tar.xz | cmp - rebuilt.tar
xz -T+1 -9e -c rebuilt.tar | cmp - gmp-6.3.0-nodoc.tar.xz
```

## Rebuild and compare the Wasm functions

The October 2025 Linux x86-64 WASI SDK 27.0 reports Clang `21.1.3-wasi-sdk` at LLVM revision `dc0174b2e4267e0700dcd5dfe2924c07ed2f62d3`. This matches the producer recorded in the shipped `ghc-internal` module. The mirror maps its archive to CI job 2317183. The toolchain manifest also identifies Binaryen 124 and the libffi overlay. [Mirror record](https://github.com/haskell-wasm/ghc-wasm-bindists/blob/41c4aac075c36ecf26326aaea13c7f76b3b76add/meta.json) · [Pinned toolchain manifest](https://github.com/haskell-wasm/ghc-wasm-meta/blob/efa2d55b3157a2a6ad4ae00f5e55c2c2c7530d83/autogen.json) · [SDK archive](https://github.com/haskell-wasm/ghc-wasm-bindists/releases/download/20251012T133442/wasi-sdk.tar.gz)

On Linux, set `WASI_SDK_PATH` to the unpacked SDK and use the manifest's `wasm-opt` on your path. The SDK archive SHA-256 is `50384a7e92b83853be7a582b8627f93c7b459adc2c409b83830519a57a58b2bd`. From the repository root, run the following with Bash, GNU build tools, GNU tar, xz, zstd and Node 24.

```bash
scratch=$(mktemp -d)
bash scripts/probe-haskell-gmp-source.sh "$scratch/gmp"
node scripts/audit-haskell-gmp.mjs --rebuilt-wasm "$scratch/gmp/candidate.wasm"
BINARYEN_CORES=2 wasm-opt "$scratch/gmp/candidate.wasm" \
    --debuginfo --low-memory-unused --strip-dwarf -Oz --all-features -o "$scratch/gmp/optimized.wasm"
node scripts/audit-haskell-gmp.mjs --candidate "$scratch/gmp/gmp.tar.xz" --rebuilt-wasm "$scratch/gmp/optimized.wasm"
```

The probe builds a static `libgmp.a` with the recorded target flags and links a WASI consumer. Node ran it and printed `6.3.0 170141183460469231731687303715884105727` for the GCD of `2^127 − 1` and 37 times that value. The probe separately links the entire library into one Wasm module for inspection. The same 148 GMP names present in the historical module are defined there. Two function bodies matched the historical bytes before Binaryen optimization. After applying the browser recipe's optimization flags with all features enabled, **24 of 148** bodies matched exactly, including `__gmpn_addmul_1`, `__gmpn_submul_1` and `__gmpn_popcount`. The comparison includes each function's encoded locals and instruction bytes. Function order, call indices, data offsets and optimization across the rest of the GHC module can affect these bytes. [Upstream playground flags](https://github.com/haskell-wasm/ghc/blob/af40606aaaf65c112e67cb4e4c37aec4ea74fb36/testsuite/tests/ghc-api-browser/playground001.sh#L5-L9)

## Compare the runtime's system libraries

Three files in the historical rootfs match complete files in the SDK's `share/wasi-sysroot/lib/wasm32-wasi/` directory. The upstream packer copies files from that directory. [SDK source pins](https://gitlab.haskell.org/haskell-wasm/wasi-sdk/-/tree/7fb963cebbde678821e714f2b3f9fca7ae179cbc/src) · [Browser packer](https://github.com/haskell-wasm/ghc/blob/af40606aaaf65c112e67cb4e4c37aec4ea74fb36/testsuite/tests/ghc-api-browser/playground001.sh#L24-L32)

| Rootfs library | Shipped bytes | SHA-256 of identical SDK file                                      |
| -------------- | ------------: | ------------------------------------------------------------------ |
| `libc.so`      |       534,227 | `b4127b07e4b6161257c2689bb61af72706d0798d9ba93f7f8431ced6cf849fea` |
| `libdl.so`     |           518 | `56f5b1fcf8daa86f747823b3f6aea2e680464b108da9661f4e05e08c11256cf8` |
| `libc++.so`    |       775,331 | `ffd424319a2ca630bc086248543981e6789667982767b89cc9f8764ba5141b86` |

The SDK's `libc++abi.so` and the pinned overlay's `libffi.so` differed from their shipped counterparts, including in their Wasm code sections. Four embedded libc++abi assertion paths start with `/workspace/wasi-sdk/` in the shipped file and `/builds/haskell-wasm/wasi-sdk/` in the SDK. To check all five locally, unpack the overlay and run the following with Bash. The overlay ZIP's SHA-256 is `526f4672ef732a5d29cc560bdd19809f2149a3338f295a2ad4d9d4da38a5234b`. [libffi overlay](https://github.com/haskell-wasm/ghc-wasm-bindists/releases/download/20250310T060803/libffi-wasm) · [Overlay installation](https://github.com/haskell-wasm/ghc-wasm-meta/blob/efa2d55b3157a2a6ad4ae00f5e55c2c2c7530d83/setup.sh#L115-L118)

```bash
mkdir "$scratch/shipped"
tar --zstd -xf static/wasm-haskell/rootfs.tar.zst -C "$scratch/shipped" --wildcards 'tmp/clib/*.so'
for lib in libc.so libdl.so libc++.so libc++abi.so; do
    sha256sum "$scratch/shipped/tmp/clib/$lib" "$WASI_SDK_PATH/share/wasi-sysroot/lib/wasm32-wasi/$lib"
done
sha256sum "$scratch/shipped/tmp/clib/libffi.so" "$LIBFFI_OVERLAY/out/libffi-wasm/lib/libffi.so"
```

The historical GHC shared library still lacks a verified complete source tree and relinking inputs. Before relying on LGPLv3 for redistribution, retain the applicable corresponding source and the materials needed to recombine the application with modified GMP. The native-integer replacement has a [separate build and verification procedure](haskell-browser-rebuild.md). [GNU MP copying conditions](https://gmplib.org/manual/Copying.html) · [LGPLv3 section 4](https://www.gnu.org/licenses/lgpl-3.0.html)
