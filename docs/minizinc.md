# MiniZinc browser profile

`MINIZINC` (alias `MZN`) runs the official MiniZinc WebAssembly build from the
[`minizinc` npm package](https://www.npmjs.com/package/minizinc) 4.6.0, the runtime of the
[MiniZinc Playground](https://js.minizinc.dev). Each run gets a fresh Worker that calls the real
`minizinc` driver: it flattens the model with the MiniZinc 2.11.0 compiler and standard library,
then solves it with one of the bundled solvers. Output is MiniZinc's own: solutions stream as they
are printed, followed by `----------`, `==========` or `=====UNSATISFIABLE=====`.

| Solver                                            | `--solver`       | Kind                           |
| ------------------------------------------------- | ---------------- | ------------------------------ |
| Gecode 6.6.0 (default, with the Gecode presolver) | `gecode`         | CP                             |
| Chuffed 0.14.0                                    | `chuffed`        | CP with lazy clause generation |
| HiGHS 1.16.0                                      | `highs`          | MIP                            |
| COIN-BC 2.10.13                                   | `cbc` / `coinbc` | MIP                            |

The Worker writes the same user preferences as the official minizinc-js Worker, so the default
solver and Gecode's `--allow-unbounded-vars` back-end flag match the Playground.

## stdin

MiniZinc models never read stdin. Instead, preloaded stdin is the instance data:

- a JSON object (after trimming whitespace, it starts with `{` and parses) is passed as
  `/stdin/stdin.json`;
- any other non-empty text is passed as `/stdin/stdin.dzn`, so dzn syntax errors come from
  MiniZinc's own data parser;
- empty input adds no data file.

The file is passed after the model on the command line, like `minizinc main.mzn stdin.dzn`, and
lives outside `/workspace` so it cannot replace a workspace file. On the page, the **Preloaded
stdin** box holds this data. Through the SDK, pass `stdin`; without it, a run waits for terminal
input and EOF only when the model declares a parameter or enum without a value (`int: n;`,
`enum Colour;`), and otherwise starts immediately with no data file. Interactive input while the
solver runs is not possible.

## Options

`programArgs` (the **MiniZinc options** field on the page) are passed to the driver unchanged
after a whitelist check. Supported options: `--solver <id>`, `-a`/`--all-solutions`,
`--intermediate`/`--intermediate-solutions`, `-n`/`--num-solutions <n>`, `-f`/`--free-search`,
`-s`/`--statistics`, `--solver-statistics`, `--compiler-statistics`, `-v`/`--verbose`,
`--verbose-compilation`, `--verbose-solving`, `--time-limit <ms>`, `--solver-time-limit <ms>`,
`-r`/`--random-seed`/`--seed <n>`, `-O0`..`-O5`, `--two-pass`, `--use-gecode`, `--shave`,
`--sac`, `--pre-passes <n>`, `--no-optimize`, `--output-mode <item|dzn|json|checker>`,
`--output-objective`, `--output-time`, `--no-output-comments`, `--output-to-stdout`,
`--non-unique`, `--canonicalize`, `-e`/`--model-check-only`, `--instance-check-only`,
`--model-interface-only`, `--model-types-only`, `--json-stream`, `--debug`, `-Werror`,
`-w`/`--disable-warnings`, `--allow-multiple-assignments`, `-D`/`--cmdline-data <dzn>`,
`--cmdline-json-data <json>`, `--solvers`, `--version`, and workspace `.mzn`, `.dzn` or `.json`
files, either positional or after `-d`/`--data`. Options take their value as a separate argument
(`--time-limit 1000`, as the driver requires). The driver still rejects an option the selected
solver does not support, such as `-f` with Gecode.

Parallel solving (`-p`) is rejected because the build is single-threaded. Options that write files
(`-o`, `--fzn`, `--ozn`, `-c`), read the model from stdin, or change the library paths are not
accepted.

## Errors and limits

Type, syntax, data and assertion errors print MiniZinc's message on stderr and exit with a nonzero
status; the run fails with `MiniZinc exited with status N` and the error line. Errors located in
workspace files are also reported as compiler diagnostics for the editor. An unsatisfiable model
is a successful run that prints `=====UNSATISFIABLE=====`.

The Worker validates the pinned Wasm memory section (512 initial pages, 32768 maximum) and lowers
the maximum to `maxWasmMemoryBytes`; budgets below 32 MiB are rejected before the runtime is
downloaded. Timeouts and Stop terminate the Worker, so a long solve can be cancelled at any time.

## Assets and provenance

The [standalone adapter](standalone-sandbox.md) and the compiler payload ship in
`static/wasm-minizinc/`. Regenerate the payload with `pnpm sync:wasm-minizinc`
or `pnpm prepare:test-assets -- minizinc`. The sync downloads the npm tarball, checks its npm
integrity and SHA-256 from `scripts/wasm-minizinc-assets.lock.json`, verifies
`minizinc.wasm`, `minizinc.data` and `minizinc-worker.js`, and writes deterministic gzip
`.gz.bin` deliveries to `static/wasm-minizinc/`. The Wasm program and data package are unchanged.
The loader is `minizinc-worker.js` with only the package's `postMessage` bridge removed and an ES
module export added. The loader also uses `.gz.bin` so a host that serves JavaScript
as plain text can deliver the pinned bytes without executing them directly. Both the adapter
and Worker verify every decoded asset again before use. The host supplies the complete runtime
from its own asset root.

After a successful sync, the old `minizinc.mjs` is removed only when it is a regular file
that matches the verified loader byte for byte. Local edits and symlinks are preserved.

The npm release carries a registry provenance attestation. Its workflow packages the
`minizinc-compiler-only-wasm32-emscripten` asset of the matching
[libminizinc](https://github.com/MiniZinc/libminizinc) release; the package does not record the
exact Emscripten or solver revisions. MiniZinc and minizinc-js are MPL-2.0. Gecode, Chuffed and
HiGHS are MIT, and COIN-BC (CBC, Clp, Cgl, Osi, CoinUtils) is EPL-2.0. See
`runtimes/wasm-minizinc/THIRD_PARTY_NOTICES.md` and the license files beside it, which are also
delivered with the bundle.
