# Optional Linux math for Pyodide

This standalone Wasm module reproduces binary64 rounding for CPython 3.13
constant folding on Debian x86-64 with glibc 2.41 and FMA. It exports
`__ieee754_atan2`, `__hypot`, `__sin`, `__cos`, `__pow`, `__exp` and `__log`
and has no imports. Its scope is the values serialized into Python bytecode.
Other libc versions and CPU dispatch paths may round differently.

## Rebuild

Use Debian 12 with Python 3, `clang-16` and `lld-16` at
`1:16.0.6-15~deb12u1` and `wasi-libc` at `0.0~git20220510.9886d3d-2`.
Run from this directory with a dedicated output directory outside the checkout.

```sh
out="$HOME/wasm-idle-linux-libm"
python3 build.py --build-dir "$out"
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=u=rwX,go=rX \
    -C "$out" -czf "$out/libm-x86_64-glibc-source.tar.gz" source
```

The script verifies SHA-256 hashes of the source archives, the installed
WASI C library and the output. It checks each C and LLVM edit count.
The C edits match rounding in exp, pow and log. LLVM changes enforce fused
multiply-add even on Wasm. Inspect the resulting C in `source/src` and LLVM
IR in `obj`. To rebuild offline with the same toolchain, unpack the source
archive and run `python3 source/build.py --build-dir .` from its parent.

## Verify against Linux bytecode

The optional integration test uses the actual CPython 3.13 Pyodide loader.
From the repository root, after the usual `pnpm install` and the build above, run

```sh
npm install --prefix "$out" --ignore-scripts --save-exact pyodide@0.29.3
pnpm run build:publish-deps
WASM_IDLE_PYTHON_LINUX_DIR="$out" pnpm exec vitest run src/lib/playground/worker/pythonCompileLinux.integration.test.ts
python3.13 scripts/test-python-bytecode.py
```

The test compares complete files with SHA-256 values from Debian CPython 3.13.5.
To regenerate a reference, encode the exact fixture text with its declared encoding, keep
all line endings, then use `py_compile.compile` with `dfile="Main.py"`, the fixture's
optimization level and `invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH`.

A custom `runtimeAssets.python.loader` should serve the five Pyodide bootstrap files
and `libm-x86_64-glibc.wasm`. Pyodide 0.29.3 ships `pyodide.asm.js` as a global
factory. For the SDK's `pyodide.asm.mjs` request, return that text followed by a newline
and `export default globalThis._createPyodideModule;`. Pin the math module's receipt
alongside the bootstrap files. The reference module is 39,977 bytes with SHA-256
`fd0ae5dadf66cbce96c885a5b1b8fe6fed08050d22d5d39976ee7c69ac6e74a6`.

Replace older copies and their integrity receipts together. The compiler checks
the rounding of `1.013**621` to detect modules that used two rounding steps
for the last polynomial term in `pow`.

## Distribution and notices

Prepare `libm-x86_64-glibc.wasm` manually alongside the Pyodide runtime.
Include the companion source archive and the notices in `source/licenses`
with the module. This script does not publish assets.

- [GNU libc 2.41](https://deb.debian.org/debian/pool/main/g/glibc/glibc_2.41.orig.tar.xz)
  provides the double-precision routines, including the IBM Accurate
  Mathematical Library. See `COPYING.LIB` for LGPL 2.1 or later.
- [wasi-libc](https://github.com/WebAssembly/wasi-libc/tree/9886d3d)
  supplies musl's software `fma` and `scalbn`. See `musl-COPYRIGHT` for
  the MIT license and credits to Rich Felker and contributors. The source
  bundle includes the [Debian source and packaging](https://deb.debian.org/debian/pool/main/w/wasi-libc/)
  and the wasi-libc license files.
