# Upstream Provenance

This runtime vendors the Popcorn `eval-in-wasm` example source that produced the
browser Elixir `bundle.avm` used by `wasm-idle`.

- Upstream repository: `https://github.com/software-mansion/popcorn.git`
- Upstream tag: `v0.2.2`
- Upstream commit: `c5d8f183a6d61416bf60272bf5ad7ea2215c2a65`
- Vendored source: `examples/eval-in-wasm`
- Vendored build dependency: `popcorn/elixir`

The default VM uses FissionVM revision `6c3208c7b3dbc7dacc35a19f8de1fa80b358ac73`
and Mbed TLS 3.6.3.1. The producer verifies both source archives and applies
`scripts/atomvm-jspi.patch` to the Emscripten port. The private VM uses one BEAM
scheduler and Emscripten JSPI. It embeds `src/wasm_idle_stdio.erl` as a BEAM archive.

The compatibility VM in `static/wasm-elixir/pthread/` is copied from
`@swmansion/popcorn@0.3.3`. Its loader and Wasm module have their own pinned hashes in
`src/lib/playground/wasmElixirPthreadReceipts.js`. Both profiles execute the same application bundle.

To rebuild and publish the static runtime assets:

```bash
pnpm --dir runtimes/wasm-elixir run vm:jspi
pnpm --dir runtimes/wasm-elixir run bundle
pnpm sync:wasm-elixir
pnpm compress:static-runtimes
```
