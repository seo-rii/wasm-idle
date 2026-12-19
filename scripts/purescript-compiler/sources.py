"""Fetch verified inputs and gather redistribution notices for the WASI compiler."""

import hashlib
import json
import re
import subprocess
import tarfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

here = Path(__file__).resolve().parent
dependencies = json.loads((here / "dependencies.json").read_text())
notices = json.loads((here / "notices.json").read_text())
archives = {
    "purescript": (
        "https://codeload.github.com/purescript/purescript/tar.gz/4c66c05a59a08b698ba5c34b48e8bf7744ecb9f6",
        "4d078588ff136bf932747604c0e442e48528ac445497eedd967d8a42b5f2a8c1",
    ),
    # Upstream cborg's wasm32 fixes are not in the 0.2.10.0 Hackage archive.
    "cborg": (
        "https://codeload.github.com/well-typed/cborg/tar.gz/6ef2791ca41b397a3e36c868ad3e66a0d09f19b2",
        "67e5b1ede634146f1810a5f69c3f788eafa54b03b21c4d36281bed9a9650dec0",
    ),
    "cheapskate": (
        "https://hackage-content.haskell.org/package/cheapskate-0.1.1.2/cheapskate-0.1.1.2.tar.gz",
        "ed374897c39391fcf760552e6468def39fe36c3185708ca83056660ca3a2c69e",
    ),
}


def download(item):
    path, url, expected = item
    path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["curl", "--proto", "=https", "-fsSL", "--retry", "3", "--max-time", "120", url, "-o", path],
        check=True,
    )
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError(f"Digest mismatch for {url}")


def prepare():
    inputs = [(Path(name + ".tar.gz"), url, sha) for name, (url, sha) in archives.items()]
    inputs += [
        (Path("notices") / name, info["url"], info["sha256"])
        for name, info in notices.items()
    ]
    for package, sha in dependencies.items():
        filename = package + ".tar.gz"
        inputs.append((
            Path("hackage") / filename,
            f"https://hackage-content.haskell.org/package/{package}/{filename}",
            sha,
        ))
    with ThreadPoolExecutor(6) as pool:
        list(pool.map(download, inputs))

    projects = {name: Path(name + ".tar.gz") for name in archives}
    projects["language-javascript"] = Path("hackage/language-javascript-0.7.0.0.tar.gz")
    for name, archive in projects.items():
        directory = Path("work") / name
        directory.mkdir(parents=True)
        subprocess.run(["tar", "-xzf", archive, "--strip-components=1", "-C", directory], check=True)


def collect():
    licenses = {
        name: (Path("work") / name).read_bytes()
        for name in ("purescript/LICENSE", "cborg/cborg/LICENSE.txt", "cheapskate/LICENSE")
    }
    licenses.update({name: (Path("notices") / name).read_bytes() for name in notices})
    for package in dependencies:
        with tarfile.open(Path("hackage") / (package + ".tar.gz")) as archive:
            matched = False
            for item in archive:
                if item.isfile() and re.search(r"/(licen[cs]e|copying|notice|copyright)(\.|-|$)", item.name, re.I):
                    licenses[item.name] = archive.extractfile(item).read()
                    matched = True
            if not matched:
                raise ValueError(f"No license for {package}")
    with Path("NOTICE.compiler.txt").open("wb") as output:
        output.write(b"PureScript 0.15.16 WASI build (GHC native bignum, no GNU GMP).\n")
        for name, data in sorted(licenses.items()):
            output.write(f"\n=== {name} ===\n\n".encode())
            output.write(data)


if __name__ == "__main__":
    prepare()
    collect()
