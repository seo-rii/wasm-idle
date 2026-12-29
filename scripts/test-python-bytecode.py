"""Exercise the SDK compiler bridge with the host CPython, including pre-3.14 tokenize."""
import importlib.util
from pathlib import Path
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


if __name__ == '__main__':
    unittest.main()
