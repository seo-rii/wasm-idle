import { beforeAll, describe, expect, it, vi } from 'vitest';
import wabt from 'wabt';
import {
	executeBrowserClangArtifact,
	type BrowserExecutionImportContext
} from '../src/browser-execution.js';
import { supportsJspi } from '../src/jspi.js';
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
