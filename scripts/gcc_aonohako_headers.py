"""Aonohako's extra headers and notices, pinned for both browser GCC fixtures."""

from hashlib import sha256
from pathlib import PurePosixPath


ZLIB_NOTICE = "usr/share/doc/zlib1g-dev/copyright"
TESTLIB = "usr/local/include/testlib.h"
# zlib1g-dev:amd64 1:1.3.dfsg+really1.3.1-1+deb13u1 and the unmodified
# testlib.h from MikeMirzayanov/testlib 1e4e8a24c79c6bad3becbdb5a332ffc352b7d5dd.
PINS = {
    "usr/include/zlib.h": "55190843e28bfeb23d0fc1afb7d067f4443462b42ad81515cc80872da71c95bf",
    "usr/include/zconf.h": "44e543ff4514c7a9a01d648019c2c9a81d1105cbfa3c77f1faf6cd86eafa8abd",
    TESTLIB: "bb323e3c89285214966076e0d23d5a295c5f6126da7ff198c1276ddb95ecb1a0",
    ZLIB_NOTICE: "9e5b96d63773a5d177ba264254390f792be07e41748ebd94730981c6cac31cc6",
}


def relative_path(name):
    path = PurePosixPath(name)
    if (not path.parts or path.is_absolute() or ".." in path.parts
            or str(path) != name or "\\" in name or "\0" in name):
        raise ValueError(f"Unsafe path: {name}")
    return path


def read_file(root, name, limit):
    path = root / relative_path(name)
    if path.resolve(strict=True) != path or not path.is_file():
        raise ValueError(f"Expected a regular file without symlinks: {path}")
    with path.open("rb") as source:
        data = source.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f"File exceeds size limit: {name}")
    return data


def headers(root):
    root = root.resolve(strict=True)
    files = {}
    for name, expected in PINS.items():
        data = read_file(root, name, 1024 * 1024)
        if sha256(data).hexdigest() != expected:
            raise ValueError(f"{name}: SHA-256 mismatch")
        files[name] = data
    return files
