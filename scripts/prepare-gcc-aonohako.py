#!/usr/bin/env python3
"""Complete a trusted GCC reference sysroot from the pinned Aonohako image, offline."""

import argparse
import gzip
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path, PurePosixPath
import tarfile
import tempfile
import zlib

import gcc_aonohako_headers as profile
from gcc_aonohako_headers import read_file, relative_path


MAX_BYTES = 512 * 1024 * 1024
SYSROOT_INDEX = "__gcc_sysroot__.json"
TOOLS = ("cc1", "cc1plus", "as", "ld")
RECEIPTS = {
    "compilerReceipt": "compiler-build.json",
    "gnuReceipt": "gnu-provenance.json",
    "sources": "sources.lock.json",
    "profile": "profile.json",
    "referenceDriver": "reference-driver.json",
}


def encoded(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()


def receipt(name, data):
    return {"path": name, "bytes": len(data), "sha256": sha256(data).hexdigest()}


def read_asset(root, name, expected, compressible=False):
    # Gzip delivery receipts describe the decoded bytes consumed by the worker.
    compressed = compressible and expected["path"] == name + ".gz"
    if compressed:
        name += ".gz"
    if expected["path"] != name or not 0 < expected["bytes"] <= MAX_BYTES:
        raise ValueError(f"Invalid receipt for {name}")
    raw = read_file(root, name, MAX_BYTES)
    data = raw
    if compressed:
        with gzip.GzipFile(fileobj=BytesIO(raw)) as stream:
            data = stream.read(expected["bytes"] + 1)
    if len(data) != expected["bytes"] or sha256(data).hexdigest() != expected["sha256"]:
        raise ValueError(f"{name}: size or SHA-256 mismatch")
    return raw, data


def inspect_sysroot(data, inventory):
    # Verify the original archive against its own inventory before repacking.
    # Never extract to the host filesystem.
    with tarfile.open(fileobj=BytesIO(data), mode="r:") as archive:
        files, directories = {}, set()
        for member in archive:
            name = member.name
            relative_path(name)
            if name in files or name in directories:
                raise ValueError(f"Duplicate sysroot entry: {name}")
            if member.isdir():
                directories.add(name)
            elif member.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not member.sparse:
                start = member.offset_data
                files[name] = receipt(name, memoryview(data)[start:start + member.size])
            else:
                raise ValueError(f"Unsupported sysroot entry: {name}")
        if len(data) - archive.offset < 1024 or any(data[archive.offset:]):
            raise ValueError("Invalid sysroot trailer")
        if (len(inventory) != len(files)
                or sorted(inventory, key=lambda row: row["path"]) != [files[k] for k in sorted(files)]):
            raise ValueError("Sysroot contents differ from the original inventory")
    return files, directories


def split_sysroot(data, inventory, image):
    original, directories = inspect_sysroot(data, inventory)
    records = {name: receipt(name, image[name]) for name in sorted(image)}
    for name, row in original.items():
        if records.get(name) != row:
            raise ValueError(f"Conflicting sysroot file: {name}")
    directories.update(str(p) for name in records.keys() | directories
                       for p in PurePosixPath(name).parents if p.parts)
    if records.keys() & directories or SYSROOT_INDEX in directories or SYSROOT_INDEX in records:
        raise ValueError("Conflicting sysroot directory or reserved index")

    def pack(name):
        # Keep all upstream files, including every input to the captured static
        # link command, available without a network round trip.
        if name in original:
            return ""
        if name.startswith(("usr/include/c++/14/", "usr/include/x86_64-linux-gnu/c++/14/")):
            return "gcc14"
        if name in profile.LINK_INPUTS:
            return "stdcxxexp" if name.endswith("/libstdc++exp.a") else "libraries"
        return ""

    # The first path for each digest owns its bytes. Eager paths take priority
    # so an alias never turns a common include into an optional download.
    owners, aliases, packs = {}, [], {}
    for name in sorted(records, key=lambda n: (pack(n), n not in original, n)):
        target = owners.setdefault(records[name]["sha256"], name)
        if target == name:
            packs.setdefault(pack(name), {})[name] = image[name]
        else:
            aliases.append([name, target])
    base = packs.pop("")
    if not packs:
        raise ValueError("No optional sysroot files to split. Use the original upstream GCC manifest.")
    index = {
        "aliases": aliases,
        "files": {key: [[path, len(value)] for path, value in files.items()]
                  for key, files in packs.items()},
    }
    base[SYSROOT_INDEX] = json.dumps(index, separators=(",", ":"), ensure_ascii=False).encode()
    return base, directories, packs, list(records.values())


def write_archive(stage, name, files, directories=()):
    output = BytesIO()
    with tarfile.open(fileobj=output, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for path in sorted(directories):
            directory = tarfile.TarInfo(path)
            directory.type, directory.mode = tarfile.DIRTYPE, 0o755
            archive.addfile(directory)
        for path, contents in files.items():
            item = tarfile.TarInfo(path)
            item.size = len(contents)
            archive.addfile(item, BytesIO(contents))
    if output.tell() > MAX_BYTES:
        raise ValueError("Extended sysroot exceeds GCC's asset limit")
    data = output.getvalue()
    if name.endswith(".gz"):
        with (stage / name).open("wb") as raw:
            with gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0, compresslevel=9) as stream:
                stream.write(data)
    else:
        (stage / name).write_bytes(data)
    return receipt(name, data)


def copy_provenance(root, stage, provenance):
    # Keep the upstream source receipts intact. The extra files are accounted
    # for separately by the new inventory and the header provenance below.
    for field, name in RECEIPTS.items():
        raw, _ = read_asset(root, name, provenance[field])
        (stage / name).write_bytes(raw)
    for item in provenance["hostLicenseFiles"]:
        name = item["path"]
        if not name.startswith("licenses/"):
            raise ValueError(f"Unexpected license path: {name}")
        raw, _ = read_asset(root, name, item)
        (stage / name).parent.mkdir(parents=True, exist_ok=True)
        (stage / name).write_bytes(raw)
    for item in provenance["sourcePatches"]:
        # The source-lock patch paths are producer-relative. The distribution
        # keeps them under patches/<source>/<basename> instead.
        name = f"patches/{item['source']}/{PurePosixPath(item['path']).name}"
        data = read_file(root, name, MAX_BYTES)
        if sha256(data).hexdigest() != item["sha256"]:
            raise ValueError(f"{name}: SHA-256 mismatch")
        (stage / name).parent.mkdir(parents=True, exist_ok=True)
        (stage / name).write_bytes(data)
    for name in ("wasm-idle-LICENSE.txt", "wasm-llvm-LICENSE.txt"):
        if os.path.lexists(root / name):
            (stage / name).write_bytes(read_file(root, name, 1024 * 1024))
    # The producer's instructions may refer to the original directory digest,
    # verification results and sibling representations. Keep their scope explicit.
    if os.path.lexists(root / "SOURCE.txt"):
        (stage / "SOURCE.txt").write_bytes(
            b"Serve the main sysroot and every archive listed in sysrootPacks together. "
            b"See provenance.aonohakoHeaders in the new "
            b"manifest for source and notice paths. Use the digest printed by "
            b"prepare-gcc-aonohako.py. Upstream qualification applies only to the original "
            b"bundle described below.\n\n" + read_file(root, "SOURCE.txt", 1024 * 1024)
        )


def prepare(manifest_path, trusted_sha256, image_root, output):
    if os.path.lexists(output):
        raise ValueError(f"Output already exists: {output}")
    root = manifest_path.parent.resolve(strict=True)
    name = manifest_path.name
    if name not in ("gcc-toolchain.v1.json", "gcc-toolchain.gzip.v1.json"):
        raise ValueError("Expected the plain or gzip GCC v1 manifest")
    original = read_file(root, name, 1024 * 1024)
    if sha256(original).hexdigest() != trusted_sha256:
        raise ValueError("Source manifest SHA-256 mismatch")
    manifest = json.loads(original)
    if (manifest["schemaVersion"] != 1 or manifest["kind"] != "gcc-x86_64-linux-gnu"
            or manifest["host"] != "wasm32-emscripten" or manifest["target"] != "x86_64-linux-gnu"
            or manifest["compiler"] != {"family": "gcc", "version": "16.2.0"}
            or manifest["linkMode"] != "static" or manifest["sysrootPath"] != "/sysroot"
            or manifest.get("referenceDriver", {}).get("profile") != "aonohako"):
        raise ValueError("Expected the Aonohako GCC 16.2.0 reference profile")
    if "sysrootPacks" in manifest:
        raise ValueError("This bundle is already split. Use the original upstream GCC manifest.")
    assets, provenance = manifest["assets"], manifest["provenance"]
    image = profile.image_files(image_root)
    if not set(provenance["omittedLinkInputs"]).issubset(profile.LINK_INPUTS):
        raise ValueError("Unexpected link input in source provenance")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as scratch:
        stage = Path(scratch) / "bundle"
        stage.mkdir()
        for tool in TOOLS:
            for role, suffix in (("Js", ".mjs"), ("Wasm", ".wasm")):
                asset = assets[tool + role]
                raw, _ = read_asset(root, tool + suffix, asset, role == "Wasm")
                (stage / asset["path"]).write_bytes(raw)
        copy_provenance(root, stage, provenance)
        _, inventory = read_asset(root, "sysroot-files.json", provenance["inventory"])
        inventory = json.loads(inventory)
        if not isinstance(inventory, list) or len(inventory) != manifest["fileCount"]:
            raise ValueError("Invalid source inventory")
        _, data = read_asset(root, "sysroot.tar", assets["sysroot"], True)
        base, directories, packs, records = split_sysroot(data, inventory, image)
        archive_name = assets["sysroot"]["path"]
        assets["sysroot"] = write_archive(stage, archive_name, base, directories)
        suffix = ".gz" if archive_name.endswith(".gz") else ""
        manifest["sysrootPacks"] = {
            key: write_archive(stage, f"sysroot-{key}.tar{suffix}", files)
            for key, files in packs.items()
        }
        index = encoded(records)
        (stage / "sysroot-files.json").write_bytes(index)
        manifest["fileCount"] = len(records)
        provenance["inventory"] = receipt("sysroot-files.json", index)
        provenance["omittedLinkInputs"] = []
        provenance["aonohakoHeaders"] = {
            "image": profile.IMAGE,
            "imageFilesSha256": profile.IMAGE_FILES_SHA256,
            "imageFileCount": len(image),
            "addedFileCount": len(records) - len(inventory),
            "zlib": "zlib1g-dev:amd64 1:1.3.dfsg+really1.3.1-1+deb13u1",
            "testlib": "https://github.com/MikeMirzayanov/testlib/tree/1e4e8a24c79c6bad3becbdb5a332ffc352b7d5dd",
            "licenses": [*profile.NOTICES, *profile.COMMON_LICENSES, profile.TESTLIB],
        }
        manifest["qualification"] = {
            "status": "unverified", "sourceManifestSha256": trusted_sha256,
            "sourceQualification": manifest["qualification"],
        }
        result = encoded(manifest)
        (stage / name).write_bytes(result)
        stage.rename(output)
    return sha256(result).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("trusted_sha256")
    parser.add_argument("image_root", type=Path, help=f"extracted type-i root ({profile.IMAGE})")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        digest = prepare(args.manifest, args.trusted_sha256, args.image_root, args.output)
    except (EOFError, KeyError, OSError, RuntimeError, TypeError, ValueError, tarfile.TarError, zlib.error) as exc:
        parser.error(str(exc))
    print(f"{digest}  {args.output / args.manifest.name}")


if __name__ == "__main__":
    main()
