# PureScript in the browser

Select **PureScript** or open a `.purs` file. The default `Main.purs` reads two integers.
Enter `20 22` and press Enter to print `42`. The editor uses Haskell syntax highlighting.

```purescript
module Main where

import Prelude
import Effect (Effect)
import Effect.Console (logShow)
import Judge (readInt)

main :: Effect Unit
main = do
  a <- readInt
  b <- readInt
  logShow (a + b)
```

The browser runs the [PureScript 0.15.16 compiler](https://github.com/purescript/purescript/tree/4c66c05a59a08b698ba5c34b48e8bf7744ecb9f6)
on WebAssembly with WASI. The compiler emits JavaScript modules. A fresh WebAssembly instance
of [QuickJS](https://github.com/justjake/quickjs-emscripten/tree/v0.32.0) imports the exported
`Main.main` and calls it. Source code, diagnostics and input stay in the browser.

## Programs and input

- [Registry package set 77.4.1](https://github.com/purescript/registry/blob/main/package-sets/77.4.1.json)
  supplies `prelude` 6.0.2, `effect` 4.0.0 and `console` 6.1.0. Their sources, compiled modules
  and externs are bundled with the runtime. Add other modules as workspace `.purs` sources
  and put each ES module FFI file next to its corresponding source, e.g. `Helper.purs` and
  `Helper.js`. The browser does not install packages or run Spago.
- `Judge.readLine :: Effect String` waits for the next line or EOF. It removes the final LF
  and an immediately preceding CR. At EOF with no remaining input it returns the empty string.
  `Judge.readAll :: Effect String` waits for EOF and preserves all remaining text.
- `Judge.readInt :: Effect Int` skips ASCII whitespace, accepts decimal digits with an optional
  sign, and consumes one following whitespace character or CRLF pair. It throws on a malformed
  token, overflow outside the signed 32-bit range or EOF before a token.
- A workspace module named `Judge` replaces the bundled module. The compiler checks module names
  independently of file paths. Programs that only print do not wait for input or EOF.
- `Effect.Console` writes to the terminal. Generated JavaScript and FFI run inside QuickJS.
  They can import other emitted modules and use the console and Judge input effects. QuickJS
  drains queued promise jobs, including callbacks that wait for Judge input. Timers, Node
  built-ins, npm imports, browser APIs, network access and the host file system are unavailable.

## Browser and SDK behavior

The editor downloads about 3.6 MiB on first use. Use a current Chromium browser with module
Workers, blob URLs, WebAssembly, Web Crypto and gzip decompression. QuickJS uses Asyncify for message-based stdin without JSPI, shared memory or
cross-origin isolation. When using a separate asset origin, enable CORS for credential-free
requests and allow that origin in the page's content security policy. Deliver the compressed
files exactly as stored, without HTTP content decoding of the inner gzip data.

- Use language ID `PURESCRIPT` or alias `PURS`. Set `rootUrl` to the directory containing
  `wasm-purescript/` or use `runtimeAssets.purescript.baseUrl` for the directory itself.
  Pass `activePath`, `workspaceFiles` and `stdin` through the standard SDK options.
- `run(source, true)` compiles without execution. Each sandbox caches one successful result
  using the entry path, source and all workspace PureScript and FFI files. `clear()` stops
  the active worker and keeps the compiled result for repeated input cases. `dispose()`
  also releases the cached runtime and program. Each execution uses a fresh guest context.
- Compilation and asset loading each default to 120 seconds. The 30-second execution timer
  starts when QuickJS is ready to enter the program. The compiler uses at most 256 MiB of
  Wasm memory and QuickJS up to 64 MiB, plus browser overhead. Compiled output is limited
  to 16 MiB. Total input is bounded by the configured workspace limit, 8 MiB by default.
  Streaming writes can queue up to 128 KiB. Use the `stdin` option for larger fixed inputs.
- Compiler diagnostics and uncaught program errors go to stderr and resolve the run to
  `false`. Cancellation, timeouts and output limits reject the run.
- The self-contained `static/wasm-purescript/sandbox.mjs` default export is the same sandbox
  class. Consumers can pin a Git revision, verify the module bytes against the
  [delivery receipts](../../scripts/wasm-purescript-assets.lock.json) and import the module
  from a blob. It embeds the worker and payload receipts. Downloads omit credentials,
  reject redirects and verify size and SHA-256 before use.

## Verify and rebuild

The repository includes the browser assets. A normal website build needs no Haskell tools.
The sync check reuses the verified compiler, downloads the three pinned library archives
from the PureScript registry, recompiles them and compares the generated files.

```sh
pnpm install --frozen-lockfile
pnpm run sync:wasm-purescript --check
pnpm run build:publish-deps
pnpm exec vitest run src/lib/sync-wasm-purescript.test.ts src/lib/playground/purescript.test.ts
pnpm run test:browser:purescript
```

To rebuild the compiler, use Linux x86-64 with Bash, Python 3, curl, dpkg-deb, tar, xz,
unzip and the usual GNU core utilities. Allow several GiB of temporary space. The compiler
[build script](../../scripts/purescript-compiler/build.sh) downloads verified GHC WASI and
WASI SDK binaries, Cabal and host parser generators. It uses GHC's native bignum backend,
a private Cabal store and a local package index built from pinned source archives.

```sh
export PURESCRIPT_COMPILER_DIR="$(mktemp -d)"
bash scripts/purescript-compiler/build.sh "$PURESCRIPT_COMPILER_DIR"
pnpm run sync:wasm-purescript --check
```

The [browser entry point](../../scripts/purescript-compiler/Main.hs) calls the upstream
parser, type checker, FFI validator and JavaScript backend. [Build preparation](../../scripts/purescript-compiler/prepare.py)
omits native CLI, REPL and publishing targets and disables the persistent compiler cache.
Only verified library outputs are reused. User modules always compile from their sources
on a cache miss. To intentionally update the toolchain, review the pinned inputs, build
the compiler, run `pnpm run sync:wasm-purescript --record` with `PURESCRIPT_COMPILER_DIR`
set and update the [release lock](../runtime-asset-cache.md#updating-the-release-lock).
For an SDK-only change, `pnpm run sync:wasm-purescript --adapter-only --record` verifies
the installed payloads and refreshes the standalone module without fetching or rebuilding
the compiler and libraries. Review the receipts and rerun the browser tests.

## Redistribution

Keep `static/wasm-purescript/NOTICE.txt.gz` with the runtime. It contains the PureScript
BSD-3-Clause license, Haskell dependency and toolchain notices, WASI runtime notices, the
three registry package licenses and the MIT licenses for QuickJS, quickjs-emscripten,
browser_wasi_shim and wasm-idle. The [source collector](../../scripts/purescript-compiler/sources.py)
records the compiler and cborg revisions. [Hackage archive digests](../../scripts/purescript-compiler/dependencies.json)
and [additional upstream notices](../../scripts/purescript-compiler/notices.json) identify
the remaining inputs.
