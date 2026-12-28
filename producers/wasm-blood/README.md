# Blood browser toolchain

Builds the files that `pnpm run sync:wasm-blood` packs into `static/wasm-blood`. The repository
ships those deliveries, so a normal page build does not need this producer.

## Requirements

- Linux x86-64, the repository's Node version and `pnpm install --frozen-lockfile`
- LLVM 18.1.3 as `clang-18`, `wasm-ld-18`, `llvm-dis-18`, `llvm-as-18` and `llvm-nm-18`
  (Ubuntu 24.04: `clang-18`, `lld-18` and `llvm-18`), `patch` and `tar`
- About 5 GB of disk space. The build takes about six minutes on four cores with 16 GB of memory.

## Build

```sh
node --max-old-space-size=8000 producers/wasm-blood/build.mjs
pnpm run sync:wasm-blood --record
```

The work folder is `~/.cache/wasm-idle-blood`. Set `WASM_IDLE_BLOOD_CACHE` to use another one, and
`BLOOD_BROWSER_DIR` to its `browser` folder for the sync command. It must be outside every Git
checkout, because Blood refuses to keep a build cache inside one.

`inputs.lock.json` pins the upstream source and the official Linux release by size and SHA-256.
The producer then:

1. applies `browser.patch` to the compiler source and compiles it for `wasm32-wasip1` with the
   official release;
2. seals the **unmodified** standard library with the new compiler, in the same WASI host that the
   browser Worker uses;
3. compiles a small program to fill Blood's proof cache, and once more to check that the cache does
   not change the output;
4. compiles a faulty program to check that the shipped files are enough to describe an error;
5. writes `blood.wasm`, `std-store/`, `cache/` and `licenses/` to `browser/`.

Without the proof cache every page load would check the whole standard library again, which takes
more than a minute and 1.3 GB of memory instead of a few seconds and 170 MB.

## Files

| File               | Purpose                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `browser.patch`    | Enables Blood's POSIX file code on WASI, and skips LLVM loading and compiler process probes    |
| `wasi-files.c`     | Implements the POSIX file calls that Blood imports on top of WASI preview 1                    |
| `wasm-ld.mjs`      | Link wrapper: adds `wasi-files.c`, a 32 MiB stack and a fix for the embedded compiler identity |
| `inputs.lock.json` | Pinned inputs and the required LLVM version                                                    |

`wasm-ld.mjs` rewrites one generated object. Blood declares the accessor of its embedded stage
identity with an `i64` result and defines it with a pointer result, which WebAssembly rejects.

## Updating Blood

Change `inputs.lock.json`, refresh `browser.patch` against the new source and run both commands.
Compare the emitted `.ll` files with the official release (`blood build --emit ir --target
wasm32-wasip1 --release`): only `MANIFEST.txt`, which names the C compiler, may differ.
