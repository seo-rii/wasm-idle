# wasm-bash

Ordinary pages run GNU Bash 5.3 with private WebAssembly memory. JSPI suspends terminal reads
while the worker receives input or EOF. On engines without JSPI, a controlling wasm-idle
service worker delivers live input. Preloaded input works with either transport. Each run
mounts the supplied files in a fresh `/workspace`. Bash builtins, redirection, subshells, command
substitution and builtin pipelines run in the shell. The standalone image contains no external
utilities.

Run `node runtimes/wasm-bash/private/prepare.mjs` to reproduce the private image and both asset
receipts. It verifies the npm release of [GNU Bash for Emscripten](https://github.com/ai-ecoverse/homescoop/tree/main/packages/bash)
and applies `private/jspi.patch` to its bindings. The Wasm binary comes from the verified package.
The browser verifies the compressed assets and expanded bytes before loading the bindings.

## Isolated WASIX profile

This package builds real GNU Bash for WASIX and packages it as a local WEBc asset for the
wasm-idle browser playground. The browser never queries the Wasmer registry at runtime.

Run `pnpm --dir runtimes/wasm-bash build` to download the pinned inputs, compile Bash, and write
the verified bundle to `runtimes/wasm-bash/dist`. The root `sync:wasm-bash` task validates that
bundle before atomically copying it to `static/wasm-bash` and updating the asset fingerprint.
`pnpm --dir runtimes/wasm-bash check` verifies an existing dist without rebuilding it.

The build currently supports Linux x86-64 hosts. End users do not need the build toolchain because
the checked-in browser asset is self-contained.

## Provenance

- Source: `wasix-org/bash` commit `fc8096485478055f4fcf31402004fdd8ff6b72b7`
- Runtime package version: `wasmer/bash@1.0.25`
- WASIX sysroot: `v2024-07-08.1`
- Compiler: WASI SDK 20.0 / LLVM 16.0.0
- Optimizer: Binaryen 108 with upstream `--asyncify --fpcast-emu`, followed by `--strip-debug`
- WEBc builder: Wasmer CLI 7.2.0
- License: GNU GPL version 3 or later

Every archive URL and SHA-256, the final Wasm and WEBc hashes, and the allowed Wasm feature set are
recorded in `runtime-build.json`.

The playground's standalone execution profile uses the Wasmer 0.10.0 bindings and Wasm from
the project's raw-stream SDK release. Its bounded input pipe accepts delayed UTF-8 and closes
the guest descriptor on EOF. Supplying a fixed stdin string selects Wasmer's prebuffered file.
Both profiles run the same GNU Bash WEBc. The SDK and shell use shared Wasm memory and require
an isolated document.

The sync producer checks the npm inputs and the raw-stream SDK assets selected in
`scripts/wasm-bash-assets.lock.json`. It can reuse a matching `static/container-app`
or fetch the exact release from the recorded commit. The container and playground have separate
module bootstraps. The playground keeps the release's Wasmer bindings and provides its own
verified worker and module URLs. The raw pipe implementation and rebuild instructions are in
[the WASIX producer](bridge/README.md).

The bundle contains Bash builtins only. External utilities such as `cat`, `sed`, and `ls` are not
included because the separate coreutils package is not yet bundled.
