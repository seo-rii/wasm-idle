# Rattle in the browser

Choose **Rattle (research preview)** or open a `.rt` file. The default `main.rt` reads two
signed integers separated by whitespace. Type `20 22`, press Enter and send EOF. The result is
`42`. Monaco uses Rust syntax highlighting. The compiler and standard library are Rattle.

A current Chromium browser with WebAssembly JavaScript Promise Integration (JSPI), module
Workers, Web Crypto and gzip decompression is required. Shared memory and cross-origin isolation
are optional. Allow blob Workers, WebAssembly compilation, the runtime asset origin and
`https://raw.githubusercontent.com`. The first load downloads about 68 MiB. Compilation can take
several minutes. This profile uses up to 836 MiB of Wasm linear memory, plus browser overhead,
compiled code and the read-only toolchain image.

The [upstream research preview](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56)
is unaudited. The loader uses an [unofficial Linux build](https://github.com/oh-meh/rattle-unofficial-build/releases/tag/3237c14-1).
Anthropic has not endorsed the binary. The compiler runs with `--unproved --threads 1` and the
seven bundled library crates. It does not check proofs. This feature is for local experiments.
Never treat successful execution as proof of correctness or run the compiler or its output
directly on the host.

## Browser and SDK behavior

- Each invocation gets a fresh Worker and [Roomette](https://github.com/adrianliechti/roomette/tree/f827406bd6b334b5f9f839999ee579531423978a)
  guest. Roomette's Wasm kernel and CPU execute Linux x86-64 programs locally. No remote
  execution service, guest network adapter, persistent guest disk or host directory is used.
- The compiler reads a SHA-256-verified EROFS image. The guest has 192 MiB of RAM. Linux can
  reserve the output's sparse address table without allocating that much physical memory.
  The guest CPU has a separate 640 MiB Wasm limit, with 4 MiB reserved for translation tables.
- Both the compiler and the program run as an unprivileged guest user. Private sockets carry
  input, stdout, stderr, supervisor messages, compiler diagnostics and the executable. The
  program only inherits descriptors 0 through 2. Terminal text cannot issue Worker commands.
- Use `RATTLE`, the usual `rootUrl` or `rattle.baseUrl`, and `activePath`, `workspaceFiles`,
  `programArgs` and `stdin` from the SDK. Entry paths cannot contain commas, which separate
  crate dependencies. The top-level name `Main` is reserved for compiler output.
- `run(source, true)` compiles without reading stdin or running the program. A sandbox retains one
  successful executable, keyed by entry path, source and workspace contents. Repeated cases can
  use different arguments and input. `clear()` stops the guest. `dispose()` releases the cached
  modules, image and executable. No guest state is shared between tests.
- The default compile limit is 300 seconds. The execution timer starts only after the VM is
  ready to enter the compiled program. Diagnostics are printed on failure. A compiler error
  or nonzero exit resolves to `false`. Cancellation, timeouts and resource limits reject.
- The self-contained ES module `static/wasm-rattle/sandbox.mjs` exports the same sandbox as its
  default export. Consumers using a pinned Git revision can verify the module receipt before
  importing it from a blob. The module embeds receipts for the worker, kernel and all deliveries.
  The asset lock includes the exact bytes and digest for the standalone module.

## Rebuild and test

The repository ships the browser deliveries. No producer tools are needed for a normal page
build. The full producer uses Linux, Node and pnpm from the repo, Go 1.27.4 and
`mkfs.erofs` 1.5 (Debian `erofs-utils` 1.5-1). Set `MKFS_EROFS` for a local tool path.
The optional `RATTLE_TARBALL` and `ROOMETTE_TARBALL` paths replace downloads with local archives.
Every input archive is checked against
[`scripts/wasm-rattle-assets.lock.json`](../../scripts/wasm-rattle-assets.lock.json).

```sh
pnpm install --frozen-lockfile
pnpm run sync:wasm-rattle --check
pnpm run build:publish-deps
pnpm exec vitest run src/lib/sync-wasm-rattle.test.ts src/lib/playground/rattle.test.ts
pnpm run test:browser:rattle
```

The producer takes the unmodified compiler and required `.rti`, `.rtc`, `.rtg` and `.rts`
files from the pinned archive. It materializes the release's `.rts` links, fixes image metadata,
splits the image into 32 MiB chunks and compresses each chunk independently. It builds
Roomette's browser CPU from the pinned source, bounds its memory and bundles the upstream
JavaScript host and Go loader. The two static JavaScript functions normally constructed by Go
are included directly in the Worker. A private message channel keeps the host and guest inside
the same Worker. The kernel is fetched from the pinned upstream revision at runtime.

Omit `--check` to install the rebuilt files. When intentionally updating the producer or adapter, review the source revisions and receipts,
then run `pnpm run sync:wasm-rattle --record` and regenerate the release lock per the
[asset cache guide](../runtime-asset-cache.md#updating-the-release-lock). The producer always
checks the input archives and kernel, including when recording derived outputs. The
`--adapter-only` option rebuilds the SDK module from the existing profile without invoking Go.

## Licenses

Keep `static/wasm-rattle/NOTICE.txt.gz` with the deliveries. It contains all of the compiler's
license and notice files, the Rattle Apache-2.0 license, Roomette and wasm-idle MIT licenses,
and the BSD licenses for Go and golang.org/x/arch. Roomette's externally fetched
[Linux and BusyBox bundle](https://github.com/adrianliechti/roomette/blob/f827406bd6b334b5f9f839999ee579531423978a/bundle/THIRD-PARTY.md)
contains GPLv2 components. The pinned upstream tree provides the
[kernel build recipe, patches and guest tools](https://github.com/adrianliechti/roomette/tree/f827406bd6b334b5f9f839999ee579531423978a/tools/kernel)
and [license](https://github.com/adrianliechti/roomette/blob/f827406bd6b334b5f9f839999ee579531423978a/bundle/LICENSE).
