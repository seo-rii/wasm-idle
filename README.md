## wasm-idle

![wasm-idle](static/image.jpeg)

Executes C, C++, Objective-C, Objective-C++, Fortran, COBOL, V, Python, Java, Rust, Go, D, Dart, MoonBit, C#, F#, VB.NET, Elixir, Erlang, Prolog,
Gleam, Grain, Perl, Tcl, AWK, Pascal, Forth, J, BQN, Janet, Julia, Nim, Bash, ClojureScript, ReScript, OCaml, JavaScript, CoffeeScript, TypeScript,
AssemblyScript, WAT, WASM, Lua, Fennel, Zig, Scheme, Ruby, Haskell, R, Octave, SQLite, DuckDB,
PostgreSQL, and PHP code.

Experimental LFortran execution is available separately from f2c Fortran; see
[the LFortran consumer contract and local setup](docs/lfortran.md).

Lean 4 runs the upstream `lean --run` interpreter in the browser; see
[Lean 4 browser execution](docs/lean4.md).

V runs the real V 0.5.2 compiler in the browser and compiles its C output with the shared
llvm-core Clang host; see [the V browser integration](docs/v-browser.md).

The browser-side C-family host is provided by [`@wasm-idle/llvm-core`](packages/llvm-core).
Compiler source pins, patches, and reproducible asset builds live in
[`seo-rii/wasm-llvm`](https://github.com/seo-rii/wasm-llvm); wasm-idle loads the generated
artifacts from external URLs instead of embedding them in npm packages.

For C, C++ and Python, select **Operator** next to **Debug** to
[step through recorded expressions](docs/operator-stepping.md) in the editor.

The optional [`wasm-idle/container` entry](docs/container-website.md#sharing-the-execution-host)
shares the language/terminal owner, Bash/Clang setup, cancellation, and workspace synchronization
between browser applications. Hosts provide their Worker entry and pinned assets; UI and account
storage remain application-owned. Install `@wasm-idle/container` alongside wasm-idle to use it.

Verified downloads can be retained across reloads using a version-pinned, capacity-bounded
CacheStorage/IndexedDB cache. See [persistent asset cache configuration and coverage](docs/runtime-asset-cache.md)
for global/per-call opt-out, cleanup and prefetch APIs.

## License

The [MIT license](./LICENSE) covers the original wasm-idle application and SDK code.
Bundled compilers, interpreters, libraries, fonts, and vendored source retain their upstream
licenses. See the [third-party notices](./static/THIRD_PARTY_NOTICES.md) before redistributing
runtime assets or hosting your own playground.

## Getting started

You need Node.js `^22.22.2`, `^24.15.0`, or `>=26.0.0`, and pnpm 12.9.1. These come from the root
`package.json` `engines` and `packageManager` fields, and `.npmrc` sets `engine-strict=true`.
`.tool-versions` pins Node.js 24.20.0 for asdf/mise.

```bash
pnpm install
pnpm dev
```

When importing the published `wasm-idle` package in a Vite 8 app, set
`optimizeDeps: { exclude: ['wasm-idle'] }` in the Vite configuration so its worker
imports go through Vite's worker transform during development.

The default demo document at `http://localhost:5173/wasm-idle/` is served without COOP or COEP.
On JSPI-capable browsers, the C family, COBOL, D, V, Zig, TinyGo, Python, Hy, C3, Nim, Grain, Fortran (f2c),
LFortran, Go, Java, Lua, Fennel, Ruby, GolfScript, R, Lean 4, raw Wasm, WAT, AssemblyScript
and the bundled WASI interpreters (including Wren)
accept live terminal input and EOF through worker messages. Elixir and Erlang run a single-threaded AtomVM with an OTP group
leader that routes standard I/O to the terminal. These paths also work with the service worker disabled.
The Rust compiler runs its helper tasks cooperatively in a worker with private memory. It builds
WASIp1, WASIp2 and WASIp3 programs. WASIp1 programs and WASIp2 CLI components accept live input.
The interactive terminal runs GNU Bash with Readline in the selected workspace directory.
It supports BusyBox pipelines, file redirection, `clang`, launching a WASI executable with
`./a.out`, and explicit `wasm-run` commands. The Bash language runner has a per-run
`/workspace` filesystem for scripts. Both use private memory on ordinary JSPI browsers.
Trace debuggers for the C family, Rust, Python, Go, Java, Lua and Ruby accept commands while the
guest is running or paused. The bundled PHP 8.4 runtime reads terminal input over JSPI,
with an Asyncify build available on browsers without JSPI.

GoAWK reads a new line while its interpreter runs and writes output before EOF. The bundled
WebR uses its native R console for `readline()`, `scan()` and `readLines(stdin())`.
In GNU Octave, `input('Value: ', 's')` returns as soon as you press Enter.
Octave’s `fgetl(stdin)` checks one byte past the newline, so a final line needs another byte or terminal EOF (Ctrl+D).
Coq requests command input directly from the document and evaluates it with the original
jsCoq kernel after EOF. The demo service worker connects synchronous terminal reads to the owning sandbox. This covers
JavaScript prompt callbacks, native Python extensions that read file descriptors directly, and static language workers that
read from a blocking byte stream. Scala.js reads successive chunks through its Reader. C#, F#
and VB.NET run in a single-threaded Mono worker with live Console input and output.

In Chromium, programs in 25 public static language workers read input sent after
execution started on a page without cross-origin isolation. The verified languages were AWK,
BQN, C3, ClojureScript, Common Lisp, Coq, Dart, Forth, Gleam, Grain, J, Janet, Julia, LFortran,
Lean 4, Nim, PARI/GP, Pascal, Perl, Picat, Prolog, ReScript, Smalltalk, Tcl and Verilog.

Clangd reads the per-file arguments and working directories in the workspace’s
`compile_commands.json`. When no matching entry exists, it uses the editor’s compiler settings.
Diagnostics, hover and navigation use the project headers. Workspace symbol and reference
requests index unopened source files on demand. The isolated profile also supports clangd’s
threaded background index. The Nim, Grain and COBOL language servers also run on the
ordinary page. The .NET language servers use the same single-threaded profiles as their compilers.

Choose **Open isolated mode** (or visit `/wasm-idle/?isolated=1`) to enable shared memory for threaded tools.
The bundled Lean 4 compiler and language server use private memory and JSPI on the ordinary page.
Lean, Rust, Elixir and Erlang have threaded fallbacks for isolated browsers that lack JSPI. On static hosting
the asset service worker handles this navigation and adds COEP to worker entry scripts so nested pthread workers can start.
For local development or preview, `WASM_IDLE_CROSS_ORIGIN_ISOLATED=1` also enables
the headers server-wide. Other languages retain their runtime-specific input and debug modes.
Prepare the Clang and Dart assets with `pnpm prepare:test-assets -- clang dart`, then run
`pnpm test:browser:jspi` for the non-isolated terminal, trace controls and isolated-mode link.

Most runtime assets are checked in under `static/`. Some compiler payloads are gitignored and must
be prepared locally before those languages can run:

- `pnpm run prepare:test-assets` downloads the pinned Clang (with its matching clangd), OCaml,
  C3, LFortran, Lean 4, and Common Lisp payloads. Pass group names, for example
  `-- clang ocaml`, to prepare only some of them.
- The private LLDB/WAMR profile ships in `static/wasm-debug-private`.
  `pnpm run prepare:wasm-debug-release` installs the legacy shared-memory debugger for isolated browsers.

Other runtimes are refreshed from their producers with the `sync:*` scripts described under
[Monorepo layout](#monorepo-layout).

## Language support policy

wasm-idle language support must run user code through the real language implementation in the
browser, normally via a WebAssembly compiler, interpreter, or runtime. Do not add handwritten
parsers, translators, emulators, or "subset" executors as language support. A language should be
listed only after normal user code runs on that actual runtime and stdin/stdout behavior, or a
documented stdin limitation, is covered by tests.

## C/C++ SIMD

Normal C/C++ runs support `<wasm_simd128.h>` and the SSE through AVX2 intrinsics exposed by
`<immintrin.h>` or `<x86intrin.h>`, using pinned Emscripten 6.0.0 compatibility headers. The SDK
compiler, web playground, Bash `clang` command, and bundled LLVM 22 clangd use the same Wasm SIMD profile.
AVX's 256-bit operations are implemented with pairs of 128-bit Wasm vectors; this does not
enable native x86 assembly. `<x86intrin.h>` provides this same SIMD subset; CPU-specific APIs such as
`__rdtsc` are unsupported. FMA, AVX-512 and other x86-only intrinsics are outside this profile.

The LLDB/WAMR debugger does not support SIMD, so LLDB builds retain their existing scalar target.
Use normal runs for SIMD programs. The compatibility sources, licenses, and immutable source
receipts are maintained by `scripts/sync-clang-simd-headers.mjs`.

## Compiler options

Expand **Compile options** in the playground to configure each language independently. Settings
are saved with the workspace and included in shared links and JSON backups. C and C++ expose
optimization (`-O0` through `-O3`, `-Os`, `-Oz`), warning levels, warnings as errors, pedantic
diagnostics, and GNU extensions. C supports C89 through C23 and the C2y draft; C++ supports C++98
through the C++26 draft. The selected C-family flags also configure clangd, so definitions,
include paths, warnings, and explicit standard overrides agree with execution.

The C++ playground, SDK and clangd define `_LIBCPP_REMOVE_TRANSITIVE_INCLUDES` by default.
Include the header for each library feature you use. For example, `std::sort` needs
`#include <algorithm>` even if the program already includes `<iostream>`. To restore libc++'s
compatibility includes for the selected standard, add `-U_LIBCPP_REMOVE_TRANSITIVE_INCLUDES`
to the compiler arguments.

| Language                              | Additional compiler arguments                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| C / C++ / Objective-C / Objective-C++ | Clang flags such as `-DVALUE=42 -Iinclude -Wno-unused-variable`                       |
| D                                     | LDC flags such as `-O2 -w -d-version=Example`                                         |
| Zig                                   | `build-exe` flags such as `-O fast`                                                   |
| V                                     | V frontend flags such as `-prod -d example`                                           |
| COBOL                                 | GnuCOBOL flags such as `-Wall -std=cobol2014 -fixed`                                  |
| Haskell                               | GHC flags such as `-O2 -Wall -XGHC2021`; separate program arguments are unavailable   |
| Fortran (`FORTRAN`)                   | Clang flags for generated C, such as `-O2 -w`; these do not configure f2c or LFortran |

Additional arguments follow the C-family selections, allowing explicit overrides. Space-separated
arguments support single/double quotes and backslash escapes without shell expansion. GHC's
string-based runtime rejects empty arguments and arguments containing spaces. The toolbar's
**Program arguments** field passes runtime argv separately, including for C/C++. LLDB builds keep
their required `-O0` and debug information. Rust, Go, and OCaml retain their existing structured
profile, target, and backend controls. See the [Clang manual](https://clang.llvm.org/docs/UsersManual.html)
for the meaning of Clang's compiler flags.

## Support matrix

All execution entries run in the browser through real runtime, compiler, or interpreter
implementations. `Editor support` lists browser LSP/compiler diagnostics when wired; `syntax`
means Monaco syntax highlighting only. C, C++, Objective-C, Objective-C++, V, and
`wasm32-wasip1` Rust use LLDB/WAMR. Java uses parser-based source hooks compiled by the real
javac/TeaVM pipeline, with current-frame local values, array inspection and read-only
primitive/String snapshot expressions. Lua uses the pinned
MobDebug engine in its real VM; Ruby uses CRuby TracePoint and Binding without rewriting user
source. Enabled debugger backends run in the page and its Workers without browser extensions.
JavaScript and TypeScript debugging stays disabled. See
[language debugger details](docs/debugger-language-support.md) for verified operations and
remaining producer requirements.

| Language                          | Browser runtime/compiler                        | Stdin                               | Editor support                      | Debug          |
| --------------------------------- | ----------------------------------------------- | ----------------------------------- | ----------------------------------- | -------------- |
| GNU APL                           | Original GNU APL 2.0 CLI on WASI                | Yes                                 | plain text                          | -              |
| MoonBit                           | Unavailable: MPSL §14 review; compiler retained | Unavailable (local research only)   | plain text                          | -              |
| Coq                               | Original jsCoq 0.17.1 / Coq 8.17.1 kernel       | Coq commands at EOF                 | plain text                          | -              |
| Smalltalk (Amber)                 | Amber 0.32.0 compiler and JavaScript VM         | Yes                                 | plain text                          | -              |
| Dart                              | Official Dart 3.14 DDC / WebAssembly compiler   | Yes                                 | Monaco Dart syntax                  | -              |
| Standard ML                       | Original HaMLet 2.0.1 / MLton WASI              | Yes                                 | plain text                          | -              |
| Verilog                           | Icarus Verilog 14.0-devel / WebAssembly         | Yes                                 | plain text                          | -              |
| bc                                | Gavin Howard bc 7.0.3 / WASI                    | Yes (read())                        | plain text                          | -              |
| Uiua                              | Uiua 0.19.1 / WASI                              | Yes                                 | plain text                          | -              |
| sed                               | BusyBox 1.37.0 sed applet on WASI               | Yes                                 | plain text                          | -              |
| jq                                | jq 1.8.2 (with Oniguruma) / WASI                | Yes (JSON input stream)             | plain text                          | -              |
| Picat                             | Official Picat WebAssembly playground VM        | Yes                                 | plain text                          | -              |
| Rattle                            | Rattle 3237c14 preview on Roomette Linux/Wasm   | Yes (JSPI)                          | Rust syntax highlighting            | -              |
| Blood                             | Blood 0.0.23 (WASI) + LLVM/Clang                | Yes                                 | Rust syntax highlighting            | -              |
| MiniZinc                          | Official MiniZinc 2.11.0 / minizinc-js Wasm     | Data file (stdin.dzn/stdin.json)    | plain text + compiler diagnostics   | -              |
| PARI/GP                           | Official PARI/GP 2.19.0 Emscripten wasm32       | Yes                                 | plain text                          | -              |
| Wren                              | Upstream Wren 0.4.0 VM on WASI                  | Yes                                 | plain text                          | -              |
| Squirrel                          | Squirrel 3.2 VM on WASI                         | Yes                                 | C++ syntax                          | -              |
| GolfScript                        | Original GolfScript interpreter on Ruby/WASI    | Yes                                 | plain text                          | -              |
| APECode                           | Original APECode interpreter on Pyodide         | Yes                                 | plain text                          | -              |
| LOLCODE 1.3                       | Original lci 1.3 interpreter on WASI            | Yes                                 | plain text                          | -              |
| UHMLANG (엄준식)                  | Original Umjunsik Go interpreter on WASI        | Yes                                 | plain text                          | -              |
| Aheui                             | rpaheui 1.2.5 on Pyodide                        | Yes                                 | plain text                          | -              |
| Malbolge                          | Ben Olmstead Malbolge on WASI                   | Yes                                 | plain text                          | -              |
| Whitespace                        | koturn/Whitespace 0.3 on WASI                   | Yes                                 | plain text                          | -              |
| C3                                | C3 0.8.5_1 + LLVM/lld WASM (byte ABI)           | Yes                                 | c3-lsp                              | -              |
| C                                 | @wasm-idle/llvm-core / Clang WASI               | Yes                                 | clangd                              | Trace / LLDB   |
| C++                               | @wasm-idle/llvm-core / Clang WASI               | Yes                                 | clangd                              | Trace / LLDB   |
| Objective-C                       | GNUstep libobjc2 + @wasm-idle/llvm-core         | Yes                                 | clangd                              | Trace / LLDB   |
| Objective-C++                     | GNUstep libobjc2 + @wasm-idle/llvm-core         | Yes                                 | clangd                              | Trace / LLDB   |
| Python                            | Pyodide                                         | Yes                                 | Python LSP                          | Trace          |
| Befunge-93                        | Chris Pressey Befunge-93 on WASI                | Yes                                 | plain text                          | -              |
| Brainfuck                         | susam/bfc on WASI                               | Yes                                 | plain text                          | -              |
| Hy                                | Hy 1.3.1 on Pyodide                             | Yes                                 | syntax                              | -              |
| Coconut                           | Coconut 3.3.1 on Pyodide                        | Yes                                 | syntax + compiler diagnostics       | -              |
| Java                              | TeaVM                                           | Yes                                 | javacs LSP (TeaVM)                  | Trace (source) |
| Rust                              | wasm-rust / browser rustc                       | Yes                                 | rustc diagnostics                   | Trace / LLDB   |
| Go                                | wasm-go / browser Go compiler                   | Yes                                 | compiler diagnostics                | Trace          |
| D                                 | wasm-d                                          | Yes                                 | syntax                              | -              |
| C#                                | wasm-dotnet                                     | Yes                                 | compiler diagnostics                | -              |
| F#                                | wasm-dotnet                                     | Yes                                 | compiler diagnostics                | -              |
| VB.NET                            | wasm-dotnet                                     | Yes                                 | compiler diagnostics                | -              |
| Elixir                            | AtomVM / Popcorn                                | Yes                                 | syntax                              | -              |
| Erlang                            | AtomVM / Popcorn                                | Yes                                 | syntax                              | -              |
| Prolog                            | SWI-Prolog WASM worker                          | Yes                                 | syntax                              | -              |
| Scala 3 / Scala.js (experimental) | Real Scala 3 browser compiler + Scala.js linker | Interactive or preloaded            | Scala syntax + compiler diagnostics | -              |
| Gleam                             | Gleam precompiled browser runtime               | Yes                                 | compiler diagnostics                | -              |
| Grain                             | Grain 0.7.2 js_of_ocaml compiler + WASI         | Yes                                 | Grain LSP                           | -              |
| Perl                              | Perl WASM worker                                | Yes                                 | syntax                              | -              |
| Tcl                               | Wacl Tcl WASM worker                            | Yes                                 | syntax                              | -              |
| AWK                               | GoAWK WASM worker                               | Yes                                 | syntax                              | -              |
| Pascal                            | pas2js worker                                   | Yes                                 | syntax                              | -              |
| Forth                             | WAForth WASM worker                             | Yes                                 | forth-lsp                           | -              |
| J                                 | J playground WASM worker                        | Yes                                 | syntax                              | -              |
| BQN                               | CBQN WASM worker                                | Yes                                 | syntax                              | -              |
| Janet                             | Janet VM WASM worker                            | Yes                                 | syntax                              | -              |
| Julia                             | Julia 1.3.0-DEV.560 legacy WASM worker          | Yes                                 | syntax                              | -              |
| Nim                               | Nim 2.2.4 WASM + clang/lld WASM                 | Yes                                 | Nim LSP                             | -              |
| Bash                              | GNU Bash / JSPI or Wasmer WASIX                 | Yes                                 | Bash LSP                            | -              |
| ClojureScript                     | cljs.js self-hosted compiler                    | Yes                                 | syntax                              | -              |
| PureScript                        | PureScript 0.15.16 (WASI) + QuickJS             | Yes (Judge)                         | Haskell syntax highlighting         | -              |
| ReScript                          | ReScript 12.3.1 compiler (js_of_ocaml)          | Yes                                 | ReScript LSP + types                | -              |
| TinyGo                            | wasm-tinygo                                     | Yes                                 | syntax                              | -              |
| OCaml                             | wasm-of-js-of-ocaml / js_of_ocaml               | Yes                                 | syntax                              | -              |
| CoffeeScript                      | CoffeeScript 2.7.0 + JavaScript                 | Yes                                 | syntax + compiler diagnostics       | -              |
| JavaScript                        | wasm-typescript / TypeScript service            | Yes                                 | TypeScript LSP                      | -              |
| TypeScript                        | wasm-typescript / TypeScript service            | Yes                                 | TypeScript LSP                      | -              |
| AssemblyScript                    | AssemblyScript compiler                         | Yes                                 | AssemblyScript LSP                  | -              |
| WAT                               | WABT                                            | Yes                                 | WAT LSP                             | -              |
| WASM                              | Browser WebAssembly + WASI shim                 | Yes                                 | syntax                              | -              |
| Lua                               | Wasmoon                                         | Yes                                 | syntax                              | MobDebug       |
| Fennel                            | fennel.lua on Wasmoon                           | Yes                                 | Fennel LSP                          | -              |
| Teal                              | tl.lua on Wasmoon                               | Yes                                 | syntax                              | -              |
| Zig                               | zig_small.wasm                                  | Yes                                 | syntax                              | LLDB           |
| Scheme                            | Puppy Scheme / wasm-lisp                        | Yes                                 | syntax                              | -              |
| Common Lisp                       | ECL 26.5.5 (Embeddable Common-Lisp) WASM        | Yes                                 | syntax                              | -              |
| Ruby                              | CRuby WASI                                      | Yes                                 | syntax                              | TracePoint     |
| Haskell                           | ghc-in-browser                                  | Yes                                 | syntax                              | -              |
| LFortran                          | LFortran LLVM evaluator (experimental)          | Yes                                 | compiler diagnostics                | -              |
| Lean 4                            | Lean 4.34.1 lean --run (Emscripten)             | Yes                                 | Lean LSP (Init)                     | -              |
| Fortran                           | f2c + @wasm-idle/llvm-core                      | Yes                                 | Fortran LSP                         | -              |
| COBOL                             | GnuCOBOL 3.2 + @wasm-idle/llvm-core             | Yes                                 | SuperBOL OSS LSP                    | -              |
| V                                 | V 0.5.2 + @wasm-idle/llvm-core                  | Yes                                 | v-analyzer LSP                      | LLDB           |
| R                                 | WebR                                            | Yes                                 | syntax                              | -              |
| Octave                            | wasm-octave                                     | Yes                                 | syntax                              | -              |
| DuckDB                            | DuckDB-Wasm                                     | Files                               | DuckDB LSP                          | -              |
| SQLite                            | sql.js                                          | n/a                                 | syntax                              | -              |
| GraphQL                           | graphql-js 17.0.2 / browser Worker              | Buffered JSON; EOF before execution | GraphQL LSP + execution diagnostics | -              |
| PostgreSQL                        | PostgreSQL 18 / PGlite                          | Files                               | syntax                              | -              |
| PHP                               | PHP 8.4 / php-wasm                              | Yes                                 | PHPantom LSP                        | -              |

## Browser LLDB debug runtime

Normal execution still compiles and instantiates the user module with the browser WebAssembly
engine and the existing WASI host. C, C++, Objective-C, Objective-C++, V, Zig, and
`wasm32-wasip1` Rust debug sessions use a separate, lazy-loaded path:

```text
Monaco / debug UI
  ↕ DAP over a MessagePort
LLDB worker (ProcessWasm + DWARF)
  ↕ GDB RSP over a separate MessagePort
WAMR target worker (classic interpreter + source-debug stub)
  ↕
program.wasm + embedded DWARF + WASI
```

The compiler writes stable `/workspace/...` paths and embedded DWARF at `-O0`. The target is loaded
before LLDB attaches; breakpoints and `configurationDone` are completed before WAMR starts the
guest. Program output, input, lifecycle control, DAP, and RSP use separate logical streams.
Breakpoints are retained per source path, so switching between C/C++ workspace files does not leak
line numbers into another file and changes made while compilation is in flight are applied when the
debug target connects.
`@wasm-idle/debug` remains a code-only UI/adapter package, while
`@wasm-idle/llvm-core/debug` owns the browser session and `wasm-llvm` owns the pinned LLDB/WAMR
producers and binary manifests.

On JSPI browsers, LLDB and WAMR run in separate ordinary workers. Each native
runtime schedules its own helper instances against private linear memory. DAP, GDB RSP
and target stdin travel over separate message ports. A WAMR interpreter checkpoint lets
the debugger interrupt a compute-bound program. The default page needs no COEP header.
The isolated page also prefers JSPI. Use `?isolated=1&debugger=shared` to select the shared-ring debugger.

Debug sessions load the manifest on demand and verify its release receipt before parsing it.
The private profile verifies two module factories and two Wasm modules. The shared profile
also verifies its two pthread worker scripts. Custom runtimes require an explicit manifest
SHA-256. Workers receive the verified executable bytes before launch. For Blob-backed ES modules
and pthread assets, `script-src`, `worker-src`, and `connect-src` must permit `blob:`.
Clean Pages builds fetch the exact pinned producer revision and
manifest receipt through the shared release profile before the application build. The deployment
refuses publication when any logical LLDB/WAMR asset is missing or mismatched after re-verifying
raw or compressed logical bytes. If transactional publication cannot safely restore or identify an
owned generation, its `.wasm-debug.next-*` and `.wasm-debug.previous-*` recovery artifacts are
preserved for operator inspection. Later synchronization and the final Pages verifier fail closed
until those artifacts (or a leftover `.wasm-debug.sync.lock*`) are manually inspected and resolved;
they are never silently deleted or published. This build-time preparation does not change lazy browser loading:
clients fetch the debugger payload only when a supported debug session starts. If the LLDB manifest
is absent, invalid, or does not advertise
the required breakpoint/step/stack/local capabilities, the
playground labels that run as a trace fallback and keeps the existing instrumentation debugger
available. LLDB-designated browser fixtures reject trace fallback, while a separate missing-asset
fixture qualifies the pre-session trace alternative. Build and verify both producers
using [`producer/lldb-browser`](../wasm-llvm/producer/lldb-browser) and
[`producer/wamr-browser`](../wasm-llvm/producer/wamr-browser), then assemble them with the Clang
release:

Stable v1 is release-qualified on 64-bit desktop Chromium on Linux. It supports one active debug
session for `wasm32-wasi` Preview 1 C/C++ and `wasm32-wasip1` Rust artifacts produced by the
pinned toolchains at `-O0` with embedded DWARF. Debug starts a new, single-threaded WAMR classic
interpreter instance; it does not attach to a browser-engine run or preserve that run's live state,
and runtime-specific behavior can differ. Trace fallback is selected only before an LLDB session is
established; an LLDB or WAMR failure ends that session instead of silently changing debugger
semantics.

The legacy shared-ring v2 profile is qualified on 64-bit desktop Chromium on Linux with a
cross-origin-isolated deployment, one active session, pinned C/C++ and `wasm32-wasip1` Rust
producer artifacts at `-O0` with embedded DWARF, and a new WAMR debug execution rather than an
attachment to an existing browser-engine run. DAP is an internal product protocol boundary; v2
does not claim compatibility with arbitrary third-party DAP clients or arbitrary externally
produced Wasm/DWARF artifacts.

In the shared-ring profile, pause can time out while WAMR is blocked in a
synchronous host call. In particular, a synchronous WAMR stdin read may time out instead of
producing an inspectable pause. After that explicit timeout, **Stop Debug** still performs bounded
Worker cleanup and permits a fresh debug execution; the session never remains indefinitely pending.

Stable v2 adds bounded variable-path watches and a paused-target memory inspector.
Watch fallback accepts identifiers, nested fields, and non-negative indexes without enabling general
expression evaluation. The memory panel can select a variable's DAP `memoryReference`, reads at most
256 bytes per request, pages by the selected byte count, renders hexadecimal/ASCII data and unreadable
bytes as `??`, and discards a response when the target resumes or the selected frame changes. While
paused, it also accepts 1–256 two-digit hexadecimal bytes for a raw target-memory write and refreshes
the displayed range after a successful write. This edits memory only; it does not provide typed
`setVariable` semantics, validate that a value is safe for the guest, or preserve the mutation after
restart. The complete UI write path is qualified in real Chromium with `wasm32-wasi` C/C++ and
`wasm32-wasip1` Rust programs.
While paused, the same panel can install one session-scoped LLDB data breakpoint over a 1–256 byte
memory range. The browser gate qualifies `wasm32-wasi` C write, C++ read/write, and
`wasm32-wasip1` Rust read access. Setting a new data breakpoint replaces the previous set, and
**Clear** sends an empty replacement set to the target. Its opaque DAP data ID is never persisted
across restart or a new debug execution. Because WAMR reports a completed memory access, the stopped
source location can be the next executable line after the watched instruction.
If a replacement or clear request times out, is rejected, or returns malformed DAP data, the debug
execution stops and disposes both Workers so the UI cannot continue with an uncertain watchpoint
set; **Restart Debug** then starts a clean execution. A successful but unverified replacement remains
nonfatal and is reported as unverified.
The Chromium qualification includes an indexed one-byte watched subrange that overlaps a four-byte scalar store.
LLDB uses modify semantics for write mode: a write data breakpoint stops when at least one watched byte changes;
a same-value store is reported by WAMR but automatically resumed by LLDB.
Data breakpoints cover scalar classic-interpreter loads and stores only.
Bulk-memory operations and host-side memory writes do not trigger data breakpoints; guest threads
and memories outside the supported linear-memory configuration remain out of scope. Trace fallback
does not advertise or emulate data breakpoints.
The v2 **Restart Debug** action fully disposes the active LLDB and WAMR Workers, waits for the old
execution to settle, and launches a fresh debug execution from the current workspace. It does not
preserve target state or advertise the DAP `restart` capability.

Full expression evaluation, conditional/log breakpoints, typed variable mutation through DAP
`setVariable`, DAP in-session restart, standalone terminate, optimized-debug guarantees, C++
exception support, STL pretty-printers, `wasm64`, guest threads, reverse debugging, SIMD,
multi-module guests, and Rust WASI Preview 2/3 debugging remain outside the supported boundary.

```sh
cd ../wasm-llvm
WASM_LLVM_CLANG_ARTIFACT_DIR=/path/to/verified-clang-artifacts \
WASM_LLVM_LLDB_ARTIFACT_DIR=/path/to/lldb-artifacts \
WASM_LLVM_WAMR_ARTIFACT_DIR=/path/to/wamr-artifacts \
pnpm prepare:clang-release

cd ../wasm-idle
WASM_RUST_PRODUCER_OUTPUT_ROOT=/path/to/rust-producer-output \
pnpm --dir runtimes/wasm-rust build:producer
pnpm sync:wasm-rust
pnpm sync:wasm-debug ../wasm-llvm/out/clang-browser
pnpm test:browser:debug:lldb
```

The Clang artifact directory must contain the verified build receipt and its matching raw-input
identities. The producer rejects historical artifacts without that evidence when assembling a new
release. For the already reviewed bundled debugger, use `pnpm prepare:wasm-debug-release` in
`wasm-idle` to install the immutable release selected by the tracked profile.
The browser command uses the qualified preview path; development-server LLDB qualification is
tracked separately.

The synchronized manifest rejects missing hashes, incompatible Clang/LLDB revisions, and stale
worker sidecars. The strict browser test covers real C, C++, and Rust breakpoint, step, output, and
termination paths and rejects trace fallback or a missing debug asset. The Rust producer build is
required for LLDB metadata; the historical split-runtime build intentionally lacks exact compiler
provenance and is rejected instead of starting a potentially incompatible debugger.

### Runtime details

`Package/version base` names the deployed static module or manifest and its producer package,
or the browser-side package/workspace runtime that backs each row. Static ESM entries are page
assets loaded over HTTP on demand, not files embedded in the published npm packages.
`Execution defaults / flags` lists the default
targets and flags wasm-idle applies, plus the public per-run options that change execution.
`Customization` lists the SDK's explicit `runtimeAssets` fields and the matching `PUBLIC_WASM_*`
variables understood by this repository's example page. Published packages do not read environment
variables or import SvelteKit modules.

| Language / IDs                               | Package/version base                                                                                                                                                           | Execution defaults / flags                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Customization                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GNU APL<br>`APL`                             | GNU APL 2.0 (GPL-3.0-or-later), wasi-sdk 33.0                                                                                                                                  | Runs the original GNU APL parser, array evaluator, traditional functions and workspace engine; each execution has a fresh WASI filesystem                                                                                                                                                                                                                                                                                                                                                                                                                               | `runtimeAssets.rootUrl`, `stdin`, `programArgs`, `activePath`, `workspaceFiles`; no native processes, sockets, terminal attributes or optional GUI/database libraries                                                                                                                                                                            |
| MoonBit<br>`MOONBIT`                         | Official v0.10.19+97801ee1b compiler (MoonBit Public Source License), pinned source d4ada10d; matching core 0.1.20261030 (Apache-2.0, original notices retained)               | Unavailable by default pending MPSL §14 service-license review; original compiler and 96 core packages retained for explicit loopback-only local research; compiler payload publication is blocked                                                                                                                                                                                                                                                                                                                                                                      | Source editing and saving remain available; localResearchOnly is a technical research option, not license permission; see docs/moonbit.md for the retained FFI, workspace and limit contract                                                                                                                                                     |
| Coq<br>`COQ`                                 | Byte-pinned jsCoq 0.17.1 with matching Coq 8.17.1 init/coq-base libraries; complete original source and license records                                                        | Genuine Coq proofs, tactics, evaluation and diagnostics; whole source and EOF-delimited stdin files processed by original Put/Load in a fresh Worker                                                                                                                                                                                                                                                                                                                                                                                                                    | rootUrl, stdin, activePath and workspace Load files; .coq page alias preserves V .v association; input commands execute at EOF; JavaScript heap is outside the Wasm linear-memory cap; no unbundled plugins, remote libraries or program/compiler arguments                                                                                      |
| Smalltalk (Amber)<br>`SMALLTALK`             | Original @ambers/lang 0.32.0 and RequireJS 2.3.8 (MIT), pinned offline source archives                                                                                         | Original Amber compiler, chunk importer and kernel in a fresh Worker; classes, methods and collections; explicit or streaming UTF-8 stdin and EOF via host objects                                                                                                                                                                                                                                                                                                                                                                                                      | rootUrl, stdin, programArgs, activePath, text workspace read/file-in; output, workspace and time limits, cancellation; JavaScript heap has no Wasm linear-memory cap; Amber dialect, no native GNU Smalltalk image or OS APIs                                                                                                                    |
| Dart<br>`DART`                               | Official Dart SDK 3.14.0 DartPad release (BSD-3-Clause)                                                                                                                        | Compiles unchanged source with the original DDC in a Wasm Worker, executes with the original Dart web SDK in a fresh Worker; IOOverrides supplies UTF-8 standard streams and exit; supports async, program arguments and workspace Dart imports                                                                                                                                                                                                                                                                                                                         | `runtimeAssets.rootUrl`, `stdin`, `programArgs`, `activePath`, `workspaceFiles`; web language/library semantics, no native filesystem/process/network/FFI, Flutter, DOM or pub dependency downloads                                                                                                                                              |
| Standard ML<br>`SML`                         | Original HaMLet 2.0.1, MLton 20241230 / WASI build                                                                                                                             | Runs the original Standard ML parser, type checker, evaluator and embedded Basis library in a private WASI filesystem; each run starts fresh                                                                                                                                                                                                                                                                                                                                                                                                                            | `runtimeAssets.rootUrl`, `stdin`, `programArgs`, `activePath`, `workspaceFiles`; text execution without native processes or networking                                                                                                                                                                                                           |
| Verilog<br>`VERILOG`                         | Original Icarus Verilog 14.0-devel c7530db / VeriSim ab0ff386 (GPL-2.0-or-later)                                                                                               | Original ivlpp, ivl and vvp compile fresh Verilog source then simulate it inside a private Worker; Verilog 2012 profile with the statically linked standard system tasks; UTF-8 and delayed stdin/stdout, original diagnostics and exit codes                                                                                                                                                                                                                                                                                                                           | `runtimeAssets.rootUrl`, `stdin`, `programArgs`, `activePath`, `workspaceFiles`; .v/.sv sources and include/data files, limits and cancellation; plain-text editor, no native VPI plugins or exported VCD artifacts                                                                                                                              |
| bc<br>`BC`                                   | Original Gavin Howard bc 7.0.3 (BSD-2-Clause), wasi-sdk 33.0 build                                                                                                             | Runs the original arbitrary-precision POSIX bc with GNU extensions; -q -f loads source separately from read() stdin and exits after the script; original math library via -l                                                                                                                                                                                                                                                                                                                                                                                            | `runtimeAssets.rootUrl`, `stdin`, `programArgs`, `activePath`, `workspaceFiles`; interpreter options/files, execution limits, cancellation and fresh private state                                                                                                                                                                               |
| Uiua<br>`UIUA`                               | Original Uiua 0.19.1 (MIT), Rust wasm32-wasip1 build                                                                                                                           | Runs the upstream compiler/interpreter with source-file input, UTF-8 stdin/stdout and original diagnostics; remaining stack values are printed as in the CLI; each execution starts fresh                                                                                                                                                                                                                                                                                                                                                                               | `runtimeAssets.rootUrl`, `stdin`, `programArgs`, `activePath`, `workspaceFiles`; text execution without native FFI, networking, subprocesses or media                                                                                                                                                                                            |
| sed<br>`SED`                                 | BusyBox 1.37.0 (GPL-2.0-only), the pinned reviewed container WASI build                                                                                                        | Runs the original sed applet with -f and the active source file; supports patterns, substitutions, hold space, branching, extended regular expressions and input files; stdin streams to EOF; the upstream WASI profile rejects -i                                                                                                                                                                                                                                                                                                                                      | `runtimeAssets.rootUrl`, `stdin`, `programArgs`, `activePath`, `workspaceFiles`; readonly source snapshots, private per-run filesystem, execution limits and cancellation; prepare compiles the interpreter without executing user source                                                                                                        |
| jq<br>`JQ`                                   | Original jqlang jq 1.8.2 release (MIT) with its bundled Oniguruma 6.9.10 and decNumber, Zig 0.17.1 wasm32-wasi build                                                           | Runs the original jq CLI as jq -f <activePath>; JSON values on stdin stream to the filter as they arrive; original compile/runtime errors and exit codes (3, 5, halt_error); colour off by default via NO_COLOR, -C re-enables it                                                                                                                                                                                                                                                                                                                                       | `runtimeAssets.rootUrl`, `stdin`, `programArgs`, `activePath`, `workspaceFiles`; jq options, --arg/--argjson/--slurpfile/--rawfile, input files and -L module paths from the workspace; execution limits, cancellation and fresh private state                                                                                                   |
| Picat<br>`PICAT`                             | Receipt-pinned official picat-lang.org playground snapshot (experimental, based on 3.9#12); exact producer revision unavailable                                                | Real Picat VM, CP and SAT in a fresh Worker; unchanged source, line/byte stdin and EOF; entry module must be absent or named user_code                                                                                                                                                                                                                                                                                                                                                                                                                                  | runtimeAssets.picat.baseUrl, rootUrl, stdin, activePath and workspace data files; cancellation and bounded Wasm memory; no MIP/SMT, timers, program arguments or ASP pre-transpilation                                                                                                                                                           |
| Rattle<br>`RATTLE`                           | Unofficial Rattle 3237c14 x86-64 build (Apache-2.0) with Roomette f827406 (MIT). SHA-256 pinned, including the Linux kernel from raw.githubusercontent.com.                    | Experimental local compilation with --unproved and one thread, then native ELF execution inside the same WebAssembly guest. Requires JSPI, up to 836 MiB of Wasm memory and about 68 MiB of downloads. Initial compilation can take several minutes.                                                                                                                                                                                                                                                                                                                    | Use runtimeAssets.rattle.baseUrl, rootUrl, streaming stdin, programArgs and workspaceFiles. See [setup and limitations](docs/language-ports/rattle.md).                                                                                                                                                                                          |
| Blood<br>`BLOOD`                             | Official anomalyco/blood 0.0.23 source (MIT) with a small patch, compiled to WASI by the official release. Inputs and outputs are SHA-256 pinned.                              | The upstream compiler emits LLVM IR, then the Clang and LLD of the C/C++ runtime build a WASI program. Needs at least 256 MiB of Wasm memory and downloads about 106 MiB plus Clang and LLD.                                                                                                                                                                                                                                                                                                                                                                            | Use runtimeAssets.blood.baseUrl, runtimeAssets.clang.baseUrl, rootUrl, streaming stdin and workspaceFiles. See [setup and limitations](docs/language-ports/blood.md).                                                                                                                                                                            |
| MiniZinc<br>`MINIZINC`                       | Official minizinc@4.6.0 npm release (MPL-2.0): MiniZinc 2.11.0, Gecode 6.6.0, Chuffed 0.14.0, HiGHS 1.16.0 (MIT), COIN-BC 2.10.13 (EPL-2.0); SHA-256 pinned                    | The real MiniZinc driver flattens the model and solves it with a bundled solver in a fresh Worker; solutions stream as printed, UNSATISFIABLE prints =====UNSATISFIABLE=====, model errors give diagnostics and a nonzero exit; single-threaded, bounded Wasm memory and cancellation                                                                                                                                                                                                                                                                                   | `runtimeAssets.minizinc.baseUrl`, `rootUrl`, `stdin` (JSON object: stdin.json, other text: stdin.dzn, empty: no file), `programArgs` (whitelisted driver options such as `--solver`, `-a`, `--time-limit`), `activePath`, `workspaceFiles`                                                                                                       |
| PARI/GP<br>`PARIGP`                          | Official PARI/GP 2.19.0 Emscripten wasm32 (GPL-2.0-or-later), SHA-256 pinned upstream binaries                                                                                 | Fresh Worker per run executes unchanged GP source through the upstream gp_embedded multiline reader; streaming stdin, EOF, workspace files, errors and cancellation; bounded Wasm memory; plots, external processes and optional database downloads unavailable                                                                                                                                                                                                                                                                                                         | runtimeAssets.parigp.baseUrl, runtimeAssets.rootUrl, stdin, activePath, workspaceFiles; no program arguments                                                                                                                                                                                                                                     |
| Wren<br>`WREN`                               | wren-lang/wren 0.4.0 (4a18fc48, MIT), wasi-sdk 33.0 build                                                                                                                      | Runs the unchanged upstream VM with classes, fibers, closures, random/meta and workspace imports; host io.Stdin exposes blocking readLine/readByte and io.Stdout exposes write/print/flush; synchronous host bindings do not provide the libuv CLI scheduler or its OS modules                                                                                                                                                                                                                                                                                          | `runtimeAssets.rootUrl`, `stdin`, `activePath`, `workspaceFiles`; pinned VM and host receipts, fresh WASI state, timeout/output/workspace limits and cancellation                                                                                                                                                                                |
| Squirrel<br>`SQUIRREL`                       | albertodemichelis/squirrel 3.2 (f92bc298, MIT), wasi-sdk 33.0                                                                                                                  | Original Squirrel VM and standard libraries in a fresh WASI instance; 32-bit integers, 64-bit floats, byte stdin/stdout, workspace dofile and runtime/compiler diagnostics                                                                                                                                                                                                                                                                                                                                                                                              | runtimeAssets.rootUrl, stdin, activePath, workspaceFiles; fixed script argv; execution/output/memory limits and cancellation; OS subprocesses unavailable                                                                                                                                                                                        |
| GolfScript<br>`GOLFSCRIPT`                   | darrenks/golfscript cded5425 (upstream MIT notice), original Ruby source on the bundled Ruby/WASI VM                                                                           | Loads the unchanged GolfScript CLI in a fresh Ruby VM; supports stack operations, arrays, blocks, arbitrary integers, Ruby string interpolation and original -q/-n/-r options; reads stdin to EOF, or accepts argument-array input after --, with original implicit final output                                                                                                                                                                                                                                                                                        | `runtimeAssets.golfscript.interpreterUrl`, `runtimeAssets.rootUrl`, `runtimeAssets.ruby`, `stdin`, `programArgs`, `activePath`, `workspaceFiles`; code-pinned original script, readonly source files, execution limits and cancellation; prepare initializes Ruby without running GolfScript source                                              |
| APECode<br>`APECODE`                         | seo-rii/apecode 0.1.0 (c7ae98d3), original pure Python wheel on Pyodide; upstream has no declared standalone license                                                           | Runs the original parser and state-machine interpreter through run_source; reads numeric test cases to EOF, models rock weights, grippers and built-in states, and writes original result/trace bytes through Python file descriptors; each run creates fresh interpreter state                                                                                                                                                                                                                                                                                         | `runtimeAssets.apecode.baseUrl`, `runtimeAssets.rootUrl`, `stdin`, `activePath`, `workspaceFiles`; code-pinned local wheel; execution timeout, output and workspace limits plus cancellation; prepare loads the interpreter without parsing or running user source                                                                               |
| LOLCODE 1.3<br>`LOLCODE`                     | justinmeza/lci v1.3 (GPL-3.0-or-later), wasi-sdk 33.0 build                                                                                                                    | Runs the unchanged lci lexer, parser and interpreter for LOLCODE 1.3, including functions, loops, arrays, type casts and Unicode string escapes; GIMMEH reads a line and VISIBLE normally adds a newline; each run starts with fresh state                                                                                                                                                                                                                                                                                                                              | `runtimeAssets.rootUrl`, `stdin`, `activePath`, `workspaceFiles`; fixed interpreter argv; prepare compiles the runtime without executing or validating the source                                                                                                                                                                                |
| UHMLANG (엄준식)<br>`UHMLANG`                | rycont/umjunsik-lang e973f9d2 (MIT), Go 1.25.3 WASI build                                                                                                                      | Runs the original Go lexer, parser and evaluator with signed 64-bit arithmetic, variables, jumps and conditional statements; numeric stdin is line based and character output writes Unicode code points; each execution starts with fresh state                                                                                                                                                                                                                                                                                                                        | `runtimeAssets.rootUrl`, `stdin`, `activePath`, `workspaceFiles`; fixed interpreter argv; prepare compiles the runtime without executing or validating the source                                                                                                                                                                                |
| Aheui<br>`AHEUI`                             | aheui/rpaheui 1.2.5 (BSD-2-Clause) on Pyodide 314.0.7; one receipt-verified pure Python wheel                                                                                  | Runs the original rpaheui compiler and interpreter with --no-c --warning-limit=0, 26 stacks, a queue and a port, with Unicode character/integer stdin; normal halt returns its stack value; no handwritten parser or subset executor                                                                                                                                                                                                                                                                                                                                    | `runtimeAssets.rootUrl`, `runtimeAssets.aheui.baseUrl`, `stdin`, `activePath`, `workspaceFiles`; fixed interpreter argv; prepare loads the interpreter without executing source                                                                                                                                                                  |
| Malbolge<br>`MALBOLGE`                       | Original Ben Olmstead interpreter, TryItOnline/malbolge b0869870 (public domain), compiled with WASI SDK 33                                                                    | Runs the original 59049-cell ternary and self-modifying interpreter; source-file input is separate from byte stdin/stdout; EOF stores 59048; requires at least two non-whitespace source bytes                                                                                                                                                                                                                                                                                                                                                                          | `runtimeAssets.rootUrl`, `stdin`, `activePath`, `workspaceFiles`; fixed interpreter argv; prepare compiles the runtime without executing or validating the source                                                                                                                                                                                |
| Whitespace<br>`WHITESPACE`                   | koturn/Whitespace 22a57aab (MIT), compiled with WASI SDK 33                                                                                                                    | Runs the upstream Whitespace 0.3 interpreter with a documented divisor-guard correction, copy/slide, heap, labels, calls and signed 32-bit integers; character/numeric stdin and exact stdout; character EOF is -1; source limit 65535 UTF-8 bytes                                                                                                                                                                                                                                                                                                                      | `runtimeAssets.rootUrl`, `stdin`, `activePath`, `workspaceFiles`; fixed interpreter argv; prepare compiles the runtime without executing or validating the source                                                                                                                                                                                |
| C3<br>`C3`                                   | wasm-llvm/c3-browser: C3 0.8.5_1 / LLVM 22.1.8                                                                                                                                 | Verified c3c and builtin LLD compile real C3 in a fresh browser Worker; UTF-8 env.readByte/env.writeByte ABI and exported main; std::io and WASI unavailable                                                                                                                                                                                                                                                                                                                                                                                                            | `runtimeAssets.c3.baseUrl`, `stdin`, `activePath`, `workspaceFiles`; fixed compiler flags and bounded Wasm memories                                                                                                                                                                                                                              |
| C<br>`C`                                     | @wasm-idle/llvm-core@1.8.0 / Clang 22.1.8 WASI sysroot from the `wasm-llvm` producer                                                                                           | `clang` for `wasm32-wasi`; default `-std=gnu11`; LLDB mode compiles untouched source with embedded DWARF at `-g -O0` and runs it in WAMR; normal runs still use the browser WASI host; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                               | `runtimeAssets.clang.baseUrl`/`loader` or `rootUrl`; `compileArgs`, `programArgs`, `cVersion`, `activePath`, `workspaceFiles`, `debugMode`, `breakpoints`, `pauseOnEntry`                                                                                                                                                                        |
| C++<br>`CPP`                                 | @wasm-idle/llvm-core@1.8.0 / Clang 22.1.8 WASI sysroot from the `wasm-llvm` producer                                                                                           | `clang++` for `wasm32-wasi`; default `-std=gnu++20`; LLDB mode compiles untouched source with embedded DWARF at `-g -O0` and runs it in WAMR; normal runs still use the browser WASI host; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                           | `runtimeAssets.clang.baseUrl`/`loader` or `rootUrl`; `compileArgs`, `programArgs`, `cppVersion`, `activePath`, `workspaceFiles`, `debugMode`, `breakpoints`, `pauseOnEntry`                                                                                                                                                                      |
| Objective-C<br>`OBJC`                        | GNUstep libobjc2 v2.3 assets from the `wasm-llvm` producer + @wasm-idle/llvm-core@1.8.0                                                                                        | `clang -x objective-c -fobjc-runtime=gnustep-2.0 -fblocks` for `wasm32-wasi`; links `libobjc.a`, `libgnustep-base.a`, and `libffi.a` when Foundation is imported; Foundation headers are inlined from `foundation-headers.json`; includes a constructor wrapper for Objective-C class registration; auto-compiles `.m`/`.mm`/`.c` workspace files; trace debug instruments active source and uses wasm-idle controls; supports `stdin` and `programArgs`; large Objective-C assets may be served as gzip-only `.gz` files through the service worker or worker fallback | `runtimeAssets.objectivec.baseUrl`/`libobjcUrl`/`headersUrl`/`libgnustepBaseUrl`/`libgnustepBaseObjectUrl`/`foundationHeadersUrl`/`libffiUrl` or `PUBLIC_WASM_OBJECTIVEC_*`; `runtimeAssets.clang.baseUrl`/`loader` for the clang toolchain; `activePath`, `workspaceFiles`, `compileArgs`, `debug`, `breakpoints`, `pauseOnEntry`               |
| Objective-C++<br>`OBJECTIVECXX`              | Same GNUstep libobjc2 v2.3 + libc++ assets as Objective-C from the `wasm-llvm` producer + @wasm-idle/llvm-core@1.8.0; no extra compiler assets                                 | `clang -x objective-c++ -std=gnu++20 -fobjc-runtime=gnustep-2.0 -fblocks` for `wasm32-wasi` with libc++ headers; active file defaults to `main.mm`; links `libobjc.a` (plus GNUstep Base and `libffi.a` when Foundation is imported); auto-compiles `.mm`/`.m`/`.c` workspace files; supports `stdin`, `programArgs` and active-source trace debugging                                                                                                                                                                                                                  | Shares `runtimeAssets.objectivec` and `runtimeAssets.clang` with Objective-C; `activePath`, `workspaceFiles`, `compileArgs`, `programArgs`                                                                                                                                                                                                       |
| Python<br>`PYTHON3`                          | static ESM `static/pyodide/pyodide.mjs` / pyodide@314.0.7                                                                                                                      | loads `pyodide.mjs`, `pyodide.asm.mjs`, `pyodide.asm.wasm`, and `python_stdlib.zip` from the configured static asset tree on demand; supports `stdin`, workspace files, and trace debugging                                                                                                                                                                                                                                                                                                                                                                             | `runtimeAssets.python.baseUrl`/`loader` or `rootUrl`; `stdin`, `activePath`, `workspaceFiles`, `debug`, `breakpoints`, `pauseOnEntry`, `debugPath`                                                                                                                                                                                               |
| Befunge-93<br>`BEFUNGE93`                    | catseye/Befunge-93 8fe4065c (BSD-3-Clause), compiled with WASI SDK 33                                                                                                          | Runs the original interpreter with an 80 by 25 wrapping playfield, signed 32-bit stack, string mode and self-modifying p/g instructions; character and integer stdin share the WASI terminal; character EOF is -1                                                                                                                                                                                                                                                                                                                                                       | `runtimeAssets.rootUrl`, `stdin`, `activePath`, `workspaceFiles`; fixed quiet argv; prepare compiles the runtime without executing or validating the source                                                                                                                                                                                      |
| Brainfuck<br>`BRAINFUCK`                     | susam/bfc b1b92fc (MIT), compiled with WASI SDK 33                                                                                                                             | Runs the pinned upstream interpreter in a browser Worker with a fresh read-only source filesystem; 30000 wrapping 8-bit cells, UTF-8 byte stdin/stdout, EOF sets the cell to zero                                                                                                                                                                                                                                                                                                                                                                                       | `runtimeAssets.rootUrl`, `stdin`, `activePath`, `workspaceFiles`; fixed interpreter argv; prepare compiles the runtime without executing or validating the source                                                                                                                                                                                |
| Hy<br>`HY`                                   | Hy 1.3.1 + funcparserlib 1.0.1 pure-Python wheels on pyodide@314.0.7                                                                                                           | receipt-verifies the bundled wheels, unpacks them into Pyodide site-packages, and compiles Hy with `hy.compiler.hy_compile`; `(input)`/`(print)` share the Python stdin/stdout bridge; no debugger or automatic package loading                                                                                                                                                                                                                                                                                                                                         | `runtimeAssets.hy.baseUrl` or `PUBLIC_WASM_HY_BASE_URL` plus the Python runtime assets; `stdin`, `activePath`                                                                                                                                                                                                                                    |
| Coconut<br>`COCONUT`                         | Coconut 3.3.1 + pyparsing 2.4.7 pure-Python wheels on pyodide@314.0.7                                                                                                          | receipt-verifies the bundled wheels, unpacks them into Pyodide site-packages, compiles with Coconut's own `coconut.compiler.Compiler` (`--target sys`), and runs the generated Python like a Python program; compile errors print Coconut's report, become editor diagnostics and exit with status 1; no debugger, program arguments or automatic package loading                                                                                                                                                                                                       | `runtimeAssets.coconut.baseUrl` or `PUBLIC_WASM_COCONUT_BASE_URL` plus the Python runtime assets; `stdin`, `activePath`, `workspaceFiles`                                                                                                                                                                                                        |
| Java<br>`JAVA`                               | @wasm-idle/runtime-teavm@0.0.0 / TeaVM compiler assets; javacs 0.2.38 LSP via TeaVM 0.16.0                                                                                     | `compiler.wasm` compiles Java to browser WASM/JS; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `runtimeAssets.java.baseUrl`/`loader` or `rootUrl`; editor: `runtimeAssets.javaLsp.baseUrl`/`assets`                                                                                                                                                                                                                                             |
| Rust<br>`RUST`                               | wasm-rust@0.1.0 / rust-1.99.0-browser-integrated-v1 + integrated LLVM/LLD 22.1.8 from the `wasm-llvm` producer; exact rustc/LLVM provenance is recorded for LLDB compatibility | private rustc with cooperative JSPI helpers or the isolated `wasm32-wasip1-threads` build; default target `wasm32-wasip1`, selectable `wasm32-wasip1`, `wasm32-wasip2`, `wasm32-wasip3`; LLDB mode is currently limited to `wasm32-wasip1` and emits embedded DWARF with `-C debuginfo=2 -C opt-level=0`; normal Preview 1/2/3 execution remains unchanged; supports `stdin` and `programArgs`                                                                                                                                                                          | `runtimeAssets.rust.compilerUrl`, `runtimeAssets.rust.debugModuleUrl`, or `PUBLIC_WASM_RUST_COMPILER_URL`; `rootUrl`, `rustTargetTriple`, `programArgs`, `debugMode`; compiler requests accept `edition`, `crateType`, `extendedTimeout`, `log`, and `onProgress`; runtime manifest controls compiler memory, timeout, and shared workspace size |
| Go<br>`GO`                                   | wasm-go@0.1.0 / go1.26.10                                                                                                                                                      | default target `wasip1/wasm`; selectable `wasip1/wasm`, `wasip2/wasm`, `wasip3/wasm`, `js/wasm`; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                     | `runtimeAssets.go.compilerUrl` or `PUBLIC_WASM_GO_COMPILER_URL`; `goTarget`, `programArgs`                                                                                                                                                                                                                                                       |
| D<br>`D`                                     | wasm-d@0.1.0 / ldc-1.42.0-wasi-smoke                                                                                                                                           | `ldc2 -conf=/toolchain/etc/ldc2.conf -mtriple=wasm32-wasi -c` then `wasm-ld` to WASI preview1; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                       | `runtimeAssets.d.moduleUrl` or `PUBLIC_WASM_D_MODULE_URL`; `activePath`, `programArgs`                                                                                                                                                                                                                                                           |
| C#<br>`CSHARP`                               | wasm-dotnet@0.1.0 / .NET 9.0.16 browser-wasm / Roslyn C# 4.14.0                                                                                                                | `CSharpCompilationOptions(OutputKind.ConsoleApplication)`; `concurrentBuild=false`; target `browser-wasm`; single-threaded interpreter `runtime/csharp-single/` or isolated AOT bundle `runtime/csharp/`; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                            | `runtimeAssets.dotnet.moduleUrl` or `PUBLIC_WASM_DOTNET_MODULE_URL`; `programArgs`, LSP on/off                                                                                                                                                                                                                                                   |
| F#<br>`FSHARP`                               | wasm-dotnet@0.1.0 / .NET 9.0.16 browser-wasm / FCS 43.12.204 / FSharp.Core 10.1.204                                                                                            | `fsc.exe --target:exe --targetprofile:netcore --noframework --simpleresolution --nowin32manifest --debug- --optimize-`; single-threaded interpreter `runtime/fsharp-single/` or isolated AOT bundle `runtime/fsharp/`; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                               | `runtimeAssets.dotnet.moduleUrl` or `PUBLIC_WASM_DOTNET_MODULE_URL`; `programArgs`, LSP on/off                                                                                                                                                                                                                                                   |
| VB.NET<br>`VBNET`                            | wasm-dotnet@0.1.0 / .NET 9.0.16 browser-wasm / Roslyn Visual Basic 4.14.0                                                                                                      | `VisualBasicCompilationOptions(OutputKind.ConsoleApplication)`; `concurrentBuild=false`, `OptionStrict=Off`, `OptionInfer=On`, `OptionExplicit=On`; target `browser-wasm`; single-threaded interpreter `runtime/vbnet-single/` or isolated AOT bundle `runtime/vbnet/`; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                              | `runtimeAssets.dotnet.moduleUrl` or `PUBLIC_WASM_DOTNET_MODULE_URL`; `programArgs`, LSP on/off                                                                                                                                                                                                                                                   |
| Elixir<br>`ELIXIR`                           | wasm-elixir asset bundle / @swmansion/popcorn@0.3.3                                                                                                                            | Popcorn/AtomVM bundle `bundle.avm`; supports `stdin`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `runtimeAssets.elixir.bundleUrl` or `PUBLIC_WASM_ELIXIR_BUNDLE_URL`                                                                                                                                                                                                                                                                              |
| Erlang<br>`ERLANG`                           | wasm-elixir asset bundle / @swmansion/popcorn@0.3.3                                                                                                                            | Popcorn/AtomVM bundle `bundle.avm`; supports `stdin`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `runtimeAssets.erlang.bundleUrl` or `PUBLIC_WASM_ERLANG_BUNDLE_URL`; falls back to Elixir bundle URL                                                                                                                                                                                                                                             |
| Prolog<br>`PROLOG`                           | swipl-wasm@8.2.5 synced into `static/wasm-prolog`                                                                                                                              | static worker runs SWI-Prolog; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `runtimeAssets.prolog.baseUrl`/`runtimeAssets.prolog.workerUrl` or `PUBLIC_WASM_PROLOG_BASE_URL`/`PUBLIC_WASM_PROLOG_WORKER_URL`; `programArgs`, `activePath`, `workspaceFiles`                                                                                                                                                                  |
| Scala 3 / Scala.js (experimental)<br>`SCALA` | pgilliar/scala3-compiler-sjs browser revision 357051c857d4ffd5d1e1bfc9a56f0cbf5943a325; compiler, linker, classpath and runtime IR pinned together                             | Browser compiler emits Scala.js IR; linker emits JavaScript ES modules for a fresh execution Worker; requires WebAssembly JSPI; root `object Main` with `main(args: Array[String])`; interactive stdin through the terminal service worker or preloaded stdin with EOF; Scala.js standard library profile, no JVM-only libraries, macros or arbitrary dependencies                                                                                                                                                                                                      | Program arguments, `workspaceFiles`, interactive or preloaded `stdin`; no debugger or language server                                                                                                                                                                                                                                            |
| Gleam<br>`GLEAM`                             | @live-codes/gleam-precompiled@0.5.0 static worker                                                                                                                              | Gleam worker compiles/runs browser output with source manifest; supports `stdin`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `runtimeAssets.gleam.baseUrl`/`workerUrl`/`manifestUrl` or `PUBLIC_WASM_GLEAM_*`; `programArgs`, `workspaceFiles`                                                                                                                                                                                                                                |
| Grain<br>`GRAIN`                             | grain-lang/grain v0.7.2 release: upstream js_of_ocaml grainc.bc.js + @grain/stdlib 0.7.2 (precompiled .gro)                                                                    | Verified upstream grainc compiles `.gr` workspace files to WASI in a fresh browser Worker; stdio-only WASI host with streaming `stdin`                                                                                                                                                                                                                                                                                                                                                                                                                                  | `runtimeAssets.grain.baseUrl` or `PUBLIC_WASM_GRAIN_BASE_URL`; `stdin`, `programArgs`, `activePath`, `workspaceFiles`; Wasm memory bounded by `limits.maxWasmMemoryBytes`                                                                                                                                                                        |
| Perl<br>`PERL`                               | WebPerl v0.09-beta (webperl_prebuilt_v0.09-beta.zip)                                                                                                                           | host-verifies the manifest, stored assets, logical hashes, and profile-bound one-shot runner before executing `emperl`; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                              | explicit `runtimeAssets.perl.baseUrl`/`workerUrl`/`manifestUrl` overrides require one complete profile-and-runner receipt bundle; URL-only `PUBLIC_WASM_PERL_*` overrides fail closed; `programArgs`, `activePath`, `workspaceFiles`                                                                                                             |
| Tcl<br>`TCL`                                 | Wacl Tcl 2017-05-29 (wacl.zip)                                                                                                                                                 | host-verifies the manifest, stored assets, logical hashes, and profile-bound one-shot runner before executing Wacl Tcl; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                              | bundled mirrors may set `runtimeAssets.tcl.baseUrl`/`workerUrl`/`manifestUrl` or `PUBLIC_WASM_TCL_BASE_URL`/`PUBLIC_WASM_TCL_WORKER_URL`; custom executable bytes require one complete profile-and-runner receipt bundle; `programArgs`, `activePath`, `workspaceFiles`                                                                          |
| AWK<br>`AWK`                                 | GoAWK v1.31.0 / go1.25.3                                                                                                                                                       | GoAWK yields its execution goroutine while waiting for terminal bytes, supports delayed input, EOF and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `runtimeAssets.awk.baseUrl`/`runtimeAssets.awk.workerUrl` or `PUBLIC_WASM_AWK_BASE_URL`/`PUBLIC_WASM_AWK_WORKER_URL`; `programArgs`, `activePath`, `workspaceFiles`                                                                                                                                                                              |
| Pascal<br>`PASCAL`                           | pas2js 3.2.1 (9ac46614dc82)                                                                                                                                                    | static worker compiles with pas2js then runs JS; supports `stdin`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `runtimeAssets.pascal.baseUrl`/`runtimeAssets.pascal.workerUrl` or `PUBLIC_WASM_PASCAL_BASE_URL`/`PUBLIC_WASM_PASCAL_WORKER_URL`; `programArgs`, `activePath`, `workspaceFiles`                                                                                                                                                                  |
| Forth<br>`FORTH`                             | waforth@0.20.1 / static worker                                                                                                                                                 | WAForth worker; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `runtimeAssets.forth.baseUrl`/`runtimeAssets.forth.workerUrl` or `PUBLIC_WASM_FORTH_BASE_URL`/`PUBLIC_WASM_FORTH_WORKER_URL`; `programArgs`, `activePath`, `workspaceFiles`                                                                                                                                                                      |
| J<br>`J`                                     | jsoftware-j-playground static worker                                                                                                                                           | J playground worker; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `runtimeAssets.j.baseUrl`/`runtimeAssets.j.workerUrl` or `PUBLIC_WASM_J_BASE_URL`/`PUBLIC_WASM_J_WORKER_URL`; `programArgs`, `activePath`, `workspaceFiles`                                                                                                                                                                                      |
| BQN<br>`BQN`                                 | CBQN static worker / Emscripten 3.1.8                                                                                                                                          | CBQN worker; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `runtimeAssets.bqn.baseUrl`/`runtimeAssets.bqn.workerUrl` or `PUBLIC_WASM_BQN_BASE_URL`/`PUBLIC_WASM_BQN_WORKER_URL`; `programArgs`, `activePath`, `workspaceFiles`                                                                                                                                                                              |
| Janet<br>`JANET`                             | Janet 1.41.3-dev / Emscripten 3.1.8 opaque vendored bundle                                                                                                                     | host-verifies the manifest, stored assets, logical hashes, and profile-bound one-shot runner before executing the Janet VM; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                          | explicit `runtimeAssets.janet.baseUrl`/`workerUrl`/`manifestUrl` overrides require one complete profile-and-runner receipt bundle; URL-only `PUBLIC_WASM_JANET_*` overrides fail closed; `programArgs`, `activePath`, `workspaceFiles`                                                                                                           |
| Julia<br>`JULIA`                             | @chriskoch/julia-wasm@1.0.4                                                                                                                                                    | host-verifies the manifest, stored assets, logical hashes, and profile-bound one-shot runner before executing the legacy Julia VM; supports `stdin` and `activePath`                                                                                                                                                                                                                                                                                                                                                                                                    | explicit `runtimeAssets.julia.baseUrl`/`workerUrl`/`manifestUrl` overrides require one complete profile-and-runner receipt bundle; URL-only `PUBLIC_WASM_JULIA_*` overrides fail closed; `activePath`                                                                                                                                            |
| Nim<br>`NIM`                                 | Nim 2.2.4 / benagastov Nim-WASM-Compiler with clang/lld WASM                                                                                                                   | host-verifies the manifest, eight stored assets, logical hashes, and profile-bound one-shot runner before compiling Nim to C and linking with clang/lld WASM in a disposable worker; supports `stdin`, `programArgs`, and `activePath`                                                                                                                                                                                                                                                                                                                                  | explicit `runtimeAssets.nim.baseUrl`/`workerUrl`/`manifestUrl` overrides require one complete profile-and-runner receipt bundle; URL-only `PUBLIC_WASM_NIM_*` overrides fail closed; `programArgs`, `activePath`                                                                                                                                 |
| Bash<br>`BASH`                               | @wasm-idle/runtime-bash@0.1.0 / GNU Bash 5.3 with a private JSPI build and receipt-pinned @wasmer/sdk@0.10.0 profile                                                           | ordinary browsers verify the private module factory and GNU Bash Wasm and use JSPI for I/O; the isolated profile verifies the SDK, Wasmer Wasm and WEBc before startup; invokes `bash -c <code> <activePath> ...programArgs` and supports `stdin`, `programArgs`, `activePath`, and `workspaceFiles`                                                                                                                                                                                                                                                                    | `rootUrl` mirrors reuse the bundled profile; explicit `runtimeAssets.bash.baseUrl`/`manifestUrl`/`moduleUrl`/`wasmerWasmUrl`/`webcUrl` overrides require one complete profile; `workerUrl` is rejected; `stdin`, `programArgs`, `activePath`, `workspaceFiles`                                                                                   |
| ClojureScript<br>`CLOJURESCRIPT`             | @wasm-idle/runtime-clojurescript@0.1.0 / ClojureScript 1.12.134                                                                                                                | static worker compiles and evaluates with the official `cljs.js` self-hosted compiler; supports `stdin`, `programArgs`, `activePath`, and `workspaceFiles`                                                                                                                                                                                                                                                                                                                                                                                                              | `runtimeAssets.clojurescript.baseUrl`/`runtimeAssets.clojurescript.workerUrl` or `PUBLIC_WASM_CLOJURESCRIPT_BASE_URL`/`PUBLIC_WASM_CLOJURESCRIPT_WORKER_URL`; `programArgs`, `activePath`, `workspaceFiles`                                                                                                                                      |
| PureScript<br>`PURESCRIPT`                   | PureScript 0.15.16 built from source for WASI with prelude 6.0.2, effect 4.0.0 and console 6.1.0 from registry package set 77.4.1.                                             | Compiles Main.purs and workspace sources locally. QuickJS runs the emitted ES modules and their FFI in an isolated WebAssembly context. Streaming Judge.readLine, readInt and readAll work without shared memory or JSPI.                                                                                                                                                                                                                                                                                                                                               | Use runtimeAssets.purescript.baseUrl, rootUrl, stdin, activePath and workspaceFiles. See [usage and rebuild instructions](docs/language-ports/purescript.md).                                                                                                                                                                                    |
| ReScript<br>`RESCRIPT`                       | upstream ReScript 12.3.1 playground `compiler.js` + `compiler-builtins/cmij.js` + `@rescript/runtime@12.3.1`                                                                   | static worker compiles `Main.res` to CommonJS with the official js_of_ocaml ReScript compiler, then runs it against the upstream stdlib runtime; stdin via `fs.readLineSync(0)`/`fs.readFileSync(0)`; compiler errors/warnings become editor diagnostics; supports `programArgs`                                                                                                                                                                                                                                                                                        | `runtimeAssets.rescript.baseUrl`/`runtimeAssets.rescript.workerUrl` or `PUBLIC_WASM_RESCRIPT_BASE_URL`/`PUBLIC_WASM_RESCRIPT_WORKER_URL`; `programArgs`, `activePath`, `workspaceFiles`                                                                                                                                                          |
| TinyGo<br>`TINYGO`                           | wasm-tinygo@0.0.0 / upstream TinyGo 0.43.0 browser toolchain                                                                                                                   | receipt-verifies and runs upstream `cmd/go` plus TinyGo in a disposable capped Worker; targets `wasip1`; supports `stdin`, `programArgs`, `workspaceFiles`, hosted C++ without exceptions/RTTI, and offline `vendor/modules.txt`                                                                                                                                                                                                                                                                                                                                        | `runtimeAssets.tinygo.moduleUrl`/`assetLoader`; `PUBLIC_WASM_TINYGO_MODULE_URL`, execution/workspace resource limits, `programArgs`                                                                                                                                                                                                              |
| OCaml<br>`OCAML`                             | wasm-of-js-of-ocaml@0.1.0 / js_of_ocaml + wasm_of_ocaml                                                                                                                        | default backend `wasm`; selectable `wasm`, `js`; `ocamlWasmBinaryenMode` `fast`, `full`; supports `stdin`; outer module and manifest are size/SHA-256 verified before use                                                                                                                                                                                                                                                                                                                                                                                               | `runtimeAssets.ocaml.moduleUrl`/`manifestUrl` plus `moduleReceipt`/`manifestReceipt` for a custom generation, or `PUBLIC_WASM_OCAML_*` for a mirror of the bundled generation; `ocamlBackend`                                                                                                                                                    |
| CoffeeScript<br>`COFFEESCRIPT`               | wasm-typescript@0.1.0 / coffeescript@2.7.0                                                                                                                                     | Official CoffeeScript compiler emits JavaScript executed by the existing browser runner; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                             | `runtimeAssets.typescript.coffeeScriptModuleUrl` or `rootUrl`; Node builtin modules share the JavaScript runner's documented browser contract                                                                                                                                                                                                    |
| JavaScript<br>`JAVASCRIPT`                   | wasm-typescript@0.1.0 / @swc/wasm-typescript@1.16.20                                                                                                                           | TypeScript service transpiles JS/TS and runs in browser sandbox; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `runtimeAssets.typescript.moduleUrl`/`libUrl` or `PUBLIC_WASM_TYPESCRIPT_MODULE_URL`                                                                                                                                                                                                                                                             |
| TypeScript<br>`TYPESCRIPT`                   | wasm-typescript@0.1.0 / @swc/wasm-typescript@1.16.20                                                                                                                           | TypeScript service transpiles then runs in browser sandbox; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `runtimeAssets.typescript.moduleUrl`/`libUrl` or `PUBLIC_WASM_TYPESCRIPT_MODULE_URL`                                                                                                                                                                                                                                                             |
| AssemblyScript<br>`ASSEMBLYSCRIPT`           | static ESM `static/wasm-assemblyscript/runtime.mjs` produced from assemblyscript@0.28.20 + @assemblyscript/loader@0.28.20                                                      | `asc <activePath> --outFile module.wasm --runtime incremental --bindings raw --optimize --exportRuntime`; runs the emitted WASM through WASI/browser imports and supports `stdin`                                                                                                                                                                                                                                                                                                                                                                                       | `runtimeAssets.assemblyscript.moduleUrl` or `PUBLIC_WASM_ASSEMBLYSCRIPT_MODULE_URL` or `rootUrl`; `stdin`, `activePath`, `workspaceFiles`                                                                                                                                                                                                        |
| WAT<br>`WAT`                                 | wasm-wat@0.1.0 / wabt@1.0.39                                                                                                                                                   | WABT parses WAT to WASM then runs through WASI shim; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `runtimeAssets.wat.moduleUrl` or `PUBLIC_WASM_WAT_MODULE_URL`; `programArgs`                                                                                                                                                                                                                                                                     |
| WASM<br>`WASM`                               | Browser WebAssembly + @bjorn3/browser_wasi_shim@0.4.2                                                                                                                          | loads provided WASM bytes and executes with WASI preview1 imports; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `programArgs`, `stdin`, `activePath`                                                                                                                                                                                                                                                                                                             |
| Lua<br>`LUA`                                 | wasm-lua@0.1.0 / wasmoon@1.16.0                                                                                                                                                | Wasmoon Lua VM; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `runtimeAssets.lua.moduleUrl` or `PUBLIC_WASM_LUA_MODULE_URL`; `programArgs`                                                                                                                                                                                                                                                                     |
| Fennel<br>`FENNEL`                           | static wasm-fennel `fennel-1.6.1.lua.gz` (official Fennel 1.6.1) on wasm-lua@0.1.0                                                                                             | receipt-verified `fennel.lua` compiler evaluated by the Wasmoon Lua VM; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `runtimeAssets.fennel.compilerUrl` or `PUBLIC_WASM_FENNEL_COMPILER_URL` plus the Lua module URL; `programArgs`                                                                                                                                                                                                                                   |
| Teal<br>`TEAL`                               | static wasm-teal `tl-0.24.8.lua.gz.bin` (official Teal 0.24.8 `tl.lua`) on wasm-lua@0.1.0                                                                                      | receipt-verified `tl.lua` type-checks the program like `tl run` (syntax and type errors block execution, warnings do not) and its generated Lua 5.4 runs on the Wasmoon Lua VM; supports `stdin`, `programArgs` and `require` of workspace `.tl` modules                                                                                                                                                                                                                                                                                                                | `runtimeAssets.teal.compilerUrl` or `PUBLIC_WASM_TEAL_COMPILER_URL` plus the Lua module URL; `programArgs`, `workspaceFiles`                                                                                                                                                                                                                     |
| Zig<br>`ZIG`                                 | Zig 0.17.0 from wasm-llvm / `zig_small.wasm` + `std.tar.gz`                                                                                                                    | native gzip delivery for the full Zig library archive; default target `wasm32-wasi`; Zig compile args are appended; supports `stdin`, `compileArgs`, `programArgs`; LLDB debug emits LLVM bitcode with source metadata, then uses the pinned browser Clang/LLD and WAMR; debug mode fixes the debug/MVP options and rejects compiler argument overrides                                                                                                                                                                                                                 | `runtimeAssets.zig.compilerUrl`/`stdlibUrl` or `PUBLIC_WASM_ZIG_*`; `zigTargetTriple`, `activePath`, `workspaceFiles`, `debugMode`; debug requires receipt-verified URL-based `runtimeAssets.clang` assets and the LLDB runtime                                                                                                                  |
| Scheme<br>`LISP`                             | wasm-lisp@0.1.0 / Puppy Scheme WASM component                                                                                                                                  | receipt-verified Puppy Scheme compiler/runtime; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `runtimeAssets.lisp.{moduleUrl,manifestUrl,manifestFingerprint}` or `PUBLIC_WASM_LISP_{MODULE_URL,MANIFEST_URL,MANIFEST_FINGERPRINT}`; `programArgs`                                                                                                                                                                                             |
| Common Lisp<br>`COMMONLISP`                  | receipt-pinned `wasm-llvm/producer/ecl-browser` ECL 26.5.5 artifacts downloaded into `static/wasm-commonlisp`                                                                  | real upstream ECL bytecode compiler/interpreter LOADs the active file in a fresh Worker; the terminal service worker or shared ring serves READ-LINE/READ with EOF; unhandled conditions print to stderr and fail the run; recursion deeper than the browser call stack (about 150 levels in a Chromium Worker) fails as a stack-overflow error                                                                                                                                                                                                                         | `runtimeAssets.commonlisp.baseUrl` relocates the reviewed bundle; `stdin`, `activePath`, workspace files loadable with `LOAD`, cancellation and Wasm memory limits; no program arguments, native compiler or contrib modules                                                                                                                     |
| Ruby<br>`RUBY`                               | receipt-pinned `static/wasm-ruby` profile produced from @ruby/3.4-wasm-wasi@2.10.1 + @ruby/wasm-wasi@2.10.1                                                                    | host-verifies the manifest, canonical stored module and gzip bytes, and logical WASM before transferring three owned buffers to a no-fetch CRuby 3.4 worker; supports `stdin`, `programArgs`, and workspace files                                                                                                                                                                                                                                                                                                                                                       | `rootUrl` mirrors reuse the bundled profile; explicit `runtimeAssets.ruby` overrides require one complete profile and same-origin canonical paths; URL-only `PUBLIC_WASM_RUBY_*` overrides fail closed; `stdin`, `programArgs`, `workspaceFiles`                                                                                                 |
| Haskell<br>`HASKELL`                         | ghc-in-browser / GHC 9.14.0.20251031 WASI rootfs                                                                                                                               | loads `dyld.mjs`, `rootfs.tar.zst`, `bsdtar.wasm`; `compileArgs` become GHC args, otherwise legacy `args` become GHC args                                                                                                                                                                                                                                                                                                                                                                                                                                               | `runtimeAssets.haskell.moduleUrl`/`rootfsUrl`/`bsdtarUrl`; `mainSoPath`, `searchDirs`, `activePath`, `workspaceFiles`                                                                                                                                                                                                                            |
| LFortran<br>`LFORTRAN`                       | receipt-pinned `wasm-llvm/producer/lfortran-browser` artifacts in `static/wasm-lfortran`                                                                                       | real LFortran 0.65.0-97-gab867a23 LLVM evaluator compiles and executes Emscripten side modules in a fresh Worker; the terminal service worker or shared ring supports delayed READ and EOF; experimental Fortran feature coverage                                                                                                                                                                                                                                                                                                                                       | `runtimeAssets.lfortran.baseUrl` relocates the reviewed bundle; `stdin`, `activePath`, workspace data/include files, cancellation and execution limits; no program arguments or multi-file module build orchestration                                                                                                                            |
| Lean 4<br>`LEAN4`                            | receipt-pinned `wasm-llvm/producer/lean-browser` release downloaded from its immutable commit into `static/wasm-lean4`                                                         | real Lean 4.34.1 frontend and IR interpreter (`lean --run`) built for wasm32 Emscripten with private memory and JSPI or with pthreads; imports the pinned wasm32 `Init` library; supports interactive `getLine` and EOF                                                                                                                                                                                                                                                                                                                                                 | `runtimeAssets.lean4.baseUrl` relocates the reviewed bundle; `stdin`, program arguments, `activePath`, cancellation and execution limits; single-file programs importing `Init` only (no `Std`/`Lean` imports or Lake packages)                                                                                                                  |
| Fortran<br>`FORTRAN`                         | Netlib f2c 2022-09-09 + `@cowasm/f2c 1.0.0` libf2c + @wasm-idle/llvm-core@1.8.0                                                                                                | runs `f2c.wasm` in WASI, compiles generated C with the llvm-core Clang host, links `libf2c.a`, then executes the resulting WASI module with `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                   | `runtimeAssets.fortran.baseUrl`/`f2cWasmUrl`/`libf2cUrl`/`f2cHeaderUrl`/`analyzerUrl` or `PUBLIC_WASM_FORTRAN_*`; `runtimeAssets.clang.baseUrl`/`loader` for the C backend; `activePath`, `workspaceFiles`, `compileArgs`                                                                                                                        |
| COBOL<br>`COBOL`                             | GnuCOBOL 3.2 + GMP 6.3.0 assets from the `wasm-llvm` producer + @wasm-idle/llvm-core@1.8.0                                                                                     | native gzip delivery for the frontend Wasm and filesystem tar assets; translates free-format COBOL with the real GnuCOBOL `cobc` frontend, compiles the generated C with the llvm-core Clang host, links libcob/GMP, and executes the resulting WASI module with `stdin` and `programArgs`                                                                                                                                                                                                                                                                              | `runtimeAssets.cobol.baseUrl` or `PUBLIC_WASM_COBOL_BASE_URL`; `runtimeAssets.clang.baseUrl`/`loader` for the C backend; `activePath`, `workspaceFiles`, `compileArgs`                                                                                                                                                                           |
| V<br>`V`                                     | V 0.5.2 compiler, vlib and WASI C sysroot assets from the `wasm-llvm` producer + @wasm-idle/llvm-core@1.8.0                                                                    | native gzip delivery for the compiler Wasm and filesystem tar assets; translates V to C with the real V compiler (built from the upstream `vc` bootstrap for WASI), compiles the generated C with the llvm-core Clang host, and executes the resulting WASI module with `stdin` and `programArgs`                                                                                                                                                                                                                                                                       | `runtimeAssets.v.baseUrl` or `PUBLIC_WASM_V_BASE_URL`; `runtimeAssets.clang.baseUrl`/`loader` for the C backend; `activePath`, `workspaceFiles`, `compileArgs`                                                                                                                                                                                   |
| R<br>`R`                                     | versioned static `static/webr/<hash>/webr.js` / webr@0.6.0                                                                                                                     | loads the browser ESM entry `webr.js` and its WebR runtime files from the configured static asset tree on demand; the bundled profile streams the native R console through JSPI and supports `programArgs` and workspace files                                                                                                                                                                                                                                                                                                                                          | `runtimeAssets.r.baseUrl` or `PUBLIC_WASM_R_BASE_URL`; `stdin`, `programArgs`, `activePath`, `workspaceFiles`                                                                                                                                                                                                                                    |
| Octave<br>`OCTAVE`                           | Octave 10.3.0 (octave-10.3.0-pl5321h996e327_3.tar.bz2)                                                                                                                         | Octave CLI Emscripten worker; supports `stdin` and `programArgs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `runtimeAssets.octave.baseUrl`/`workerUrl`/`manifestUrl` or `PUBLIC_WASM_OCTAVE_*`                                                                                                                                                                                                                                                               |
| DuckDB<br>`DUCKDB`                           | @duckdb/duckdb-wasm@1.33.1-dev57.0 JavaScript SDK with MVP/EH builds of DuckDB-Wasm using the Apache Arrow #44715 backport                                                     | selects the best DuckDB-Wasm MVP/EH bundle on demand and creates a fresh in-memory database per run; `stdin` is registered as `stdin.txt` and `/dev/stdin` rather than terminal stdin                                                                                                                                                                                                                                                                                                                                                                                   | `runtimeAssets.duckdb.moduleUrl` or `PUBLIC_WASM_DUCKDB_MODULE_URL` or `rootUrl`; `stdin`, `activePath`, `workspaceFiles`                                                                                                                                                                                                                        |
| SQLite<br>`SQLITE`                           | static ESM `static/wasm-sqlite/runtime.mjs` produced from sql.js@1.15.1                                                                                                        | sql.js loads `sql-wasm.wasm` on demand and executes SQL in a fresh in-memory database; terminal stdin is not applicable                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `runtimeAssets.sqlite.moduleUrl`/`wasmUrl` or `PUBLIC_WASM_SQLITE_MODULE_URL`/`PUBLIC_WASM_SQLITE_WASM_URL` or `rootUrl`; `workspaceFiles`                                                                                                                                                                                                       |
| GraphQL<br>`GRAPHQL`                         | self-contained static Worker built from graphql@17.0.2                                                                                                                         | the reference parser, schema validator and executor run in a fresh browser Worker; SDL is inline or in `schema.graphql`; JSON stdin supplies `rootValue`, `variables` and `operationName`; prints one GraphQL JSON result; no remote API or JavaScript resolvers                                                                                                                                                                                                                                                                                                        | `runtimeAssets.graphql.workerUrl`/`workerReceipt` or `rootUrl`; `stdin`, `activePath`, `workspaceFiles`                                                                                                                                                                                                                                          |
| PostgreSQL<br>`POSTGRESQL`                   | static ESM `static/wasm-postgresql/runtime.mjs` produced from @electric-sql/pglite@0.5.11                                                                                      | upstream PostgreSQL compiled to WebAssembly by PGlite; initdb runs once per worker and every run restores a fresh in-memory cluster, sends the script as one simple query, and prints result sets, notices, and `COPY ... TO STDOUT`; preloaded `stdin` is exposed as the server file `/dev/blob`                                                                                                                                                                                                                                                                       | `runtimeAssets.postgresql.moduleUrl` or `PUBLIC_WASM_POSTGRESQL_MODULE_URL` or `rootUrl`; `stdin`, `activePath`, `workspaceFiles`                                                                                                                                                                                                                |
| PHP<br>`PHP`                                 | static ESM `static/wasm-php/runtime.mjs` prebuilt by the standalone `producers/wasm-php` producer from @php-wasm/web-8-4@3.1.60 + @php-wasm/universal@3.1.60                   | fixed PHP `8.4` php-wasm runtime; injects `$argv`/`$argc` and runs the active workspace script with `php.run`; supports `stdin` and `programArgs`; there is no runtime version selector                                                                                                                                                                                                                                                                                                                                                                                 | `runtimeAssets.php.moduleUrl` or `PUBLIC_WASM_PHP_MODULE_URL` or `rootUrl`; `stdin`, `programArgs`, `activePath`, `workspaceFiles`                                                                                                                                                                                                               |

### Blocked candidates

These languages are intentionally not part of the execution support matrix yet. They should stay
out of `supportedLanguages` until the blocker is resolved with a real browser runtime/compiler and
stdin/stdout coverage.

| Candidate      | Candidate IDs | Current evidence                                                                                                                                                                                                                                                               | Blocker                                                                                                                                                                               | Required follow-up                                                                                                                                                                                       |
| -------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Odin           | `ODIN`        | [Pinned native WASI baseline](https://github.com/seo-rii/wasm-llvm/pull/2) compiles real multi-file Odin and passes stdin, EOF and nonzero-exit cases; the consumer target probe exercises the production WASM Worker                                                          | The compiler-host Emscripten probe fails in upstream gb.h on unsupported OS/CPU definitions and missing sys/sendfile.h; no browser-hosted Odin compiler exists in the bundle          | [Complete the compiler host port and consumer acceptance](docs/language-ports/odin.md) before registering ODIN; native target execution does not enable source compilation                               |
| Modern Fortran | `F90`, `F95`  | `FORTRAN` now runs through f2c/libf2c, while `static/wasm-fortran` still packages LFortran analyzer assets                                                                                                                                                                     | LFortran WASM/WAT stdin codegen still aborts and the C backend reports `visit_FileRead() not implemented`; f2c covers Fortran 77-style code but is not a full modern Fortran compiler | Package a real browser modern Fortran compiler/runtime with stdin-capable codegen before advertising F90/F95 as first-class runtimes                                                                     |
| Crystal        | `CRYSTAL`     | [Pinned Crystal 1.21.0 producer](https://github.com/seo-rii/wasm-llvm/pull/3) emits a real WASI object; the consumer probe links that target with verified WASI libc and exercises standard input and EOF in the production WASM Worker                                        | Cross-compiling the compiler fails at Crystal::System::Process.prepare_args in the upstream WASI process implementation; no browser-hosted Crystal compiler bundle is available       | [Implement the compiler host and consumer source-execution contract](docs/language-ports/crystal.md) before registering CRYSTAL; a native object or linked target does not establish browser compilation |
| Swift          | `SWIFT`       | Native Swift 6.3.3 and the full Wasm SDK produce a target that passes Chromium stdin/UTF-8/EOF checks through the production WASM worker with preloaded input, shared buffers or JSPI messages on a non-isolated page; browser-hosted swiftc/SwiftPM assets remain unavailable | Target execution evidence does not supply a browser-hosted real Swift compiler or SwiftPM; SWIFT remains unregistered                                                                 | Produce a browser-hosted Swift compiler/SwiftPM bundle and pass source compilation, diagnostics, arguments, and workspace contracts before registering SWIFT                                             |

## Monorepo layout

`wasm-idle` is managed as a pnpm workspace. Language-independent app code remains here while large
toolchains can be consumed from pinned external runtime repositories:

- `packages/core`: framework-neutral contracts, runtime asset keys, progress helpers, and playground
  binding helpers.
- `packages/debug`: optional debug session controller, language adapters, expression helpers, and
  Monaco integration built on the contracts from `@wasm-idle/core`.
- `packages/llvm-core`: code-only browser hosts for shared memory, MemFS, tar, WASI, Clang, COBOL,
  and Objective-C execution. Every compiler, sysroot, archive, and worker asset is supplied through
  an explicit HTTP(S) URL.
- `packages/lsp`: code-only browser language-server hosts. TypeScript libraries, SQL engines,
  clangd, and other language-tool assets are supplied through explicit runtime URLs.
- [`seo-rii/wasm-llvm`](https://github.com/seo-rii/wasm-llvm): external producer repository for compiler source pins, patches, reproducible builds,
  manifests, and asset verification. Its `producer/rust-browser` source build owns the current Rust
  1.99 compiler, matching LLVM 22 code generator, and in-process LLD; it is not consumed as an npm
  runtime package.
- `packages/svelte`: Svelte store/binding helpers around `@wasm-idle/core`.
- `packages/terminal`: optional Svelte/xterm terminal UI that consumes an injected playground
  binding without adding browser UI dependencies to the root runtime package.
- `packages/react`: React hooks around `@wasm-idle/core`.
- `packages/vue`: Vue composables around `@wasm-idle/core`.
- `packages/node`: Node.js host helpers for Node-capable sandbox loaders.
- `runtimes/*`: imported runtime/compiler packages `wasm-rust`, `wasm-of-js-of-ocaml`, `wasm-go`,
  `wasm-d`, `wasm-dotnet`, `wasm-typescript`, `wasm-wat`, `wasm-lua`, `wasm-lisp`, `wasm-elixir`,
  `wasm-awk`, `wasm-bash`, `wasm-clojurescript`, `pyodide`, `teavm`, `ruby`, `r`, and
  `js-sandbox`. `wasm-pascal` holds the pas2js compiler wrapper sources and is not a workspace
  package.
- `runtimes/esolangs`: pinned upstream interpreter sources and licenses for the esoteric
  languages. `pnpm build:esolangs` and the Aheui, APECode, and GolfScript sync scripts turn them
  into `static/wasm-<language>/` assets.
- `runtimes/wasm-tinygo`: the public `TINYGO` browser compiler consumer plus an explicitly labeled
  legacy AST-to-C development harness. Static releases publish only the receipt-verified upstream
  consumer and its source-pinned toolchain assets.
- `runtimes/wasm-kotlin` and `runtimes/wasm-scala`: internal compiler candidates. They are not
  registered playground languages or workspace packages.
- `producers/wasm-php`: standalone, locked producer for the checked-in PHP 8.4 page asset. It is
  outside the root workspace and is never published as an npm package.
- `static/wasm-zig`, `static/wasm-haskell`, `static/wasm-julia`, `static/wasm-nim`,
  `static/wasm-tcl`, `static/wasm-forth`, `static/wasm-j`, `static/wasm-bqn`, and
  `static/wasm-janet`: bundled browser runtime and compiler assets synced from upstream asset
  builds rather than local workspace packages.

`pnpm run page` builds and deploys GitHub Pages after verifying the built assets
against their receipts (`verify:page-assets`) and running a short browser smoke test
(`test:browser:page-smoke`). Use `WASM_IDLE_PAGE_REUSE_ASSETS=1 pnpm run page` to
reuse prepared runtime assets while retaining the asset and page checks. Full runtime
execution tests belong to asset generation and change CI; request the complete browser
audit during deployment with `WASM_IDLE_PAGE_FULL_AUDIT=1 pnpm run page` when needed.

Deployment builds retain both legacy `.gz` and canonical `.gz.bin` URLs by default.
After building and compressing the page, `pnpm run compact:build-runtimes` reports
byte-identical duplicates without changing files. Add `--drop-legacy-aliases` to
remove those duplicate files and add compatibility routing to the generated service
worker. This only preserves legacy URLs in service-worker-controlled requests:
external SDKs and uncontrolled first requests to the removed `.gz` URLs need to
migrate to `.gz.bin` or use server aliases. Opt in only after that migration. Source
assets and producer receipts stay intact; rerun compaction after each page build.

Useful workspace commands:

```bash
pnpm workspace:list
pnpm build:packages
pnpm check:packages
pnpm build:runtimes
pnpm check:runtimes
pnpm sync:runtime list
pnpm sync:runtimes
```

`pnpm sync:runtime list` prints every runtime the wrapper knows. It marks `manual` runtimes, which
`pnpm sync:runtimes` skips unless `--include-manual` is passed, and `source-required` runtimes,
which need an explicit source directory and never run from `sync:runtimes`.

Default sources differ by runtime:

- Runtimes with sources under `runtimes/`, such as `wasm-go`, `wasm-d`, `wasm-dotnet`,
  `wasm-lua`, `wasm-wat`, `wasm-typescript`, `wasm-lisp`, `wasm-awk`, `wasm-pascal`, and
  `wasm-bash`, read `runtimes/<name>/dist`.
- Some read an installed npm package, such as `webr` or `swipl-wasm`.
- Some download a pinned upstream release, such as Tcl, Perl, and Octave.
- Julia and Nim re-verify the checked-in assets and download their pinned release only when those
  assets are missing.
- J, BQN, and Janet prefer a sibling checkout and otherwise reuse the checked-in assets.
- Rust, TinyGo, and ClojureScript re-verify and redeploy the checked-in `static/` snapshot.

The optional `[sourceDir] [targetDir]` arguments override these defaults. `sync:wasm-php` is not
part of the wrapper; it consumes `producers/wasm-php/dist` or `WASM_IDLE_WASM_PHP_DIST`.

Published packages are built in workspace dependency order. Before publishing, run:

```bash
pnpm verify:package
```

The smoke check packs the root library and its public workspace dependencies, installs the tarballs
into a temporary project, and imports each public entry point.

Package-backed browser runtimes are converted into page-owned static ESM assets with:

```bash
pnpm run build:static-runtime-modules
```

This producer step writes `runtime.mjs` trees under `static/wasm-assemblyscript/`,
`static/wasm-duckdb/`, `static/wasm-postgresql/`, `static/wasm-ruby/`, and `static/wasm-sqlite/`. It also writes the Wasmer SDK
compatibility files and the unified Bash runtime profile under `static/wasm-bash/` through the same
rollback-capable Bash producer used by `sync:wasm-bash`. The browser consumes only the profile's
opaque, receipt-pinned storage paths; these files are deployed page assets, not npm package
contents.

PHP is built independently under `producers/wasm-php`, with its own lockfile and exact
`@php-wasm/web-8-4@3.1.60` and `@php-wasm/universal@3.1.60` dependencies. Refresh the checked-in
page asset only when changing that producer:

```bash
pnpm --dir producers/wasm-php install --frozen-lockfile
pnpm --dir producers/wasm-php build
pnpm --dir producers/wasm-php verify
pnpm run sync:wasm-php
pnpm run build:static-runtime-modules
pnpm run compress:static-runtimes
```

`build:static-runtime-modules` regenerates the shared module cache key after the PHP manifest
changes, but validates rather than rebuilds PHP. `page:build` neither installs nor bundles PHP
packages; it validates the manifest, logical byte sizes, and SHA-256 hashes of the checked-in
`static/wasm-php/` output before consuming it. The runtime exposes PHP 8.4 only; there is no runtime
PHP version selector.

Java uses TeaVM's browser compiler/runtime. TeaVM compiler/runtime/classlib assets are bundled under `static/teavm/` by default, and the asset base URL can be overridden with `PUBLIC_TEAVM_BASE_URL`.

Pyodide's `pyodide.mjs` and core assets are served from `static/pyodide/` and loaded on demand by
both Python execution and Python LSP workers. Refresh them after bumping the `pyodide` package with:

```bash
cd wasm-idle
pnpm run sync:pyodide
```

WebR's browser ESM entry `webr.js` and runtime files are served from a fingerprinted directory under
`static/webr/`. R execution and R LSP workers share that static asset tree. Refresh it after
bumping `webr` with:

```bash
cd wasm-idle
pnpm run sync:webr
```

Elixir and Erlang browser execution use an AtomVM/Popcorn AVM bundle. The Popcorn `eval-in-wasm`
source and vendored Popcorn Elixir build dependency now live under `runtimes/wasm-elixir/`;
rebuild and sync with:

```bash
cd wasm-idle
pnpm --dir runtimes/wasm-elixir run bundle
pnpm run sync:wasm-elixir
```

Erlang support uses Popcorn's upstream `eval_erlang` and `eval_erlang_module` paths. This is not a
handwritten wasm-idle subset, but it inherits AtomVM/Popcorn runtime limits and is not full
Erlang/OTP ERTS coverage. Some OTP paths that rely on missing NIFs can fail in the current bundle,
so the browser starter and stdin coverage use `io:get_line`/`io:format` only.

Julia browser execution uses the `@chriskoch/julia-wasm@1.0.4` asset bundle under
`static/wasm-julia/`. Despite the package and bundled README version, the verified runtime reports
`VERSION == v"1.3.0-DEV.560"`; wasm-idle therefore labels it as a legacy development runtime.
Refresh the vendored worker/runtime assets with:

```bash
cd wasm-idle
pnpm run sync:wasm-julia
```

Nim compiler preparation is owned by `wasm-llvm/producer/nim-browser`; the pinned
`benagastov/Nim-WASM-Compiler` distribution is delivered under
`static/wasm-nim/`: Nim 2.2.4 compiled to WebAssembly emits C, then bundled clang/lld WebAssembly
assets link a runnable WASI module. Package the compiler artifacts with the producer,
then publish the verified bundle and current consumer Worker:

```bash
# In wasm-llvm: migrate existing verified assets or select a pinned upstream source.
pnpm package:nim -- --from-runtime /path/to/wasm-idle/static/wasm-nim --out out/nim-browser
# In wasm-idle:
pnpm sync:wasm-nim /path/to/wasm-llvm/out/nim-browser
```

D compiler source patches, porting probes and artifact packaging live in
`wasm-llvm/producer/d-browser`. Import its verified output through
`WASM_LLVM_D_ARTIFACT_DIR` when building `runtimes/wasm-d`; see [the D browser integration](docs/d-browser.md).
C3 and LFortran continue using their existing `wasm-llvm` producers. Compiler preparation for
these four paths belongs to the producer repository, while execution and cache ownership belong
to `wasm-idle`.

## Rust browser integration

The demo app publishes the workspace `wasm-rust` compiler as a receipt-pinned executable graph
under `static/wasm-rust/`. The example `Terminal` uses `/wasm-rust/index.js` as the graph's logical
base URL; that logical JavaScript path is never fetched or imported. Verified module bytes are
served from inert `.js.bin`/`.js.gz.bin` storage and execute only through owned Blob URLs. Refresh
the receipts for the checked static publication with the command below. Publication removes raw or
precompressed JavaScript outside the verified graph; the separately scoped debug instrumenter is
the only explicit raw-JavaScript allowlist.

```bash
pnpm run sync:wasm-rust
```

Publishing a newly built producer dist is an explicit operation and succeeds only when both graph
authorities match `scripts/wasm-rust-assets.lock.json`. It replaces the complete published runtime
tree, including WASI sysroot/link packs, so first verify that the producer dist contains the exact
pack generation intended for publication:

```bash
pnpm --dir runtimes/wasm-rust build
pnpm run sync:wasm-rust -- runtimes/wasm-rust/dist
```

The built-in Rust route supports `wasm32-wasip1`, `wasm32-wasip2`, and `wasm32-wasip3`. The page
exposes a target selector when Rust is active, defaults to `wasm32-wasip1`, and persists that choice
in local storage. The compiler module, rustc, sysroot, and component tooling remain unloaded until
Rust is selected; LSP assets remain unloaded until the LSP toggle is enabled.

## TinyGo browser integration

`TINYGO` is a public `wasip1` playground language backed by the independent `upstream.js`
consumer. It never falls back to wasm-idle's older Go AST-to-C porting harness: the static sync
allowlist excludes `runtime.js`, its runtime chunks, emception, and the legacy compiler payload.
The legacy code remains in `runtimes/wasm-tinygo` only for local compiler-port development and is
explicitly classified as `wasm-idle-go-ast-to-c-subset`.

The sibling `wasm-llvm/producer/tinygo-browser` producer pins upstream TinyGo 0.43.0, go-llvm,
TinyGo LLVM 22.1.4, Go 1.26.10, and WASI SDK 33. The public consumer hash-verifies both producer
receipts, the upstream compiler, reduced TinyGo/Go root, `cmd/go` WASI package-graph provider, and
raw LLD before compiling. It derives package JSON from the supplied module workspace, validates
every compiler/link-plan handoff, links with raw LLD, and finalizes with pinned Binaryen 132.

Compile protocol v6 covers generated `go:embed` objects, CGo C, hosted libc++/libc++abi C++17
without exceptions/RTTI/global constructors, preprocessed Clang assembly, exact allowed
`CXXFLAGS`, and restricted `#cgo LDFLAGS`. Offline external modules require a complete
`vendor/modules.txt` tree; there is no network module fallback. Package-graph and compile work run
inside disposable Workers with fail-closed phase deadlines and a capped WebAssembly memory
declaration. Separate producer and consumer fixtures cover maps, slices, structs, methods,
interfaces, generics, package initialization, goroutines, channels, stdin, CGo, C++, and assembly.
Go/Plan 9 assembly is still not loaded by upstream TinyGo 0.43.0 and is documented as an upstream
limitation rather than emulated by a browser-only subset.

Prepare a verified asset directory, build the runtime, and publish the upstream-only static tree
with:

```bash
pnpm --dir runtimes/wasm-tinygo prepare:wasm-llvm-upstream -- \
  --compiler /path/to/tinygo-compiler.wasm \
  --root-archive /path/to/tinygoroot.tar.gz \
  --producer-receipt /path/to/producer-receipt.json \
  --package-graph /path/to/tinygo-package-graph.wasm \
  --package-graph-receipt /path/to/package-graph-provider-receipt.json \
  --lld /path/to/lld.wasm \
  --output-dir public/tools/upstream
pnpm --dir runtimes/wasm-tinygo build:upstream
pnpm run sync:wasm-tinygo
```

`PUBLIC_WASM_TINYGO_MODULE_URL` or `runtimeAssets.tinygo.moduleUrl` may point at a separately hosted
`upstream.js`; its sibling chunks and `tools/upstream/` assets must be served from the same relative
tree. `PUBLIC_WASM_TINYGO_APP_URL` remains a compatibility alias used only to derive that module
URL. Custom hosts may provide `runtimeAssets.tinygo.assetLoader`, while normal execution and
workspace limits continue to apply.

## C# / F# / VB.NET / .NET browser integration

The demo app vendors the workspace `wasm-dotnet` browser module under `static/wasm-dotnet/` and exposes
C# as `CSHARP`, F# as `FSHARP`, and VB.NET as `VBNET` in the shared playground selector. Refresh the
browser module after rebuilding the workspace project with:

```bash
pnpm --dir runtimes/wasm-dotnet build
dotnet workload install wasm-tools
dotnet workload install wasm-experimental
pnpm --dir runtimes/wasm-dotnet build:runtime
pnpm run sync:wasm-dotnet
```

C#, F#, and VB.NET compile in a dedicated worker using the single-threaded Mono interpreter.
Each language loads its own compiler and shared reference assemblies on demand. Roslyn handles
C# and Visual Basic, and FSharp.Compiler.Service runs with sequential compilation. With the demo
service worker active, programs can print a prompt and read terminal input through `Console.In`
or `Console.ReadLine()`. SDK callers can also supply `programArgs` and a fixed `stdin` string.
Hosted applications can set `runtimeAssets.dotnet.moduleUrl` or `PUBLIC_WASM_DOTNET_MODULE_URL`.
The Monaco language servers load these single-threaded profiles on ordinary pages. The original
threaded AOT bundles are available to isolated SDK callers.

## Browser regression commands

C3 local asset setup, byte I/O ABI, and its 1 GiB default memory budget are documented in
[C3 browser integration](docs/c3-browser.md).

Common Lisp (ECL) asset download, stdin behaviour and limits are documented in
[Common Lisp browser integration](docs/commonlisp.md).

Grain's pinned upstream compiler, stdin model, and asset refresh are documented in
[Grain browser integration](docs/grain-browser.md).

Clean checkouts can prepare the ignored Clang, clangd, and OCaml browser payloads from one
receipt-verified manifest:

```bash
pnpm run prepare:test-assets -- clangd
pnpm run prepare:test-assets -- clang ocaml
```

`scripts/browser-test-assets.v1.json` pins one existing Git snapshot of the published asset graph
and every downloaded file's exact size and SHA-256 digest. CI downloads that immutable snapshot
from GitHub without WAF credentials. Update the snapshot URL and all changed receipts together;
do not replace a receipt with bytes from a mutable deployment URL. Receipt failures report both
expected and actual byte counts and SHA-256 digests.

The slim Clang snapshot is retained on `artifacts/slim-clang-20260927`. Keep that branch while
the manifest references its commit; the snapshot preserves the pinned OCaml inputs and replaces
only Clang delivery files and their build receipt. Updating this download source does not deploy
GitHub Pages.

OCaml preparation keeps these verified download inputs in a separate receipt-keyed cache,
compiles the tracked TypeScript browser adapter with the producer's locked compiler, and syncs
that adapter together with the verified native bundle. The sync derives the final
`wasmOcamlVersion.ts` profile; downloaded input receipts remain unchanged. This makes adapter
fixes reproducible in clean CI without rebuilding or publishing the native OCaml toolchain.
Gzip-only Binaryen inputs are checked against their expanded manifest receipts before sync.
At runtime, raw gzip packs retain compressed and expanded receipt checks; HTTP-decoded packs
are bounded and verified against the exact expanded size and SHA-256.

The preparer rejects source or target paths outside their configured roots, checks each redirect
before following it, writes atomically, and reuses only matching files. With no group argument,
it prepares the Clang delivery bundle with its matching clangd assets, the complete OCaml browser
compiler graph, and the C3, LFortran, Lean 4, and Common Lisp payloads.
`WASM_IDLE_TEST_ASSET_BASE_URL` can select a compatible mirror with the same receipt-verified bytes.
For protected local browser tests, provide `WASM_IDLE_TEST_BYPASS_COOKIE` through the environment
in `dev_bypass_waf=<value>` form; the browser cookie jar scopes it to the test origin. Asset
downloads forward this optional cookie only to the trusted `https://seorii.page` origin and never
to GitHub or another mirror. There is no built-in credential fallback.

Browser-level Rust checks are reproducible from this repo:

```bash
cd wasm-idle
pnpm run probe:rust-browser
pnpm run test:browser:playwright

WASM_IDLE_BROWSER_URL='http://localhost:5173/absproxy/5173/' \
WASM_IDLE_REUSE_LOCAL_PREVIEW=1 \
pnpm run probe:rust-browser

WASM_IDLE_RUN_REAL_BROWSER_RUST=1 \
WASM_IDLE_BROWSER_URL='http://localhost:5173/absproxy/5173/' \
WASM_IDLE_REUSE_LOCAL_PREVIEW=1 \
pnpm exec vitest run src/lib/playground/rust.playwright.test.ts
```

The runtime probe exercises the real Chromium page path. The default Rust probe now feeds stdin with a
single line (`5\n`) and expects the page to finish without sending EOF, which keeps the regression
aligned with the default Rust sample and proves that pressing Enter is enough for line-based stdin.
Programs that intentionally read stdin until EOF can still be finished with `Ctrl+D` or the toolbar
`Send EOF` button while the process is running.
The browser helper writes stdin through the page-owned `window.__wasmIdleDebug.writeTerminalInput(...)`
hook instead of trying to click xterm's hidden helper textarea, which proved too flaky for repeatable
Playwright runs.
If Rust ever reports `invalid metadata files for crate core` or `Unsupported archive identifier`,
the browser almost always fetched a stale or wrong `wasm-rust` sysroot asset. Hard refresh the page
and rebuild then resync `static/wasm-rust/` from `runtimes/wasm-rust/dist/`.
When browser-rustc does retry, it now emits a visible warning instead of only a debug-level
transition into attempt `2/5`, `3/5`, and so on.
When the Rust `log` option is enabled, those compile-time `wasm-rust` progress and retry lines are
also forwarded into the terminal transcript before the final runtime output, so the browser console
is no longer required to inspect build progress.
They also resync the vendored `wasm-rust` bundle and rebuild `wasm-idle` first, so the browser run is
checked against the current assets rather than a stale preview output.
The probe/test helper also claims a dedicated local preview port by default instead of reusing
whatever already answers on `localhost`, which keeps the regression target tied to the current build.
If you point the probe at `dev.seorii.io`, remember that route currently requires an authenticated
session; the repo-owned regression target is the local preview path above.

## Runtime expectations

The BQN, Forth, and Tcl static Workers use a shared stdin ring. Its write counter and EOF/cancel
flags are separate atomic values: notifying a waiter does not change its expected write counter.
Their Worker-only waits therefore recheck these flags at least every 100 ms while scheduled, even
when an EOF/cancel notification arrives just before the wait starts. This is not an input deadline;
an open, empty stdin remains available for later input. `staticStdinRingWorker.test.ts` forces that
check-to-wait ordering for both EOF and cancellation without relying on scheduling luck.

`@wasm-idle/terminal` is an optional browser UI package:

```bash
pnpm add @wasm-idle/terminal
```

The root `wasm-idle` package exports the language runtime and playground binding APIs without
installing Svelte or xterm. Browser applications install `@wasm-idle/terminal` separately and pass
it a `PlaygroundBinding`; Node hosts do not need the package.

`@wasm-idle/debug` is an optional debugger UI/controller plugin that must be installed separately:

```bash
pnpm add @wasm-idle/debug
```

The root `wasm-idle` package no longer exports the debug session controller, language adapters, or
Monaco integration. Applications that need those APIs import them from `@wasm-idle/debug`; the
Pages application keeps the package as a dev dependency. `svelte` is a required peer for the
reactive controller, while `monaco-editor` is needed only when using the editor integration.

`@wasm-idle/lsp` is an optional editor plugin that must be installed separately:

```bash
pnpm add @wasm-idle/lsp
```

Installing the root `wasm-idle` package does not install `@wasm-idle/lsp` transitively. Consumers
that want browser editor LSP support must add it explicitly, along with the optional provider peers
they use.

[`@wasm-idle/unkernel`](packages/unkernel/README.md) runs static x86-64 Linux executables, such as
those that `@wasm-idle/gcc` links, inside a Linux guest in the browser. It must be installed
separately as well:

```bash
pnpm add @wasm-idle/unkernel
```

The `wasm-idle`, `@wasm-idle/debug`, `@wasm-idle/terminal`, `@wasm-idle/llvm-core`,
`@wasm-idle/lsp`, and `@wasm-idle/unkernel` npm packages contain host/provider JS, types, and lightweight UI/editor-service
code, but no compiler or language-runtime payloads. The `wasm-llvm` repository produces compiler
assets but is not an npm runtime dependency. Static compiler/runtime assets are deployed separately
and loaded through `runtimeAssets` HTTP(S) URLs. References to bundled assets below mean files
deployed to the page's HTTP origin, not files embedded in an npm package; library consumers must
provide their own externally hosted URLs.

The published SDK has no SvelteKit runtime dependency. Configure it explicitly through `rootUrl`
and `runtimeAssets`; a host may read its own environment variables before constructing those
options. SvelteKit is used to build and package this repository's example application. Only that
application reads the optional `PUBLIC_WASM_*` and `PUBLIC_TEAVM_BASE_URL` variables and translates
them into SDK options. Existing explicit fields, including the example's versioned bundled URLs
and receipt profiles, take precedence; unset fields can use example environment values. A custom
runtime still requires its complete matching trust profile and receipts.

The `PUBLIC_*` alternatives described below apply only to the example page. Library consumers
pass the corresponding `runtimeAssets` fields directly.

Browser runtime payloads stored as `.wasm.gz` or `.tar.gz` use the platform
`DecompressionStream('gzip')` path. Zig's standard library is delivered as `std.tar.gz`, and the
Clang and COBOL producer archives are repackaged as `.wasm.gz`/`.tar.gz` during sync. `fflate`
remains for user-created workspace ZIP files and legacy external runtime URLs; it is dynamically
loaded for compatibility instead of participating in the default runtime path.

`@wasm-idle/lsp` keeps its host and provider JS in the package. Heavy compiler/runtime modules are
external static assets loaded only after LSP is enabled: Python uses `pyodide/pyodide.mjs`, R uses
the versioned `webr/<hash>/webr.js`, and the AssemblyScript and DuckDB/SQLite SQL providers reuse
their `static/wasm-*/runtime.mjs` trees. Ruby instead requires a complete identity-and-receipt
profile; the page host verifies its manifest, module, and compressed Wasm before creating the LSP
worker. Other compiler-backed providers follow the same external URL model through their
language-server asset configuration.

Pure-JavaScript provider engines for TypeScript, GraphQL, WAT, and document languages are optional
peers of `@wasm-idle/lsp`, not mandatory production dependencies. The Pages application keeps
`@wasm-idle/lsp` as a dev dependency and dynamically imports each provider only after LSP is enabled
and its language is selected. Vite emits those providers into lazy worker chunks, so they are not
fetched before they are needed. Library consumers using one of those providers must install its
optional peer set, while compiler and language-runtime payloads still come only from external URLs.

Rust supports an external mirror of the pinned compiler graph for library consumers. Set
`PUBLIC_WASM_RUST_COMPILER_URL` or `runtimeAssets.rust.compilerUrl` to the logical `index.js` URL
with the exact generated runtime-manifest query, and mirror every `.bin` delivery path and receipt
from `WASM_RUST_EXECUTABLE_GRAPH_PROFILE`. An arbitrary browser-loadable ESM entry or a raw
`dist/index.js` is rejected. Rust source instrumentation remains a separate static asset.
TinyGo uses the public receipt-verified `static/wasm-tinygo/upstream.js` compiler by default.
Override it with `PUBLIC_WASM_TINYGO_MODULE_URL` or `runtimeAssets.tinygo.moduleUrl`; a custom
`runtimeAssets.tinygo.assetLoader` can serve the module's verified sibling toolchain files. The
public route supports only `wasip1` and rejects unsupported targets instead of selecting the legacy
subset.
WAT uses the bundled `static/wasm-wat/` WABT browser module by default. Override it with
`PUBLIC_WASM_WAT_MODULE_URL`, or pass `runtimeAssets.wat.moduleUrl`.
WASM executes binary WebAssembly modules directly through the browser WebAssembly API. The editor
accepts base64, hex, or `data:application/wasm` content, and the worker connects WASI preview1
stdin/stdout/stderr plus the `env.readByte` import used by the WAT runner.
DuckDB loads `static/wasm-duckdb/runtime.mjs` with the pinned `@duckdb/duckdb-wasm@1.33.1-dev57.0`
JavaScript SDK. The matching MVP and EH builds include Apache Arrow's fix for preserving logical
types in MAP entries. [DuckDB-Wasm source](https://github.com/duckdb/duckdb-wasm/tree/ef8a4f8912b6e7f62bc0cc490145ebd391b79e1f) · [Arrow #44715](https://github.com/apache/arrow/pull/44715)

Each run opens a fresh in-memory database. Override the module with
`PUBLIC_WASM_DUCKDB_MODULE_URL` or `runtimeAssets.duckdb.moduleUrl`. Workspace files are registered
before the active query. Enter preloaded input before Run to read it from `/dev/stdin`. It is also
available as `stdin.txt` when the workspace does not already contain that file.

Normal builds reuse the verified native files in `static/wasm-duckdb/`. To update them, download
`duckdb-arrow-backport-mvp` and `duckdb-arrow-backport-eh` from the same workflow run.
[Native build workflow](.github/workflows/duckdb-backport.yml)

Extract the two artifacts into `../native-artifacts/mvp/` and `../native-artifacts/eh/`,
respectively. Prepare the complete asset tree for the
current release before replacing DuckDB so the new lock includes every runtime.
[Updating the release lock](docs/runtime-asset-cache.md#updating-the-release-lock)

```bash
pnpm run prepare:assets-lock
node scripts/duckdb-native-assets.mjs --lock ../native-artifacts
WASM_IDLE_DUCKDB_BACKPORT_DIR=../native-artifacts pnpm run build:static-runtime-modules duckdb
pnpm run compress:static-runtimes
pnpm run assets:lock
pnpm run check:assets-lock
```

SQLite dynamically imports `static/wasm-sqlite/runtime.mjs`, produced from `sql.js`, and resolves
its default `sql-wasm.wasm` from that static tree. Override the module and optional WASM payload
with `runtimeAssets.sqlite.moduleUrl`/`wasmUrl` or the corresponding
`PUBLIC_WASM_SQLITE_MODULE_URL`/`PUBLIC_WASM_SQLITE_WASM_URL` values.
PostgreSQL dynamically imports `static/wasm-postgresql/runtime.mjs`, produced from the pinned
`@electric-sql/pglite` package (upstream PostgreSQL compiled to WebAssembly). The worker runs initdb
once, then restores a fresh in-memory cluster for every run and sends the script as one simple
query. Result sets print as tab-separated tables, notices and `COPY ... TO STDOUT` print in order,
and other workspace `.sql` files run first. Preloaded stdin is exposed as the server-side file
`/dev/blob` (`COPY t FROM '/dev/blob'` or `pg_read_file('/dev/blob')`). Override the module with
`PUBLIC_WASM_POSTGRESQL_MODULE_URL` or `runtimeAssets.postgresql.moduleUrl`.
PHP dynamically imports the checked-in `static/wasm-php/runtime.mjs` output from the standalone
`producers/wasm-php` build. That producer pins `@php-wasm/web-8-4@3.1.60` and
`@php-wasm/universal@3.1.60`. It always creates PHP 8.4; there is no version field or
environment-based version selector. Override only the module location with
`PUBLIC_WASM_PHP_MODULE_URL` or `runtimeAssets.php.moduleUrl`. A custom host must serve the entry's
sibling chunks and assets with compatible CORS and cross-origin isolation headers; a cross-origin
host cannot use wasm-idle's same-origin gzip service worker.
Bash verifies one unified manifest plus the stored Wasmer SDK JavaScript, Wasmer Wasm, and WEBc
before it starts the outer worker. The worker imports only the verified SDK bytes and uses a fixed
application-owned nested bootstrap; SDK, worker, Wasm, WEBc, sentinel, and registry network
fallbacks are not part of the normal execution path. A `rootUrl` mirror reuses the bundled profile.
Explicit `runtimeAssets.bash.baseUrl`, `manifestUrl`, `moduleUrl`, `wasmerWasmUrl`, or `webcUrl`
overrides require a complete matching profile and receipts. Arbitrary `workerUrl` overrides are
rejected because executable nested-worker substitution is outside the trust contract.
Lua uses the bundled `static/wasm-lua/` wasmoon browser module plus its local `glue.wasm`
payload by default. Override it with `PUBLIC_WASM_LUA_MODULE_URL`, or pass
`runtimeAssets.lua.moduleUrl`.
Fennel runs the official Fennel 1.6.1 `fennel.lua` compiler on that same wasm-lua worker. The
bundled `static/wasm-fennel/fennel-1.6.1.lua.gz` is the unmodified upstream release, and the
worker verifies its size and SHA-256 receipt before use. Override it with
`PUBLIC_WASM_FENNEL_COMPILER_URL`, or pass `runtimeAssets.fennel.compilerUrl`.
Zig uses the bundled `static/wasm-zig/zig_small.wasm` compiler and `static/wasm-zig/std.tar.gz`
complete Zig 0.17.0 library by default (the archive contains `lib/`, including compiler runtime sources).
These artifacts are pinned to a qualified `wasm-llvm/zig-browser` producer revision and checked
against compressed and expanded SHA-256 receipts. Override them with `PUBLIC_WASM_ZIG_COMPILER_URL` and
`PUBLIC_WASM_ZIG_STDLIB_URL`, or pass `runtimeAssets.zig.compilerUrl` and
`runtimeAssets.zig.stdlibUrl`. The compiler runs under WASI Preview 1, emits a `wasm32-wasi`
artifact with the self-hosted backend, and wasm-idle executes that artifact locally in the worker.
Both source imports and runtime helpers use the same full library. LLVM, C/C++ input, native
targets, and `zig build` are unsupported. `pnpm test:zig:browser` validates the actual compiler
and generated programs in Chromium, including stdin/stdout, nested imports, and diagnostics.
Scheme uses the bundled `static/wasm-lisp/` Puppy Scheme compiler profile by default. The execution
and LSP workers verify its pinned manifest, stored bytes, decompressed size, and logical asset hashes
before importing code. A custom profile must provide `runtimeAssets.lisp.moduleUrl`, `manifestUrl`,
and `manifestFingerprint`, or the corresponding `PUBLIC_WASM_LISP_*` variables.
Tcl uses the bundled `static/wasm-tcl/` Wacl profile by default. The host verifies the manifest and
all transport receipts, manually decompresses the canonical `.gz.bin` assets with exact output
limits, and transfers only verified logical bytes to a runner that pins the same manifest
fingerprint and closes after one run. URL-only overrides may mirror the bundled bytes. Authorizing
different executable bytes requires all Tcl identity fields, manifest and asset receipts, plus the
matching `workerReceipt` in the same `runtimeAssets.tcl` object; omitted trust fields never fall back
to bundled values. The pinned Wacl/RequireJS payload remains trusted executable code: its verified
bootstrap needs no follow-up asset fetch, but the worker is not a general network sandbox. Hosts
must serve `.gz.bin` as opaque bytes without `Content-Encoding: gzip`; legacy `.gz` aliases are not
referenced by the current manifest.
Ruby uses the receipt-pinned `static/wasm-ruby/` CRuby 3.4 profile. Before creating a worker, the
page host verifies `runtime-manifest.v2.json`, canonical `runtime.mjs.bin` storage, compressed
`ruby_stdlib-*.wasm.gz.bin` storage, the decompressed WASM receipt, and the complete provenance
fingerprint. It then transfers exactly those three verified logical buffers to a persistent worker
that performs no runtime-asset fetches. A `rootUrl` mirror reuses the bundled profile. Any explicit
`runtimeAssets.ruby` override must provide one complete identity-and-receipt profile and use its
same-origin canonical paths with absent or exact receipt query pins. URL-only
`PUBLIC_WASM_RUBY_*` overrides intentionally fail closed. The producer receipt covers every
package-owned Vite file but excludes pnpm-generated nested `node_modules/.bin/` launch shims, whose
installation paths are not reproducible package content.
AssemblyScript dynamically imports `static/wasm-assemblyscript/runtime.mjs`, produced from the
pinned AssemblyScript compiler and loader. Override it with
`PUBLIC_WASM_ASSEMBLYSCRIPT_MODULE_URL` or `runtimeAssets.assemblyscript.moduleUrl`. Compilation
uses `--runtime incremental --bindings raw --optimize --exportRuntime` and instantiates the emitted
WebAssembly locally. `_start` or `main` runs first; otherwise zero-argument numeric, boolean, and
string exports are printed to the terminal. AssemblyScript programs can import stdin helpers from
`env`: `readLine(): string | null`, `readAll(): string`, and `readByte(): i32`. `readLine` waits for
Enter-submitted terminal input, while `readAll` reads until Ctrl+D or the EOF button.
WAT modules can import `env.readByte(): i32` for byte-oriented stdin; it returns `-1` at EOF.
Haskell uses the bundled `static/wasm-haskell/` `ghc-in-browser` assets by default. Override them
with `PUBLIC_WASM_HASKELL_MODULE_URL`, `PUBLIC_WASM_HASKELL_ROOTFS_URL`, and
`PUBLIC_WASM_HASKELL_BSDTAR_URL`, or pass `runtimeAssets.haskell`. The worker extracts the wasm GHC
root filesystem, loads `dyld.mjs`, and invokes the browser GHC/GHCi entry point locally. Browser
stdin is wired into the dyld WASI fd0, so `getLine` reads terminal input.

The Rust browser path now executes returned artifacts through the target-appropriate runtime inside
the Rust worker:

- `wasm32-wasip1` runs as preview1 core wasm through `@bjorn3/browser_wasi_shim`
- `wasm32-wasip2` runs as a preview2 component through `preview2-shim` plus transpiled `jco` output
- `wasm32-wasip3` also returns a component and runs on the same preview2 path. This works only
  while emitted components keep transitional WASIp2 imports; preview3 imports are rejected until a
  browser preview3 shim exists

C-family compilation remains hosted by `@wasm-idle/llvm-core`, while Rust delegates artifact
execution to `wasm-rust` so the selected target and returned artifact format stay aligned.

`Terminal` and `playground(...).load(...)` support either the legacy shared `path`/`rootUrl` or per-runtime asset config:

```ts
import type { PlaygroundRuntimeAssets } from 'wasm-idle';

const runtimeAssets: PlaygroundRuntimeAssets = {
	rootUrl: 'https://cdn.example.com/repl',
	assemblyscript: {
		moduleUrl: 'https://cdn.example.com/repl/wasm-assemblyscript/runtime.mjs'
	},
	duckdb: {
		moduleUrl: 'https://cdn.example.com/repl/wasm-duckdb/runtime.mjs'
	},
	php: {
		moduleUrl: 'https://cdn.example.com/repl/wasm-php/runtime.mjs'
	},
	postgresql: {
		moduleUrl: 'https://cdn.example.com/repl/wasm-postgresql/runtime.mjs'
	},
	sqlite: {
		moduleUrl: 'https://cdn.example.com/repl/wasm-sqlite/runtime.mjs'
	},
	python: {
		loader: async ({ asset }) => ({ url: `https://cdn.example.com/repl/pyodide/${asset}` })
	},
	r: {
		baseUrl: 'https://cdn.example.com/repl/webr/<asset-version>/'
	},
	java: {
		baseUrl: 'https://cdn.example.com/repl/teavm/'
	},
	clang: {
		loader: async ({ asset }) => ({ url: `https://cdn.example.com/repl/clang/${asset}` })
	},
	clangd: {
		loader: async ({ asset }) => ({ url: `https://cdn.example.com/repl/clangd/${asset}` })
	},
	rust: {
		compilerUrl:
			'https://cdn.example.com/wasm-rust/index.js?v=<runtime-manifest-sha256>&rustManifestBytes=<runtime-manifest-bytes>&rustManifestSha256=<runtime-manifest-sha256>'
	},
	dotnet: {
		moduleUrl: 'https://cdn.example.com/wasm-dotnet/index.js'
	},
	wat: {
		moduleUrl: 'https://cdn.example.com/wasm-wat/index.js'
	},
	lua: {
		moduleUrl: 'https://cdn.example.com/wasm-lua/index.js'
	},
	fennel: {
		compilerUrl: 'https://cdn.example.com/wasm-fennel/fennel-1.6.1.lua.gz'
	},
	zig: {
		compilerUrl: 'https://cdn.example.com/wasm-zig/zig_small.wasm',
		stdlibUrl: 'https://cdn.example.com/wasm-zig/std.tar.gz'
	},
	lisp: {
		moduleUrl: 'https://cdn.example.com/wasm-lisp/index.js',
		manifestUrl: 'https://cdn.example.com/wasm-lisp/runtime-manifest.v2.json',
		manifestFingerprint: '<runtime-manifest-fingerprint>'
	},
	haskell: {
		moduleUrl: 'https://cdn.example.com/wasm-haskell/dyld.mjs',
		rootfsUrl: 'https://cdn.example.com/wasm-haskell/rootfs.tar.zst',
		bsdtarUrl: 'https://cdn.example.com/wasm-haskell/bsdtar.wasm'
	},
	nim: {
		baseUrl: 'https://cdn.example.com/wasm-nim/',
		workerUrl: 'https://cdn.example.com/wasm-nim/runner-worker.js',
		// Complete identity and receipt bundle for the served bytes; see below.
		...nimTrustBundle
	}
};
```

Static module overrides such as PHP's `moduleUrl` identify an entry module, not a self-contained
file. Mirror its complete sibling asset tree at the same relative paths. Cross-origin asset hosts
must provide compatible CORS and COEP/CORP headers and cannot rely on wasm-idle's same-origin gzip
service worker. The checkout stores several files from the example above only as `.gz`, for
example `wasm-zig/zig_small.wasm.gz`, `wasm-wat/index.js.gz`, `wasm-lisp/index.js.gz`, and
`wasm-haskell/bsdtar.wasm.gz`. A host for those URLs must return the decompressed bytes, either as
a decompressed file or as that `.gz` served with `Content-Encoding: gzip`; Zig's `std.tar.gz` is
served as stored.

Verified static runtimes such as Janet and Julia intentionally omit URL-only examples: a custom
`baseUrl`, `manifestUrl`, or `workerUrl` must be accompanied by every identity and asset-receipt
field declared by that runtime's asset config, including the matching `workerReceipt`. Partial
trust bundles fail closed instead of borrowing receipts from bundled executable bytes. In the Nim
entry above, `nimTrustBundle` stands for `profileId`, `artifactRevision`, `nimRevision`,
`llvmRevision`, `memfsRevision`, `emscriptenRevision`, `manifestFingerprint`, `manifestReceipt`,
`nimJavaScriptReceipt`, `nimWasmReceipt`, `nimbaseReceipt`, `clangJavaScriptReceipt`,
`clangWasmReceipt`, `lldWasmReceipt`, `memfsWasmReceipt`, `sysrootReceipt`, and `workerReceipt`. An
explicit Nim `manifestUrl` must be `runtime-manifest.v2.json?v=<manifestFingerprint>` under
`baseUrl`. A `rootUrl` mirror of the bundled Nim files needs no `nim` entry.

The bundled C/C++ app uses receipt-pinned Clang language sysroots: C initially downloads only the
C base, while C++ or a mixed/opaque-language build loads the C++ add-on before compiling or linking.
Custom Clang loaders retain the original full sysroot path unless their host explicitly provides
and verifies a matching profile pair.

Python custom loaders receive file names under the Pyodide asset root and can serve both core assets and package files. TeaVM custom loaders receive file names under the TeaVM asset root. Clang custom loaders receive `bin/memfs.wasm.gz`, `bin/clang.wasm.gz`, `bin/lld.wasm.gz`, and `bin/sysroot.tar.gz`; COBOL loaders receive `cobc.wasm.gz`, `rootfs.tar.gz`, and `c-sysroot.tar.gz`. The shared loader pipes these gzip response bodies through native `DecompressionStream`. Legacy external manifests that still reference ZIP assets remain supported through the dynamically loaded `fflate` compatibility path. Zig custom loaders receive the logical names `zig_small.wasm` and `std.tar.gz`. The demo serves the pinned compiler as `zig_small.wasm.gz`. Custom compiler URLs can serve raw Wasm or gzip, and the standard library loader accepts legacy `std.zip` URLs. Clangd custom loaders receive `clangd.js` and `clangd.wasm.gz`, with the worker decompressing the gzip payload before instantiation. Rust expects a logical, profile-pinned graph entry URL whose sibling inert storage exactly matches the generated receipts; it does not import that HTTP entry directly. C#, F#, and VB.NET expect a browser-loadable `wasm-dotnet` module with its language-specific static .NET `browser-wasm` runtime assets. Compressed TeaVM runtime assets are no longer unpacked inside the library; provide the final file URL or handle decompression in your own loader.

To reuse the same runtime asset configuration for both `<Terminal>` and direct `playground(...)`
access, bind it once:

```ts
import Terminal from '@wasm-idle/terminal';
import { createPlaygroundBinding } from 'wasm-idle';

const wasmIdle = createPlaygroundBinding({
	rootUrl: 'https://cdn.example.com/repl',
	rust: {
		compilerUrl:
			'https://cdn.example.com/wasm-rust/index.js?v=<runtime-manifest-sha256>&rustManifestBytes=<runtime-manifest-bytes>&rustManifestSha256=<runtime-manifest-sha256>'
	},
	dotnet: {
		moduleUrl: 'https://cdn.example.com/wasm-dotnet/index.js'
	}
});

const sandbox = await wasmIdle.load('PYTHON');
await sandbox.load('print("hi")', false);
```

```svelte
<Terminal {...wasmIdle.terminalProps} bind:terminal />
```

Compiler assets produced by [`wasm-llvm`](https://github.com/seo-rii/wasm-llvm) are deployed to
external static hosting and loaded by `@wasm-idle/llvm-core`. Also powered by Pyodide, TeaVM, `wasm-rust`,
`wasm-dotnet`, `wasm-of-js-of-ocaml`, `wasm-typescript`, `wasm-lisp`,
`wasm-wat`, `wasm-lua`, Fennel, `wasm-zig`, CBQN, Janet, AtomVM/Popcorn, and `ghc-in-browser`.

### Python bytecode compilation

Choose a Python `.py` file and click **Compile .pyc** to download its compiled bytecode.
**Python bytecode options** lets you change the invalidation mode and, in timestamp mode,
set the source timestamp in Unix seconds.
The browser SDK exposes the same operation independently of playground sessions:

```ts
import { compilePython } from 'wasm-idle';

const controller = new AbortController();
const result = await compilePython('print("Hello")', {
	fileName: 'main.py',
	optimize: 0,
	runtimeAssets: { rootUrl: 'https://cdn.example.com/repl' },
	signal: controller.signal
});
// result.path: "main.pyc"
// result.data: Uint8Array, suitable for a Blob or binary file storage
// result.pythonVersion, result.cacheTag, result.magicNumber identify the compiler format.
```

Each request uses a dedicated Pyodide worker and disposes it on success, failure, or cancellation.
The default `target: 'runtime'` calls CPython's `py_compile`. Compilation never executes user
code or installs its imports. The playground workspace and active interpreter stay unchanged.
The default checked-hash header records a source hash. Tracebacks use the relative `fileName`.
Pin the runtime assets, source, filename and compiler options for reproducible builds.
The wall clock and temporary directory do not affect the output.
`fileName` defaults to `main.py`;
`optimize` accepts `0`, `1` (remove assertions), or `2` (also remove docstrings).

#### Matching Linux CPython 3.13

Use `target: 'linux-x86_64-glibc'` with a Python asset loader serving **Pyodide 0.29.3**
(CPython 3.13.2) and the optional [libm module](runtimes/pyodide/linux-libm/README.md).
The bundled Pyodide uses CPython 3.14. Selecting this target requires supplying compatible
runtime assets and does not change the bytecode version.

```ts
const result = await compilePython(source, {
	fileName: 'Main.py',
	target: 'linux-x86_64-glibc',
	runtimeAssets: { python: python313Assets }
});
```

The Python loader receives one additional request for `libm-x86_64-glibc.wasm` in this mode.
Include its receipt if you supply an integrity map. The [build and test instructions](runtimes/pyodide/linux-libm/README.md)
cover the extra module and its source archive. Update older copies of the module
and its receipt together. The compiler rejects modules with incompatible power rounding.

CPython's optimizer can produce different constants on wasm32 and Linux. This target accounts
for 64-bit counts when repeating empty strings, bytes and tuples, and uses the rounding of
Debian x86-64 glibc 2.41 with FMA for folded powers. CPython still compiles the program, with
the original source bytes used for the header. The setting affects compilation only.

Other native builds and CPU dispatch paths can differ. Compare complete files against your
reference compiler before accepting artifacts. The Linux target raises an error for an
incompatible Python version, a missing module or an unstable non-finite complex power. It
also asks the host to compile natively if the code contains a folded NaN. Even finite
literals in expressions such as `1e308*2*0*-1` can produce different NaN sign bits.

Class comprehensions that capture multiple names in a lambda or generator can also
require native compilation. For example, a class body in `class C[T, U]` can store
`T` and `U` in either order for `[lambda: (T, U) for i in items]`, depending on the process hash
seed. The Linux target raises an error when it finds potentially unstable class locals.

CPython can also encode the same string or set twice in one process and share
it by reference in another. The Linux target asks for native compilation when
it detects repeated string sets in separate constant tables, a class name
already interned by another module, or distinct copies of a shared Unicode
constant. These differences affect the file even when the code behaves identically.

The two CPython 3.13 patch versions can also compile f-strings differently.
In `f"{x != y=:}"` and `f"{x:{y}{z=:}}"`, for example, the debug label
stored in the bytecode can change. The Linux target asks for native compilation
for these formats, similar debug fields and ambiguous line breaks inside a format
spec. Ordinary formats such as `f"{price:.2f}"` and `f"{count=}"` still compile
in the browser. So do explicit line continuations and multiline formats in files
that use only triple-quoted f-strings and the default encoding.

Linux Python 3.13.5 can reject code accepted by Pyodide, including
`__classdict__` as a type parameter, `!=` with `barry_as_FLUFL` enabled,
and names such as `Ｔrue` that normalize to `True`, `False` or `None`.
The Linux target declines to emit these files. Ordinary constants and strings
containing these names are unaffected.

#### Invalidation modes

The optional `invalidationMode` selects the bytecode header format:

| Mode                     | Header and source validation                                                            |
| ------------------------ | --------------------------------------------------------------------------------------- |
| `checked-hash` (default) | Stores a source hash; Python checks source content when validating the cache.           |
| `unchecked-hash`         | Stores a source hash; Python normally trusts the cache without checking source content. |
| `timestamp`              | Stores source modification time and encoded source byte length.                         |
| `normalized`             | Clears source validation metadata for comparing and running bytecode without source.    |

Choose `normalized` when the artifact hash should depend on the compiled program instead of
the original source text:

```ts
const result = await compilePython(source, {
	fileName: 'pkg/main.py',
	invalidationMode: 'normalized'
});
```

This mode first compiles checked-hash bytecode, then zeroes header bytes 4–15: flags and source
hash, or the overlapping timestamp and source-size fields. It preserves the magic number and
the complete compiled payload, including constants, filenames and line/column information.
With the same runtime, `fileName` and optimization options, comment changes that leave this
payload unchanged produce identical `.pyc` bytes. Changes to program or line information still
change the artifact.

Run normalized files directly with `runpy.run_path`, or import them as source-free `module.pyc`
files. They are not source-validation caches: when placed alongside `.py` source, the zeroed
metadata can make Python recompile that source. The default remains `checked-hash`.

In `timestamp` mode, `timestamp` defaults to **0**, keeping this mode reproducible too.
To choose another fixed time, supply an integer Unix timestamp from `0` to `4294967295`:

```ts
const result = await compilePython(source, {
	fileName: 'pkg/main.py',
	invalidationMode: 'timestamp',
	timestamp: 1_700_000_000
});
```

`timestamp` is accepted only with `invalidationMode: 'timestamp'`; all other modes, including
`normalized`, reject it. To use the current time, explicitly pass `Math.floor(Date.now() / 1000)`
in timestamp mode; the resulting bytes then depend on that time. When distributing a timestamp-based cache
alongside source, its timestamp and encoded byte size must match the source file's metadata
for Python to reuse the cache.

The optional `progress` callback and `persistentCache` setting follow the runtime asset APIs.
`limits` supports asset/startup/compile deadlines, `maxAssetBytes`, `maxWorkspaceBytes` for the
source, and `maxOutputBytes` for the returned bytecode.

The generated file targets the loaded CPython bytecode version; it does not bundle imported
modules. Standard `.pyc` compilation rejects top-level `await`, even though the playground's
interactive execution supports it. Source-free files should be distributed as `module.pyc`
beside other modules, rather than as orphaned `__pycache__` entries. Bytecode upload/execution
is not a new playground input mode. See Python's [py_compile documentation](https://docs.python.org/3.14/library/py_compile.html)
and [compiled module behavior](https://docs.python.org/3.14/tutorial/modules.html#compiled-python-files).

### Persistent Python sessions

`createPythonSession` keeps one Pyodide interpreter alive between calls, so an application can
build a notebook: every `execute` shares one namespace, and results arrive as stdout/stderr
events and Jupyter-style MIME bundles.

```ts
import { createPythonSession } from 'wasm-idle';

const session = await createPythonSession({
	runtimeAssets: { rootUrl: 'https://cdn.example.com/repl' },
	onStream: ({ name, text, cellId }) => console.log(cellId, name, text),
	onDisplay: ({ type, data, cellId }) => console.log(cellId, type, Object.keys(data))
});
await session.execute('import numpy as np\nx = np.arange(3)', { cellId: 'a' });
const result = await session.execute('x * 2', { cellId: 'b' });
// result.status: 'ok' | 'error' | 'interrupted'; Python exceptions resolve, they do not reject.
session.interrupt(); // KeyboardInterrupt on cross-origin isolated pages
await session.dispose();
```

A session runs one operation at a time and rejects concurrent calls with `BusyError`. See
[persistent Python sessions](docs/python-session.md) for display sources (`display()`,
`wasm_idle_display`, matplotlib, IPython), interrupt and restart semantics, file access and
limits.

### Ruby split standard library

The bundled Ruby runtime also provides a verified `ruby.splitStdlib: true` profile. It compiles the genuine Ruby core Wasm while fetching the complete standard library and bundled gems as a separate read-only filesystem pack. The web demo selects this profile; library consumers retain the embedded-stdlib profile unless they opt in. Custom trust profiles continue to use the embedded path.

The pack contains the same locked upstream files, not an import-based subset. Each execution gets fresh filesystem descriptors and directories. Both the host and worker verify fixed byte lengths and SHA-256 receipts before activation. Compiler payload size decreases, but total network transfer is not necessarily smaller.

`node scripts/sync-runtime.mjs wasm-ruby` regenerates both profiles from the pinned producer inputs. `node scripts/sync-wasm-ruby-split.mjs --verify` additionally checks split-profile freshness without replacing published files.

### Retaining compiler caches across editor navigation

Create one `createRuntimeSession(assets)` owner per browser application and use
`session.createBinding()` for each editor or execution panel. Clang consumers, Rust,
TinyGo, D, C3, Nim, LFortran and Python share a bounded owner for verified assets and compiler modules:

```ts
import { createRuntimeSession } from 'wasm-idle';

const session = createRuntimeSession(assets); // browser scope, not an SSR singleton
const panel = session.createBinding();
const sandbox = await panel.load('PYTHON');
await sandbox.load('print("hi")', false);
await sandbox.clear(); // reset execution state; retain compiler/runtime cache
await panel.dispose(); // close this panel; retain the session's cache

const nextPanel = session.createBinding(); // another problem, same language
await nextPanel.load('PYTHON');
await session.selectLanguage('CPP'); // release old-language panels; retain verified assets
await session.dispose(); // full, terminal release of this owner
```

Selecting a language does not download assets. Only the selected language keeps active
execution leases; verified compiler assets survive language changes until LRU eviction
or session disposal. Selecting an unsupported/server-only language releases active leases
without clearing the session's verified assets.
Executions never share mutable Wasm instances, user files or stdin. C/C++ additionally
reuse compiled programs when source, workspace and compiler options match, while
custom loaders and debugging retain the original execution path. Python still creates
a fresh interpreter after `clear()`; module reuse does not eliminate interpreter startup.

The asset cache is LRU-bounded to 64 entries and 256 MiB of logical asset bytes
(not a measurement of the browser engine's compiled-code memory). C/C++ program
artifacts are independently bounded to 8 entries and 32 MiB. `getCacheStats()` exposes
cache counters for diagnostics. COBOL, Fortran, V and Objective-C/Objective-C++ connect
their Clang asset bridges to this same owner. Rust, TinyGo, D, C3, Nim and LFortran use one-shot MessagePorts
to request compiler modules from the session after checking the pinned artifact receipt.
The host verifies the bytes again before returning a module, including on cache hits.
Nim also passes verified Clang, LLD and MemFS modules to its nested compiler Worker.
C3 partitions its transformed compiler by the configured memory cap; LFortran shares
its compiler module while generating fresh dynamic side modules in each execution.
Cache identities include artifact receipts, authorization profiles and compilation
settings; TinyGo also separates the memory-cap transformation used for each toolchain.

`@wasm-idle/core` exports `WorkerSession`, `RuntimeAssetCache` and the
`createRuntimeWasmModuleService` / `serveRuntimeWasmModule` / `requestRuntimeWasmModule`
helpers for hosts implementing the same ownership model. Cancelling one request closes
its subscription without terminating another request that uses the same immutable
module. Compiler instances, linear memory, files and compiler helper threads remain
owned by individual jobs; this cache does not combine the LLVM binaries embedded in
different toolchains.

### Optional idle runtime prewarming

`createPlaygroundBinding(assets, { prewarm: true })` enables explicit
`binding.prewarm(language)` requests. The default is **false**: constructing a
binding or selecting a language in an embedding does not start network requests.
The first-party web demo opts in and exposes a **Prewarm** checkbox.

```ts
const binding = createPlaygroundBinding(assets, { prewarm: true });
void binding.prewarm('JAVA'); // idle priority; runtime only, never executes source
const sandbox = await binding.load('JAVA'); // claims the same prepared sandbox
await binding.setPrewarmEnabled?.(false); // cancels unclaimed preparation only
await binding.dispose?.();
```

Only one unclaimed runtime is retained per binding. Selecting another language
cancels that speculative work. A foreground load starts queued preparation
immediately and owns the result; subsequent toggles cannot terminate it.
Speculative failures are discarded so ordinary loading can retry. Prewarming
skips server-side rendering, hidden documents, save-data mode and 2G connections.
All normal runtime integrity, startup timeout and execution-limit checks remain
in place. This does not compile user source or preload every language at once.
