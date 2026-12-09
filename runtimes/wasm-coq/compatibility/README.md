# rocq-web compatibility probe

This standalone probe runs the rocq-web full worker on a local page. It exercises a
possible Rocq 9.2 integration using examples from the [wasm-idle Coq browser
suite](../../../src/lib/playground/coq.playwright.test.ts). The worker receives whole
source files, JSON-RPC requests and filesystem messages. All proof checking happens
in Chromium. The Node server downloads only the assets in [assets.json](assets.json),
verifies their SHA-256 before serving them and caches them in memory for the run.

## Run

Run these commands from the repository root with Node 24, the project dependencies
and internet access.

```sh
pnpm exec playwright-core install chromium
node runtimes/wasm-coq/compatibility/run.mjs
```

To use an existing Chromium, set `WASM_IDLE_CHROMIUM_EXECUTABLE` to its executable.
The server binds to a free loopback port. The probe runs twice, once in an ordinary
browser context and once with cross-origin isolation enabled. A new upstream payload
or an unavailable URL makes verification fail.

## Results on 2026-12-09

Chromium 158.0.8127.18 loaded Rocq 9.2 and coq-lsp 0.2.5 from nine assets totalling
41,133,260 uncompressed bytes. The worker reported library
revision `c1e50914435ef074`. Its Wasm came from deployment path
`5bed999247442524/rocq/full/lsp_worker.wasm`. The JavaScript, library manifest,
bootstrap data, three compiled library files and two extraction plugins came from
the full build on the upstream site. [Worker Wasm](https://rocq-wasm.rboud.com/5bed999247442524/rocq/full/lsp_worker.wasm) · [Library manifest](https://rocq.rboud.com/rocq/full/files.json)

| Operation                           | Result                                                                                                                                                                                                                                                                                 |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source and proof                    | Loading the unchanged induction example produced `42` and the proof term from `Print plus_zero.` before stdin closed.                                                                                                                                                                  |
| EOF and output                      | The host buffered a byte stream split inside a Korean character. After EOF, native `Load` ran the whole file, yielding the type of `twice`, `14`, and `Coq 입력. 안녕` through sentence feedback.                                                                                      |
| Imports                             | A local helper evaluated to `37`. The standard library resolved `Coq.Logic.FunctionalExtensionality`.                                                                                                                                                                                  |
| Diagnostics and recovery            | Assigning `true` to a `nat` produced a type error at zero-based character 27. Editing the document yielded `4` in the same worker.                                                                                                                                                     |
| Generated files                     | OCaml extraction wrote a readable `answer.ml` containing `let answer` and an `answer.mli` containing `val answer`.                                                                                                                                                                     |
| Printed output                      | For `Print answer.`, both the document's `proof/goals` response and the independent `petanque/run_at_point` query returned `answer = 42` and its `nat` type.                                                                                                                           |
| Redirected output                   | `Redirect "proof-output" Print answer.` created an empty `.out` file. The document's sentence feedback contained only output-directory warnings. Running the same command through `petanque/run_at_point` also left an empty file, but its query feedback included the value and type. |
| Background cancellation             | On the isolated page, a shared interrupt and a document edit stopped a busy Ltac loop. The same worker answered `42` within a second.                                                                                                                                                  |
| Cancellation during a goals request | With a `proof/goals` request already waiting on the loop, the isolated worker did not answer the edit within five seconds. The fallback terminated the worker. A fresh worker answered `42` on both pages.                                                                             |

These results cover the wasm64/JSPI worker in Chromium. A wasm-idle adapter would
need to map sentence feedback to terminal output, restore workspace files after a
restart and enforce the existing memory, asset, input and output limits. The
production adapter, platform quota tests and wasm32 compatibility build are outside
this probe. [Upstream worker protocol](https://github.com/rboudrouss/rocq-web/blob/0ad9629f2187b56723942b415821af2938495783/app/src/lib/lsp.ts) · [Browser requirements](https://github.com/rboudrouss/rocq-web/blob/0ad9629f2187b56723942b415821af2938495783/docs/status.md)

## Redistribution evidence

The reviewed rocq-web source is `0ad9629f2187b56723942b415821af2938495783`.
The host is MIT. Its adapted OCaml worker and coq-lsp patches retain LGPL 2.1.
The recipe pins coq-lsp to `f49d7b391c8dc6599a00d126d7bfedc9efbdc2e7`
(LGPL-2.1-or-later). Rocq 9.2.0 core declares LGPL-2.1-only.
[Upstream licensing](https://github.com/rboudrouss/rocq-web/blob/0ad9629f2187b56723942b415821af2938495783/README.md#license) · [coq-lsp recipe](https://github.com/rboudrouss/rocq-web/blob/0ad9629f2187b56723942b415821af2938495783/emcc-recipes/coq-lsp/recipe.sh) · [coq-lsp license](https://github.com/rocq-community/rocq-lsp/blob/f49d7b391c8dc6599a00d126d7bfedc9efbdc2e7/coq-lsp.opam#L17) · [Rocq core license](https://github.com/rocq-prover/rocq/blob/adfbf1855c348766beb4b790dcc8ebc02f908f63/rocq-core.opam#L24)

The hashes identify the tested bytes. Upstream's recipe includes packages from the
builder's OPAM switch and accepts a range of toolchain revisions. We could not tie
the tested deployment to an exact set of build inputs. For a redistributable profile,
build a pinned subset,
record the standard library, plugins and linked runtime components, and retain
their notices, matching sources and applicable LGPL relinking materials.
[Upstream build recipe](https://github.com/rboudrouss/rocq-web/blob/0ad9629f2187b56723942b415821af2938495783/docs/building.md)
