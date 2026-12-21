"""Pinned inputs for the GCC 16 reference bundle and the separate GCC 12 snapshot."""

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

# Linux/amd64 type-i. Pin the *expanded* tree, including symlink names, so a
# dereferenced copy and a local image root give the same regular-file USTAR.
IMAGE = "sha256:fc294e0e3a9399a404d5a6651bfe6b2b4b6fa71c75e628932ba37553d75cc06a"
IMAGE_FILES_SHA256 = "7101e667feb32df6a8e81a431e2b0efd6753111d60043c865219825b3bc6f349"
GCC = "usr/lib/gcc/x86_64-linux-gnu/16"
INCLUDE_DIRS = ("usr/include", "usr/local/include", GCC + "/include", "usr/lib/linux/uapi")
# The producer's static link inputs, including provenance.omittedLinkInputs.
# Probe visibility must not depend on which files the linker happened to open.
LINK_INPUTS = tuple(f"{GCC}/{name}" for name in """
    crtbegin.o crtbeginS.o crtbeginT.o crtend.o crtendS.o crtfastmath.o crtprec32.o
    crtprec64.o crtprec80.o libatomic.a libatomic_asneeded.a libgcc.a libgcc_eh.a
    libstdc++.a libstdc++exp.a libstdc++fs.a libsupc++.a
""".split()) + tuple(f"usr/lib/x86_64-linux-gnu/{name}" for name in """
    Mcrt1.o Scrt1.o crt1.o crti.o crtn.o gcrt1.o grcrt1.o libBrokenLocale.a libanl.a
    libc.a libc_nonshared.a libdl.a libg.a libm-2.41.a libm.a libmcheck.a libmvec.a
    libpthread.a libpthread_nonshared.a libresolv.a librt.a libutil.a rcrt1.o
""".split())
COMMON_LICENSES = tuple(f"usr/share/common-licenses/{name}" for name in """
    Apache-2.0 Artistic CC0-1.0 GFDL-1.2 GPL GPL-1 GPL-2 GPL-3 LGPL LGPL-2 LGPL-2.1 LGPL-3 MPL-1.1
""".split())
# Owners of the additional files, from the image's /var/lib/dpkg/info/*.list.
NOTICES = tuple(f"usr/share/doc/{package}/copyright" for package in """
    libaom-dev libavif-dev libblkid-dev libbrotli-dev libbz2-dev libc6-dev libcrypt-dev
    libdav1d-dev libdeflate-dev libffi-dev libfreetype-dev libfribidi-dev libgcc-16-dev
    libgio-2.0-dev libgraphite2-dev libharfbuzz-dev libicu-dev libjbig-dev
    libjpeg62-turbo-dev liblcms2-dev liblerc-dev liblzma-dev libmount-dev libopenjp2-7-dev
    libpcre2-dev libpng-dev libraqm-dev librav1e-dev libselinux1-dev libsepol-dev
    libsharpyuv-dev libstdc++-14-dev libstdc++-16-dev libsvtav1enc-dev
    libsysprof-capture-4-dev libtiff-dev libwebp-dev libxau-dev libxcb1-dev libxdmcp-dev
    libyuv-dev libzstd-dev linux-libc-dev make pypy3 pypy3-dev rpcsvc-proto uuid-dev
    x11proto-dev zlib1g-dev
""".split())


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
    """Only zlib and testlib are shared with the older snapshot toolchain."""
    root = root.resolve(strict=True)
    files = {}
    for name, expected in PINS.items():
        data = read_file(root, name, 1024 * 1024)
        if sha256(data).hexdigest() != expected:
            raise ValueError(f"{name}: SHA-256 mismatch")
        files[name] = data
    return files


def image_files(root):
    """Read only the reference include trees, compiler inputs and their notices."""
    root = root.resolve(strict=True)
    files = {}
    remaining = 96 * 1024 * 1024

    def add(name, path):
        nonlocal remaining
        if name in files or len(files) >= 8192:
            raise ValueError(f"Duplicate or excessive image inputs: {name}")
        data = read_file(root, path.relative_to(root).as_posix(), remaining)
        remaining -= len(data)
        files[name] = data

    def visit(name, parents):
        # The kernel headers point into /usr/lib/linux/uapi. libpng and
        # openjpeg also have directory aliases. Never follow one off-tree.
        path = (root / relative_path(name)).resolve(strict=True)
        if not any(path.is_relative_to(root / d) for d in INCLUDE_DIRS):
            raise ValueError(f"Unexpected include symlink: {name}")
        if path.is_dir():
            if path in parents or len(parents) >= 32:
                raise ValueError(f"Recursive include directory: {name}")
            for child in path.iterdir():
                visit(f"{name}/{child.name}", parents | {path})
        else:
            add(name, path)

    for directory in INCLUDE_DIRS:
        visit(directory, set())
    for name in (*LINK_INPUTS, *COMMON_LICENSES):
        path = root / name
        # libatomic_asneeded.a and common license names alias neighboring files.
        target = path.resolve(strict=True)
        if target.parent != path.parent:
            raise ValueError(f"Unexpected image symlink: {name}")
        add(name, target)
    for name in NOTICES:
        notice = (root / name).resolve(strict=True)
        if not notice.is_relative_to(root / "usr/share/doc") or notice.name != "copyright":
            raise ValueError(f"Unexpected notice symlink: {name}")
        add(name, notice)

    # SHA-256 of sorted sha256sum lines, including paths and all notices.
    digest = sha256()
    for name in sorted(files):
        digest.update(f"{sha256(files[name]).hexdigest()}  {name}\n".encode())
    if digest.hexdigest() != IMAGE_FILES_SHA256:
        raise ValueError(f"Image files SHA-256 mismatch. Expected type-i {IMAGE}")
    return files


if __name__ == "__main__":
    # Input for GNU tar -T -. The trusted paths are independent of the source
    # manifest and avoid copying tool binaries or unrelated image contents.
    print(*INCLUDE_DIRS, *LINK_INPUTS, *COMMON_LICENSES, *NOTICES, sep="\n")
