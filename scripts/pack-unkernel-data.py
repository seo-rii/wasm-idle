"""Prepare the pinned Debian runtime files as a reproducible, regular-file-only tar."""
import io
import sys
import tarfile
from pathlib import Path

# Read the verified Debian data archive, never the host's zoneinfo database.
deb, notice = sys.argv[1:]
if deb == "tzdata.deb":
    base = "./usr/share/zoneinfo/"
elif deb == "libc6.deb":
    base = "./usr/lib/x86_64-linux-gnu/"
else:
    raise ValueError(f"Unknown runtime input: {deb}")

with tarfile.open(fileobj=io.BytesIO(sys.stdin.buffer.read()), mode="r:xz") as package:
    copyright_path = f"./usr/share/doc/{Path(deb).stem}/copyright"
    Path(notice).write_bytes(package.extractfile(copyright_path).read())
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|", format=tarfile.USTAR_FORMAT) as out:
        for name in sorted(package.getnames()):
            if not name.startswith(base) or name == base:
                continue
            relative = name[len(base):]
            if deb == "libc6.deb":
                # Static glibc loads gconv modules dynamically, including their dependencies.
                if relative.split("/")[0] not in {"gconv", "libc.so.6", "ld-linux-x86-64.so.2"}:
                    continue
            member = package.getmember(name)
            entry = tarfile.TarInfo(relative)
            if member.isdir():
                entry.type = tarfile.DIRTYPE
                entry.mode = 0o755
                out.addfile(entry)
                continue
            # The Debian localtime link leaves the package. The judge uses UTC.
            source = base + "Etc/UTC" if relative == "localtime" else name
            data = package.extractfile(source).read()
            entry.mode = 0o555 if ".so" in relative else 0o444
            entry.size = len(data)
            out.addfile(entry, io.BytesIO(data))
