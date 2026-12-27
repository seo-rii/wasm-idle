# Blood in the browser

Choose **Blood** or open a `.blood` file. The default `main.blood` reads whitespace-separated
integers until EOF and prints their sum. Monaco uses Rust syntax highlighting.

The compiler is [Blood 0.0.23](https://github.com/anomalyco/blood), a public pre-alpha, built for
WASI from the upstream source. It writes LLVM IR. The Clang and LLD that wasm-idle already ships
for C and C++ turn the IR into a WASI program. Everything runs in the browser.

The first load downloads about 106 MiB for Blood, plus Clang and LLD. Set `assetTimeoutMs` for slow
connections. A small program compiles in several seconds. The compiler needs at least 256 MiB
of Wasm memory, and larger programs need more.

## Programs

- Only `.blood` files are passed to the compiler.
- A workspace with its own `package.blood` is built as it is, so `entry` selects the program.
- Without one, wasm-idle creates a manifest. The entry is `main` in the active file, or
  `<namespace>.main` when the file starts with a `namespace` header.
- Blood's WASI target only supports `std.sys.Stdio`. Files, processes, sockets and program arguments
  are unavailable, and tasks run on one thread.
- `main` returning a nonzero status makes the run fail. A trap, such as an index out of bounds,
  exits with status 101.

## Browser and SDK behavior

- Use `BLOOD` with `rootUrl` or `blood.baseUrl`, `activePath`, `workspaceFiles` and `stdin`. Clang
  and LLD come from `clang.baseUrl` or `rootUrl`. A `clang.loader` is not supported.
- Every run gets a fresh Worker. The main thread downloads and verifies the assets and compiles
  the three tools once per sandbox.
- `run(source, true)` compiles without reading stdin or running the program. A sandbox keeps the
  last program, keyed by the sources and the memory limit, so repeated cases with different input
  start in milliseconds.
- Terminal input uses JSPI where it is available, then shared memory or the service worker channel.
- The compiler sees an in-memory file system. Nothing is written to persistent storage except the
  shared asset cache.
- Compiler errors and nonzero exits resolve to `false`. Cancellation, timeouts and resource limits
  reject. The default compile and asset limits are 180 seconds.

## Rebuild and test

```sh
pnpm run build:publish-deps
pnpm exec vitest run src/lib/sync-wasm-blood.test.ts src/lib/playground/blood.test.ts
pnpm run test:browser:blood
```

[`producers/wasm-blood`](../../producers/wasm-blood/README.md) rebuilds the compiler, its standard library
and the proof cache from pinned inputs. `pnpm run sync:wasm-blood --check` compares its output with
the shipped deliveries. After a change to the Worker alone, run
`pnpm run sync:wasm-blood --worker-only --record`. Then regenerate the release lock per the
[asset cache guide](../runtime-asset-cache.md#updating-the-release-lock).

## Licenses

Keep `static/wasm-blood/NOTICE.txt.gz` with the deliveries. It contains the MIT license of Blood,
its third-party notices, the Unicode license and the licenses of wasm-idle and
`@bjorn3/browser_wasi_shim`.
