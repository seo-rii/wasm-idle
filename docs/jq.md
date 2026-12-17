# jq browser execution

`JQ` runs the original jq 1.8.2 command-line program (jqlang/jq, MIT) compiled to WASI, with
its bundled Oniguruma 6.9.10 regular expressions and decNumber arbitrary-precision number
literals. Filters use `.jq` files, with `main.jq` as the default.

The editor file is the filter. Each run executes

```text
jq -f /<activePath> ...programArgs
```

so stdin is jq's JSON input stream, exactly as in `cmd | jq -f main.jq`. jq parses input
incrementally: each complete JSON value typed into the terminal is filtered and printed while
jq waits for more, and EOF ends the stream. The default example reads objects such as
`{"name": "Ada", "scores": [90, 85, 77]}` and prints a summary object for each one.

`programArgs` are jq's own options and input files, for example `-r`, `-c`, `-n`, `-s`,
`--arg name value`, `--argjson`, `--slurpfile`, `--rawfile`, `--args`, `-L /modules` or
`data.json`. Workspace files are visible in a fresh private filesystem rooted at `/`, so input
files, raw files and `import`/`include` module directories can come from the workspace. Writes
are not exported to the editor. `compileArgs` are rejected.

The module's stdout is a terminal-like character device, so jq line-buffers output. The
runtime sets `NO_COLOR=1`, so output is plain JSON by default; pass `-C` to get jq's coloured
output in the terminal.

## Errors and exit status

jq's own messages and exit codes are kept. A nonzero exit fails the run with
`WASM module exited with code N`:

| Status | Cause                                                                   |
| ------ | ----------------------------------------------------------------------- |
| 2      | usage or option error                                                   |
| 3      | compile error in the filter (`jq: 1 compile error`)                     |
| 5      | runtime error (`error(...)`, type errors) or invalid JSON input         |
| N      | `halt_error(N)`; `-e` gives 1 when the last output is `false` or `null` |

## Limits

- There is no home directory, so the default `~/.jq` module path is unavailable; use `-L`.
- The time zone is UTC. `$ENV` and `env` contain only the runtime's variables.
- Values nested more deeply than roughly 5000 levels (jq allows 10000) exceed the browser's
  Wasm call-stack limit and stop the run with a stack-overflow error instead of jq's
  "too deep" message.
- Output limits, timeouts, cancellation and recovery use the existing WASI Wasm lifecycle.
  Preparing only compiles the module and does not run or check the filter.

Serve `static/wasm-jq/` under `runtimeAssets.rootUrl`. The interpreter's byte length and
SHA-256 are verified before execution. The pinned sources, toolchain and build recipe are in
[`runtimes/wasm-jq/`](../runtimes/wasm-jq/README.md). Run `pnpm test:browser:jq` for real
Chromium execution through the page.
