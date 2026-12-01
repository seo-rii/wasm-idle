#!/usr/bin/env python3
"""Pack a Debian 12 ARM64-hosted x86-64 G++ and its headers for the snapshot probe."""

import argparse
import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path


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
    args = parser.parse_args()

    if os.path.lexists(args.output):
        parser.error(f"Output already exists: {args.output}")
    files = list(fixture_files(args.host_usr.resolve(strict=True), args.sysroot.resolve(strict=True)))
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
        (stage / "compiler.index").write_text(json.dumps(index, separators=(",", ":")), encoding="utf-8")
        stage.rename(args.output)
    for name in ("compiler.index", "compiler.payload"):
        sha = hashlib.sha256()
        with (args.output / name).open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                sha.update(block)
        print(f"{sha.hexdigest()}  {name}")


if __name__ == "__main__":
    main()
