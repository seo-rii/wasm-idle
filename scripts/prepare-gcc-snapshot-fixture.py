#!/usr/bin/env python3
"""Pack a Debian 12 ARM64-hosted x86-64 G++ and its headers for the snapshot probe."""

import argparse
import gzip
import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path

from gcc_aonohako_headers import headers

# dist/unkernel.wasm in the SDK archive pinned by prepare-gcc-cross-unkernel.mjs.
KERNEL_BYTES = 12_692_003
KERNEL_SHA256 = "a0a4efd7c0d321fab7fb1d287659550586fc7aad0cd41c645fe0e3f090ba12ab"


def sdk_file(path, root):
    resolved = path.resolve(strict=True)
    resolved.relative_to(root)
    if not resolved.is_file():
        raise ValueError(f"Expected a regular file: {path}")
    return resolved


def header_files(directory, root, guest_path, ancestors=()):
    resolved = directory.resolve(strict=True)
    resolved.relative_to(root)
    if resolved in ancestors:
        raise ValueError(f"Directory symlink loop: {directory}")
    for child in sorted(resolved.iterdir()):
        name = f"{guest_path}/{child.name}"
        if child.is_dir():
            yield from header_files(child, root, name, (*ancestors, resolved))
        else:
            yield "sysroot", name, sdk_file(child, root), 0o644


def fixture_files(host_usr, sysroot):
    gcc_dir = host_usr / "lib/gcc-cross/x86_64-linux-gnu/12"
    libraries = ("libisl.so.23", "libmpc.so.3", "libmpfr.so.6", "libgmp.so.10", "libzstd.so.1")
    tools = [
        ("/g++", host_usr / "bin/x86_64-linux-gnu-g++-12", 0o755),
        ("/cc1plus", gcc_dir / "cc1plus", 0o755),
    ]
    tools.extend((f"/lib/{name}", host_usr / "lib/aarch64-linux-gnu" / name, 0o644)
                 for name in libraries)
    for name, path, mode in tools:
        path = sdk_file(path, host_usr)
        with path.open("rb") as stream:
            header = stream.read(20)
        if header[:6] != b"\x7fELF\x02\x01" or header[18:20] != b"\xb7\x00":
            raise ValueError(f"Expected a little-endian AArch64 ELF: {path}")
        yield "tool", name, path, mode

    includes = sysroot / "usr/include"
    for required in ("c++/12/array", "x86_64-linux-gnu/c++/12/bits/c++config.h", "features.h"):
        sdk_file(includes / required, sysroot)
    sdk_file(gcc_dir / "include/stddef.h", host_usr)
    yield from header_files(includes, sysroot, "/usr/include")
    yield from header_files(gcc_dir / "include", host_usr, "/usr/lib/gcc/x86_64-linux-gnu/12/include")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host_usr", type=Path, help="usr directory of the unpacked ARM64 cross toolchain")
    parser.add_argument("sysroot", type=Path, help="root of the unpacked Debian amd64 target")
    parser.add_argument("output", type=Path, help="new directory for compiler.index and compiler.payload")
    parser.add_argument("--kernel", type=Path, help="add kernel.wasm.gz from the pinned SDK's unkernel.wasm")
    parser.add_argument("--aonohako-headers", type=Path, metavar="HEADERS_ROOT",
                        help="add the pinned zlib and testlib headers and notices")
    args = parser.parse_args()

    if os.path.lexists(args.output):
        parser.error(f"Output already exists: {args.output}")
    kernel = None
    if args.kernel is not None:
        with args.kernel.open("rb") as stream:
            kernel = stream.read(KERNEL_BYTES + 1)
        if len(kernel) != KERNEL_BYTES or hashlib.sha256(kernel).hexdigest() != KERNEL_SHA256:
            parser.error(f"Kernel does not match the pinned SDK: {args.kernel}")
    files = list(fixture_files(args.host_usr.resolve(strict=True), args.sysroot.resolve(strict=True)))
    extras = headers(args.aonohako_headers) if args.aonohako_headers else {}
    if extras:
        for mount, name, *_ in files:
            if mount == "sysroot" and any(name == "/" + path or name.startswith("/" + path + "/")
                                           for path in extras):
                parser.error(f"Conflicting target file: {name}")
    outputs = ["compiler.index", "compiler.payload"]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent) as scratch:
        stage = Path(scratch) / "fixture"
        stage.mkdir()
        index = []
        with (stage / "compiler.payload").open("wb") as payload:
            for mount, name, src, mode in files:
                offset = payload.tell()
                with src.open("rb") as stream:
                    shutil.copyfileobj(stream, payload)
                index.append([mount, name, offset, payload.tell() - offset, mode])
            for name, data in extras.items():
                index.append(["sysroot", "/" + name, payload.tell(), len(data), 0o644])
                payload.write(data)
        (stage / "compiler.index").write_text(json.dumps(index, separators=(",", ":")), encoding="utf-8")
        if kernel is not None:
            with (stage / "kernel.wasm.gz").open("wb") as raw:
                with gzip.GzipFile(filename="", mode="wb", compresslevel=9, fileobj=raw, mtime=0) as gz:
                    gz.write(kernel)
            outputs.append("kernel.wasm.gz")
        stage.rename(args.output)
    for name in outputs:
        sha = hashlib.sha256()
        with (args.output / name).open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                sha.update(block)
        print(f"{sha.hexdigest()}  {name}")


if __name__ == "__main__":
    main()
