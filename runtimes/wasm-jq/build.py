#!/usr/bin/env python3
"""Build the original jq 1.8.2 command-line program for WASI with a pinned Zig toolchain."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import platform
import subprocess
import tarfile
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent
JQ = {
    "version": "1.8.2",
    "url": "https://github.com/jqlang/jq/releases/download/jq-1.8.2/jq-1.8.2.tar.gz",
    "bytes": 1959950,
    "sha256": "71b8d6e8f5fe81f6c6d0d110e3892251f6ce76ed095abd315e26e6e1193af3af",
}
# github.com release downloads are not reachable from every build host. The jq Python
# binding's sdist redistributes the byte-identical upstream release archive above.
DELIVERY = {
    "name": "jq (PyPI sdist)",
    "version": "1.13.0",
    "url": "https://files.pythonhosted.org/packages/67/67/bd53dc762c2e7728b7b32bdbe59ecb74ae6bc6b7609e5063e6e44553b44f/jq-1.13.0.tar.gz",
    "bytes": 1966083,
    "sha256": "e62bdddeab3b8a0a404581a7bb6f1e8c4cc6082280870031f746074f4cac52c0",
    "member": "jq-1.13.0/deps/jq-1.8.2.tar.gz",
}
ZIG = {
    "name": "zig",
    "version": "0.17.1",
    "compiler": "clang version 22.1.8",
    "url": "https://files.pythonhosted.org/packages/59/e3/2a34676370a11c36b7cd04ffb2439c1089c0530cf4b01408c77cf7f8d9c3/ziglang-0.17.1-py3-none-manylinux_2_12_x86_64.manylinux2010_x86_64.musllinux_1_1_x86_64.whl",
    "bytes": 101083562,
    "sha256": "ea6cc5d87b033cf0aedfbc8f9549a908cae6c50ac31f1698188fa48a74524b54",
}
CONFIGURE = [
    "--build=x86_64-pc-linux-gnu",
    "--host=wasm32-unknown-wasi",
    "--disable-shared",
    "--enable-static",
    "--disable-docs",
    "--disable-maintainer-mode",
    "--disable-valgrind",
    "--disable-dependency-tracking",
    "--with-oniguruma=builtin",
]
TOOLS = {"CC": "zig cc -target wasm32-wasi", "AR": "zig ar", "RANLIB": "zig ranlib"}
CFLAGS = ["-O2", "-D_WASI_EMULATED_SIGNAL"]
LIBS = ["-lwasi-emulated-signal"]
LDFLAGS = ["-Wl,--strip-all", "-Wl,-z,stack-size=16777216"]
# Notices for the toolchain code linked into jq.wasm: Zig's compiler-rt and libc glue,
# wasi-libc and the musl sources wasi-libc builds on.
TOOLCHAIN_NOTICES = [
    "ziglang/LICENSE",
    "ziglang/lib/libc/wasi/LICENSE",
    "ziglang/lib/libc/wasi/LICENSE-APACHE",
    "ziglang/lib/libc/wasi/LICENSE-APACHE-LLVM",
    "ziglang/lib/libc/wasi/LICENSE-MIT",
    "ziglang/lib/libc/musl/COPYRIGHT",
]


def receipt(data):
    return {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def pinned(data, pin, label):
    if receipt(data) != {"bytes": pin["bytes"], "sha256": pin["sha256"]}:
        raise RuntimeError(f"{label} differs from its pin")
    return data


def fetch(pin, downloads, label):
    target = downloads / PurePosixPath(pin["url"]).name
    if not target.exists():
        downloads.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(pin["url"], timeout=300) as response:
            data = response.read()
        pinned(data, pin, label)
        target.write_bytes(data)
    return pinned(target.read_bytes(), pin, label)


def safe_extract(archive, destination, prefix):
    members = archive.getmembers()
    if len(members) > 20000 or sum(item.size for item in members) > 80_000_000:
        raise RuntimeError("jq archive exceeds extraction limits")
    for item in members:
        name = PurePosixPath(item.name)
        if name.is_absolute() or ".." in name.parts or name.parts[0] != prefix:
            raise RuntimeError("Unsafe jq archive path")
        target = destination / item.name
        if item.isdir():
            target.mkdir(parents=True, exist_ok=True)
        elif item.isfile():
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.extractfile(item).read())
            target.chmod(item.mode & 0o755)
            os.utime(target, (item.mtime, item.mtime))
        elif item.islnk():
            link = PurePosixPath(item.linkname)
            if link.is_absolute() or ".." in link.parts or link.parts[0] != prefix:
                raise RuntimeError("Unsafe jq archive link")
            target.write_bytes((destination / item.linkname).read_bytes())
            os.utime(target, (item.mtime, item.mtime))
        else:
            raise RuntimeError("Unsupported jq archive entry")
    # Restore directory times after their files so autotools sees release timestamps.
    for item in members:
        if item.isdir():
            os.utime(destination / item.name, (item.mtime, item.mtime))


def extract_zig(wheel, destination):
    with zipfile.ZipFile(io.BytesIO(wheel)) as archive:
        for info in archive.infolist():
            name = PurePosixPath(info.filename)
            if name.is_absolute() or ".." in name.parts:
                raise RuntimeError("Unsafe ziglang wheel path")
            if not name.parts or name.parts[0] != "ziglang" or info.is_dir():
                continue
            target = destination / info.filename
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.read(info))
    (destination / "ziglang/zig").chmod(0o755)
    return destination / "ziglang"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build-dir", type=Path, default=Path(tempfile.gettempdir()) / "wasm-idle-jq-build")
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    parser.add_argument("--jobs", type=int, default=2)
    args = parser.parse_args()
    if platform.system() != "Linux" or platform.machine() != "x86_64":
        raise RuntimeError("The pinned Zig toolchain is the Linux x86_64 wheel")
    build_dir = args.build_dir.resolve()
    build_dir.mkdir(parents=True, exist_ok=True)
    downloads = build_dir / "downloads"
    sdist = fetch(DELIVERY, downloads, "jq PyPI sdist")
    wheel = fetch(ZIG, downloads, "ziglang wheel")
    with tarfile.open(fileobj=io.BytesIO(sdist), mode="r:gz") as outer:
        source = pinned(outer.extractfile(DELIVERY["member"]).read(), JQ, "jq 1.8.2 release archive")
    with tempfile.TemporaryDirectory(prefix="jq-", dir=build_dir) as temporary:
        temporary = Path(temporary)
        zig = extract_zig(wheel, temporary / "toolchain")
        environment = {
            "PATH": f"{zig}{os.pathsep}{os.environ.get('PATH', '/usr/bin:/bin')}",
            "HOME": str(temporary),
            "LC_ALL": "C",
            "TZ": "UTC",
            "SOURCE_DATE_EPOCH": "0",
            "ZIG_GLOBAL_CACHE_DIR": str(temporary / "zig-cache"),
            "ZIG_LOCAL_CACHE_DIR": str(temporary / "zig-cache"),
        }
        version = subprocess.check_output(["zig", "version"], env=environment, text=True).strip()
        compiler = subprocess.check_output(["zig", "cc", "--version"], env=environment, text=True).splitlines()[0]
        if version != ZIG["version"] or compiler != ZIG["compiler"]:
            raise RuntimeError(f"Use Zig {ZIG['version']} ({ZIG['compiler']})")
        with tarfile.open(fileobj=io.BytesIO(source), mode="r:gz") as archive:
            safe_extract(archive, temporary, "jq-1.8.2")
        directory = temporary / "jq-1.8.2"
        variables = [f"{name}={value}" for name, value in TOOLS.items()]
        variables += [f"CFLAGS={' '.join(CFLAGS)}", f"LIBS={' '.join(LIBS)}", f"LDFLAGS={' '.join(LDFLAGS)}"]
        subprocess.run(["sh", "./configure", *CONFIGURE, *variables], cwd=directory, env=environment,
                       check=True, stdout=subprocess.DEVNULL)
        subprocess.run(["make", f"-j{args.jobs}"], cwd=directory, env=environment, check=True,
                       stdout=subprocess.DEVNULL)
        wasm = (directory / "jq").read_bytes()
        if not wasm.startswith(b"\0asm"):
            raise RuntimeError("jq build did not emit WebAssembly")
        license_bytes = b"".join([
            (directory / "COPYING").read_bytes(),
            b"\n\n=== Oniguruma 6.9.10 (vendor/oniguruma/COPYING) ===\n\n",
            (directory / "vendor/oniguruma/COPYING").read_bytes(),
        ])
        notice_inputs = {name: (temporary / "toolchain" / name).read_bytes() for name in TOOLCHAIN_NOTICES}
    notices = b"jq WASI runtime third-party notices (Zig 0.17.1 toolchain code linked into jq.wasm)\n" + b"".join(
        b"\n=== " + name.encode() + b" ===\n\n" + data for name, data in notice_inputs.items()
    )
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    artifacts = {"jq.wasm": wasm, "LICENSE.txt": license_bytes, "THIRD_PARTY_NOTICES.txt": notices}
    for name, data in artifacts.items():
        (output / name).write_bytes(data)
    manifest = {
        "schemaVersion": 1,
        "language": "JQ",
        "implementation": {
            "name": "jq", **JQ, "license": "MIT",
            "bundled": ["Oniguruma 6.9.10 (BSD-2-Clause)", "decNumber (ICU)", "dtoa (David M. Gay)"],
        },
        "sourceDelivery": DELIVERY,
        "producer": {
            "name": ZIG["name"], "version": ZIG["version"], "compiler": ZIG["compiler"],
            "package": {key: ZIG[key] for key in ("url", "bytes", "sha256")},
            "target": "wasm32-wasi", "configure": CONFIGURE, "tools": TOOLS,
            "cflags": CFLAGS, "libs": LIBS, "ldflags": LDFLAGS, "patches": [],
            "inputs": {"build.py": receipt((ROOT / "build.py").read_bytes())},
            "notices": {name: receipt(data) for name, data in notice_inputs.items()},
        },
        "artifacts": {name: receipt(data) for name, data in artifacts.items()},
        "execution": {
            "argv": ["jq", "-f", "<activePath>", "...programArgs"],
            "env": ["NO_COLOR=1"],
            "stdin": "original jq input parser over WASI fd 0, including delayed input and EOF",
            "exitStatus": "original jq exit codes (2 usage, 3 compile error, 5 runtime/input error, halt_error)",
        },
    }
    (output / "runtime-build.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(json.dumps(manifest["artifacts"]))


if __name__ == "__main__":
    main()
