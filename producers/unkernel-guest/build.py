#!/usr/bin/env python3
"""Build the guest launcher, stock emulator and optional Durante emulator."""

import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
LOCK = HERE / "inputs.lock.json"
PREBUILT = HERE / "prebuilt"
OUTPUTS = ("qemu-x86_64", "guest-run")
DURANTE = "qemu-x86_64-durante"


def emulator_delta(original, metered):
    """Offsets followed by word differences for the fixed little-endian ELFs.

    Most code simply moved at link time. Keep the displacement across blocks
    until the bits start to differ, then look for a better nearby alignment.
    A poor match only costs compressed bytes. All differences are stored.
    """
    offsets = bytearray()
    aligned = bytearray()
    shift = 0
    for start in range(0, len(metered), 256):
        block = metered[start:start + 256]
        n = len(block)
        value = int.from_bytes(block, "little")

        def distance(pos):
            return (value ^ int.from_bytes(original[pos:pos + n], "little")).bit_count()

        offset = min(max(0, start + shift), len(original) - n)
        if distance(offset) > n // 2:
            nearby = range(max(0, offset - 1024), min(len(original) - n, offset + 1024) + 1, 4)
            best = min(nearby, key=distance)
            if distance(best) + n // 4 < distance(offset):
                offset = best
                shift = offset - start
        offsets.extend(struct.pack("<i", offset - start))
        aligned.extend(original[offset:offset + n])

    # Subtract whole instructions so carries in relocated addresses disappear.
    words = memoryview(aligned).cast("I")
    for index, word in enumerate(memoryview(metered).cast("I")):
        words[index] = (word - words[index]) & 0xffffffff
    return bytes(offsets + aligned)


def receipt(data):
    return {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def fetch(cache, item):
    archive = cache / item["url"].rsplit("/", 1)[1]
    if not archive.exists():
        partial = archive.with_name(archive.name + ".part")
        subprocess.run(
            ["curl", "--fail", "--silent", "--show-error", "--location", "--max-time", "600",
             "--max-filesize", str(item["bytes"]), item["url"], "--output", str(partial)],
            check=True,
        )
        partial.replace(archive)
    if receipt(archive.read_bytes()) != {key: item[key] for key in ("bytes", "sha256")}:
        raise RuntimeError(f"{archive} failed its pinned size/SHA-256 verification")
    return archive


def script(path, command):
    path.write_text(f'#!/bin/sh\nexec {command}\n')
    path.chmod(0o755)


def run(command, cwd, environment, log):
    with log.open("wb") as output:
        status = subprocess.run(command, cwd=cwd, env=environment, stdout=output,
                                stderr=subprocess.STDOUT).returncode
    if status:
        sys.stderr.write(log.read_text(errors="replace")[-4000:])
        raise SystemExit(f"{command[0]} failed with status {status}. See {log}")


def build(lock, cache, work, jobs):
    source, sysroot, tools, output = (work / name for name in ("qemu", "sysroot", "tools", "build"))
    for directory in (source, sysroot, tools, output):
        directory.mkdir()
    subprocess.run(["tar", "-xJf", fetch(cache, lock["qemu"]), "-C", source,
                    "--strip-components=1"], check=True)
    for name in ("qemu-checkpoint.patch", "qemu-fast-user.patch", "qemu-judge-signals.patch",
                 "qemu-simd-exceptions.patch", "qemu-x87-exceptions.patch",
                 "qemu-judge-processes.patch", "qemu-mmx.patch"):
        subprocess.run(["patch", "-s", "-p1", "-i", HERE / name], cwd=source, check=True)
    for item in lock["sysroot"]:
        # An apk is a signed tar archive. Its metadata files start with a dot.
        subprocess.run(["tar", "-xzf", fetch(cache, item), "-C", sysroot, "--exclude=.*",
                        "--warning=no-unknown-keyword", "usr"], check=True)
    for item in lock["tools"]:
        with zipfile.ZipFile(fetch(cache, item)) as wheel:
            wheel.extractall(tools)
    zig = tools / "ziglang/zig"
    ninja = next(tools.glob("ninja-*.data/scripts/ninja"))
    for binary in (zig, ninja):
        binary.chmod(0o755)

    # QEMU refuses NDEBUG. The hardening that it enables for hypervisors costs 8% here and
    # protects nothing: the emulated program already owns the whole disposable guest.
    flags = ("-O3 -UNDEBUG -fno-sanitize=all -fno-stack-protector -fomit-frame-pointer "
             "-ftrivial-auto-var-init=uninitialized -fzero-call-used-regs=skip "
             "-Wno-everything")
    # Assertions name their source file. Keep the temporary directory out of the program.
    flags += f' "-ffile-prefix-map={work}=/build"'
    target = "-target aarch64-linux-musl"
    script(tools / "cc", f'"{zig}" cc {target} "$@" {flags}')
    script(tools / "c++", f'"{zig}" c++ {target} "$@" {flags}')
    for name in ("ar", "ranlib"):
        script(tools / name, f'"{zig}" {name} "$@"')
    script(tools / "pkg-config", f'env PKG_CONFIG_PATH= PKG_CONFIG_SYSROOT_DIR="{sysroot}" '
           f'PKG_CONFIG_LIBDIR="{sysroot}/usr/lib/pkgconfig" pkg-config --static "$@"')
    environment = {
        **os.environ,
        "AR": str(tools / "ar"),
        "RANLIB": str(tools / "ranlib"),
        # Only QEMU's loadable modules use it, and this build has none.
        "NM": "nm",
        "PKG_CONFIG": str(tools / "pkg-config"),
        "ZIG_GLOBAL_CACHE_DIR": str(cache / "zig-cache"),
        "ZIG_LOCAL_CACHE_DIR": str(cache / "zig-cache"),
        "SOURCE_DATE_EPOCH": "0",
    }
    run(
        ["../qemu/configure", f"--cc={tools / 'cc'}", f"--cxx={tools / 'c++'}", "--host-cc=cc",
         "--cross-prefix=aarch64-linux-musl-", "--cpu=aarch64", "--static", f"--ninja={ninja}",
         "--target-list=x86_64-linux-user", "--without-default-features", "--disable-system",
         "--disable-tools", "--disable-docs", "--disable-plugins", "--disable-werror",
         "--disable-download", "--extra-ldflags=-s"],
        cwd=output, environment=environment, log=cache / "configure.log",
    )
    run([ninja, f"-j{jobs}", "qemu-x86_64"], cwd=output, environment=environment,
        log=cache / "ninja.log")
    subprocess.run([tools / "cc", "-static", "-s", "-o", output / "guest-run",
                    HERE / "guest-run.c"], env=environment, check=True)
    programs = {name: (output / name).read_bytes() for name in OUTPUTS}
    # Reuse the same configured tree. No metering code runs in the default emulator.
    subprocess.run(["patch", "-s", "-p1", "-i", HERE / "qemu-durante.patch"],
                   cwd=source, check=True)
    run([ninja, f"-j{jobs}", "qemu-x86_64"], cwd=output, environment=environment,
        log=cache / "durante.log")
    programs[DURANTE] = (output / "qemu-x86_64").read_bytes()
    return programs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache-dir", type=Path, default=ROOT / ".cache/unkernel-guest")
    parser.add_argument("--jobs", type=int, default=os.cpu_count() or 1)
    parser.add_argument("--update", action="store_true",
                        help="replace the committed programs and their receipts")
    options = parser.parse_args()
    if sys.platform != "linux" or os.uname().machine != "x86_64":
        parser.error("the pinned tools need Linux on x86-64")

    lock = json.loads(LOCK.read_text())
    cache = options.cache_dir.resolve()
    cache.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="build-", dir=cache))
    try:
        outputs = build(lock, cache, work, options.jobs)
    finally:
        shutil.rmtree(work)
    receipts = {name: receipt(data) for name, data in outputs.items()}
    outputs[DURANTE] = emulator_delta(outputs["qemu-x86_64"], outputs[DURANTE])
    if options.update:
        PREBUILT.mkdir(exist_ok=True)
        for name, data in outputs.items():
            path = PREBUILT / f"{name}.gz"
            if not path.exists() or gzip.decompress(path.read_bytes()) != data:
                path.write_bytes(gzip.compress(data, 9, mtime=0))
        lock["outputs"] = receipts
        LOCK.write_text(json.dumps(lock, indent="\t") + "\n")
    elif receipts != lock["outputs"]:
        raise SystemExit(f"The build differs from the committed programs:\n{receipts}")
    for name, data in outputs.items():
        if gzip.decompress((PREBUILT / f"{name}.gz").read_bytes()) != data:
            raise SystemExit(f"The build differs from prebuilt/{name}.gz")
    print(json.dumps(receipts, indent=2))


if __name__ == "__main__":
    main()
