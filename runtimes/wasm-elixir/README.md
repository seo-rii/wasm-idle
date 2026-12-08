# Eval in WASM

A textarea-based code runner using Popcorn. Type Elixir or Erlang code and run it fully in the browser via WebAssembly.

## Usage

From the repository root:

```bash
pnpm install
mise run dev --example eval-in-wasm
```

or directly from the example directory:

```bash
mix dev
```

and visit [localhost:4000](http://localhost:4000)

The original Popcorn example uses its pthread runtime. When serving that example directly, configure the following response headers:

```
Cross-Origin-Opener-Policy: "same-origin"
Cross-Origin-Embedder-Policy: "require-corp"
```


## wasm-idle usage

The playground runs the vendored Popcorn evaluator on a private-memory AtomVM. On a
JSPI-capable browser, the scheduler yields to the worker event loop while waiting for
messages or timers. An Erlang group leader implements terminal reads and writes for the
evaluator and its child processes. The demo can serve the published files on ordinary
HTTPS. Isolated browsers without JSPI use the bundled pthread VM.

To rebuild the BEAM application and sync the published VM:

```bash
pnpm --dir runtimes/wasm-elixir run bundle
pnpm sync:wasm-elixir
```

To also rebuild the private VM, activate Emscripten 6.0.0 and Erlang/OTP, install CMake
and Ninja, and run `pnpm --dir runtimes/wasm-elixir run vm:jspi` before syncing.
The producer embeds the terminal group leader and writes its VM to `dist/atomvm/`.
Run `pnpm compress:static-runtimes` to prepare static delivery after syncing.

See `UPSTREAM.md` for the exact upstream repository, tag, commit, and vendored dependency layout.
