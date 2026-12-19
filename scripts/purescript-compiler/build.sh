#!/usr/bin/env bash
# Build the compiler on Linux x86-64 from pinned Haskell sources. Keep the
# toolchain, Hackage index, Cabal artifacts and user configuration isolated.
set -euo pipefail
if [[ $# -ne 1 || $(uname -sm) != 'Linux x86_64' ]]; then
	echo "Usage on Linux x86-64: $0 OUTPUT_DIRECTORY" >&2
	exit 2
fi
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1"
out=$(realpath "$1")
scratch=$(mktemp -d)
trap 'rm -r -- "$scratch"' EXIT
cd "$scratch"
export HOME="$scratch/home" CABAL_DIR="$scratch/cabal-dir" TMPDIR="$scratch/tmp"
export LANG=C.UTF-8 LC_ALL=C.UTF-8
mkdir -p bin ghc sdk host "$HOME" "$CABAL_DIR" "$TMPDIR"

fetch() {
	curl --proto '=https' -fsSL --retry 3 --max-time 600 "$2" -o "$1"
	printf '%s  %s\n' "$3" "$1" | "$4" -c -
}

# Tool checksums from haskell-wasm/ghc-wasm-meta at
# 6f911889c1f76be809c667f4420dd542d6d6b163. Use its native bignum build.
bindists=https://github.com/haskell-wasm/ghc-wasm-bindists/releases/download
fetch ghc.tar.xz "$bindists/20250907T202122/wasm32-wasi-ghc-native.tar.xz" \
	26d205124c6ad6cdd0ecc8bcf982671b69e4613fb5ecf4cfe3cdec911cc4002f sha256sum
fetch sdk.tar.gz "$bindists/20250828T030121/wasi-sdk.tar.gz" \
	fa6181c1d227219815ce5fe18b39eb7664a9f58fedcf6c46b3a56c70b6a01c8e sha256sum
fetch ffi.zip "$bindists/20250310T060803/libffi-wasm" \
	526f4672ef732a5d29cc560bdd19809f2149a3338f295a2ad4d9d4da38a5234b sha256sum
fetch cabal.tar.xz https://downloads.haskell.org/cabal/cabal-install-3.14.2.0/cabal-install-3.14.2.0-x86_64-linux-alpine3_18.tar.xz \
	1eae393b3e93a36149b3c37f13794365d759a358c245b276fe5df5e62f86b879b70040ba32c7e9d8a87b0385236419255382fc7a185dc35f61b63af9de1c5238 sha512sum
fetch happy.deb https://deb.debian.org/debian/pool/main/h/happy/happy_1.20.0-1_amd64.deb \
	8f28540bc91c14fda6cfd689bca0e04e062600c9e62d64396b98bfa52c858f75 sha256sum
fetch alex.deb https://deb.debian.org/debian/pool/main/a/alex/alex_3.2.7.1-3_amd64.deb \
	e640c3b44708f658bc5f69c435f9f8abe57ac368f7cedea765449e1845e37684 sha256sum

tar -xzf sdk.tar.gz --strip-components=1 -C sdk
unzip -q ffi.zip
cp out/libffi-wasm/include/* sdk/share/wasi-sysroot/include/wasm32-wasi/
cp out/libffi-wasm/lib/* sdk/share/wasi-sysroot/lib/wasm32-wasi/
tar -xJf cabal.tar.xz -C bin cabal
dpkg-deb -x alex.deb host
dpkg-deb -x happy.deb host
export happy_datadir="$scratch/host/usr/share/happy" alex_datadir="$scratch/host/usr/share/alex"
export PATH="$scratch/bin:$scratch/ghc/bin:$scratch/sdk/bin:$scratch/host/usr/bin:$PATH"
export CC="$scratch/sdk/bin/wasm32-wasi-clang" CXX="$scratch/sdk/bin/wasm32-wasi-clang++"
export AR="$scratch/sdk/bin/llvm-ar" LD="$scratch/sdk/bin/wasm-ld" RANLIB="$scratch/sdk/bin/llvm-ranlib"

# Run the relocatable bindist in place. Omit docs, the compiler-as-a-library
# package and profiling archives. Keep dynamic libraries for Template Haskell.
tar -xJf ghc.tar.xz -C ghc --strip-components=1 \
	--exclude='*/doc' --exclude='*/html' --exclude='*/latex' \
	--exclude='*/ghc-9.15-5760' --exclude='*/ghc-9.15-5760.conf' \
	--exclude='*/libHSghc-9.15-5760-*.so' --exclude='*/haddock-*' \
	--exclude='*/libHShaddock-*.so' --exclude='*/wasm32-wasi-haddock*' \
	--exclude='*_p.a' --exclude='*.p_hi' --exclude='*.p_dyn_hi' --exclude='*_p-ghc*.so'
sed -i "s|/home/ghc/.ghc-wasm/wasi-sdk|$scratch/sdk|g" ghc/lib/settings
wasm32-wasi-ghc-pkg recache
python3 "$here/sources.py"
printf 'repository packages\n  url: file+noindex://%s/hackage\n' "$scratch" > "$CABAL_DIR/config"
cd work
python3 "$here/prepare.py"
cabal --with-compiler=wasm32-wasi-ghc --with-hc-pkg=wasm32-wasi-ghc-pkg \
	--with-hsc2hs=wasm32-wasi-hsc2hs build exe:purs-browser -j3
compiler=$(find dist-newstyle -path '*/build/purs-browser/purs-browser.wasm')
llvm-strip --strip-all -o "$out/purs.wasm" "$compiler"
cp "$scratch/NOTICE.compiler.txt" "$out/"
sha256sum "$out/purs.wasm" "$out/NOTICE.compiler.txt"
