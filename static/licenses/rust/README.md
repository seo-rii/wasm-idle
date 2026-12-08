# Rust browser toolchain notices

The playground serves a custom Rust 1.99.0 compiler with integrated LLVM and LLD 22.1.8.
The [producer lock](https://github.com/seo-rii/wasm-idle/blob/d062a97ce05da4ea73fbe3def03e06db226f1d71/runtimes/wasm-rust/producer-lock.json)
records the input commits and patch hashes. The [runtime manifest](https://github.com/seo-rii/wasm-idle/blob/d062a97ce05da4ea73fbe3def03e06db226f1d71/static/wasm-rust/runtime/runtime-manifest.v3.json)
identifies the shipped compiler, targets and browser assets.

| Material | Upstream record |
| --- | --- |
| [Rust compiler and standard library](./compiler/COPYRIGHT) | The Rust project offers MIT or Apache-2.0 for its own code and identifies separately licensed components in its copyright record. [Rust source at the producer revision](https://github.com/rust-lang/rust/tree/48c2cee70232ecc3a6a8e285b2e15620b39f82a7) |
| [LLVM](./llvm/llvm/LICENSE.TXT) and [LLD](./llvm/lld/LICENSE.TXT) | Apache-2.0 with LLVM exceptions and additional component notices. [LLVM source at the producer revision](https://github.com/rust-lang/llvm-project/tree/52ed14fcd56afc30f9cccd8ca8ce237c2eef7e04) |
| [wasi-libc](./wasi-libc/LICENSE) and [backtrace-rs](./backtrace-rs/LICENSE-MIT) | The producer pins both source trees. See the component-specific terms in the wasi-libc license and the MIT or Apache-2.0 terms for backtrace-rs. [wasi-libc](https://github.com/WebAssembly/wasi-libc/tree/08799da37ae52955427ebec1336b49d6a8eb5051) · [backtrace-rs](https://github.com/rust-lang/backtrace-rs/tree/d902726a1dcdc1e1c66f73d1162181b5423c645b) |
| [Browser compiler patches](./producer/THIRD_PARTY_NOTICES.md) | The producer adapts patches from wasm-compilers (Apache-2.0) and includes code from libloading (ISC). [Producer notices and sources](https://github.com/seo-rii/wasm-llvm/tree/f0bc53cf271ef2d0a446fe85869e53e71c59ff2e/producer/rust-browser) |
| [Browser WASI shim](./browser-wasi-shim/LICENSE-MIT) and [Bytecode Alliance tools](./jco/LICENSE) | The shim is by bjorn3 and contributors. Jco, its preview2 shim and the Wasmtime command adapter have Apache-2.0 terms with LLVM exceptions. [Browser WASI shim](https://github.com/bjorn3/browser_wasi_shim/tree/4a55f2a519d0ddfa7e4609c42e0c9769c37c9ae8) · [Jco](https://github.com/bytecodealliance/jco) · [Wasmtime](https://github.com/bytecodealliance/wasmtime/blob/4b6e96151f53705fc8c245e5d8efef31b0637eed/LICENSE) |

The five shipped Jco Wasm files (including the preview1 command adapter) and its browser entry
match jco 1.19.0 after any transport compression is removed. All nine shipped preview2-shim
browser modules match version 0.17.9 byte for byte. These versions also appear in the
[dependency lock at the time the files were imported](https://github.com/seo-rii/wasm-idle/blob/fe86cca65b04d322f7147ef5aca74f4ecff4c67f/pnpm-lock.yaml#L531-L541).
The license text here matches those two releases. [Jco 1.19.0](https://github.com/bytecodealliance/jco/blob/05555c14544a780ad366919068519a99c3d3e98d/LICENSE) · [Preview2-shim 0.17.9](https://github.com/bytecodealliance/jco/blob/f73a907182ea64e4b3c6b5a21704f65fdc3f037d/packages/preview2-shim/LICENSE)

The current JavaScript dependency lock describes inputs for a new build. When redistributing
prebuilt assets, use the deployed files to identify their components. These notices cover the
listed inputs. A complete inventory of all code linked into the custom compiler, sysroots and
component tools has not been established here.
