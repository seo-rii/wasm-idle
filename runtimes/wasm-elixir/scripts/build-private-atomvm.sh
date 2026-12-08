#!/usr/bin/env bash
set -euo pipefail

# Rebuild the single-scheduler VM used by the browser Elixir and Erlang evaluator.
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
output_dir="$(cd "$script_dir/.." && pwd)/dist/atomvm"
pin=6c3208c7b3dbc7dacc35a19f8de1fa80b358ac73
work_dir="$(mktemp -d)"
trap 'rm -rf -- "$work_dir"' EXIT

fetch() {
    curl --fail --location --retry 2 --output "$work_dir/$1" "$2"
    (cd "$work_dir" && printf '%s  %s\n' "$3" "$1" | sha256sum --check)
}

fetch fissionvm.tar.gz "https://codeload.github.com/software-mansion-labs/FissionVM/tar.gz/$pin" dcf9b3357c8463faa9178b639487d0b4f88050d948c550eaa2cedf4e73d9e33e
fetch mbedtls.tar.bz2 'https://github.com/Mbed-TLS/mbedtls/releases/download/v3.6.3.1/mbedtls-3.6.3.1.tar.bz2' 243ed496d5f88a5b3791021be2800aac821b9a4cc16e7134aa413c58b4c20e0c
tar xf "$work_dir/fissionvm.tar.gz" -C "$work_dir"
tar xf "$work_dir/mbedtls.tar.bz2" -C "$work_dir"
source_dir="$work_dir/FissionVM-$pin"
patch -d "$source_dir" -p1 < "$script_dir/atomvm-jspi.patch"

(
    cd "$work_dir"
    erlc +deterministic "$script_dir/../src/wasm_idle_stdio.erl" \
        "$script_dir/../vendor/popcorn/elixir/src/vendor_packbeam/packbeam_api.erl"
    erl -noshell -pa . -eval 'ok = packbeam_api:create("stdio.avm", ["wasm_idle_stdio.beam"]), halt().'
)

# AVM keeps source locations in its error strings. Map ephemeral build directories
# to the virtual source root used to produce the checked-in VM.
virtual_root=/tmp/jspi-atomvm-private
emcmake cmake -G Ninja -S "$source_dir/src/platforms/emscripten" -B "$work_dir/build" \
    -DCMAKE_BUILD_TYPE=Release "-DCMAKE_C_FLAGS=-ffile-prefix-map=$work_dir=$virtual_root" \
    -DAVM_EMSCRIPTEN_ENV=web -DAVM_DISABLE_SMP=ON \
    -DAVM_STDIO_ARCHIVE="$work_dir/stdio.avm" -DAVM_DISABLE_TASK_DRIVER=ON -DFETCHCONTENT_SOURCE_DIR_MBEDTLS="$work_dir/mbedtls-3.6.3.1" \
    -DENABLE_TESTING=OFF -DENABLE_PROGRAMS=OFF
cmake --build "$work_dir/build" --target AtomVM --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-4}"
mkdir -p "$output_dir"
# Emscripten also records the absolute --pre-js path in two generated comments.
python3 - "$work_dir" "$virtual_root" "$output_dir/AtomVM.mjs" <<'PYTHON'
from pathlib import Path
import sys

work, virtual, target = sys.argv[1:]
loader = (Path(work) / "build/src/AtomVM.mjs").read_text()
Path(target).write_text(loader.replace(work + "/FissionVM-", virtual + "/FissionVM-"))
PYTHON
cp "$work_dir/build/src/AtomVM.wasm" "$output_dir/"
