import { describe, expect, it } from 'vitest';
import { compileWat, createWatCompiler, executeBrowserWatArtifact } from '../src/index';

const answerWat = `(module
  (func (export "answer") (result i32)
    i32.const 45
  )
)`;

describe('wasm-wat compiler runtime', () => {
	it('preserves colons in diagnostic filenames', async () => {
		const fileName = 'src/unit:one.wat';
		const result = await compileWat({ code: '(module\n (func bogus))', fileName });
		expect(result.diagnostics[0]).toMatchObject({ fileName, lineNumber: 2 });
	});
	it('compiles UTF-8 data and export names and maps diagnostics to editor columns', async () => {
		const code =
			'(module (memory (export "mem") 1) (data (i32.const 0) "안녕🙂") (func (export "café🙂") (result i32) i32.const 42))';
		const result = await compileWat({ code });
		expect(result.diagnostics).toEqual([]);
		const execution = await executeBrowserWatArtifact(result.artifact!);
		expect(execution.stdout).toBe('café🙂=42\n');
		const module = await WebAssembly.compile(Uint8Array.from(result.artifact!.wasm));
		const instance = await WebAssembly.instantiate(module);
		const bytes = new TextEncoder().encode('안녕🙂');
		expect(
			new Uint8Array((instance.exports.mem as WebAssembly.Memory).buffer, 0, bytes.length)
		).toEqual(bytes);

		const invalid = '(module (func (export "안녕🙂") bogus))';
		const diagnostics = (await compileWat({ code: invalid })).diagnostics;
		expect(diagnostics[0]).toMatchObject({
			lineNumber: 1,
			columnNumber: invalid.indexOf('bogus') + 1
		});
	});

	it('compiles WAT to a runnable wasm artifact', async () => {
		const compiler = await createWatCompiler();
		const result = await compiler.compile({
			code: answerWat,
			fileName: 'answer.wat'
		});

		expect(result.success).toBe(true);
		expect(result.diagnostics).toEqual([]);
		expect(result.artifact?.wasm.byteLength).toBeGreaterThan(0);

		const lifecycle: string[] = [];
		const execution = await executeBrowserWatArtifact(result.artifact!, {
			onReady: () => lifecycle.push('ready'),
			stdout: () => lifecycle.push('stdout')
		});
		expect(execution.exitCode).toBe(0);
		expect(execution.stdout).toBe('answer=45\n');
		expect(lifecycle).toEqual(['ready', 'stdout']);
	});

	it('reports WABT parse diagnostics with source locations', async () => {
		const result = await compileWat({
			code: `(module
  (func (export "broken") (result i32)
    i32.const
  )
)`,
			fileName: 'broken.wat'
		});

		expect(result.success).toBe(false);
		expect(result.artifact).toBeUndefined();
		expect(result.diagnostics[0]).toMatchObject({
			fileName: 'broken.wat',
			lineNumber: 4,
			severity: 'error'
		});
		expect(result.stderr).toContain('unexpected token');
	});
});

it('skips exports that require arguments', async () => {
	const compiled = await compileWat({
		code: '(module (func (export "needs_argument") (param i32) (result i32) local.get 0))'
	});
	const result = await executeBrowserWatArtifact(compiled.artifact!);
	expect(result.stdout).toBe('exports: needs_argument\n');
});

it('reports traps from automatically invoked exports', async () => {
	const compiled = await compileWat({ code: '(module (func (export "answer") unreachable))' });
	const result = await executeBrowserWatArtifact(compiled.artifact!);
	expect(result.exitCode).toBe(1);
	expect(result.stderr).toMatch(/unreachable/i);
});

it('prints numeric multi-value results', async () => {
	const compiled = await compileWat({
		code: '(module (func (export "main") (result i32 i64) i32.const 2 i64.const 9007199254740993))'
	});
	const result = await executeBrowserWatArtifact(compiled.artifact!);
	expect(result.stdout).toBe('main=2, 9007199254740993\n');
});

it('retains the sign of floating point zero', async () => {
	const compiled = await compileWat({
		code: '(module (func (export "main") (result f64) f64.const -0.0))'
	});
	const result = await executeBrowserWatArtifact(compiled.artifact!);
	expect(result.stdout).toBe('main=-0\n');
});

it('announces execution before start sections call the host', async () => {
	const compiled = await compileWat({
		code: '(module (import "env" "readByte" (func $read (result i32))) (func $init call $read drop) (start $init))'
	});
	const events: string[] = [];
	const result = await executeBrowserWatArtifact(compiled.artifact!, {
		onReady: () => events.push('ready'),
		imports: {
			env: {
				readByte: () => {
					events.push('read');
					return -1;
				}
			}
		}
	});
	expect(result.exitCode).toBe(0);
	expect(events).toEqual(['ready', 'read']);
});

it('maps CR-delimited diagnostic lines to their editor location', async () => {
	const compiled = await compileWat({ code: '(module\r  (func\r    invalid))' });
	expect(compiled.diagnostics[0]).toMatchObject({ lineNumber: 3, columnNumber: 5 });
});

it('returns each compiler diagnostic at its own source position', async () => {
	const result = await compileWat({ code: '(module\n(func (result i32))\n(func (result f64)))' });
	expect(result.diagnostics.map((issue) => issue.lineNumber)).toEqual([2, 3]);
	expect(result.diagnostics[0]?.message).not.toContain('main.wat:3:');
});

it('runs WASI Preview 1 programs with stdin, stdout and Unicode arguments', async () => {
	const compiled = await compileWat({
		code: `(module
 (import "wasi_snapshot_preview1" "fd_read" (func $read (param i32 i32 i32 i32) (result i32)))
 (import "wasi_snapshot_preview1" "fd_write" (func $write (param i32 i32 i32 i32) (result i32)))
 (import "wasi_snapshot_preview1" "args_sizes_get" (func $size (param i32 i32) (result i32)))
 (import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32)))
 (memory (export "memory") 1)
 (func (export "_start")
 i32.const 32 i32.const 36 call $size drop
 i32.const 36 i32.load i32.const 7 i32.ne if i32.const 3 call $exit end
 i32.const 0 i32.const 16 i32.store i32.const 4 i32.const 2 i32.store
 i32.const 0 i32.const 0 i32.const 1 i32.const 20 call $read drop
 i32.const 1 i32.const 0 i32.const 1 i32.const 20 call $write drop i32.const 0 call $exit))`
	});
	let input = new TextEncoder().encode('ok');
	const result = await executeBrowserWatArtifact(compiled.artifact!, {
		args: ['한글'],
		readStdin: (n) => {
			const b = input.subarray(0, n);
			input = input.subarray(b.length);
			return b;
		}
	});
	expect(result).toEqual({ exitCode: 0, stdout: 'ok', stderr: '' });
});

it('skips a parameterized WASI _start and executes a zero-argument main', async () => {
	const compiled = await compileWat({
		code: `(module
 (import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32)))
 (memory (export "memory") 1)
 (func (export "_start") (param i32) i32.const 5 call $exit)
 (func (export "main") (result i32) i32.const 42))`
	});
	expect(compiled.success).toBe(true);
	const result = await executeBrowserWatArtifact(compiled.artifact!);
	expect(result).toEqual({ exitCode: 0, stdout: 'main=42\n', stderr: '' });
});
