# Lean 4 browser execution and language server

`LEAN4` runs programs with the real upstream Lean 4.34.1 (`leanprover/lean4@5045d005`) frontend
and IR interpreter. Each run calls `lean -j1 --run Main.lean [args...]`. The wasm-llvm producer
builds a private-memory JSPI compiler (20,486,892 compressed Wasm bytes) and a pthread compiler for older isolated browsers. Both
read the same wasm32 `Init` library, built by the upstream compiler for the wasm32 pointer size.
Lean uses the Apache-2.0 license and the statically linked libuv uses MIT.

Select **Lean 4** or use `?lang=lean4` (`lean` is an alias).

## Assets

```sh
pnpm run sync:wasm-lean4      # download from the pinned wasm-llvm commit
pnpm run compress:static-runtimes # refresh the playground Service Worker delivery manifest
pnpm run prepare:app
pnpm run test:browser:lean4
```

`scripts/wasm-lean4-assets.lock.json` pins the wasm-llvm revision and each file's SHA-256 for
both profiles. The private compiler comes from `artifacts/lean-browser-cooperative/`. The
shared library, license files, and fallback compiler come from `artifacts/lean-browser/`.
The sync verifies the compressed and decoded hashes with bounded output sizes, both producer
receipts, the library chunk ranges, the complete module parts, and the combined library digest
before replacing `static/wasm-lean4/`. To use a local wasm-llvm checkout, pass
`--source /path/to/wasm-llvm/artifacts/lean-browser` with the cooperative directory beside it.
The generated `packages/llvm-core/runtime/lean4/src/profile.ts` binds the asset lock and execution
worker digest. `page:build` runs the sync.

| Static file                                                        | Contents                                                                                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `lean-jspi.mjs`, `lean-jspi.wasm.gz.bin`, `lean-jspi-receipt.json` | Private-memory frontend, interpreter and receipt                                                                    |
| `lean.mjs`, `lean.wasm.gz.bin`, `producer-receipt.json`            | Pthread frontend, interpreter and receipt                                                                           |
| `lean-init-00…05.pack.gz.bin`, `lean-init.index.json`              | Six shared library packs totaling 122,381,720 compressed bytes and 276,581,368 decoded bytes, plus their file index |

The JSPI profile downloads 143,285,063 bytes of compiler, receipt, and library assets on a cold cache. The browser
verifies every asset before transferring it to a fresh module Worker. The Worker verifies the
assets again, inflates them, writes the 3,245 `Init` library files into Emscripten MEMFS, and
then calls `callMain`. `runtimeAssets.lean4.baseUrl` relocates the reviewed bundle.

## Supported execution contract

- Single-file programs with `def main : IO Unit` or `IO UInt32`, optionally taking
  `(args : List String)`; the process exit code is returned.
- `Init` is the only importable library. `import Std`, `import Lean`, and Lake packages are
  unavailable because those `.olean` files are not shipped.
- Stdin is streaming (`(← IO.getStdin).getLine` waits for terminal input; EOF yields `""`).
  Stdout is line-buffered like a native terminal, so call `(← IO.getStdout).flush` after a prompt
  without a newline.
- Elaboration messages are reported as editor diagnostics and kept in the output with the
  workspace prefix removed (`Main.lean:2:14: error: ...`).
- A JSPI-capable browser uses a private `WebAssembly.Memory`. A suspended stdin read lets
  the worker receive terminal data and EOF by message on an ordinary page. A browser without
  JSPI can run the pthread compiler on a cross-origin-isolated page.
- The default Wasm memory limit is 1 GiB. Lean starts with 256 MiB and imports the bundled
  library into the worker filesystem.

## Original language server

Enable **LSP** with Lean 4 selected to use the original 4.34.1 language server in the browser.
The editor reuses the same reviewed compiler and `Init` assets as execution. No alternative parser,
compiler-output diagnostic adapter, remote server, or replacement language handler is involved.

```ts
import { getLean4LanguageServer } from '@wasm-idle/lsp/lean4';

const server = await getLean4LanguageServer({
	currentUrl: location.href,
	rootUrl: '/wasm-idle/'
	// Optional relocation of the unchanged, receipt-pinned distribution:
	// lean4: { baseUrl: 'https://cdn.example.com/wasm-lean4/' }
});
// Pass server.transport to an LSP client; dispose it when the editor closes.
```

The browser host starts the original `--server` watchdog to obtain its real `initialize` response.
The native watchdog cannot spawn child processes in Emscripten (`ENOSYS`, error 52), so the host
then launches the original `lean -j4 --worker <document-uri>` in a dedicated Web Worker for each
active document process. FileWorker consumes the original initialize parameters and didOpen, then
its original request handlers perform hover, completion, definition, document symbols, semantic
features and diagnostics through the original `Content-Length` stdin/stdout protocol. The host
tracks client/server request IDs independently and aligns case variants of the active document URI
for Monaco. Native-watchdog
workspace symbols, references, rename, call hierarchy and experimental project capabilities are
removed from the original capability response and return a standard unsupported-method error.

In the private profile, the original FileWorker drains queued elaboration and output tasks
before the next input read. Its refresh deadlines advance on browser timer notifications. JSPI
suspends the read until the supervisor delivers the next chunk of the original framed protocol.
Each document process gets ordinary, privately owned library bytes and a bounded Wasm memory.

The isolated fallback uses a shared stdin ring and an Emscripten pool of 64 pthreads for the
upstream dedicated server tasks. The SDK owns the watchdog and document workers in both
profiles and explicitly terminates the workers it owns on disposal, abort, or process replacement.

The supported editor profile is one active `.lean` buffer per handle, with `Init` imports. Opening
another buffer replaces the previous process. No Lake builds, package downloads, Mathlib, `Std`
or `Lean` library imports, or project-wide reference index are supplied. Changing the import header
uses the original FileWorker restart signal (exit 2) and relaunches with the current full buffer.
Both profiles require module workers and WebAssembly exceptions. The per-process Wasm limit
defaults to 1 GiB and can be configured through `lean4.maxMemoryBytes`. The execution runtime
and language server reuse the same verified persistent assets.
The original Apache-2.0 and libuv MIT notices remain in the distribution.

Verification commands:

```sh
pnpm --filter @wasm-idle/lsp build
WASM_IDLE_LEAN4_LSP_BROWSER=1 node --test scripts/lean4-lsp-browser.test.mjs
node scripts/test-lean4-lsp-browser.mjs --pthread
WASM_IDLE_RUN_REAL_BROWSER_LSP=1 WASM_IDLE_LSP_BROWSER_LANGUAGES=LEAN4 \
  pnpm exec vitest run src/routes/monaco-lsp.playwright.test.ts
```

The SDK browser test checks original initialize, a request before didOpen, completion, hover,
local definition, versioned type diagnostics, correction, import restart, repeated edits, UTF-8
frames and UTF-16 edits, unsupported project requests, cache reuse, timeout/startup abort and
complete worker disposal. The default test runs on an ordinary page with service workers blocked.
The `--pthread` probe exercises the isolated fallback with JSPI hidden. The Monaco matrix checks the production editor path
and SHA-pinned lazy assets. Browser tests are opt-in; ordinary Node test discovery does not start a
browser or import browser tooling.
