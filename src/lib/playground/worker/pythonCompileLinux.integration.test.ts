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
			'an explicit continuation in a short format spec',
			'text = f"{x:>4\\\n}"\n',
			0,
			'fbe087e290467ddd6a776a0844059ea3197e7c2d5c963ddb3400b843a3965501'
		],
		[
			'a CRLF continuation in a format spec',
			'text = f"{x:>4\\\r\n}"\n',
			0,
			'ca818fb657da4352a297cc70ddd10a76cb3cf8e93fb2cb0c64b599f6279f1527'
		],
		[
			'a triple-quoted multiline format spec',
			'text = f"""{x:>4\n}"""\n',
			0,
			'020a46388ce829817d5e225121773ce6defdaa71a5ff0621f32305da4cac7673'
		],
		[
			'a raw multiline format spec',
			'text = FR"""{x:>4\n}"""\n',
			0,
			'290ed48d6513235701f0270eebb2014d4777f808b9287ec3f993e195956e5556'
		],
		[
			'complex powers',
			'print((1+3j)**.5)\n',
			0,
			'de4a16ca215d59c17cbccfc8449e17740a246f0e3a493da212478f15d54e0b6a'
		],
		[
			'a finite real power that overflows only in Pyodide',
			'x=0.9968724024286958**-226586.75226028785\n',
			0,
			'35785e5fb0a32676ae0c9d98a0aed27d4119e2b9f92b07cb06de0fd86616776a'
		],
		[
			'a real power with an operator encoded by the source cookie',
			'# coding: raw_unicode_escape\nx=0.9968724024286958\\u002a\\u002a-226586.75226028785\n',
			0,
			'2218229e371597d93980a05d76e72c16fb1d4619b41a2be26bde4d80f80b47f0'
		],
		[
			'a negative real base that needs a complex result after overflow',
			'x=(-0.9968724024286958)**-226586.75226028785\n',
			0,
			'5a48b84ed085c5457f789611cedbdcb67db15380a73e6f8b4ac3017d266194d9'
		],
		[
			'an outer expression that folds after retrying a real power',
			'x=(0.9968724024286958**-226586.75226028785)+1\n',
			0,
			'4b825dca4b62d6afa22e8e1ced64e388f96cc4dd01557add5ab0e9333c35a208'
		],
		[
			'an adjacent real exponent that overflows on both targets',
			'x=0.9968724024286958**-226586.75226028787\n',
			0,
			'ccc3944da0041801bbb68c80857338253e9f95782221bddbf4c8f4f957cddd89'
		],
		[
			'the same overflow with a negative real base',
			'x=(-0.9968724024286958)**-226586.75226028787\n',
			0,
			'218474f19dc76cfa0372c4e381d02d0e5e684c5258dc8521563c0066fddf2add'
		],
		[
			'a complex overflow next to a Linux exponential underflow',
			'x=(7+1j)**(400+5251.224003067329j)\n',
			0,
			'08bc7b69f31e8e1c0f64c531114238849b83886e1f780d24bda19456574dbc48'
		],
		[
			'a complex overflow with one infinite component and one NaN',
			'x=(2+0j)**1024\n',
			0,
			'9355195b2b089fffd835f62d46549ac53ca90af61757d43beb49866b1caa955e'
		],
		[
			'a finite complex power that overflows in Pyodide',
			'x=(.8+2j)**924.970442067572\n',
			0,
			'55e0e1675af8d1850264935dae84aebc23fb60645adabad2dd8a2f577b8df188'
		],
		[
			'a negative exponent at the complex overflow boundary',
			'x=(.1+.2j)**-473.8625805511868\n',
			0,
			'42612ba4893b3e04d92b368406abc02123f64eda64a25b0e54b09fbddda123f0'
		],
		[
			'a large integer exponent that requires complex libm',
			'x=(68.3601544010506+1j)**168\n',
			0,
			'9640064194ac85de840e95001eb6defb7a7415ce121e3321ce3107d2651d8481'
		],
		[
			'an integer base and a complex exponent that overflow only in Pyodide',
			'x=(-3)**(644.7592393470446-0.45909494751642005j)\n',
			0,
			'a257c872bcb09eb0662612e3381d12a82a4dcbaae3de87e8a6adafaf47396dc0'
		],
		[
			'a floating-point base with a negative real part in the exponent',
			'x=(-0.0001)**(-77.04697023654302-0.04898546765082747j)\n',
			0,
			'be5e9aaf98cc03e3214ea1dbdae34185062752b8d7efd320262b206c467e257d'
		],
		[
			'an adjacent complex exponent that overflows on both targets',
			'x=(-0.0001)**(-77.04697023654302-0.04898546765082748j)\n',
			0,
			'1477b9833a7586cf6c33df15db00749ddd097aefaa3fade99bf120f6d462bd2d'
		],
		[
			'a negative real base and complex exponent',
			'x=(-2.0)**(1+2j)\n',
			0,
			'5effc7723c78f2ba38a358511e89f946431d4322da7e1739dec3d74d3329728f'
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
			'fused polynomial correction in pow',
			'x=1.013**621\n',
			0,
			'9ccdd1d0a92a66995fb9425471029d5c375b5d80d081c6dae7c7c5815833d921'
		],
		[
			'a large real power near overflow',
			'x=(1.0368980896548625)**(19589.047987569174)\n',
			0,
			'd957134444fe666f0bfaa3e716e64e32685d70912b2d0ab35f917c37103f4d6e'
		],
		[
			'a complex result near overflow',
			'x=(-1.0368980896548625)**(19589.047987569174)\n',
			0,
			'9713ba72fe2fff369fc8df4002bb40be4d4d62defdea7181c560f2e34eab87f0'
		],
		[
			'a real power rounded down near overflow',
			'x=(1.0040427131456786)**(175925.53477568403)\n',
			0,
			'7b5b3924e50566e59ea4045959d3fe0fa56c2ce1769cbf7712263286824f829f'
		],
		[
			'a negative base near overflow',
			'x=(-1.0040427131456786)**(175925.53477568403)\n',
			0,
			'82c6a40bd3d25574cb53a81638e9d6977692fa64692ce40d5633ba13d125d6b8'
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

	it('keeps runtime errors when neither compiler can fold a power', () => {
		const huge = '9'.repeat(400);
		const source = `x = (1e308j)**101, 0j**-1, 0j**1j, 1j**"2", 1j**${huge}, "2"**1j, ${huge}**1j\n`;
		const expected = compilePythonBytecode(runtime, source, 'Main.py', 0, limit);
		const actual = compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm });
		expect(actual.data).toEqual(expected.data);
	});

	it('keeps integer size limits and failed conversions in the bytecode', () => {
		const huge = '9'.repeat(400);
		const source = `x = 2**65, 3**1024, 0.**-1, 1.**${huge}, ${huge}**1.5, 2.**"3"\n`;
		const expected = compilePythonBytecode(runtime, source, 'Main.py', 0, limit);
		const actual = compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm });
		expect(actual.data).toEqual(expected.data);
	});

	it.each([
		'class C[T,U]:\n x = [lambda: (T,U) for i in ()]\n',
		'class C[T,U]:\n x = {i: ((T,U) for j in ()) for i in ()}\n',
		'def f(a,b):\n class C:\n  x = [(lambda: a, lambda: b) for i in ()]\n',
		// The lambda disappears, but the compiler still assigns slots to T and U.
		'class C[T,U]:\n x = [False and (lambda: (T,U)) for i in ()]\n'
	])('defers class locals whose order depends on the hash seed: %s', (source) => {
		expect(() =>
			compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm })
		).toThrow('class comprehension');
	});

	it.each([
		'class C[T,U]:\n x = [(T,U) for i in ()]\n',
		'class C[T]:\n x = [lambda: (i,T) for i in ()]\n',
		'def f(a,b): return [lambda: (a,b) for i in ()]\n'
	])('preserves deterministic comprehension bytecode: %s', (source) => {
		const expected = compilePythonBytecode(runtime, source, 'Main.py', 0, limit);
		const actual = compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm });
		expect(actual.data).toEqual(expected.data);
	});

	it.each([
		'x=1e308*2*0*-1\n',
		'x=(1e309-1e309)+(-(1e309-1e309))\n',
		'x=(-(1e309-1e309))/(1e309j+1e309)\n',
		'def f(): return 0*1e309*-1\n',
		'x=(1,0*1e309*-1)\n',
		'x=q in {1,0*1e309*-1}\n'
	])('defers a folded NaN to the native compiler: %s', (source) => {
		expect(() =>
			compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm })
		).toThrow('NaN');
	});

	it.each([
		// In Linux libm, exp(-angle * imag) or pow(radius, real) rounds to zero.
		'x=(7+1j)**(400+5251.22400306733j)\n',
		'x=(.4+.4j)**(1307.900297710737-999j)\n',
		'((.6+.8j)**4)**(-1e19+999j)',
		// CPython folds the outer expression to False, hiding the intermediate NaN.
		'x=not ((7+1j)**(400+5251.22400306733j))\n'
	])('defers a Linux NaN when Pyodide leaves a power for runtime: %s', (source) => {
		expect(() =>
			compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm })
		).toThrow('non-finite complex power');
	});

	it('releases rejected code before a second compile in the same runtime', () => {
		const compile = (source: string) =>
			compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm });
		const source = 'def make():\n class Widget: pass\n';
		const first = compile(source);
		expect(() => compile(source + 'x=1e308*2*0*-1\n')).toThrow('NaN');
		expect(compile(source).data).toEqual(first.data);
		const unstable = 'def make(T,U):\n class Widget:\n  x = [lambda: (T,U) for i in ()]\n';
		expect(() => compile(unstable)).toThrow('class comprehension');
		expect(compile(source).data).toEqual(first.data);
	});

	it.each([
		'def valid(s): return s in {"ok"}\nprint(input() in {"ok"})\n',
		'def colors(): return {"BLUE","BLACK","WHITE"}\nx={"WHITE","BLACK","BLUE"}\n',
		'print(x in {"ok"}, any(y in {"ok"} for y in rows))\n'
	])('defers repeated string sets in separate constant tables: %s', (source) => {
		expect(() =>
			compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm })
		).toThrow('repeated string sets');
	});

	it.each([
		'def a(s): return s in {"ok"}\ndef b(s): return s in {"ok"}\n',
		'def valid(s): return s in {1,2,3}\nprint(input() in {1,2,3})\n',
		'def valid(s): return s in {"ok"}\nprint(input() in {"next"})\n'
	])('keeps shared constant tables and distinct or numeric sets: %s', (source) => {
		const expected = compilePythonBytecode(runtime, source, 'Main.py', 0, limit);
		const actual = compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm });
		expect(actual.data).toEqual(expected.data);
	});

	it('defers a qualified class name that already belongs to an imported method', () => {
		runtime.runPython('import zipfile');
		const source = 'class ZipFile:\n class open: pass\n';
		expect(() =>
			compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm })
		).toThrow('interned class name');
	});

	it('keeps a module docstring that happens to match the module name', () => {
		const source = '"<module>"\n';
		const expected = compilePythonBytecode(runtime, source, 'Main.py', 0, limit);
		const actual = compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm });
		expect(actual.data).toEqual(expected.data);
	});

	it('detects split Unicode constants on a second compile with a mangled name', () => {
		const source =
			'field="_학생__점수"\nfields=("_학생__점수",)\nclass 학생:\n def get(self): return self.__점수\n';
		const compile = () =>
			compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm });
		expect(createHash('sha256').update(compile().data).digest('hex')).toBe(
			'3aca2e4b39ecce8dad7a08b10aeb1d4e44e9167b0bcd5ab973ccddf233e84d39'
		);
		expect(compile).toThrow('shared Unicode constants');
	});

	it.each([
		'print(f"{1:{2}{3=:}}")\n',
		'print(f"{price:{width}\\N{SPACE}{digits = :02}}")\n',
		'print(f"{x != y=:}")\n',
		'print(f"{(lambda n=2:n)()=:}")\n',
		'print(f"{g(v=1)[:2]=:}")\n',
		'print(f"{g(v=1) if {k:v} else z = :}")\n',
		'print(f"{"a#b" != "$#" =\\\n:}")\n',
		'print(f"{점수 != 기준 = :>10}")\n',
		'text = f"{x:>4\\\\\n}"\n',
		'text = f"""prefix""" f"{x:>4\n}" f"""suffix"""\n',
		'print(f"{x!r:>4\n}")\n',
		'print(f"{x:\r\n  # note\r\n }")\n'
	])('defers f-string formats that vary across Python 3.13 patches: %s', (source) => {
		expect(() =>
			compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm })
		).toThrow('f-string');
	});

	it.each([
		'print(f"{x=}, {y=:02}")\n',
		'print(f"{x!=y!r} {x==y=:}")\n',
		'print(f"{price:{width}.{digits}f}")\n',
		'print(f"{price:{width}{digits}}")\n',
		'print(f"{x!r:>4}")  # !=\n',
		'print(f"price: {round(x, ndigits=2):.2f}")\n',
		'print(f"{x != y} {x != y!r:>5}")\n',
		'print("x != y=:")\n'
	])('keeps ordinary formats and debug expressions: %s', (source) => {
		const expected = compilePythonBytecode(runtime, source, 'Main.py', 0, limit);
		const actual = compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm });
		expect(actual.data).toEqual(expected.data);
	});

	it.each([
		'Ｔrue = 12\n',
		'class Faｌse: pass\n',
		'from pkg.Nｏne import x\n',
		'def f():\n global Ｔrue\n',
		'def f[__classdict__](): pass\n',
		'def f[*__ｃlassdict__](): pass\n',
		'type X[**__classdict__] = int\n',
		'from __future__ import barry_as_FLUFL\nprint(x != y)\n'
	])('defers identifiers rejected by the Linux 3.13 compiler: %s', (source) => {
		expect(() =>
			compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm })
		).toThrow('Python 3.13');
	});

	it.each([
		'x = "Ｔrue", "Faｌse", "Nｏne", True, False, None\n',
		'print(f"Ｔrue {True} {None}")\n',
		'def f(한글): return 한글\n',
		'class C[Ｔ]: pass\n',
		'__classdict__ = 1\n',
		'barry_as_FLUFL = "!="\n',
		'from __future__ import barry_as_FLUFL\nprint(1 == 2)\n'
	])('keeps ordinary identifiers, constants and imports: %s', (source) => {
		const expected = compilePythonBytecode(runtime, source, 'Main.py', 0, limit);
		const actual = compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm });
		expect(actual.data).toEqual(expected.data);
	});

	it('keeps ordinary repeated Unicode literals', () => {
		const source = 'x = "한글"\ny = ("한글",)\nprint(x, y)\n';
		const expected = compilePythonBytecode(runtime, source, 'Main.py', 0, limit);
		const actual = compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm });
		expect(actual.data).toEqual(expected.data);
	});

	it('preserves infinity and NaN-like bytes in non-numeric constants', () => {
		const source =
			'x=1e309, 1152921496016912384, b"\\x00\\x00\\x00\\x00\\x00\\x00\\xf8\\xff"\n';
		const expected = compilePythonBytecode(runtime, source, 'Main.py', 0, limit);
		const actual = compilePythonBytecode(runtime, source, 'Main.py', 0, limit, { linuxLibm });
		expect(actual.data).toEqual(expected.data);
	});

	it('rejects unstable non-finite powers, syntax errors and oversized files', () => {
		const compile = (source: string, maxBytes = limit) =>
			compilePythonBytecode(runtime, source, 'Main.py', 0, maxBytes, { linuxLibm });
		expect(() => compile('x=(1+3j)**1e309')).toThrow('non-finite complex power');
		// Pyodide folds this to a finite constant, but Linux overflows.
		expect(() => compile('x=(-3)**(645.1977839146332-0.3057362838682498j)')).toThrow(
			'non-finite complex power'
		);
		expect(() => compile('await f(2**2)')).toThrow('SyntaxError');
		expect(() => compile('print((1+3j)**.5)\n', 148)).toThrow('149 bytes');
		expect(compile('print((1+3j)**.5)\n', 149).data).toHaveLength(149);
	});
});
