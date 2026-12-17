# Teal browser execution

`TEAL` (alias `TL`) runs the official single-file Teal compiler, `tl.lua` from the
[`v0.24.8` tag](https://github.com/teal-language/tl/tree/v0.24.8) (MIT), on the bundled
wasm-lua (Wasmoon, Lua 5.4) VM that also runs Lua and Fennel. Source files use `.tl`, with
`main.tl` as the default. The editor uses Lua highlighting; there is no Teal language server.

## How a run works

1. The Lua worker fetches `static/wasm-teal/tl-0.24.8.lua.gz.bin` and checks its size and
   SHA-256, and the size and SHA-256 of the decoded `tl.lua`, against
   `WASM_TEAL_COMPILER_RECEIPT` before evaluating any of it.
2. A first Lua VM loads the unmodified `tl.lua` and calls `tl.new_env` and
   `tl.check_string` on the active file, the way `tl run` does. Syntax errors, type errors
   and warnings are reported as compiler diagnostics (editor markers) and in the terminal in
   the `tl` command-line format. If the check succeeds, `tl.generate` produces the Lua code.
3. A fresh Lua VM loads `tl.lua` again, installs its package loader with `tl.loader()` (as
   `tl run` does) and runs the generated Lua with the terminal's stdin/stdout, `arg` and `...`.

Like `tl run`, **syntax errors and type errors block execution** of a `.tl` file: the
program does not start and the run fails. Warnings (for example unused variables) are
printed and the program still runs. A `.lua` active file is checked in lax mode and only
syntax errors block it, again matching the command-line driver.

## Lua 5.4 compatibility

The compiler targets the VM it runs on: `gen_target = "5.4"` with `gen_compat = "off"`, the
combination `tl` chooses for itself on Lua 5.4. Generated code therefore uses the native 5.4
standard library (`table.unpack`, integer division, `math.maxinteger`, ...) and never needs
the `compat53` rock. `tl.lua` only tries `require("compat53.module")` when it runs on a VM
older than 5.3, so that code path is not taken on Wasmoon. Neither Teal's sources nor its
semantics are patched.

## Programs, input and files

- `io.read`, `io.lines` and `io.stdin` read the terminal, including delayed input and EOF.
- `programArgs` are visible as `arg[1..n]` and as the main chunk's `...`.
- Workspace files are mounted in the working directory. `require("util")` type-checks
  `util.tl` with the program and loads it at run time through Teal's own package loader;
  `.lua` modules load through the normal Lua searchers.
- Runtime errors are reported with the Teal source position (the generator keeps line
  numbers), for example `main.tl:3: boom`, and fail the run. The host Lua traceback, which
  would point into the compiler wrapper, is dropped.

## Limits

- Source debugging is not available for Teal.
- `tlconfig.lua` and `tl` command-line options (`--gen-target`, `--global-env-def`,
  `-l/--require`, warning switches) are not read; the defaults above are used.
- `os.exit` and other process behavior follow the Lua runtime.

## Assets

`scripts/wasm-teal-assets.lock.json` pins the tagged `tl.lua` and `LICENSE` (raw GitHub URLs,
sizes and SHA-256; both are byte-identical to the files in the published
`tl-0.24.8-1.src.rock`) and the delivered `.gz.bin` produced with `gzip -9 -n`.
`pnpm run sync:wasm-teal` verifies the committed files without network access;
`node scripts/sync-wasm-teal.mjs --upstream` downloads the tagged sources and rebuilds them.
Serve `static/wasm-teal/` under `runtimeAssets.rootUrl`, or point
`runtimeAssets.teal.compilerUrl` / `PUBLIC_WASM_TEAL_COMPILER_URL` at the asset, together with
the Lua module URL.

Run `pnpm run test:browser:teal` for the real Chromium test through the playground page.
