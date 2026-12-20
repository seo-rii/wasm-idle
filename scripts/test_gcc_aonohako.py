"""Offline packaging tests. Synthetic bytes are never used as real GCC tools."""

import gzip
from hashlib import sha256
import importlib.util
from io import BytesIO, StringIO
import json
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


headers = load("gcc_aonohako_headers")
with patch.dict(sys.modules, gcc_aonohako_headers=headers):
    bundle = load("prepare-gcc-aonohako")
    snapshot = load("prepare-gcc-snapshot-fixture")


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


class HeaderTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.extras = self.root / "extra"
        self.out = self.root / "out"
        self.files = {name: name.encode() for name in headers.PINS}
        for name, data in self.files.items():
            write(self.extras / name, data)
        pins = patch.dict(headers.PINS, {n: sha256(b).hexdigest() for n, b in self.files.items()})
        pins.start()
        self.addCleanup(pins.stop)
        self.archive = "usr/lib/x86_64-linux-gnu/libpthread.a"
        self.notice = "usr/share/doc/demo-dev/copyright"
        self.common = "usr/share/common-licenses/GPL"
        self.image = {
            **self.files,
            self.archive: b"!<arch>\n",
            "usr/include/stdio.h": b"old",
            "usr/include/zstd.h": b"#include <zstd_errors.h>\n",
            "usr/include/zstd_errors.h": b"dependency",
            "usr/include/libpng16/png.h": b"png",
            "usr/lib/linux/uapi/x86/asm/errno.h": b"kernel",
            headers.GCC + "/include/omp.h": b"gcc",
        }
        for name, data in self.image.items():
            write(self.extras / name, data)
        (self.extras / "usr/include/libpng").symlink_to("libpng16")
        (self.extras / "usr/include/errno.h").symlink_to("../lib/linux/uapi/x86/asm/errno.h")
        write(self.extras / "usr/share/doc/demo/copyright", b"notice")
        (self.extras / "usr/share/doc/demo-dev").symlink_to("demo")
        write(self.extras / "usr/share/common-licenses/GPL-3", b"license")
        (self.extras / self.common).symlink_to("GPL-3")
        self.image.update({self.notice: b"notice", self.common: b"license"})
        self.image.update({"usr/include/libpng/png.h": b"png", "usr/include/errno.h": b"kernel"})
        digest = sha256()
        for name, data in sorted(self.image.items()):
            digest.update(f"{sha256(data).hexdigest()}  {name}\n".encode())
        profile = patch.multiple(headers, NOTICES=(headers.ZLIB_NOTICE, self.notice),
                                 COMMON_LICENSES=(self.common,), LINK_INPUTS=(self.archive,),
                                 IMAGE_FILES_SHA256=digest.hexdigest())
        profile.start()
        self.addCleanup(profile.stop)

    def source(self, compressed=False, path="usr/include/stdio.h"):
        root = self.root / "original"
        write(root / "SOURCE.txt", b"upstream build instructions")

        def put(name, data, compress=False):
            if compressed and compress:
                name += ".gz"
            write(root / name, gzip.compress(data) if name.endswith(".gz") else data)
            return bundle.receipt(name, data)

        raw = BytesIO()
        with tarfile.open(fileobj=raw, mode="w") as archive:
            item = tarfile.TarInfo(path)
            item.size = 3
            archive.addfile(item, BytesIO(b"old"))
        assets = {"sysroot": put("sysroot.tar", raw.getvalue(), True)}
        for tool in bundle.TOOLS:
            assets[tool + "Js"] = put(tool + ".mjs", b"fixture loader")
            assets[tool + "Wasm"] = put(tool + ".wasm", b"fixture compiler", True)
        index = bundle.encoded([bundle.receipt(path, b"old")])
        provenance = {field: put(name, b"{}") for field, name in bundle.RECEIPTS.items()}
        provenance.update(inventory=put("sysroot-files.json", index), sourcePatches=[],
                          omittedLinkInputs=[self.archive],
                          hostLicenseFiles=[put("licenses/gcc/COPYING", b"license")])
        manifest = {
            "schemaVersion": 1, "kind": "gcc-x86_64-linux-gnu", "host": "wasm32-emscripten",
            "target": "x86_64-linux-gnu", "compiler": {"family": "gcc", "version": "16.2.0"},
            "referenceDriver": {"profile": "aonohako"}, "linkMode": "static", "sysrootPath": "/sysroot",
            "fileCount": 1, "assets": assets,
            "provenance": provenance, "qualification": {"status": "verified"},
        }
        name = "gcc-toolchain.gzip.v1.json" if compressed else "gcc-toolchain.v1.json"
        data = bundle.encoded(manifest)
        return write(root / name, data), sha256(data).hexdigest()

    def test_plain_and_gzip_preserve_original_and_pin_extended_archive(self):
        for compressed in (False, True):
            with self.subTest(compressed=compressed):
                src, pin = self.source(compressed)
                first, second = (self.root / f"{compressed}-{n}" for n in (1, 2))
                digest = bundle.prepare(src, pin, self.extras, first)
                self.assertEqual(bundle.prepare(src, pin, self.extras, second), digest)
                self.assertEqual(sha256(src.read_bytes()).hexdigest(), pin)
                data = (first / src.name).read_bytes()
                self.assertEqual(sha256(data).hexdigest(), digest)
                manifest = json.loads(data)
                self.assertEqual(manifest["qualification"]["status"], "unverified")
                self.assertEqual(manifest["qualification"]["sourceManifestSha256"], pin)
                self.assertEqual((first / "licenses/gcc/COPYING").read_bytes(), b"license")
                notice = (first / "SOURCE.txt").read_bytes()
                self.assertIn(b"provenance.aonohakoHeaders", notice)
                self.assertTrue(notice.endswith((src.parent / "SOURCE.txt").read_bytes()))
                self.assertEqual(manifest["fileCount"], len(self.image))
                self.assertEqual(manifest["provenance"]["omittedLinkInputs"], [])
                profile = manifest["provenance"]["aonohakoHeaders"]
                self.assertEqual(profile["addedFileCount"], len(self.image) - 1)
                self.assertEqual(profile["imageFilesSha256"], headers.IMAGE_FILES_SHA256)
                self.assertIn(headers.ZLIB_NOTICE, profile["licenses"])
                index = (first / "sysroot-files.json").read_bytes()
                self.assertEqual(manifest["provenance"]["inventory"],
                                 bundle.receipt("sysroot-files.json", index))
                receipt = manifest["assets"]["sysroot"]
                raw = (first / receipt["path"]).read_bytes()
                self.assertEqual((second / receipt["path"]).read_bytes(), raw)
                decoded = gzip.decompress(raw) if compressed else raw
                self.assertEqual(receipt, bundle.receipt(receipt["path"], decoded))
                with tarfile.open(fileobj=BytesIO(decoded)) as archive:
                    self.assertEqual(sorted(m.name for m in archive if m.isfile()), sorted(self.image))
                    self.assertTrue(all(m.isdir() or m.isfile() for m in archive))
                    for name, value in self.image.items():
                        self.assertEqual(archive.extractfile(name).read(), value)
                with self.assertRaisesRegex(ValueError, "already exists"):
                    bundle.prepare(src, pin, self.extras, first)

    def test_rejects_wrong_manifest_header_or_tool_without_publication(self):
        src, pin = self.source()
        with self.assertRaisesRegex(ValueError, "manifest SHA-256"):
            bundle.prepare(src, "0" * 64, self.extras, self.out)
        for path in (self.extras / headers.TESTLIB, self.extras / headers.ZLIB_NOTICE,
                     self.extras / self.archive, self.extras / "usr/include/zstd_errors.h",
                     src.parent / "cc1.wasm"):
            original = path.read_bytes()
            path.write_bytes(b"altered contents")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                bundle.prepare(src, pin, self.extras, self.out)
            self.assertFalse(self.out.exists())
            path.write_bytes(original)

    def test_rejects_drift_in_the_search_tree_and_escaping_or_recursive_aliases(self):
        src, pin = self.source()
        tree = self.extras / "usr/include"
        for target in (self.root, self.extras / "usr/share/doc", tree):
            alias = tree / "unexpected"
            alias.symlink_to(target)
            with self.assertRaisesRegex(ValueError, "symlink|Recursive"):
                bundle.prepare(src, pin, self.extras, self.out)
            alias.unlink()
        extra = write(tree / "new.h", b"new")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            bundle.prepare(src, pin, self.extras, self.out)
        extra.unlink()
        (tree / "zstd_errors.h").unlink()
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            bundle.prepare(src, pin, self.extras, self.out)
        self.assertFalse(self.out.exists())

    def test_flattened_inputs_match_links_and_reject_external_notice_targets(self):
        copy = shutil.copytree(self.extras, self.root / "copy")
        self.assertEqual(headers.image_files(copy), headers.image_files(self.extras))
        for name in (self.notice, self.common, self.archive):
            path = copy / name
            destination = self.root / path.name
            path.rename(destination)
            path.symlink_to(destination)
            with self.assertRaisesRegex(ValueError, "symlink"):
                headers.image_files(copy)
            path.unlink()
            destination.rename(path)

    def test_undeclared_link_input_is_rejected(self):
        src, _ = self.source()
        manifest = json.loads(src.read_bytes())
        manifest["provenance"]["omittedLinkInputs"].append("usr/include/unknown.a")
        data = bundle.encoded(manifest)
        src.write_bytes(data)
        with self.assertRaisesRegex(ValueError, "Unexpected link"):
            bundle.prepare(src, sha256(data).hexdigest(), self.extras, self.out)
        self.assertFalse(self.out.exists())

    def test_rejects_other_versions_of_common_headers(self):
        src, pin = self.source(path="usr/include/zstd.h")
        with self.assertRaisesRegex(ValueError, "Conflicting sysroot file"):
            bundle.prepare(src, pin, self.extras, self.out)
        self.assertFalse(self.out.exists())

    def test_rejects_archive_collision_and_unsafe_input(self):
        for path in (headers.TESTLIB, "usr/local", "../unsafe"):
            src, pin = self.source(path=path)
            with self.assertRaisesRegex(ValueError, "Conflicting|Unsafe path"):
                bundle.prepare(src, pin, self.extras, self.out)
        src, pin = self.source()
        parent = self.extras / "usr/include"
        parent.rename(self.root / "outside")
        parent.symlink_to(self.root / "outside")
        with self.assertRaisesRegex(ValueError, "symlink"):
            bundle.prepare(src, pin, self.extras, self.out)
        self.assertFalse(self.out.exists())

    def test_wrong_reference_or_inventory_and_symlinked_tool(self):
        src, pin = self.source()
        manifest = json.loads(src.read_bytes())
        for key, value in (("referenceDriver", {"profile": "other"}), ("fileCount", 2)):
            data = bundle.encoded({**manifest, key: value})
            src.write_bytes(data)
            with self.assertRaisesRegex(ValueError, "reference profile|inventory"):
                bundle.prepare(src, sha256(data).hexdigest(), self.extras, self.out)
        src, pin = self.source()
        tool = src.parent / "cc1.mjs"
        tool.rename(self.root / "outside")
        tool.symlink_to(self.root / "outside")
        with self.assertRaisesRegex(ValueError, "symlink"):
            bundle.prepare(src, pin, self.extras, self.out)

    def test_snapshot_opt_in_preserves_defaults_and_rejects_conflicting_files(self):
        host, target = self.root / "host", self.root / "target"
        gcc = "lib/gcc-cross/x86_64-linux-gnu/12/"
        libraries = ("libisl.so.23", "libmpc.so.3", "libmpfr.so.6", "libgmp.so.10", "libzstd.so.1")
        tools = ["bin/x86_64-linux-gnu-g++-12", gcc + "cc1plus"]
        tools.extend("lib/aarch64-linux-gnu/" + lib for lib in libraries)
        for tool in tools:
            write(host / tool, b"\x7fELF\x02\x01" + bytes(12) + b"\xb7\x00")
        write(host / gcc / "include/stddef.h", b"header")
        for name in ("c++/12/array", "x86_64-linux-gnu/c++/12/bits/c++config.h", "features.h"):
            write(target / "usr/include" / name, b"header")
        args = ["prepare-gcc-snapshot-fixture.py", str(host), str(target), str(self.out)]
        with patch("sys.stdout", StringIO()):
            with patch.object(sys, "argv", args):
                snapshot.main()
            original = (self.out / "compiler.payload").read_bytes()
            base_index = json.loads((self.out / "compiler.index").read_bytes())
            extra = self.root / "snapshot"
            args[-1] = str(extra)
            args.extend(["--aonohako-headers", str(self.extras)])
            with patch.object(sys, "argv", args):
                snapshot.main()
            index = json.loads((extra / "compiler.index").read_bytes())
            payload = (extra / "compiler.payload").read_bytes()
            self.assertEqual(index[:len(base_index)], base_index)
            self.assertTrue(payload.startswith(original))
            self.assertEqual(len(index), len(base_index) + len(self.files))
            for mount, name, offset, length, mode in index[len(base_index):]:
                self.assertEqual((mount, mode), ("sysroot", 0o644))
                self.assertEqual(payload[offset:offset + length], self.files[name[1:]])
            args[3] = str(self.root / "conflict")
            write(target / "usr/include/zlib.h", b"already installed")
            with patch.object(sys, "argv", args), patch("sys.stderr", StringIO()), self.assertRaises(SystemExit):
                snapshot.main()


if __name__ == "__main__":
    unittest.main()
