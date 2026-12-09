#!/usr/bin/env bash
set -euo pipefail

# Build the GMP source candidate and exercise it independently of the GHC image.
# Usage: WASI_SDK_PATH=/path/to/wasi-sdk bash scripts/probe-haskell-gmp-source.sh NEW_DIRECTORY
: "${WASI_SDK_PATH:?Set WASI_SDK_PATH to a WASI SDK installation}"
if [[ $# != 1 || -e $1 ]]; then
    echo "Usage: WASI_SDK_PATH=/path/to/wasi-sdk $0 NEW_DIRECTORY" >&2
    exit 2
fi
WASI_SDK_PATH=$(cd -- "$WASI_SDK_PATH" && pwd -P)
mkdir -m 700 -- "$1"
cd -- "$1"
archive_url='https://gitlab.haskell.org/api/v4/projects/ghc%2Fgmp-tarballs/repository/files/gmp-6.3.0-nodoc.tar.xz/raw?ref=01149ce3471128e9fe0feca607579981f4b64395'
curl --fail --location --silent --show-error --retry 2 "$archive_url" -o gmp.tar.xz
echo '5312838fe855512acfea6ea24197b8620643a823fe309dc6faceb3eee214f4f0  gmp.tar.xz' | sha256sum -c -
mkdir source build
tar -xJf gmp.tar.xz --no-same-owner --strip-components=1 -C source

export CC="$WASI_SDK_PATH/bin/clang"
export AR="$WASI_SDK_PATH/bin/llvm-ar"
export RANLIB="$WASI_SDK_PATH/bin/llvm-ranlib"
export NM="$WASI_SDK_PATH/bin/llvm-nm"
# The historical ghc-gmp.h records these target flags.
export CFLAGS='--target=wasm32-unknown-wasi -Wno-error=int-conversion -O3 -mcpu=lime1 -mreference-types -msimd128 -Qunused-arguments -fvisibility=hidden'
"$CC" --version
(
    cd build
    ../source/configure --build="$(../source/config.guess)" --host=wasm32-unknown-wasi \
        --enable-shared=no --enable-alloca=malloc-notreentrant --with-pic=yes
    make -j2
)

cat > consumer.c <<'EOF'
#include <gmp.h>
#include <stdio.h>

int main(void) {
    mpz_t power, product, divisor;
    mpz_inits(power, product, divisor, NULL);
    mpz_ui_pow_ui(power, 2, 127);
    mpz_sub_ui(power, power, 1);
    mpz_mul_ui(product, power, 37);
    mpz_gcd(divisor, power, product);
    gmp_printf("%s %Zd\n", gmp_version, divisor);
    mpz_clears(power, product, divisor, NULL);
    return 0;
}
EOF
"$CC" -Ibuild -c consumer.c -o consumer.o
"$CC" consumer.o build/.libs/libgmp.a -o consumer.wasm
"$CC" -mcpu=lime1 -msimd128 -mexec-model=reactor -Wl,--export-all \
    -Wl,--whole-archive build/.libs/libgmp.a -Wl,--no-whole-archive -o candidate.wasm
node --disable-warning=ExperimentalWarning --input-type=module > actual.txt <<'EOF'
import { readFile } from 'node:fs/promises';
import { WASI } from 'node:wasi';
const wasi = new WASI({ version: 'preview1', args: [], env: {}, preopens: {} });
const { instance } = await WebAssembly.instantiate(await readFile('consumer.wasm'), wasi.getImportObject());
process.exitCode = wasi.start(instance);
EOF
echo '6.3.0 170141183460469231731687303715884105727' > expected.txt
diff -u expected.txt actual.txt
cat actual.txt
