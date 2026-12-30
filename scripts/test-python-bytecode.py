"""Exercise the SDK compiler bridge with the host CPython, including pre-3.14 tokenize."""
import importlib.util
import os
from pathlib import Path
import py_compile
import sys
import tempfile
import unittest

worker = Path(__file__).resolve().parents[1] / 'src/lib/playground/worker/pythonCompile.ts'
bridge = worker.read_text().split('const PYTHON_COMPILE = String.raw`', 1)[1].split('`;', 1)[0]


class BytecodeTests(unittest.TestCase):
    def test_checked_hash(self):
        for source, encoding in [
            ('print("한글")\n', 'utf-8'),
            ('# café\r\n# coding: latin-1\r\nprint("é")\n', 'latin-1'),
            ('\ufeff# coding=utf-8\npass\n', 'utf-8-sig'),
        ]:
            with self.subTest(encoding=encoding):
                namespace = {}
                exec(bridge.rsplit('\ncompile_bytecode(', 1)[0], namespace)
                result = namespace['compile_bytecode'](source, 'Main.py', 0, 1 << 20, 'checked-hash', 0)
                data = result['data']
                encoded = source.removeprefix('\ufeff').encode(encoding)
                self.assertEqual(data[:4], importlib.util.MAGIC_NUMBER)
                self.assertEqual(int.from_bytes(data[4:8], 'little'), 3)
                self.assertEqual(data[8:16], importlib.util.source_hash(encoded))


    @unittest.skipUnless(sys.implementation.cache_tag == 'cpython-313', 'requires CPython 3.13')
    def test_linux_header_modes_and_marshal_reference_flags(self):
        linux = worker.with_name('pythonCompileLinux.ts').read_text()
        helper = linux.split('const PYTHON_LINUX_COMPILE = String.raw`', 1)[1].split('`;', 1)[0]
        namespace = {'linux_power': self.fail}  # No powers in this input need libm.
        exec(helper + bridge.rsplit('\ncompile_bytecode(', 1)[0], namespace)
        source = ('# coding: latin-1\r\n"""café"""\r\nassert 1\r\n'
                  'x = (b"x" * 0) * (1 << 32), 4294967296 * (), "" * -(2**63)\r\n'
                  'def f():\r\n    return x, "café", (1, 2)\r\n')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'main.py'
            path.write_bytes(source.encode('latin-1'))
            os.utime(path, (123456789, 123456789))
            for level in (0, 1, 2):
                for mode in py_compile.PycInvalidationMode:
                    name = mode.name.lower().replace('_', '-')
                    with self.subTest(optimize=level, mode=name):
                        native = py_compile.compile(
                            str(path), dfile='pkg/Main.py', doraise=True,
                            optimize=level, invalidation_mode=mode,
                        )
                        actual = namespace['compile_bytecode'](
                            source, 'pkg/Main.py', level, 1 << 20, name, 123456789,
                        )
                        self.assertEqual(actual['data'], Path(native).read_bytes())


if __name__ == '__main__':
    unittest.main()
