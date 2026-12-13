# Original jq WASI producer

`build.py` builds the unchanged jq 1.8.2 command-line program, its bundled Oniguruma 6.9.10
regular-expression library and decNumber, to a `wasm32-wasi` executable. No jq, Oniguruma or
decNumber source file is patched; the parser, compiler, bytecode interpreter, builtins and
input/output code are upstream.

## Pinned inputs

- **Source:** the upstream release archive `jq-1.8.2.tar.gz`
  (SHA-256 `71b8d6e8f5fe81f6c6d0d110e3892251f6ce76ed095abd315e26e6e1193af3af`, the checksum
  of `https://github.com/jqlang/jq/releases/download/jq-1.8.2/jq-1.8.2.tar.gz`). Because GitHub
  release downloads are not reachable from every build host, the script takes the byte-identical
  archive from `deps/` of the jq Python binding's 1.13.0 sdist on PyPI, whose URL and SHA-256 are
  also pinned. Both hashes are checked before extraction.
- **Toolchain:** Zig 0.17.1 (`zig cc`, Clang 22.1.8, bundled wasi-libc) from the PyPI `ziglang`
  0.17.1 Linux x86_64 wheel, pinned by URL and SHA-256. wasi-sdk is not required.

## Build

Use Linux x86_64 with Python 3.11 or newer, POSIX `sh` and `make`:

```sh
pnpm run build:wasm-jq
# or step by step
python3 runtimes/wasm-jq/build.py [--build-dir DIR] [--jobs N]
node scripts/sync-wasm-jq.mjs --source runtimes/wasm-jq/dist
node scripts/sync-wasm-jq.mjs --check
```

The script downloads the two pinned files into `<build-dir>/downloads` (default: the system
temporary directory), then runs upstream `configure` and `make` with:

- `--host=wasm32-unknown-wasi --with-oniguruma=builtin --disable-shared --disable-docs`
  (decNumber stays enabled, as upstream defaults);
- `CFLAGS=-O2 -D_WASI_EMULATED_SIGNAL` and `LIBS=-lwasi-emulated-signal`, because decNumber's
  `decContext.h` includes `<signal.h>`. jq never enables decNumber traps, so the emulated
  `raise` is never reached;
- `LDFLAGS=-Wl,--strip-all -Wl,-z,stack-size=16777216`. The 16 MiB stack lets deeply nested
  values reach the browser's own Wasm call-depth limit before the linear-memory stack runs out.

The build uses a private Zig cache and fixed tool names, so `jq --build-configuration` and the
output bytes do not depend on the build directory. Two builds in different directories with
different `-j` values produce the same `jq.wasm`.

`static/wasm-jq/` holds `jq.wasm`, `LICENSE.txt` (jq's `COPYING`, which covers dtoa and
decNumber, followed by Oniguruma's `COPYING`), `THIRD_PARTY_NOTICES.txt` (the Zig, wasi-libc and
musl licenses for the toolchain code linked into the module) and the `runtime-build.json`
receipt. The receipt hashes every input, the recipe and every artifact.
`scripts/sync-wasm-jq.mjs` verifies the receipt and generates
`src/lib/playground/wasmJqVersion.ts`. See [docs/jq.md](../../docs/jq.md) for the execution
contract.
