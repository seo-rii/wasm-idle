# OCaml effects in the browser

Keep CPS as the default for the Wasm target. Use `effectsMode: 'jspi'` explicitly when targeting a JSPI-capable engine. In two paired runs, the JSPI build was smaller and faster on an effect-heavy fixture. The sample covers one program and one browser. It provides no evidence that changing the default would improve typical editor diagnostics, and an automatic switch would make generated programs depend on the compiling browser's capabilities.

The [compile plan](../runtimes/wasm-of-js-of-ocaml/src/compiler-worker.ts) passes `--effects` to `wasm_of_ocaml`. The JavaScript target uses `js_of_ocaml` and gets no such flag. The [language server](../packages/lsp/src/ocaml/service.ts) compiles the project for diagnostics without running the result. Each initialization selects its own settings. Its defaults are the JavaScript target, CPS and fast Binaryen.

```ts
import { getOcamlLanguageServer } from '@wasm-idle/lsp/ocaml';

const server = await getOcamlLanguageServer({
	ocaml: { target: 'wasm', effectsMode: 'jspi' }
});
```

This setting controls OCaml effect handlers. It leaves the LSP message transport and the playground's synchronous stdin adapter unchanged. The [playground worker](../src/lib/playground/worker/ocaml.ts) continues to request CPS.

## Reproduce the comparison

Install the workspace dependencies and Chromium, then run the following from the repository root.

```sh
node scripts/benchmark-ocaml-effects.mjs 2
```

The argument is an even count of measured pairs. Each compile uses a fresh page, local compiler assets, fast Binaryen, no isolation and no service worker. A warmup pair checks actual calls to the JSPI APIs because both JavaScript loaders contain references to them. Measured pairs alternate the order and omit this instrumentation. Each program handles and resumes 1,000 effects and must print `1000`. The script emits one JSON record per run, including separate compiler stage timings.

## Chromium 149.0.7827.55 with OCaml 5.5.2 and wasm_of_ocaml 6.5.0

| Mode | Wasm bytes | Loader bytes | Compile (s), pairs 1 and 2 | Start and run (ms), pairs 1 and 2 |
| ---- | ---------: | -----------: | -------------------------: | --------------------------------: |
| CPS  |    226,970 |      174,246 |               38.17, 39.91 |                          383, 293 |
| JSPI |    219,021 |      172,564 |               36.72, 38.28 |                          332, 239 |

All six runs produced the expected output. The JSPI warmup called `WebAssembly.Suspending` once and `WebAssembly.promising` twice. CPS called neither. Compilation includes tool workers and loopback asset reads. Execution includes loading the generated module from memory, instantiation and the program itself. These timings vary with host load.
