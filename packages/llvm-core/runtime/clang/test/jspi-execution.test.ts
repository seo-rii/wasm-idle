import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import wabt from 'wabt';
import {
	executeBrowserClangArtifact,
	type BrowserExecutionImportContext
} from '../src/browser-execution.js';
import App from '../src/app.js';
import MemFS from '../../core/src/memfs.js';
import { getJspi, supportsJspi } from '../src/jspi.js';
import type { BrowserClangArtifact } from '../src/types.js';

// Read into two disjoint buffers, read the remainder, then poll EOF twice.
const moduleText = `(module
	(import "wasi_snapshot_preview1" "fd_read" (func $read (param i32 i32 i32 i32) (result i32)))
	(import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32)))
	(memory (export "memory") 1)
	(func $checked_read (param $count i32) (param $nread i32)
		(if (call $read (i32.const 0) (i32.const 0) (local.get $count) (local.get $nread))
			(then unreachable)))
	(func (export "_start")
		(call $checked_read (i32.const 1) (i32.const 32))
		(i32.store (i32.const 0) (i32.const 96))
		(i32.store (i32.const 4) (i32.const 1))
		(i32.store (i32.const 8) (i32.const 128))
		(i32.store (i32.const 12) (i32.const 2))
		(call $checked_read (i32.const 2) (i32.const 36))
		(i32.store (i32.const 0) (i32.const 160))
		(i32.store (i32.const 4) (i32.const 8))
		(call $checked_read (i32.const 1) (i32.const 40))
		(call $checked_read (i32.const 1) (i32.const 44))
		(call $checked_read (i32.const 1) (i32.const 48))
		(call $exit (i32.const 7))))`;

let artifact: BrowserClangArtifact;

beforeAll(async () => {
	const assembler = await wabt();
	const module = assembler.parseWat('read.wat', moduleText);
	try {
		artifact = {
			bytes: module.toBinary({}).buffer,
			target: 'wasm32-wasi',
			format: 'wasi-core-wasm'
		};
	} finally {
		module.destroy();
	}
});

describe.skipIf(!supportsJspi())('JSPI WASI execution', () => {
	it('suspends on a single clock without stdin and cancels an outstanding wait', async () => {
		const assembler = await wabt();
		const wat = assembler.parseWat(
			'sleep.wat',
			`(module
			(import "wasi_snapshot_preview1" "poll_oneoff" (func $poll (param i32 i32 i32 i32) (result i32)))
			(memory (export "memory") 1)
			(func (export "_start")
				(i64.store (i32.const 24) (i64.const 3000000000))
				(if (call $poll (i32.const 0) (i32.const 48) (i32.const 1) (i32.const 80)) (then unreachable))))`
		);
		try {
			const abort = new AbortController();
			const operation = executeBrowserClangArtifact(
				{ ...artifact, bytes: wat.toBinary({}).buffer },
				{
					signal: abort.signal,
					extraImports: () => {
						setTimeout(() => abort.abort(new Error('clock cancelled')), 1);
						return {};
					}
				}
			);
			await expect(operation).rejects.toThrow('clock cancelled');
		} finally {
			wat.destroy();
		}
	});

	it('resumes the actual guest after async input, preserving memory growth, short reads, EOF and exit status', async () => {
		let guest!: BrowserExecutionImportContext['instance'];
		let signalRead!: () => void;
		const pending = new Promise<void>((resolve) => {
			signalRead = resolve;
		});
		let send!: (chunk: string) => void;
		const stdin = vi
			.fn()
			.mockImplementationOnce(() => {
				signalRead();
				return new Promise<string>((resolve) => {
					send = resolve;
				});
			})
			.mockResolvedValueOnce(null);
		const execution = executeBrowserClangArtifact(artifact, {
			stdin,
			extraImports: ({ instance }) => {
				guest = instance;
				return {};
			}
		});
		await pending;
		const memory = guest.current!.exports.memory as WebAssembly.Memory;
		memory.grow(1);
		send('한ab');
		expect((await execution).exitCode).toBe(7);
		expect(stdin).toHaveBeenCalledTimes(2);
		const view = new DataView(memory.buffer);
		expect([32, 36, 40, 44, 48].map((ptr) => view.getUint32(ptr, true))).toEqual([
			0, 3, 2, 0, 0
		]);
		const bytes = new Uint8Array(memory.buffer);
		expect([bytes[96], ...bytes.slice(128, 130), ...bytes.slice(160, 162)]).toEqual([
			...new TextEncoder().encode('한ab')
		]);
	});

	it('respects closed and reassigned MemFS descriptors across guest instances', async () => {
		const memfs = new MemFS({
			moduleUrl: 'http://local.test/memfs.wasm.gz',
			fetchImpl: async () =>
				new Response(
					await readFile(
						new URL('../../../../../static/clang/bin/memfs.wasm.gz', import.meta.url)
					)
				),
			stdin: () => {
				throw new Error('unexpected synchronous input');
			},
			stdout: () => {}
		});
		await memfs.ready;
		const assembler = await wabt();
		const wat = assembler.parseWat(
			'descriptor.wat',
			`(module
			(import "wasi_snapshot_preview1" "fd_read" (func $read (param i32 i32 i32 i32) (result i32)))
			(import "wasi_snapshot_preview1" "fd_close" (func $close (param i32) (result i32)))
			(memory (export "memory") 1)
			(func (export "read0") (result i32)
				(i32.store (i32.const 4) (i32.const 1))
				(call $read (i32.const 0) (i32.const 0) (i32.const 1) (i32.const 8)))
			(func (export "close0") (result i32) (call $close (i32.const 0))))`
		);
		let module: WebAssembly.Module;
		try {
			module = await WebAssembly.compile(wat.toBinary({}).buffer);
		} finally {
			wat.destroy();
		}
		const stdinAsync = vi.fn(async () => 'A');
		const app = new App(module, memfs, 'guest', { stdinAsync });
		await app.ready;
		expect(await getJspi()!.promising(app.exports.read0)()).toBe(0);
		expect(app.exports.close0()).toBe(0);
		expect(await getJspi()!.promising(app.exports.read0)()).toBe(8);
		const nextGuest = new App(module, memfs, 'other-guest', { stdinAsync });
		await nextGuest.ready;
		expect(await getJspi()!.promising(nextGuest.exports.read0)()).toBe(8);
		expect(stdinAsync).toHaveBeenCalledTimes(1);

		// A host may reuse a closed fd for a regular file. Pass its read to the native table.
		const fileRead = vi.fn(() => 0);
		memfs.exports = { ...memfs.exports, fd_read: fileRead };
		expect(await getJspi()!.promising(nextGuest.exports.read0)()).toBe(0);
		expect(fileRead).toHaveBeenCalledWith(0, 0, 1, 8);
		expect(stdinAsync).toHaveBeenCalledTimes(1);
	});

	it('retains stdin identity across successful and failed renumber operations on hosts exposing them', async () => {
		const assembler = await wabt();
		const wat = assembler.parseWat(
			'renumber.wat',
			`(module
			(import "wasi_snapshot_preview1" "fd_renumber" (func $move (param i32 i32) (result i32)))
			(import "wasi_snapshot_preview1" "fd_read" (func $read (param i32 i32 i32 i32) (result i32)))
			(memory (export "memory") 1)
			(func (export "promote") (result i32) (call $move (i32.const 0) (i32.const 4)))
			(func (export "replace") (result i32) (call $move (i32.const 3) (i32.const 4)))
			(func (export "read4") (result i32)
				(i32.store (i32.const 4) (i32.const 1))
				(call $read (i32.const 4) (i32.const 0) (i32.const 1) (i32.const 8))))`
		);
		const renumber = vi
			.fn()
			.mockReturnValueOnce(0)
			.mockReturnValueOnce(8)
			.mockReturnValueOnce(0);
		const nativeRead = vi.fn(() => 0);
		const memfs = {
			stdinDescriptor: 0,
			exports: { fd_renumber: renumber, fd_read: nativeRead }
		} as unknown as MemFS;
		const stdinAsync = vi.fn(async () => 'A');
		try {
			const app = new App(
				await WebAssembly.compile(wat.toBinary({}).buffer),
				memfs,
				'guest',
				{ stdinAsync }
			);
			await app.ready;
			expect(app.exports.promote()).toBe(0);
			const read = getJspi()!.promising(app.exports.read4);
			expect(await read()).toBe(0);
			expect(app.exports.replace()).toBe(8);
			expect(await read()).toBe(0);
			expect(app.exports.replace()).toBe(0);
			expect(await read()).toBe(0);
			expect(stdinAsync).toHaveBeenCalledTimes(2);
			expect(nativeRead).toHaveBeenCalledOnce();
		} finally {
			wat.destroy();
		}
	});

	it('propagates a rejected stdin Promise as an execution failure', async () => {
		const error = new Error('input disconnected');
		await expect(
			executeBrowserClangArtifact(artifact, {
				stdin: async () => {
					throw error;
				}
			})
		).rejects.toBe(error);
	});
});

it('supports synchronous stdin and reports an async callback on engines without JSPI', async () => {
	const wasm = Object.create(WebAssembly);
	Object.defineProperty(wasm, 'Suspending', { value: undefined });
	vi.stubGlobal('WebAssembly', wasm);
	try {
		const stdin = vi.fn().mockReturnValueOnce('abcde').mockReturnValue(null);
		expect((await executeBrowserClangArtifact(artifact, { stdin })).exitCode).toBe(7);
		await expect(
			executeBrowserClangArtifact(artifact, { stdin: async () => 'abc' })
		).rejects.toThrow('Asynchronous stdin requires WebAssembly JSPI.');
	} finally {
		vi.unstubAllGlobals();
	}
});
