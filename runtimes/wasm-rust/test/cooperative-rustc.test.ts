import wabt from 'wabt';
import { describe, expect, it } from 'vitest';
import { runCooperativeRustc } from '../src/cooperative-rustc.js';
import { supportsCooperativeRustc } from '../src/runtime-manifest.js';

async function compileGuest(main: string, helper = '') {
	const toolkit = await wabt();
	const program = toolkit.parseWat(
		'cooperative.wat',
		`(module
		(import "env" "memory" (memory 1))
		(import "wasi" "thread-spawn" (func $spawn (param i32) (result i32)))
		(import "cooperative" "wait32" (func $wait32 (param i32 i32 i64 i32) (result i32)))
		(import "cooperative" "wait64" (func $wait64 (param i32 i64 i64 i32) (result i32)))
		(import "cooperative" "notify" (func $notify (param i32 i32 i32) (result i32)))
		(func (export "_start") ${main})
		(func (export "wasi_thread_start") (param $id i32) (param $arg i32) ${helper})
	)`
	);
	try {
		return await WebAssembly.compile(new Uint8Array(program.toBinary({}).buffer));
	} finally {
		program.destroy();
	}
}

describe.runIf(supportsCooperativeRustc())('cooperative rustc futex imports', () => {
	it('resumes wasm across two guest instances sharing one ordinary memory', async () => {
		const module = await compileGuest(
			`(drop (call $spawn (i32.const 42)))
			(i32.store (i32.const 16) (call $wait64 (i32.const 8) (i64.const 0) (i64.const -1) (i32.const 0)))`,
			`(i32.store (i32.const 0) (local.get $arg))
			(i32.store (i32.const 4) (call $notify (i32.const 0) (i32.const -1) (i32.const 8)))`
		);
		const memory = new WebAssembly.Memory({ initial: 1 });
		expect(await runCooperativeRustc(module, memory, [], [], 1)).toBe(0);
		expect(Array.from(new Int32Array(memory.buffer, 0, 5))).toEqual([42, 1, 0, 0, 0]);
	});

	it('returns mismatch and timeout codes and enforces alignment', async () => {
		const module = await compileGuest(
			`(i32.store (i32.const 8) (call $wait32 (i32.const 0) (i32.const 1) (i64.const -1) (i32.const 0)))
			(i32.store (i32.const 12) (call $wait32 (i32.const 0) (i32.const 0) (i64.const 1000000) (i32.const 4)))`
		);
		const memory = new WebAssembly.Memory({ initial: 1 });
		await runCooperativeRustc(module, memory, [], [], 1);
		expect(Array.from(new Int32Array(memory.buffer, 8, 2))).toEqual([1, 2]);
		const unaligned = await compileGuest(
			'(drop (call $notify (i32.const 1) (i32.const 1) (i32.const 0)))'
		);
		await expect(runCooperativeRustc(unaligned, memory, [], [], 1)).rejects.toThrow(
			/futex address/
		);
	});

	it('propagates a helper trap to main while main is suspended', async () => {
		const module = await compileGuest(
			`(drop (call $spawn (i32.const 0)))
			(drop (call $wait32 (i32.const 0) (i32.const 0) (i64.const -1) (i32.const 0)))`,
			'unreachable'
		);
		await expect(
			runCooperativeRustc(module, new WebAssembly.Memory({ initial: 1 }), [], [], 1)
		).rejects.toThrow(/unreachable/);
	});
});
