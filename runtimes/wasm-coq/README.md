# Coq source and release record

The browser runs the original jsCoq 0.17.1 JavaScript kernel, built from the full Coq
8.17.1 implementation. It is compiled by js_of_ocaml 4.0.0 with OCaml 4.12.0+32bit.
The kernel and matching `init` / `coq-base` ZIP archives are unchanged files from
the published `jscoq@0.17.1` distribution. Each URL, byte count and SHA-256 is in
`upstream.json`; the original npm distribution integrity is recorded there too.

Corresponding source is available from the exact jsCoq and Coq archive URLs in
`upstream.json`. jsCoq's git submodule pins Coq SerAPI to
`a224455c7ce3975fb9ebb2ad687d54b71eaabff2`. The original build instructions,
Makefile, toolchain setup and all three 32-bit Coq patches are retained here.
`upstream-build.sh NEW_DIRECTORY` follows that source build without changing
language semantics. This records a source-build route; bit-for-bit reproducibility
of the historical npm release has not been asserted.

jsCoq is AGPL-3.0-or-later. The original copyright/license inventory and complete
AGPL text are retained and served beside the assets. Coq and SerAPI use LGPL,
OCaml, js_of_ocaml and Zarith include their original linking exceptions; their
complete license records are retained. The MIT/BSD notices of the OCaml support
libraries (Jane Street, Lwt, Yojson and ppx_deriving), and the GPL text referenced
by SerAPI, are also included. The historical release has no complete OPAM lockfile;
transitive dependency versions are not reconstructed or asserted. The host worker bundles the existing
fflate dependency for ZIP delivery and retains its MIT license. No frontend
images, fonts, UI libraries or npm jsCoq runtime dependencies are shipped.

Run `pnpm sync:wasm-coq` to verify the committed original bytes and regenerate the
host worker, build manifest and TypeScript receipts. `--check` is read-only.
`--download` is the explicit opt-in restoration path for the same pinned release.
Normal page builds never download the compiler or libraries.

Only host I/O, isolated virtual files, output quotas and worker lifecycle are
adapted. Source and stdin are whole files submitted to native `Load` through the
original `Put` / `Load` protocol. There is no source splitter, translator,
proof emulator or replacement evaluator. The original build disables the native
and bytecode execution engines; `Compute` uses Coq's documented `cbv` fallback.

## Browser alternatives reviewed on 2026-12-09

**rocq-web is a candidate for a separate browser runtime profile.** Its worker runs
Rocq 9.2.0 and rocq-lsp, compiled to WebAssembly. Its host code is MIT. The
adapted OCaml worker and rocq-lsp patches retain LGPL 2.1. The pinned Rocq core
declares LGPL-2.1-only and the pinned rocq-lsp declares LGPL-2.1-or-later.
The build includes packages from its OPAM switch, so a distributable profile
needs an inventory for its own standard library, plugins and linked runtime
components, their notices, matching source and applicable LGPL relinking materials.
[rocq-web licensing](https://github.com/rboudrouss/rocq-web/blob/0ad9629f2187b56723942b415821af2938495783/README.md#license) ·
[build inputs](https://github.com/rboudrouss/rocq-web/blob/0ad9629f2187b56723942b415821af2938495783/docs/building.md) ·
[Rocq core license](https://github.com/rocq-prover/rocq/blob/adfbf1855c348766beb4b790dcc8ebc02f908f63/rocq-core.opam#L24) ·
[rocq-lsp license](https://github.com/rocq-community/rocq-lsp/blob/f49d7b391c8dc6599a00d126d7bfedc9efbdc2e7/coq-lsp.opam#L17)

In a fresh Chromium 158 session, the hosted full worker accepted an induction
proof of `forall n : nat, n + 0 = n` and reported errors at `reflexivity` and
`Qed` for a false lemma `1 = 2`. The existing
`Require Import Coq.Logic.FunctionalExtensionality.` resolved with a deprecation
warning for the old `Coq` namespace. This exercised the upstream site.
[Live prover](https://rocq.rboud.com/) ·
[upstream browser tests](https://github.com/rboudrouss/rocq-web/tree/0ad9629f2187b56723942b415821af2938495783/tests)

The [local Chromium compatibility probe](compatibility/README.md) exercises a
hash-pinned worker on isolated and non-isolated origins. It verifies whole-file
stdin, UTF-8, terminal feedback, imports, extraction and cancellation. It also
reproduces empty files from `Redirect` and shows when cancellation requires
restarting the worker. A production adapter still needs to handle these cases
and pass the wasm-idle quota and integration tests. Upstream's wasm64 build
requires JSPI, and its wasm32 compatibility build requires cross-origin isolation.
The non-isolated full build also loses edit-based interrupts. The current Coq
8.17.1 profile remains the tested implementation in this project.
[Integration tests](../../src/lib/playground/coq.playwright.test.ts) ·
[upstream browser constraints](https://github.com/rboudrouss/rocq-web/blob/0ad9629f2187b56723942b415821af2938495783/docs/status.md)

For consumers that need Coq 8.17, the upstream **coq-lsp 8.17 branch** has
a JavaScript worker build target and accepts Coq versions from 8.17 up to 8.18
(exclusive). Its OCaml package declares LGPL-2.1-or-later. This is a source-build
candidate. A compiled 8.17.1 worker with a matching library and wasm-idle test
results would be needed before adoption.
[8.17 worker target](https://github.com/rocq-community/rocq-lsp/blob/deac261544b5286cae239d537a4b00af62f7d45f/Makefile#L96-L100) ·
[8.17 package manifest](https://github.com/rocq-community/rocq-lsp/blob/deac261544b5286cae239d537a4b00af62f7d45f/coq-lsp.opam#L17-L42)

**waCoq** is a jsCoq backend.
Its `wacoq-bin` npm manifest declares MIT while its OCaml package declares
AGPL-3.0-or-later. Switching to its Wasm artifact would still require identifying
the licenses of the included components. **Waterproof** is an editor and
proof-language extension that requires coq-lsp and the Waterproof plugins. The
browser prover to evaluate for that architecture is rocq-lsp itself.
[waCoq npm manifest](https://github.com/jscoq/wacoq-bin/blob/a2bf763472de7c5e18886cd5b6e6560170092c28/package.json) ·
[waCoq OCaml manifest](https://github.com/jscoq/wacoq-bin/blob/a2bf763472de7c5e18886cd5b6e6560170092c28/wacoq.opam) ·
[Waterproof dependencies](https://github.com/impermeable/waterproof-vscode/blob/8ae5896ea8f1b3bc728d492281a100e667b6f0bc/README.md) ·
[rocq-lsp browser worker](https://github.com/rocq-community/rocq-lsp/blob/f49d7b391c8dc6599a00d126d7bfedc9efbdc2e7/lsp-server/jsoo/coq_lsp_worker.ml)
