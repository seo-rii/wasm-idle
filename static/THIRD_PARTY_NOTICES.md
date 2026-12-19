# wasm-idle third-party notices

The MIT license covers original wasm-idle application and SDK code. Individual packages and
downloadable toolchains also contain work by other authors. When redistributing any of those
files, retain the applicable upstream copyright notices, license texts, and exceptions. For
copyleft binaries, provide corresponding source as required by the applicable license.
The SDK and the hosted playground have different contents. Hosting a copy of the playground
can distribute compiler binaries to visitors' browsers.

| Component | Terms and source records |
| --- | --- |
| LLVM and GCC hosts | The LLVM host package declares MIT together with Apache-2.0 with LLVM exceptions and ships LLVM and Emscripten notices. The GCC package supplies a host for separately distributed GCC and binutils. [LLVM package](https://github.com/seo-rii/wasm-idle/tree/main/packages/llvm-core) · [GCC distribution](https://github.com/seo-rii/wasm-idle/tree/main/packages/gcc#readme) |
| Rust | The integrated Rust 1.99 compiler and LLVM 22.1.8 use the upstream terms for the revisions in the producer lock. These inputs differ from the archived standalone compiler. [Compiler and sysroot notices](https://github.com/seo-rii/wasm-idle/tree/main/static/licenses/rust) · [Producer lock](https://github.com/seo-rii/wasm-idle/blob/main/runtimes/wasm-rust/producer-lock.json) |
| Coq | The browser receives the jsCoq kernel under AGPL-3.0-or-later. Coq and SerAPI have LGPL terms. Keep the release's license inventory, corresponding source and build materials with the distribution. [Source and licenses](https://github.com/seo-rii/wasm-idle/tree/main/runtimes/wasm-coq#readme) |
| Haskell | The GHC browser image contains separately licensed Haskell and native code. The runtime notice identifies evidence from the shipped image and unresolved source and redistribution questions. [Haskell distribution record](https://github.com/seo-rii/wasm-idle/blob/main/static/wasm-haskell/THIRD_PARTY_NOTICES.md) |
| Java and Bash | The Java browser compiler includes OpenJDK javac code under GPLv2 with the Classpath Exception. The Bash distribution includes GPL terms and source materials. [Java notices](https://github.com/seo-rii/wasm-idle/blob/main/static/teavm/THIRD_PARTY_NOTICES.md) · [Bash distribution](https://github.com/seo-rii/wasm-idle/tree/main/artifacts/container-bash/readline-control) |
| MoonBit | The compiler's public-source license has additional service terms. The default publishing path withholds its payload pending review. [Service policy](https://github.com/seo-rii/wasm-idle/blob/main/docs/moonbit.md) |
| APECode and the editor wrapper | The bundled APECode snapshot and the published `@seorii/monaco@0.2.0` wrapper lack an explicit upstream license grant. Obtain the applicable rights before redistributing them. [APECode notice](https://github.com/seo-rii/wasm-idle/blob/main/static/wasm-apecode/UPSTREAM-LICENSE-NOTICE.txt) · [Editor package](https://www.npmjs.com/package/@seorii/monaco/v/0.2.0) |
| Rattle | The unofficial Rattle 3237c14 x86-64 build (Apache-2.0) runs in Roomette f827406 (MIT) with Go and golang.org/x/arch (BSD). Retain the [combined license archive](https://github.com/seo-rii/wasm-idle/blob/main/static/wasm-rattle/NOTICE.txt.gz) with the compiler. The separately fetched upstream kernel contains GPLv2 Linux and BusyBox. [Sources and rebuild instructions](https://github.com/seo-rii/wasm-idle/blob/main/docs/language-ports/rattle.md) · [Kernel distribution record](https://github.com/adrianliechti/roomette/blob/f827406bd6b334b5f9f839999ee579531423978a/bundle/THIRD-PARTY.md) |
| MiniZinc | The optional browser bundle ships the MiniZinc 2.11.0 compiler and the minizinc-js 4.6.0 loader (MPL-2.0) with Gecode, Chuffed and HiGHS (MIT) and COIN-OR CBC with Clp, Cgl, Osi and CoinUtils (EPL-2.0) as one Wasm binary. Keep the delivered license files and point recipients to the MPL-2.0 and EPL-2.0 sources. [Runtime notices](https://github.com/seo-rii/wasm-idle/tree/main/runtimes/wasm-minizinc) · [MiniZinc source](https://github.com/MiniZinc/libminizinc) · [COIN-OR source](https://github.com/coin-or/Cbc) |
| Octave | The browser distribution includes GNU Octave and GNU FreeFont files from the binary package. Check the corresponding sources, build materials, and separate font notices when redistributing this runtime. [Octave packaging](https://github.com/seo-rii/wasm-idle/blob/main/scripts/sync-wasm-octave.mjs) · [GNU FreeFont license](https://www.gnu.org/software/freefont/license.html) |

For other languages or substituted assets, consult the runtime's own license files, exact
source versions, and build records. The component list above covers selected distributions.
[Runtime sources](https://github.com/seo-rii/wasm-idle/tree/main/runtimes) · [Playground assets](https://github.com/seo-rii/wasm-idle/tree/main/static)
