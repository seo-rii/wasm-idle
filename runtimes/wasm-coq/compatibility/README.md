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
browser context and once with cross-origin isolation enabled. A changed upstream
payload or an unavailable URL makes the default run fail.

To test a locally rebuilt rocq-web full worker, point the probe at the directory
produced by `make full`. It reads the nine asset paths listed in `assets.json`
from that directory. The local run requires both document and query `Redirect`
to write the printed value and type to disk and checks for duplicate feedback.

```sh
node runtimes/wasm-coq/compatibility/run.mjs --local-build /path/to/rocq-web/out/full/web
```

## Results on 2026-12-09

Chromium 158.0.8127.18 loaded Rocq 9.2 and coq-lsp 0.2.5 from nine assets totalling
41,133,260 uncompressed bytes. The worker reported library
revision `c1e50914435ef074`. Its Wasm came from deployment path
`5bed999247442524/rocq/full/lsp_worker.wasm`. The JavaScript, library manifest,
bootstrap data, three compiled library files and two extraction plugins came from
the full build on the upstream site. [Worker Wasm](https://rocq-wasm.rboud.com/5bed999247442524/rocq/full/lsp_worker.wasm) · [Library manifest](https://e8cc5111.rocqweb.pages.dev/rocq/full/files.json)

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

Rocq temporarily switches its output formatters to the destination file during
`Redirect`. The pinned coq-lsp feedback handler sends messages directly to its
queue, bypassing that formatter. A patch in the rocq-web fork routes messages
through Rocq's logger while the file formatter is active. With the same Rocq 9.2
and coq-lsp revision, a rebuilt native LSP server wrote the value and type for
both document and query commands, wrote nested output to the inner file, and
preserved ordinary `Print` feedback. The fork's Chromium regression reproduced
the empty file on the published worker. The patched wasm64 worker still needs
a build and a browser run. [Rocq file formatter](https://github.com/rocq-prover/rocq/blob/adfbf1855c348766beb4b790dcc8ebc02f908f63/vernac/topfmt.ml#L412-L442) · [coq-lsp feedback handler](https://github.com/rocq-community/rocq-lsp/blob/f49d7b391c8dc6599a00d126d7bfedc9efbdc2e7/coq/init.ml#L41-L63) · [Fork patch and regression test](https://github.com/seo-rii/rocq-web/pull/1)

These results cover the wasm64/JSPI worker in Chromium. A wasm-idle adapter would
need to map sentence feedback to terminal output, restore workspace files after a
restart and enforce the existing memory, asset, input and output limits. The
production adapter, platform quota tests and wasm32 compatibility build are outside
this probe. [Upstream worker protocol](https://github.com/rboudrouss/rocq-web/blob/0ad9629f2187b56723942b415821af2938495783/app/src/lib/lsp.ts) · [Browser requirements](https://github.com/rboudrouss/rocq-web/blob/0ad9629f2187b56723942b415821af2938495783/docs/status.md)

## Redistribution evidence

The full worker came from rocq-web commit `f09f1ff4837836627a14d51e9b43a29fcd438b2c`.
GitHub Actions run `44830550342` recorded that SHA in its `built/commit` artifact
and deployed both workers under the tested prefix. The December 6 site deployment
at `0ad9629f2187b56723942b415821af2938495783` reused that run's artifacts.
Both deployment-specific Pages URLs serve the same 599,206-byte `files.json` as the
probe, with SHA-256 `bc5e6dc255656a03352934edee67ca79b9c44620def915d604469a5f7933956a`.
[Original deployment log](https://github.com/rboudrouss/rocq-web/actions/runs/44830550342/job/136627954193) · [December deployment log](https://github.com/rboudrouss/rocq-web/actions/runs/47706798877/job/146263112855) · [Original manifest](https://e8cc5111.rocqweb.pages.dev/rocq/full/files.json) · [December manifest](https://0648df88.rocqweb.pages.dev/rocq/full/files.json)

The R2 prefix `5bed999247442524` is the first 16 hex digits of SHA-256 over the two
oversized workers, each encoded as its path, a NUL byte and its contents. Library
revision `c1e50914435ef074` is the same length of SHA-256 over the library, plugin
and findlib paths and contents, followed by the contents of `boot.bin`.
[R2 hash construction](https://github.com/rboudrouss/rocq-web/blob/f09f1ff4837836627a14d51e9b43a29fcd438b2c/scripts/cloudflare.mjs#L58-L62) · [Library hash construction](https://github.com/rboudrouss/rocq-web/blob/f09f1ff4837836627a14d51e9b43a29fcd438b2c/scripts/assets.mjs#L191-L196)

The full build used emsdk 6.0.11. Its sysroot cache key records ocaml-emcc
`1e0e7c6ac7b4c40e1e3b86ccbf794e1e1ab5ad5e` and C_of_ocaml
`f760f459bf8e395cc8f54fb8cbd3c2c43b55fc47`. The switch recipe specifies OCaml
5.4.1 and Rocq 9.2.0. The coq-lsp recipe pins `f49d7b391c8dc6599a00d126d7bfedc9efbdc2e7`.
[Full build log](https://github.com/rboudrouss/rocq-web/actions/runs/44830550342/job/136616629836) · [Toolchain checkout](https://github.com/rboudrouss/rocq-web/blob/f09f1ff4837836627a14d51e9b43a29fcd438b2c/.github/actions/toolchain/action.yml#L20-L31) · [OPAM switch](https://github.com/rboudrouss/rocq-web/blob/f09f1ff4837836627a14d51e9b43a29fcd438b2c/.github/opam/install.sh) · [coq-lsp recipe](https://github.com/rboudrouss/rocq-web/blob/f09f1ff4837836627a14d51e9b43a29fcd438b2c/emcc-recipes/coq-lsp/recipe.sh)

The build commit predates the upstream notice granting MIT terms for the host and
identifying the adapted OCaml worker and coq-lsp patches as LGPL 2.1. Those sources match the
reviewed December revision. Rocq 9.2.0 core declares LGPL-2.1-only and coq-lsp
declares LGPL-2.1-or-later. [License addition](https://github.com/rboudrouss/rocq-web/commit/310ed0fd433c592ea7d7cda837847be60baeff54) · [Changes through the December deployment](https://github.com/rboudrouss/rocq-web/compare/f09f1ff4837836627a14d51e9b43a29fcd438b2c...0ad9629f2187b56723942b415821af2938495783) · [Rocq core license](https://github.com/rocq-prover/rocq/blob/adfbf1855c348766beb4b790dcc8ebc02f908f63/rocq-core.opam#L24) · [coq-lsp license](https://github.com/rocq-community/rocq-lsp/blob/f49d7b391c8dc6599a00d126d7bfedc9efbdc2e7/coq-lsp.opam#L17)

The deployed catalog identifies 56 packages that supply Rocq modules. Its records
omit licenses and components that supply no modules. The public build outputs
and logs we checked exposed no complete OPAM switch lock, binary SBOM or signed
build attestation. A redistributable build still needs a component inventory,
matching sources and notices, and applicable LGPL relinking materials.
[Deployed package catalog](https://e8cc5111.rocqweb.pages.dev/rocq/full/packages.json) · [Catalog selection](https://github.com/rboudrouss/rocq-web/blob/f09f1ff4837836627a14d51e9b43a29fcd438b2c/scripts/assets.mjs#L98-L116) · [Build outputs](https://github.com/rboudrouss/rocq-web/actions/runs/44830550342)
