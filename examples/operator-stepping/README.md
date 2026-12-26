# Replay one operator at a time

A standalone browser example for C17, C++17 and Python. It uses the same Clang/WASI
host as wasm-idle and the repository's Pyodide distribution. It leaves the default
playground, trace debugger and LLDB session unchanged.

## Run locally

Use the repository's Node and pnpm versions. Check out
[wasm-llvm at dc55944](https://github.com/seo-rii/wasm-llvm/tree/dc5594411413b5a0c5886a2b43a9ecbfdbef0251/artifacts/clang-browser)
next to this repository, or pass its `artifacts/clang-browser` directory as the last
argument to the build. The build verifies the four producer ZIPs by SHA-256,
prepares the runtime files locally and bundles the worker in the ignored `dist/` folder.

From the wasm-idle root, run

```sh
pnpm install
pnpm exec tsc -p packages/core/tsconfig.json
pnpm exec tsc -p packages/llvm-core/tsconfig.json
node examples/operator-stepping/build.mjs ../wasm-llvm/artifacts/clang-browser
python -m http.server 8080 --bind 127.0.0.1 --directory examples/operator-stepping/dist
```

Open [the example](http://127.0.0.1:8080/), enter a complete program and its standard
input, and choose **Record**. Use **Back**, **Next** or the slider to inspect the
recorded values. The C example with input `4` shows `x++` returning 14 and the local
`x` changing to 15. Going back shows the saved value 14. The output pane always shows
the final output. Each run uses a fresh worker that can be stopped and has a 45 second
timeout. Run trusted code only. A worker can access browser APIs and consume resources.

Open [the smoke test](http://127.0.0.1:8080/smoke.html) and wait for **ALL PASS**.
It uses the real browser worker in all three languages and checks stdin, stdout,
Unicode source offsets, evaluation order, short-circuiting, increment results and
previous snapshots.

## How recording works

```js
import { recordClangOperators } from '@wasm-idle/llvm-core/clang';

const result = await recordClangOperators(
    { runtimeBaseUrl, manifest },
    { language: 'C', code, stdin: '4\n', maxSteps: 4000 }
);
for (const step of result.events) {
    console.log(code.slice(step.start, step.end), step.value, step.locals);
}
```

Run the API in a disposable worker with a time limit. See [worker.js](worker.js) for
runtime loading. The shipped Clang emits a filtered JSON AST for the input. The host
selects the definition of `main`, converts byte offsets to UTF-16, inserts typed
helpers around supported expressions, then compiles and links at `-O0`. The program
runs once. The `wasm_idle_step.value(i32, f64)` import carries probe values separately
from stdout. An extra sample preserves the updated local for a postfix increment.
No compiler rebuild is needed. The producer test is
`node --test test/clang-operator-stepping.test.mjs` in wasm-llvm.

Python uses [record.py](record.py) in Pyodide. It wraps selected Python AST nodes,
executes them with the supplied stdin and snapshots the current frame. Its values
are short display strings. All ranges have an exclusive end.

## Limits

- The C-family API takes one file, `C` or `CPP`, up to 48,000 UTF-8 bytes, 1,024
  probe sites and 4 MiB of compiler output. It records direct operations on common
  scalar locals in `main` and simple integer input via `scanf` or `std::cin`.
  Locals reflect observed writes. Indirect writes, helper bodies, aggregates,
  overloaded operators, macros and constant expressions may be skipped or stale.
  The teaching transformation can affect evaluation order, overload resolution
  or compilation. Avoid programs that depend on unspecified order.
- Python records common arithmetic, calls, comparisons, indexing, simple name
  assignments and loop targets. Complex objects are abbreviated. Chained comparisons
  and boolean expressions are recorded as a unit.
- Both record at most 4,000 events by default. The Clang API accepts a limit of
  1–10,000. The program can continue after the trace fills. Check `truncated`.
  Replay never re-executes a statement or reverses external effects.
