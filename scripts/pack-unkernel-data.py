"""Prepare the pinned Debian time zone files as a reproducible, regular-file-only tar."""
import io
import sys
import tarfile
from pathlib import Path

# Read the verified Debian data archive, never the host's zoneinfo database.
base = "./usr/share/zoneinfo/"
with tarfile.open(fileobj=io.BytesIO(sys.stdin.buffer.read()), mode="r:xz") as package:
    Path(sys.argv[1]).write_bytes(package.extractfile("./usr/share/doc/tzdata/copyright").read())
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|", format=tarfile.USTAR_FORMAT) as out:
        for name in sorted(package.getnames()):
            if not name.startswith(base) or name == base:
                continue
            relative = name[len(base):]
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
            entry.mode = 0o444
            entry.size = len(data)
            out.addfile(entry, io.BytesIO(data))
