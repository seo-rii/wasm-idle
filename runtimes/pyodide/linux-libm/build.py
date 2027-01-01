"""Build the optional CPython constant-folding math module on Debian 12."""

import argparse
import hashlib
import shutil
import subprocess
import tarfile
from pathlib import Path
from urllib.request import urlopen

ASSET = "libm-x86_64-glibc.wasm"
ASSET_SHA256 = "fd0ae5dadf66cbce96c885a5b1b8fe6fed08050d22d5d39976ee7c69ac6e74a6"
LIBC = Path("/usr/lib/wasm32-wasi/libc.a")
LIBC_SHA256 = "b4d69bce4aba85f9e1014c57a583b1ea642d15fb95eb0a0b1314e0fd5880a767"
DEBIAN = "https://deb.debian.org/debian/pool/main/"
GLIBC = "g/glibc/glibc_2.41.orig.tar.xz"
WASI = "w/wasi-libc/wasi-libc_0.0~git20220510.9886d3d"
ARCHIVES = {
    GLIBC: "f24aa441021121a79266f0d75242706cab8843a47901fefe74527491807f1998",
    WASI + ".orig.tar.xz": "8f9b802736a856942839d32966937c389f46e9f156415a549a6675b7535e5f74",
    WASI + "-2.debian.tar.xz": "d29dd149f8e2cd8ac72952801a3b03ead259d90c164bf51c8aa0daf1cee64476",
}
EXPORTS = ("__ieee754_atan2", "__pow", "__hypot", "__sin", "__cos", "__log", "__exp")
UNITS = (
    "branred", "e_atan2", "e_exp", "e_exp_data", "e_hypot", "e_log",
    "e_log_data", "e_pow", "e_pow_log_data", "s_sin", "sincostab",
)
HEADERS = "atnat2.h branred.h dla.h math_config.h mydefs.h uatan.tbl usncs.h".split()

# Supply the glibc internals needed for binary64 in round-to-nearest mode.
# Python consumes the returned values, without glibc symbol aliases, errno or fenv.
EMPTY_HEADERS = """
math-barriers math_private fenv_private libm-alias-finite math-narrow-eval
math-svid-compat libm-alias-double math-underflow math-use-builtins nan-high-order-bit
""".split()
SHIM = """\
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <float.h>
#define LITTLE_ENDI 1
#define HIGH_HALF 1
#define LOW_HALF 0
#define HIGH_ORDER_BIT_IS_SET_FOR_SNAN 0
#define USE_FMAX_BUILTIN 0
#define USE_FMIN_BUILTIN 0
#define __glibc_unlikely(x) (x)
#define __always_inline inline __attribute__((always_inline))
#define attribute_hidden
#define strong_alias(a,b)
#define libm_alias_finite(a,b)
#define libm_alias_double(a,b)
#define WANT_ERRNO 0
#define math_force_eval(x) ((void)0)
#define math_check_force_underflow(x) ((void)0)
#define math_check_force_underflow_nonneg(x) ((void)0)
#define math_narrow_eval(x) (x)
#define math_opt_barrier(x) (x)
#define __set_errno(x) ((void)0)
#define SET_RESTORE_ROUND(x)
#define SET_RESTORE_ROUND_53BIT(x)
#define hidden_def(x)
#define sqrt __builtin_sqrt
#define fabs __builtin_fabs
#define copysign __builtin_copysign
"""
ERRORS = """\
#include "math_config.h"
double __math_oflow(uint32_t sign) { return sign ? -INFINITY : INFINITY; }
double __math_uflow(uint32_t sign) { return sign ? -0.0 : 0.0; }
double __math_divzero(uint32_t sign) { return sign ? -INFINITY : INFINITY; }
double __math_invalid(double x) { return NAN; }
"""


def verify(path, expected):
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != expected:
        raise SystemExit(f"{path}: expected SHA-256 {expected}, got {digest}")


def extract(archive, files):
    """Copy only the named members from the already verified source archive."""
    with tarfile.open(archive, "r|xz") as tar:
        for member in tar:
            target = files.pop(member.name, None)
            if target:
                target.write_bytes(tar.extractfile(member).read())
                if not files:
                    return
    raise SystemExit(f"{archive}: missing {', '.join(files)}")


def prepare_sources(source, src):
    licenses = source / "licenses"
    licenses.mkdir(exist_ok=True)
    here = Path(__file__).resolve().parent
    if here != source:
        for name in ("build.py", "README.md"):
            shutil.copyfile(here / name, source / name)
        shutil.copyfile(here.parents[2] / "LICENSE", licenses / "wasm-idle-LICENSE")

    for path, digest in ARCHIVES.items():
        archive = source / Path(path).name
        if not archive.exists():
            temporary = archive.with_suffix(".part")
            with urlopen(DEBIAN + path, timeout=60) as response, temporary.open("wb") as out:
                shutil.copyfileobj(response, out)
            verify(temporary, digest)
            temporary.replace(archive)
        else:
            verify(archive, digest)

    files = {
        f"glibc-2.41/sysdeps/ieee754/dbl-64/{name}": src / name
        for name in HEADERS + [f"{unit}.c" for unit in UNITS]
    }
    files["glibc-2.41/COPYING.LIB"] = licenses / "COPYING.LIB"
    extract(source / Path(GLIBC).name, files)

    root = "wasi-libc-0.0~git20220510.9886d3d/"
    files = {
        root + name: licenses / name
        for name in ("LICENSE", "LICENSE-APACHE", "LICENSE-APACHE-LLVM", "LICENSE-MIT")
    }
    files[root + "libc-top-half/musl/COPYRIGHT"] = licenses / "musl-COPYRIGHT"
    extract(source / Path(WASI + ".orig.tar.xz").name, files)
    extract(
        source / Path(WASI + "-2.debian.tar.xz").name,
        {"debian/copyright": licenses / "wasi-libc-copyright"},
    )

    for name in EMPTY_HEADERS:
        (src / f"{name}.h").write_text("")
    (src / "glibc.h").write_text(SHIM)
    (src / "math-errors.c").write_text(ERRORS)


def replace_exact(text, name, old, new, expected=1):
    count = text.count(old)
    if count != expected:
        raise SystemExit(f"{name}: expected {expected} occurrences of {old!r}, got {count}")
    return text.replace(old, new)


# Match the x86-64 FMA build's rounding across C statements. Fuse range
# reduction, but round the reused product once in the subnormal path.
EXP_EDITS = (
    ("math_narrow_eval (z + Shift)", "__builtin_fma (InvLn2N, x, Shift)"),
    ("  y = scale + scale * tmp;", "  double product = scale * tmp;\n  y = scale + product;"),
    ("lo = scale - y + scale * tmp;", "lo = scale - y + product;"),
)
# pow also fuses the final polynomial term into the log tail.
POW_EDITS = (
    ("p = (ar3\n       * (A[1]", "p = ((A[1]"),
    (
        "lo = lo1 + lo2 + lo3 + lo4 + p;",
        "lo = __builtin_fma (ar3, p, lo1 + lo2 + lo3 + lo4);",
    ),
)
# Near 1, log folds the last polynomial multiply into the low correction.
LOG_EDITS = (
    ("y = r3 * (B[1]", "y = (B[1]"),
    ("y += lo;", "y = __builtin_fma (r3, y, lo);"),
)


def patch_c(src):
    for name, edits in (
        ("e_exp.c", EXP_EDITS),
        ("e_pow.c", EXP_EDITS + POW_EDITS),
        ("e_log.c", LOG_EDITS),
    ):
        path = src / name
        text = path.read_text()
        for old, new in edits:
            text = replace_exact(text, name, old, new)
        date = "2027-01-01" if name == "e_pow.c" else "2026-12-30"
        path.write_text(f"/* wasm-idle, {date}: match x86-64 FMA rounding. */\n" + text)


# LLVM's fmuladd permits separate rounds on Wasm. fma requires one round
# via musl. Audit (fmuladd mentions including its declaration, resulting
# fma declarations) before merging the duplicate declarations.
FMA_COUNTS = {
    "e_atan2": (46, 2),
    "e_exp": (9, 2),
    "e_log": (18, 2),
    "e_pow": (17, 2),
    "s_sin": (132, 1),
}


def require_fma(unit, ir):
    mentions, expected = FMA_COUNTS.get(unit, (0, 0))
    ir = replace_exact(ir, unit, "llvm.fmuladd.f64", "llvm.fma.f64", mentions)
    declarations = [
        line for line in ir.splitlines() if line.startswith("declare double @llvm.fma.f64(")
    ]
    if len(declarations) != expected or len(set(declarations)) > 1:
        raise SystemExit(f"{unit}: unexpected FMA declarations {declarations}")
    if expected == 2:
        ir = ir.replace(declarations[0] + "\n", "", 1)
    return ir


def build(out):
    verify(LIBC, LIBC_SHA256)
    source = out / "source"
    src = source / "src"
    objects = out / "obj"
    src.mkdir(parents=True, exist_ok=True)
    objects.mkdir(exist_ok=True)
    prepare_sources(source, src)
    patch_c(src)

    clang = ["clang-16", "--target=wasm32-wasi", "-O2"]
    inputs = []
    for unit in sorted((*UNITS, "math-errors")):
        # These two units use the non-FMA path in the reference library.
        flags = ["-ffp-contract=off"] if unit in ("e_hypot", "branred") else [
            "-ffp-contract=on", "-D__FP_FAST_FMA"
        ]
        result = subprocess.run(
            [
                *clang, "--sysroot=/usr", "-fno-math-errno", "-fwrapv", *flags,
                "-I.", "-include", "glibc.h", "-S", "-emit-llvm", f"{unit}.c", "-o", "-",
            ],
            cwd=src, check=True, stdout=subprocess.PIPE, text=True,
        )
        ir = objects / f"{unit}.ll"
        ir.write_text(require_fma(unit, result.stdout))
        obj = objects / f"{unit}.o"
        subprocess.run([*clang, "-x", "ir", "-c", ir, "-o", obj], check=True)
        inputs.append(obj)

    module = objects / ASSET
    subprocess.run(
        [
            "wasm-ld-16", "--no-entry", "--strip-all", *(f"--export={name}" for name in EXPORTS),
            *inputs, LIBC, "-o", module,
        ],
        check=True,
    )
    verify(module, ASSET_SHA256)
    module.replace(out / ASSET)
    print(f"{ASSET_SHA256}  {out / ASSET}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build-dir", required=True, type=Path)
    build(parser.parse_args().build_dir.resolve())
