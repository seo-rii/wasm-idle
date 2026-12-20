import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCrossGccWorker, createGccWorker } from '../src/worker.js';
import type { WasiGccArtifact, WasiGccCompileRequest, WasiGccLinkProfile } from '../src/types.js';
import { sharedArtifact, sharedProfile } from './atomic-fixtures.js';
import { tlsObject, tlsSharedArtifact, tlsSharedProfile } from './tls-fixtures.js';

/** Synthetic transport fixture only: CPU/compiler correctness belongs to the real bundle probe. */
class FixtureWorker {
	static instances: FixtureWorker[] = [];
	onmessage?: (event: { data: unknown }) => void;
	onerror?: (event: { message: string }) => void;
	onmessageerror?: () => void;
	terminate = vi.fn();
	messages: Record<string, unknown>[] = [];
	constructor() {
		FixtureWorker.instances.push(this);
	}
	postMessage(message: Record<string, unknown>, transfer: ArrayBuffer[] = []) {
		message = structuredClone(message, { transfer });
		this.messages.push(message);
		if (message.type === 'initialize')
			queueMicrotask(() =>
				this.onmessage?.({
					data: {
						id: message.id,
						type: 'ready',
						manifest: { compiler: { family: 'gcc' } },
						identity: {
							compilerHost: 'wasm32-emscripten',
							target:
								(message.options as { target?: string }).target ??
								'x86_64-linux-gnu'
						}
					}
				})
			);
	}
}

const options = {
	manifestUrl: 'https://example.test/gcc-toolchain.v1.json',
	manifestSha256: '0'.repeat(64)
};
beforeEach(() => {
	FixtureWorker.instances.length = 0;
	vi.stubGlobal('Worker', FixtureWorker);
});
afterEach(() => vi.unstubAllGlobals());

describe('GCC Worker ownership and cancellation', () => {
	it('passes a snapshot of the optional Aonohako environment to the Worker', async () => {
		const aonohako = { compileId: 123, epochSeconds: 50 };
		const compiler = await createCrossGccWorker({ ...options, aonohako });
		try {
			aonohako.compileId = 321;
			expect(FixtureWorker.instances[0].messages[0]).toMatchObject({
				type: 'initialize',
				options: { aonohako: { compileId: 123, epochSeconds: 50 } }
			});
		} finally {
			compiler.dispose();
		}
	});

	it('forwards opt-in x86 tool loading to the compiler Worker', async () => {
		const compiler = await createCrossGccWorker({
			...options,
			lazyTools: true,
			streamingTools: true
		});
		try {
			expect(FixtureWorker.instances[0].messages[0]).toMatchObject({
				type: 'initialize',
				options: { lazyTools: true, streamingTools: true, target: 'x86_64-linux-gnu' }
			});
		} finally {
			compiler.dispose();
		}
	});
	it.each([ArrayBuffer, SharedArrayBuffer])(
		'sends only the requested bytes of a %p workspace view',
		async (BufferType) => {
			const compiler = await createCrossGccWorker(options);
			const transport = FixtureWorker.instances[0];
			const post = vi.spyOn(transport, 'postMessage');
			const storage = new Uint8Array(new BufferType(65536));
			const contents = storage.subarray(1, 3);
			contents.set([42, 7]);
			const pending = compiler.compile({
				code: '',
				files: [
					{ path: 'config.h', contents },
					{ path: 'alias.h', contents },
					{ path: 'full.h', contents: storage }
				]
			});
			contents.fill(24);
			const transfer = post.mock.calls[0][1]!;
			// Shared buffers always need a private snapshot. Whole ordinary buffers stay caller-owned.
			expect(transfer).toHaveLength(BufferType === SharedArrayBuffer ? 3 : 2);
			expect(transfer.every((buffer) => buffer.byteLength === 0)).toBe(true);
			expect(storage.byteLength).toBe(65536);
			const request = transport.messages.at(-1)!.request as WasiGccCompileRequest;
			const received = request.files![0].contents as Uint8Array;
			expect(received).toEqual(Uint8Array.of(42, 7));
			expect(received.buffer.byteLength).toBe(2);
			expect(received.buffer).toBeInstanceOf(ArrayBuffer);
			expect(request.files![1].contents).toEqual(received);
			expect((request.files![2].contents as Uint8Array).subarray(1, 3)).toEqual(received);
			compiler.dispose();
			await expect(pending).rejects.toThrow(/disposed/u);
		}
	);

	it('posts only the measured span of a length-tracking workspace view', async () => {
		const compiler = await createCrossGccWorker(options);
		const buffer = new SharedArrayBuffer(1, { maxByteLength: 10 });
		const pending = compiler.compile({
			code: '',
			files: [
				{ path: 'raw', contents: new Uint8Array(buffer) },
				{
					path: 'second',
					get contents() {
						buffer.grow(10);
						return '';
					}
				}
			]
		});
		try {
			const received = FixtureWorker.instances[0].messages.at(-1)!
				.request as WasiGccCompileRequest;
			expect(buffer.byteLength).toBe(10);
			expect(received.files![0].contents).toEqual(Uint8Array.of(0));
		} finally {
			compiler.dispose();
			await expect(pending).rejects.toThrow(/disposed/u);
		}
	});

	it('rejects unusable or oversized workspace requests before copying or posting', async () => {
		const compiler = await createCrossGccWorker(options);
		const bytes = new Uint8Array(16 * 1024 * 1024 + 1);
		const copies = vi.spyOn(Uint8Array, 'from');
		try {
			const files = [{ path: 'local.h', contents: bytes.subarray(0, -1) }];
			await expect(compiler.compile({ code: 'x', files })).rejects.toThrow(
				/workspace exceeds/
			);
			await expect(
				compiler.compile({ code: '', files }, { signal: AbortSignal.abort() })
			).rejects.toMatchObject({ name: 'AbortError' });
			compiler.dispose();
			await expect(compiler.compile({ code: '', files })).rejects.toThrow(/disposed/);
			expect(copies).not.toHaveBeenCalled();
			expect(FixtureWorker.instances[0].messages).toHaveLength(1);
		} finally {
			copies.mockRestore();
			compiler.dispose();
		}
	});

	it('snapshots the explicit module profile and cancels pending module compilation', async () => {
		const compiler = await createGccWorker({ ...options, target: 'wasm32-wasi' });
		const transport = FixtureWorker.instances[0];
		const request = { code: 'import std;', standard: 'gnu++23', stdModules: true };
		const compiling = compiler.compile(request);
		request.stdModules = false;
		request.standard = 'gnu++20';
		expect(transport.messages.at(-1)!.request).toEqual({
			code: 'import std;',
			standard: 'gnu++23',
			stdModules: true
		});
		compiler.cancel();
		await expect(compiling).rejects.toThrow(/cancel/iu);
		expect(transport.terminate).toHaveBeenCalledTimes(1);
	});

	it('snapshots exception request/receipt/result/run profiles without detaching caller bytes', async () => {
		const compiler = await createGccWorker({ ...options, target: 'wasm32-wasi' });
		const transport = FixtureWorker.instances[0];
		const bytes = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
		const profile: WasiGccLinkProfile = {
			target: 'wasm32-wasi',
			abi: 'wasm32-wasi-preview1',
			simd: false,
			language: 'cpp',
			exceptions: true,
			compatibility: {
				kind: 'gcc-bundle',
				manifestSha256: 'a'.repeat(64),
				sysrootSha256: 'b'.repeat(64)
			}
		};
		const request = {
			code: '',
			language: 'cpp' as const,
			exceptions: true,
			linkInputs: [
				{
					path: 'eh.o',
					format: 'wasm-object' as const,
					bytes,
					sha256: 'c'.repeat(64),
					profile
				}
			]
		};
		const compiling = compiler.compile(request);
		request.exceptions = false;
		(profile as { exceptions: boolean }).exceptions = false;
		const message = transport.messages.at(-1)!;
		expect(message.request).toMatchObject({
			exceptions: true,
			linkInputs: [{ profile: { exceptions: true, language: 'cpp' } }]
		});
		expect(bytes.byteLength).toBe(8);
		const artifact: WasiGccArtifact = {
			compiler: 'gcc',
			compilerHost: 'wasm32-emscripten',
			target: 'wasm32-wasi',
			format: 'wasm-executable',
			fileName: 'program.wasm',
			cpu: 'wasm32',
			bytes,
			exceptions: true,
			wasm: {
				imports: [],
				exports: [],
				hasLinkingMetadata: false,
				features: {
					simd128: false,
					relaxedSimd: false,
					atomics: false,
					bulkMemory: false,
					exceptions: true
				}
			}
		};
		transport.onmessage?.({
			data: structuredClone({
				id: message.id,
				type: 'result',
				result: { exitCode: 0, stdout: '', stderr: '', stages: [], artifact }
			})
		});
		const result = await compiling;
		expect(result.artifact).toEqual(artifact);
		const running = compiler.run(result.artifact!);
		const runMessage = transport.messages.at(-1)!;
		(result.artifact as { exceptions: boolean }).exceptions = false;
		expect(runMessage.artifact).toMatchObject({
			exceptions: true,
			wasm: { features: { exceptions: true } }
		});
		transport.onmessage?.({
			data: {
				id: runMessage.id,
				type: 'run-result',
				result: {
					exitCode: 0,
					stdout: '',
					stderr: '',
					milliseconds: 0,
					peakMemoryBytes: 0,
					files: []
				}
			}
		});
		await running;
		compiler.dispose();
	});

	it('snapshots TLS selection and reserved arena through shared artifact transport', async () => {
		const compiler = await createGccWorker({ ...options, target: 'wasm32-wasi' });
		const transport = FixtureWorker.instances[0];
		const request = {
			code: 'source',
			tls: true,
			atomics: true,
			sharedMemory: {
				...tlsSharedProfile,
				reservedBytes: Number(tlsSharedProfile.reservedBytes)
			}
		};
		const pending = compiler.compile(request);
		request.tls = false;
		request.sharedMemory.reservedBytes = 16;
		const message = transport.messages.at(-1)!;
		expect(message.request).toMatchObject({
			tls: true,
			atomics: true,
			sharedMemory: tlsSharedProfile
		});
		const artifact = tlsSharedArtifact();
		transport.onmessage?.({
			data: structuredClone({
				id: message.id,
				type: 'result',
				result: { exitCode: 0, stdout: '', stderr: '', stages: [], artifact }
			})
		});
		const result = await pending;
		expect(result.artifact).toEqual(artifact);
		expect(result.artifact!.sharedMemory).not.toBe(artifact.sharedMemory);
		compiler.dispose();
	});

	it('retains the TLS profile on snapshotted link receipts across Worker transport', async () => {
		const compiler = await createGccWorker({ ...options, target: 'wasm32-wasi' });
		const transport = FixtureWorker.instances[0];
		const profile: WasiGccLinkProfile = {
			target: 'wasm32-wasi',
			abi: 'wasm32-wasi-preview1',
			simd: false,
			tls: true,
			compatibility: {
				kind: 'gcc-bundle',
				manifestSha256: 'a'.repeat(64),
				sysrootSha256: 'b'.repeat(64)
			}
		};
		const input = {
			path: 'tls.o',
			format: 'wasm-object' as const,
			bytes: tlsObject(),
			sha256: 'c'.repeat(64),
			profile
		};
		const request = { code: '', tls: true, linkInputs: [input] };
		const pending = compiler.compile(request);
		request.tls = false;
		(profile as { tls: boolean }).tls = false;
		const message = transport.messages.at(-1)!;
		expect(message.request).toMatchObject({
			tls: true,
			linkInputs: [{ profile: { tls: true } }]
		});
		const receipt = (message.request as WasiGccCompileRequest).linkInputs![0];
		transport.onmessage?.({
			data: structuredClone({
				id: message.id,
				type: 'result',
				result: { exitCode: 9, stdout: '', stderr: '', stages: [], linkInputs: [receipt] }
			})
		});
		const result = await pending;
		expect(result.linkInputs?.[0].profile.tls).toBe(true);
		expect(result.linkInputs?.[0].profile).not.toBe(receipt.profile);
		compiler.dispose();
	});

	it('snapshots atomic and shared-entry selection through compile Worker transport', async () => {
		const compiler = await createGccWorker({ ...options, target: 'wasm32-wasi' });
		const transport = FixtureWorker.instances[0];
		const request = {
			code: 'source',
			atomics: true,
			sharedMemory: { entry: 'entry', initialPages: 1, maximumPages: 1 }
		};
		const pending = compiler.compile(request);
		request.atomics = false;
		request.sharedMemory.initialPages = 9;
		const message = transport.messages.at(-1)!;
		expect(message.request).toMatchObject({ atomics: true, sharedMemory: sharedProfile });
		const artifact = sharedArtifact();
		transport.onmessage?.({
			data: structuredClone({
				id: message.id,
				type: 'result',
				result: { exitCode: 0, stdout: '', stderr: '', stages: [], artifact }
			})
		});
		const result = await pending;
		expect(result.artifact).toEqual(artifact);
		expect(result.artifact!.bytes).not.toBe(artifact.bytes);
		expect(result.artifact!.sharedMemory).not.toBe(artifact.sharedMemory);
		compiler.dispose();
	});

	it('retains relaxed SIMD request, link profile, inspection and artifact selection across Worker messages', async () => {
		const compiler = await createGccWorker({ ...options, target: 'wasm32-wasi' });
		const transport = FixtureWorker.instances[0];
		const profile: WasiGccLinkProfile = {
			target: 'wasm32-wasi',
			abi: 'wasm32-wasi-preview1',
			simd: true,
			relaxedSimd: true,
			compatibility: {
				kind: 'gcc-bundle',
				manifestSha256: 'a'.repeat(64),
				sysrootSha256: 'b'.repeat(64)
			}
		};
		const request = {
			code: 'source',
			simd: true,
			relaxedSimd: true,
			linkInputs: [
				{
					path: 'relaxed.o',
					format: 'wasm-object' as const,
					bytes: Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0]),
					sha256: 'c'.repeat(64),
					profile
				}
			]
		};
		const compiling = compiler.compile(request);
		request.relaxedSimd = false;
		(profile as { relaxedSimd: boolean }).relaxedSimd = false;
		const message = transport.messages.at(-1)!;
		expect(message.request).toMatchObject({
			relaxedSimd: true,
			linkInputs: [{ profile: { relaxedSimd: true } }]
		});
		const artifact: WasiGccArtifact = {
			compiler: 'gcc',
			compilerHost: 'wasm32-emscripten',
			target: 'wasm32-wasi',
			format: 'wasm-executable',
			fileName: 'program.wasm',
			cpu: 'wasm32',
			bytes: Uint8Array.of(0),
			relaxedSimd: true,
			wasm: {
				imports: [],
				exports: [],
				hasLinkingMetadata: false,
				features: { simd128: true, relaxedSimd: true, atomics: false, bulkMemory: false }
			}
		};
		transport.onmessage?.({
			data: structuredClone({
				id: message.id,
				type: 'result',
				result: {
					exitCode: 0,
					stdout: '',
					stderr: '',
					stages: [],
					artifact
				}
			})
		});
		const result = await compiling;
		expect(result.artifact).toEqual(artifact);
		const running = compiler.run(result.artifact!);
		const runMessage = transport.messages.at(-1)!;
		(result.artifact as { relaxedSimd: boolean }).relaxedSimd = false;
		expect(runMessage.artifact).toMatchObject({
			relaxedSimd: true,
			wasm: { features: { relaxedSimd: true } }
		});
		transport.onmessage?.({
			data: {
				id: runMessage.id,
				type: 'run-result',
				result: {
					exitCode: 0,
					stdout: '',
					stderr: '',
					milliseconds: 0,
					peakMemoryBytes: 0,
					files: []
				}
			}
		});
		await running;
		compiler.dispose();
	});

	it('snapshots the coverage opt-in and preserves binary notes and profile metadata in results', async () => {
		const compiler = await createGccWorker({ ...options, target: 'wasm32-wasi' });
		const transport = FixtureWorker.instances[0];
		const request = { code: 'source', language: 'c' as const, coverage: true };
		const pending = compiler.compile(request);
		request.coverage = false;
		const message = transport.messages.at(-1)!;
		expect((message.request as WasiGccCompileRequest).coverage).toBe(true);
		const result = {
			exitCode: 0,
			stdout: '',
			stderr: '',
			stages: [],
			coverage: {
				format: 'gcc-gcov',
				compilerVersion: '17.0.0',
				compilerCommit: 'a'.repeat(40),
				notes: [
					{
						path: 'program.gcno',
						dataPath: '/profile/program.gcda',
						contents: Uint8Array.of(0, 255, 42)
					}
				]
			}
		};
		transport.onmessage?.({
			data: structuredClone({ id: message.id, type: 'result', result })
		});
		const received = await pending;
		expect(received.coverage).toEqual(result.coverage);
		expect(received.coverage!.notes[0].contents).not.toBe(result.coverage.notes[0].contents);
		compiler.dispose();
	});

	it('snapshots RTTI requests and known link language profiles before caller mutation', async () => {
		const compiler = await createGccWorker({ ...options, target: 'wasm32-wasi' });
		const transport = FixtureWorker.instances[0];
		const profile: WasiGccLinkProfile = {
			target: 'wasm32-wasi',
			abi: 'wasm32-wasi-preview1',
			simd: false,
			language: 'cpp',
			rtti: true,
			compatibility: {
				kind: 'gcc-bundle',
				manifestSha256: 'a'.repeat(64),
				sysrootSha256: 'b'.repeat(64)
			}
		};
		const request: WasiGccCompileRequest = {
			code: 'source',
			language: 'cpp',
			rtti: true,
			linkInputs: [
				{
					path: 'provider.o',
					format: 'wasm-object',
					sha256: 'c'.repeat(64),
					bytes: Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0]),
					profile
				}
			]
		};
		const pending = compiler.compile(request);
		(request as { rtti: boolean }).rtti = false;
		(profile as { language: string; rtti: boolean }).language = 'c';
		(profile as { rtti: boolean }).rtti = false;
		const message = transport.messages.at(-1)!,
			snapshot = message.request as WasiGccCompileRequest;
		expect(snapshot.rtti).toBe(true);
		expect(snapshot.linkInputs?.[0].profile).toMatchObject({ language: 'cpp', rtti: true });
		transport.onmessage?.({
			data: {
				id: message.id,
				type: 'result',
				result: { exitCode: 1, stdout: '', stderr: 'synthetic', stages: [] }
			}
		});
		await pending;
		compiler.dispose();
	});
	it('sends private link input snapshots and receipts without detaching caller bytes', async () => {
		const compiler = await createGccWorker({ ...options, target: 'wasm32-wasi' });
		const transport = FixtureWorker.instances[0];
		const bytes = new Uint8Array(new SharedArrayBuffer(8));
		bytes.set([0, 97, 115, 109, 1, 0, 0, 0]);
		const original = Array.from(bytes);
		const pending = compiler.compile({
			code: 'source',
			language: 'c',
			files: [{ path: 'library.bin', contents: bytes }],
			linkInputs: [
				{
					path: 'library.o',
					format: 'wasm-object',
					bytes,
					sha256: 'a'.repeat(64),
					profile: {
						target: 'wasm32-wasi',
						abi: 'wasm32-wasi-preview1',
						simd: false,
						compatibility: {
							kind: 'gcc-bundle',
							manifestSha256: 'b'.repeat(64),
							sysrootSha256: 'c'.repeat(64)
						}
					}
				}
			]
		});
		bytes.fill(255);
		const message = transport.messages.at(-1)!;
		const request = message.request as { linkInputs: { bytes: Uint8Array; sha256: string }[] };
		expect((message.request as WasiGccCompileRequest).files![0].contents).toEqual(
			Uint8Array.from(original)
		);
		expect(Array.from(request.linkInputs[0].bytes)).toEqual(original);
		expect(request.linkInputs[0].bytes.buffer).toBeInstanceOf(ArrayBuffer);
		expect(bytes.byteLength).toBe(8);
		const result = {
			exitCode: 0,
			stdout: '',
			stderr: '',
			stages: [],
			linkInputs: [{ path: 'library.o', sha256: 'a'.repeat(64) }]
		};
		transport.onmessage?.({ data: { id: message.id, type: 'result', result } });
		expect(await pending).toEqual(result);
		compiler.dispose();
	});
	it.each([
		null,
		{ id: 1, type: 'unknown' },
		{ id: 1, type: 'run-result', result: {} },
		{ id: 1, type: 'result' }
	])('terminates and settles pending work on malformed Worker response %j', async (data) => {
		const compiler = await createCrossGccWorker(options),
			transport = FixtureWorker.instances[0];
		const pending = compiler.compile({ code: 'source' });
		const rejected = expect(pending).rejects.toThrow('invalid response');
		expect(() => transport.onmessage?.({ data })).not.toThrow();
		await rejected;
		expect(transport.terminate).toHaveBeenCalledOnce();
		await expect(compiler.compile({ code: 'again' })).rejects.toThrow('disposed');
	});
	it('terminates synchronous compiler work on AbortSignal and rejects reuse', async () => {
		const compiler = await createCrossGccWorker(options),
			transport = FixtureWorker.instances[0];
		const controller = new AbortController();
		const compilation = compiler.compile(
			{ code: 'slow program' },
			{ signal: controller.signal }
		);
		const rejected = expect(compilation).rejects.toMatchObject({ name: 'AbortError' });
		controller.abort();
		await rejected;
		expect(transport.terminate).toHaveBeenCalledOnce();
		await expect(compiler.compile({ code: 'next program' })).rejects.toThrow('disposed');
		compiler.dispose();
		expect(transport.terminate).toHaveBeenCalledOnce();
	});

	it('rejects concurrent work and ignores late results from terminated workers', async () => {
		const compiler = await createCrossGccWorker(options),
			transport = FixtureWorker.instances[0];
		const pending = compiler.compile({ code: 'source' });
		await expect(compiler.compile({ code: 'second' })).rejects.toThrow('busy');
		const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
		compiler.cancel();
		await rejected;
		transport.onmessage?.({
			data: { id: 1, type: 'result', result: { exitCode: 0, artifact: {} } }
		});
		await expect(compiler.compile({ code: 'third' })).rejects.toThrow('disposed');
	});

	it('returns failed compile responses without inventing artifacts and disposes on worker faults', async () => {
		const compiler = await createCrossGccWorker(options),
			transport = FixtureWorker.instances[0];
		const pending = compiler.compile({ code: 'invalid' });
		transport.onmessage?.({
			data: {
				id: 1,
				type: 'result',
				result: { exitCode: 1, stdout: '', stderr: 'error', stages: [] }
			}
		});
		expect(await pending).toEqual({ exitCode: 1, stdout: '', stderr: 'error', stages: [] });
		const next = compiler.compile({ code: 'next' });
		const rejected = expect(next).rejects.toThrow('Worker failed');
		transport.onerror?.({ message: 'fault' });
		await rejected;
		expect(transport.terminate).toHaveBeenCalledOnce();
	});

	it('forwards header precompilation and rejects mismatched or overlapping responses', async () => {
		const compiler = await createCrossGccWorker(options),
			transport = FixtureWorker.instances[0];
		const pending = compiler.precompileHeader({ optimization: '2' });
		await expect(compiler.compile({ code: 'second' })).rejects.toThrow('busy');
		expect(transport.messages.at(-1)).toEqual({
			id: 1,
			type: 'precompileHeader',
			request: { optimization: '2' }
		});
		const result = { exitCode: 0, stdout: '', stderr: '', stages: [], bytes: 4 };
		transport.onmessage?.({ data: { id: 1, type: 'precompiled', result } });
		expect(await pending).toEqual(result);
		const mismatched = compiler.precompileHeader();
		transport.onmessage?.({ data: { id: 2, type: 'result', result } });
		await expect(mismatched).rejects.toThrow('GCC Worker returned an invalid response');
		expect(transport.terminate).toHaveBeenCalledOnce();
	});

	it('does not create a worker when initialization was already cancelled', async () => {
		await expect(
			createCrossGccWorker({ ...options, signal: AbortSignal.abort() })
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(FixtureWorker.instances).toHaveLength(0);
	});

	it('sends an explicit Wasm output target and returns WASI run output through the Worker', async () => {
		const compiler = await createGccWorker({ ...options, target: 'wasm32-wasi' });
		const transport = FixtureWorker.instances[0];
		expect(transport.messages[0].options).toMatchObject({ target: 'wasm32-wasi' });
		const artifact = {
			compiler: 'gcc',
			compilerHost: 'wasm32-emscripten',
			target: 'wasm32-wasi',
			format: 'wasm-executable',
			fileName: 'program.wasm',
			bytes: new Uint8Array(),
			cpu: 'wasm32'
		} as const;
		const pending = compiler.run(artifact, { stdin: '42\n' });
		expect(transport.messages[1]).toMatchObject({
			type: 'run',
			artifact,
			options: { stdin: '42\n' }
		});
		await expect(compiler.compile({ code: 'int main() {}' })).rejects.toThrow('busy');
		transport.onmessage?.({
			data: {
				id: 1,
				type: 'run-result',
				result: {
					exitCode: 0,
					stdout: '42\n',
					stderr: '',
					milliseconds: 1,
					peakMemoryBytes: 65536
				}
			}
		});
		expect(await pending).toMatchObject({ exitCode: 0, stdout: '42\n' });
		const controller = new AbortController();
		const running = compiler.run(artifact, { signal: controller.signal });
		expect(transport.messages[2].options).not.toHaveProperty('signal');
		const rejected = expect(running).rejects.toMatchObject({ name: 'AbortError' });
		controller.abort();
		await rejected;
		expect(transport.terminate).toHaveBeenCalledOnce();
	});

	it('forwards streamed output and cancels an open input source when the Worker is disposed', async () => {
		const compiler = await createGccWorker({ ...options, target: 'wasm32-wasi' });
		const transport = FixtureWorker.instances[0];
		const cancel = vi.fn();
		const stdin = new ReadableStream<Uint8Array>({ cancel });
		const onOutput = vi.fn();
		const run = compiler.run(
			{ ...sharedArtifact(), sharedMemory: undefined },
			{ stdin, onOutput }
		);
		const message = transport.messages.at(-1)!;
		expect(message.reportOutput).toBe(true);
		transport.onmessage?.({
			data: { id: message.id, type: 'output', stream: 'stdout', text: 'prompt' }
		});
		expect(onOutput).toHaveBeenCalledWith('stdout', 'prompt');
		compiler.dispose();
		await expect(run).rejects.toMatchObject({ name: 'AbortError' });
		await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
		expect(stdin.locked).toBe(false);
	});
	it('transports preopens and limits with cloned binary input and result files', async () => {
		const compiler = await createGccWorker({ ...options, target: 'wasm32-wasi' });
		const transport = FixtureWorker.instances[0];
		const artifact = {
			compiler: 'gcc',
			compilerHost: 'wasm32-emscripten',
			target: 'wasm32-wasi',
			format: 'wasm-executable',
			fileName: 'program.wasm',
			bytes: new Uint8Array([0, 97, 115, 109]),
			cpu: 'wasm32'
		} as const;
		const contents = new Uint8Array([0, 127, 255]);
		const preopens = [{ path: '/work', files: [{ path: 'input.bin', contents }] }];
		const filesystemLimits = {
			maxEntries: 8,
			maxFileBytes: 128,
			maxTotalBytes: 256,
			maxPathBytes: 64,
			maxOpenFiles: 4
		};
		const pending = compiler.run(artifact, {
			stdin: '42\n',
			preopens,
			filesystemLimits,
			signal: new AbortController().signal
		});
		contents[0] = 99;
		expect(transport.messages[1]).toMatchObject({
			type: 'run',
			options: {
				stdin: '42\n',
				preopens: [
					{
						path: '/work',
						files: [{ path: 'input.bin', contents: new Uint8Array([0, 127, 255]) }]
					}
				],
				filesystemLimits
			}
		});
		expect(transport.messages[1].options).not.toHaveProperty('signal');
		expect(artifact.bytes.byteLength).toBe(4);
		const output = new Uint8Array([255, 0, 128]);
		transport.onmessage?.({
			data: structuredClone({
				id: 1,
				type: 'run-result',
				result: {
					exitCode: 0,
					stdout: 'done\n',
					stderr: '',
					milliseconds: 1,
					peakMemoryBytes: 65536,
					files: [{ path: '/work/result.bin', contents: output }]
				}
			})
		});
		output[0] = 1;
		expect((await pending).files).toEqual([
			{ path: '/work/result.bin', contents: new Uint8Array([255, 0, 128]) }
		]);
		compiler.dispose();
	});
});
