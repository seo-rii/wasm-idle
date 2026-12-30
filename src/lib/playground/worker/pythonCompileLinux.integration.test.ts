// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { PyodideInterface } from 'pyodide';
import { beforeAll, describe, expect, it } from 'vitest';
import { PYTHON_LINUX_LIBM } from '../pythonCompileOptions';
import { compilePythonBytecode } from './pythonCompile';
import { linuxPower } from './pythonCompileLinux';

it('rejects a module without the required math exports', () => {
	const empty = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
	expect(() => linuxPower(empty)).toThrow('Missing Linux libm export');
});

// See runtimes/pyodide/linux-libm/README.md. The SDK's default Pyodide is CPython 3.14.
const directory = process.env.WASM_IDLE_PYTHON_LINUX_DIR;
describe.skipIf(!directory)('CPython 3.13 Linux x86-64 bytecode', () => {
	let runtime: PyodideInterface;
	let linuxLibm: WebAssembly.Module;
	const limit = 1024 * 1024;
	beforeAll(async () => {
		const require = createRequire(resolve(directory!, 'package.json'));
		expect(require('pyodide/package.json').version).toBe('0.29.3');
		const bytes = await readFile(resolve(directory!, PYTHON_LINUX_LIBM));
		linuxLibm = await WebAssembly.compile(Uint8Array.from(bytes));
		runtime = await require('pyodide').loadPyodide();
	}, 120_000);

	// SHA-256 over complete files produced by Debian CPython 3.13.5, glibc 2.41 (x86-64 FMA),
	// py_compile.compile(..., dfile="Main.py", invalidation_mode=PycInvalidationMode.CHECKED_HASH).
	it.each([
		[
			'complex powers',
			'print((1+3j)**.5)\n',
			0,
			'de4a16ca215d59c17cbccfc8449e17740a246f0e3a493da212478f15d54e0b6a'
		],
		[
			'nested powers and imaginary exponents',
			'x = (-5-11j)**.5, ((1+3j)**.5)**(1-2j), (1+3*((-1)**.5))**.5\n',
			0,
			'28e2e6bb39069b28d92823ef636df1e158869738574fc13a8fe7de614d5f3e0f'
		],
		[
			'signed zeros',
			'x = (-1-0j)**.5, (-(1+0j))**.5, (-1.0)**-3.0, 1.000001**2.5\n',
			0,
			'88a26dc94009d718de686721643b39152fc06817bf690f5a814327848178e53e'
		],
		[
			'64-bit repetition, out-of-range counts and a leading expression',
			'"" * (1 << 31)\nx = 2**32 * b"", () * -(2**63), "" * 2**63, "a" * 2**31\n',
			0,
			'79561802b20d74be84fdb9cd6c9431ec63c9dddf635871a03d6ed5584af806af'
		],
		[
			'postponed annotations',
			'from __future__ import annotations\ndef f(x: (1+3j)**.5) -> "" * 2**32:\n    return (1+3j)**.5\n',
			0,
			'10785765180a605c8017f57ff67b8f1d3c84a2b6a8df553393605e88254a8653'
		],
		[
			'a relative import named __future__',
			'from .__future__ import annotations\ndef f(x: (1+3j)**.5): pass\n',
			0,
			'977cebb8df4b8afd8a1e494a8b935950e588d87a4498bc60754d1e97f80ffd22'
		],
		[
			'no execution or import resolution',
			'raise RuntimeError("never run")\nimport missing\nx = "" * 2**32\n',
			0,
			'3f9a0202873a2c8b7d7c51452809f3ef33b0b0e7e913d0449e8753c4fc5d938b'
		],
		[
			'original encoding, line endings and optimization',
			'# coding: latin-1\r\nassert False\r\nx = "é", (1+3j)**.5, (b"x"*0)*4294967296\r\n',
			2,
			'ccae54fc43eb51f3446f07288c8ff8fc07ec14f7e9957f48ece55c40fcedb68b'
		],
		[
			'fused rounding in pow and log',
			'x=9.35930817986384e+223**-0.9969671770052804, (0.9575050121626241+0j)**(1+1j)\n',
			0,
			'ace7b39b2038ae701a9be3617d3658425f1c2498f1efe55eca442966c190bb9a'
		]
	] as const)('matches native %s', (_label, source, optimize, expected) => {
		const { data } = compilePythonBytecode(runtime, source, 'Main.py', optimize, limit, {
			linuxLibm
		});
		expect(createHash('sha256').update(data).digest('hex')).toBe(expected);
	});

	it('rejects unstable non-finite powers, syntax errors and oversized files', () => {
		const compile = (source: string, maxBytes = limit) =>
			compilePythonBytecode(runtime, source, 'Main.py', 0, maxBytes, { linuxLibm });
		expect(() => compile('x=(1+3j)**1e309')).toThrow('non-finite complex power');
		expect(() => compile('await f(2**2)')).toThrow('SyntaxError');
		expect(() => compile('print((1+3j)**.5)\n', 148)).toThrow('149 bytes');
		expect(compile('print((1+3j)**.5)\n', 149).data).toHaveLength(149);
	});
});
