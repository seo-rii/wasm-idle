// @vitest-environment node
import { expect, it } from 'vitest';
import { loadPyodide } from 'pyodide';
import { createPythonStdio, PYTHON_FLUSH_HOOK_FACTORY } from './pythonStdio';

it('returns an interactive input line without waiting for another line or EOF', async () => {
	const runtime = await loadPyodide();
	const install = runtime.runPython(PYTHON_FLUSH_HOOK_FACTORY);
	const output: string[] = [];
	let reads = 0;
	const io = createPythonStdio(runtime, {
		readInput: () => {
			reads++;
			if (reads !== 1)
				throw new Error('input requested another line before returning the first');
			return '한글🙂\n';
		},
		emit: (text) => output.push(text)
	});
	const restore = install(io.flush);
	try {
		expect(() => runtime.runPython('print(input())')).not.toThrow();
		io.flush();
		expect(output.join('')).toBe('한글🙂\n');
		expect(reads).toBe(1);
	} finally {
		try {
			restore();
		} finally {
			restore.destroy();
			io.close();
			install.destroy();
		}
	}
}, 120_000);

it('preserves native streams, explicit flushes and binary input on real Pyodide', async () => {
	const runtime = await loadPyodide();
	const install = runtime.runPython(PYTHON_FLUSH_HOOK_FACTORY);
	const original = runtime.runPython(
		'str((id(__import__("builtins").print), id(__import__("sys").stdout)))'
	);
	try {
		for (const input of ['', '한글🙂\n', '12345\n'.repeat(10000)]) {
			const output: string[] = [];
			const io = createPythonStdio(runtime, {
				initialInput: input,
				readInput: () => {
					throw new Error('unexpected interactive input');
				},
				emit: (text) => output.push(text),
				maxChars: 64
			});
			let restore: any;
			try {
				restore = install(io.flush);
				runtime.runPython('print("prompt", end="", flush=True)');
				expect(output.join('')).toBe('prompt');
				runtime.runPython(
					'import sys\nraw=sys.stdin.buffer.read()\nprint(len(raw), sum(raw), sep=":")\nsys.stdout.buffer.write(bytes([0xe9, 0x9f]))\nsys.stdout.buffer.write(bytes([0x93]))\nsys.stdout.buffer.flush()'
				);
				const bytes = new TextEncoder().encode(input);
				expect(output.join('')).toBe(
					`prompt${bytes.length}:${bytes.reduce((a, b) => a + b, 0)}\n韓`
				);
				expect(output.every((text) => text.length <= 64)).toBe(true);
				expect(
					runtime.runPython(
						'str((id(__import__("builtins").print), id(__import__("sys").stdout)))'
					)
				).toBe(original);
				expect(() => runtime.runPython('raise ValueError("test failure")')).toThrow(
					'test failure'
				);
			} finally {
				try {
					restore?.();
				} finally {
					restore?.destroy();
					io.close();
				}
			}
		}
	} finally {
		install.destroy();
	}
}, 120_000);

it('recovers native stdout and stderr after a program closes them', async () => {
	const runtime = await loadPyodide();
	const install = runtime.runPython(PYTHON_FLUSH_HOOK_FACTORY);
	const output: string[] = [];
	try {
		for (const code of [
			'import sys\nprint("before")\nsys.stdout.close()\nsys.stderr.close()',
			'import sys\nprint("한글🙂")\nprint("오류", file=sys.stderr)'
		]) {
			const io = createPythonStdio(runtime, {
				initialInput: '',
				readInput: () => null,
				emit: (text) => output.push(text)
			});
			const restore = install(io.flush);
			try {
				runtime.runPython(code);
			} finally {
				try {
					restore();
				} finally {
					restore.destroy();
					io.close();
				}
			}
		}
		expect(output.join('')).toBe('before\n한글🙂\n오류\n');
		expect(runtime.runPython('not sys.stdout.closed and not sys.stderr.closed')).toBe(true);
	} finally {
		install.destroy();
	}
}, 120_000);

it('restores native output stream configuration without replacing open streams', async () => {
	const runtime = await loadPyodide();
	const install = runtime.runPython(PYTHON_FLUSH_HOOK_FACTORY);
	const original = runtime.runPython(
		'import sys\nstr([(id(s), s.encoding, s.errors, s.line_buffering, s.write_through) for s in (sys.stdout, sys.stderr)])'
	);
	const output: string[] = [];
	try {
		for (const code of [
			'import sys\nsys.stdout.reconfigure(encoding="ascii", errors="replace", newline="\\r\\n", line_buffering=False, write_through=True)\nsys.stderr.reconfigure(encoding="ascii", errors="backslashreplace", newline="\\r\\n", line_buffering=False, write_through=True)\nprint("changed")',
			'import sys\nprint("한글🙂")\nprint("오류", file=sys.stderr)'
		]) {
			const io = createPythonStdio(runtime, {
				initialInput: '',
				readInput: () => null,
				emit: (text) => output.push(text)
			});
			const restore = install(io.flush);
			try {
				runtime.runPython(code);
			} finally {
				try {
					restore();
				} finally {
					restore.destroy();
					io.close();
				}
			}
			expect(
				runtime.runPython(
					'str([(id(s), s.encoding, s.errors, s.line_buffering, s.write_through) for s in (sys.stdout, sys.stderr)])'
				)
			).toBe(original);
		}
		expect(output.join('')).toBe('changed\r\n한글🙂\n오류\n');
	} finally {
		install.destroy();
	}
}, 120_000);

it('discards unread Python input buffers between executions', async () => {
	const runtime = await loadPyodide();
	const install = runtime.runPython(PYTHON_FLUSH_HOOK_FACTORY);
	const output: string[] = [];
	try {
		for (const [input, code] of [
			['old\nleftover\n', 'import sys\nprint(sys.stdin.read(1))'],
			['fresh\n', 'print(input())'],
			['unused\n', 'import sys\nsys.stdin.close()\nraise ValueError("expected")'],
			['recovered\n', 'print(input())']
		]) {
			const io = createPythonStdio(runtime, {
				initialInput: input,
				readInput: () => null,
				emit: (text) => output.push(text)
			});
			const restore = install(io.flush);
			try {
				if (input === 'unused\n') expect(() => runtime.runPython(code)).toThrow('expected');
				else runtime.runPython(code);
			} finally {
				try {
					restore();
				} finally {
					restore.destroy();
					io.close();
				}
			}
		}
		expect(output.join('')).toBe('o\nfresh\nrecovered\n');
	} finally {
		install.destroy();
	}
}, 120_000);

it('emits one stream per batch only when streams are separated', () => {
	const encoder = new TextEncoder();
	const collect = (separateStreams?: boolean) => {
		const writers: Array<(bytes: Uint8Array) => number> = [];
		const emitted: string[] = [];
		const io = createPythonStdio(
			{
				setStdin() {},
				setStdout: ({ write }) => void (writers[0] ??= write),
				setStderr: ({ write }) => void (writers[1] ??= write)
			},
			{
				readInput: () => null,
				emit: (text, stream) => emitted.push(`${stream}:${text}`),
				separateStreams,
				maxDelayMs: 60_000
			}
		);
		const euro = encoder.encode('€');
		for (const [stream, bytes] of [
			[0, encoder.encode('first')],
			[0, encoder.encode('a')],
			[1, encoder.encode('b')],
			[1, euro.subarray(0, 1)],
			[0, encoder.encode('c')],
			[1, euro.subarray(1)],
			[1, encoder.encode('d')]
		] as const) {
			writers[stream](bytes);
		}
		io.close();
		return emitted;
	};
	// The default batch still merges both streams; its stream name is that of stdout.
	expect(collect()).toEqual(['stdout:first', 'stdout:abc€d']);
	expect(collect(true)).toEqual([
		'stdout:first',
		'stdout:a',
		'stderr:b',
		'stdout:c',
		'stderr:€d'
	]);
});

it.runIf(typeof (WebAssembly as any).Suspending === 'function')(
	'shares unread JSPI bytes between os.read and sys.stdin and restores os.read',
	async () => {
		const runtime = await loadPyodide();
		const install = runtime.runPython(PYTHON_FLUSH_HOOK_FACTORY);
		const io = createPythonStdio(runtime, {
			readInput: () => {
				throw Error('unexpected native read');
			},
			emit: () => {}
		});
		const original = runtime.runPython('import os; id(os.read)');
		const chunks = ['\ufeffabc', 'A한💻\n', ''];
		const restore = install(io.flush, () => io.prefetchInput(async () => chunks.shift() ?? ''));
		try {
			expect(
				await runtime.runPythonAsync(`import os
with open(0, "rb", buffering=0, closefd=False) as stream:
    data = os.read(0, 2) + stream.read(4)
data.decode()`)
			).toBe('\ufeffabc');
			expect(
				await runtime.runPythonAsync(`import sys,os
a = os.read(0,1)
b = sys.stdin.readline()
(a + b.encode()).decode()`)
			).toBe('A한💻\n');
			expect(await runtime.runPythonAsync('os.read(0,8) == b""')).toBe(true);
			expect(chunks).toHaveLength(0);
		} finally {
			try {
				restore();
			} finally {
				restore.destroy();
				io.close();
				install.destroy();
			}
		}
		expect(runtime.runPython('id(os.read)')).toBe(original);
	},
	120000
);
