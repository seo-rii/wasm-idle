# MiniZinc official WebAssembly build

The runtime comes from the npm package `minizinc@4.6.0`
(https://registry.npmjs.org/minizinc/-/minizinc-4.6.0.tgz, MPL-2.0), the JavaScript
interface that powers the official MiniZinc Playground (https://js.minizinc.dev). The sync
script verifies the tarball's npm integrity and SHA-256, then pins `dist/minizinc.wasm`,
`dist/minizinc.data` and `dist/minizinc-worker.js` by size and SHA-256. The Wasm program and the
data package are delivered unchanged. The Emscripten loader is taken from
`minizinc-worker.js` with only the package's own `postMessage` bridge removed and an ES-module
export added; wasm-idle's runner Worker drives the same loader instead.

The minizinc-js release workflow (`.github/workflows/build.yml` at tag `v4.6.0` of
https://github.com/MiniZinc/minizinc-js) packages the
`minizinc-compiler-only-wasm32-emscripten.tar.gz` asset of the matching MiniZinc release
(https://github.com/MiniZinc/libminizinc). The bundled compiler reports itself as MiniZinc
2.11.0, build number 44217507450. The exact Emscripten and solver revisions are recorded by that
upstream build, not by the npm package.

| Component                                            | Version reported by the bundle | License                            | Notice file                                                         |
| ---------------------------------------------------- | ------------------------------ | ---------------------------------- | ------------------------------------------------------------------- |
| MiniZinc compiler and standard library (libminizinc) | 2.11.0                         | MPL-2.0                            | `LICENSE`                                                           |
| minizinc-js loader (`minizinc-worker.js`)            | 4.6.0                          | MPL-2.0                            | `LICENSE`                                                           |
| Gecode (with the MiniZinc Gecode presolver)          | 6.6.0                          | MIT (Gecode license agreement)     | `LICENSE.gecode`                                                    |
| Chuffed                                              | 0.14.0                         | MIT                                | `LICENSE.chuffed`                                                   |
| HiGHS                                                | 1.16.0                         | MIT                                | `LICENSE.highs`                                                     |
| COIN-OR CBC with Clp, Cgl, Osi and CoinUtils         | 2.10.13 / 1.17.11              | EPL-2.0                            | `LICENSE.coin-or`                                                   |
| Emscripten runtime code in the loader                | not reported                   | MIT or University of Illinois/NCSA | see https://github.com/emscripten-core/emscripten/blob/main/LICENSE |

`LICENSE` is the license file of the pinned npm tarball. The solver license texts were obtained
from the public upstream tags that match the versions the bundle reports:
Gecode `release-6.6.0`, Chuffed `0.14.0`, HiGHS `v1.16.0` and CBC `releases/2.10.13` (the
COIN-OR projects share the same EPL-2.0 text). These are notice-source pins, not a claim that the
deployed binary was built from those exact trees.

The MPL-2.0 and EPL-2.0 components are distributed in binary form. Their corresponding source is
available from https://github.com/MiniZinc/libminizinc, https://github.com/MiniZinc/minizinc-js
and https://github.com/coin-or. These components keep their original license terms; this
consumer does not relicense them under wasm-idle's MIT license.
