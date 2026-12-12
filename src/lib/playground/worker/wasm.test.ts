import { supportsJspi } from '@wasm-idle/core/jspi';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const answerWasm = 'AGFzbQEAAAABBQFgAAF/AwIBAAcKAQZhbnN3ZXIAAAoGAQQAQSoL';
const stdinWasm = 'AGFzbQEAAAABBQFgAAF/AhABA2VudghyZWFkQnl0ZQAAAwIBAAcIAQRtYWluAAEKBgEEABAACw==';

describe('WASM worker', () => {
	beforeEach(() => {
		vi.resetModules();
		vi.restoreAllMocks();
		(globalThis as any).self = globalThis as any;
		(globalThis as any).postMessage = vi.fn();
	});

	it('uses a synchronous fixed reader in a start section and reuses only the prepared module', async () => {
		await import('./wasm');
		const worker = globalThis as any;
		const compile = vi.spyOn(WebAssembly, 'compile');
		// start saves env.readByte() in a mutable global, main returns that global.
		const code =
			'AGFzbQEAAAABCAJgAAF/YAAAAhABA2VudghyZWFkQnl0ZQAAAwMCAQAGBgF/AUEACwcIAQRtYWluAAIIAQEKDQIGABAAJAALBAAjAAs=';
		await worker.self.onmessage({ data: { code, prepare: true } });
		await worker.self.onmessage({ data: { code, runId: 1, stdin: 'A' } });
		await worker.self.onmessage({ data: { code, runId: 2, stdin: 'B' } });
		expect(worker.postMessage).toHaveBeenCalledWith({ output: 'main=65\n' });
		expect(worker.postMessage).toHaveBeenCalledWith({ output: 'main=66\n' });
		expect(compile).toHaveBeenCalledOnce();
	});

	it('sizes raw WASI Unicode arguments in UTF-8 bytes', async () => {
		await import('./wasm');
		await (globalThis as any).self.onmessage({
			data: {
				code: 'AGFzbQEAAAABCwJgAn9/AX9gAAF/AikBFndhc2lfc25hcHNob3RfcHJldmlldzEOYXJnc19zaXplc19nZXQAAAMCAQEFAwEAAQcRAgZtZW1vcnkCAARtYWluAAEKEAEOAEEAQQQQABpBBCgCAAs=',
				args: ['abc', '한글']
			}
		});
		const messages = (globalThis as any).postMessage.mock.calls.map(
			([message]: [any]) => message
		);
		expect(messages).toContainEqual({ output: 'main=11\n' });
	});

	it('skips a parameterized WASI _start and executes a zero-argument main', async () => {
		await import('./wasm');
		await (globalThis as any).self.onmessage({
			data: {
				code: 'AGFzbQEAAAABCQJgAX8AYAABfwIkARZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxCXByb2NfZXhpdAAAAwMCAAEFAwEAAQcaAwZtZW1vcnkCAAZfc3RhcnQAAQRtYWluAAIKDQIGAEEFEAALBABBKgs='
			}
		});
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ output: 'main=42\n' });
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ results: true });
	});

	it('preserves an initial BOM on raw WASI stdout and stderr', async () => {
		await import('./wasm');
		await (globalThis as any).self.onmessage({
			data: {
				code: 'AGFzbQEAAAABDAJgBH9/f38Bf2AAAAIjARZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxCGZkX3dyaXRlAAADAgEBBQMBAAEHEwIGbWVtb3J5AgAGX3N0YXJ0AAEKKAEmAEEAQRA2AgBBBEEENgIAQQFBAEEBQSAQABpBAkEAQQFBIBAAGgsLCgEAQRALBO+7v1g='
			}
		});
		const messages = (globalThis as any).postMessage.mock.calls.map(
			([message]: [any]) => message
		);
		expect(messages.filter((message: any) => message.output)).toEqual([
			{ output: '\uFEFFX' },
			{ output: '\uFEFFX' }
		]);
	});

	it('retains the sign of floating point zero', async () => {
		await import('./wasm');
		await (globalThis as any).self.onmessage({
			data: { code: 'AGFzbQEAAAABBQFgAAF8AwIBAAcIAQRtYWluAAAKDQELAEQAAAAAAAAAgAs=' }
		});
		const messages = (globalThis as any).postMessage.mock.calls.map(
			([message]: [any]) => message
		);
		expect(messages).toContainEqual({ output: 'main=-0\n' });
	});

	it('prints numeric multi-value results', async () => {
		await import('./wasm');
		await (globalThis as any).self.onmessage({
			data: { code: 'AGFzbQEAAAABBgFgAAJ/fgMCAQAHCAEEbWFpbgAACg8BDQBBAkKBgICAgICAEAs=' }
		});
		const messages = (globalThis as any).postMessage.mock.calls.map(
			([message]: [any]) => message
		);
		expect(messages).toContainEqual({ output: 'main=2, 9007199254740993\n' });
	});

	it('reports traps from automatically invoked exports', async () => {
		await import('./wasm');
		await (globalThis as any).self.onmessage({
			data: { code: 'AGFzbQEAAAABBAFgAAADAgEABwoBBmFuc3dlcgAACgUBAwAACw==' }
		});
		const messages = (globalThis as any).postMessage.mock.calls.map(
			([message]: [any]) => message
		);
		expect(messages).toContainEqual({ error: expect.stringMatching(/unreachable/i) });
		expect(messages).not.toContainEqual({ results: true });
	});

	it('skips exports that require arguments', async () => {
		await import('./wasm');
		await (globalThis as any).self.onmessage({
			data: { code: 'AGFzbQEAAAABBgFgAX8BfwMCAQAHEgEObmVlZHNfYXJndW1lbnQAAAoGAQQAIAAL' }
		});
		const messages = (globalThis as any).postMessage.mock.calls.map(
			([message]: [any]) => message
		);
		expect(messages).toContainEqual({ output: 'exports: needs_argument\n' });
	});

	it('loads and executes zero-argument exports from a real WebAssembly binary', async () => {
		await import('./wasm');
		await (globalThis as any).self.onmessage({
			data: {
				load: true
			}
		});
		const request = {
			code: '# base64 wasm\n' + answerWasm,
			activePath: 'main.wasm',
			workspaceFiles: []
		};
		await (globalThis as any).self.onmessage({
			data: { ...request, prepare: true }
		});
		expect((globalThis as any).postMessage).not.toHaveBeenCalledWith({
			progress: expect.objectContaining({ kind: 'ready' })
		});
		await (globalThis as any).self.onmessage({
			data: {
				...request,
				prepare: false
			}
		});

		const messages = (globalThis as any).postMessage.mock.calls.map(
			([message]: [any]) => message
		);
		const readyIndex = messages.findIndex((message: any) => message.progress?.kind === 'ready');
		expect(messages.filter((message: any) => message.progress?.kind === 'ready')).toEqual([
			{
				progress: {
					kind: 'ready',
					state: 'running',
					reason: 'started',
					label: 'WASM program started'
				}
			}
		]);
		expect(readyIndex).toBeGreaterThanOrEqual(0);
		expect(readyIndex).toBeLessThan(
			messages.findIndex((message: any) => message.output === 'answer=42\n')
		);
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({
			load: true,
			jspi: expect.any(Boolean)
		});
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ output: 'answer=42\n' });
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ results: true });
	});

	it('ends full-line comments at a standalone carriage return', async () => {
		await import('./wasm');
		await (globalThis as any).self.onmessage({
			data: { code: '# header\r0x0061736d01000000', prepare: true }
		});
		expect(globalThis.postMessage).toHaveBeenCalledWith({ results: true });
	});

	it.skipIf(!supportsJspi())(
		'waits for a run-scoped stdin reply in a real env.readByte import',
		async () => {
			await import('./wasm');
			const worker = (globalThis as any).self;
			const run = worker.onmessage({ data: { code: stdinWasm, runId: 15 } });
			await vi.waitFor(() =>
				expect(globalThis.postMessage).toHaveBeenCalledWith({ buffer: true, runId: 15 })
			);
			await worker.onmessage({ data: { control: 'stdin', runId: 14, chunk: 'B' } });
			await worker.onmessage({ data: { control: 'stdin', runId: 15, chunk: 'A' } });
			await run;
			expect(globalThis.postMessage).toHaveBeenCalledWith({ output: 'main=65\n' });
		}
	);

	it('provides stdin through the env readByte import', async () => {
		await import('./wasm');
		await (globalThis as any).self.onmessage({
			data: {
				code: stdinWasm,
				prepare: false,
				stdin: 'A\n',
				activePath: 'main.wasm',
				workspaceFiles: []
			}
		});

		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ output: 'main=65\n' });
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ results: true });
	});

	it('rejects hex-looking data explicitly marked as base64', async () => {
		await import('./wasm');
		await (globalThis as any).self.onmessage({
			data: { code: 'base64:0061736d01000000', prepare: true }
		});
		expect(globalThis.postMessage).toHaveBeenCalledWith({
			error: 'WASM source must decode to a WebAssembly binary'
		});
	});

	it('validates decoded input before compiling', async () => {
		await import('./wasm');
		await (globalThis as any).self.onmessage({
			data: {
				code: 'not-a-wasm-module',
				prepare: false,
				activePath: 'main.wasm',
				workspaceFiles: []
			}
		});

		expect((globalThis as any).postMessage).toHaveBeenCalledWith({
			error: 'WASM source must decode to a WebAssembly binary'
		});
	});

	it('does not report execution readiness when final instantiation fails', async () => {
		vi.spyOn(WebAssembly, 'instantiate').mockRejectedValueOnce(new Error('WASM link failed'));
		await import('./wasm');

		await (globalThis as any).self.onmessage({
			data: {
				code: answerWasm,
				prepare: false,
				activePath: 'main.wasm',
				workspaceFiles: []
			}
		});

		expect((globalThis as any).postMessage).not.toHaveBeenCalledWith({
			progress: expect.objectContaining({ kind: 'ready' })
		});
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({
			error: 'WASM link failed'
		});
	});
});

// wasi-libc may issue readv with an empty leading vector before its byte buffer.
// Fixture reads 'A', then EOF with iovecs [{ptr:0,len:0},{ptr:c,len:1}].
it('does not consume terminal data or EOF for zero-length readv vectors', async () => {
	vi.resetModules();
	(globalThis as any).self = globalThis;
	(globalThis as any).postMessage = vi.fn();
	const nextChunk = vi
		.fn()
		.mockReturnValueOnce('A')
		.mockReturnValueOnce(null)
		.mockImplementation(() => {
			throw new Error('stdin was requested again after EOF');
		});
	vi.doMock('$lib/playground/stdinBuffer', () => ({ waitForBufferedStdin: nextChunk }));
	try {
		await import('./wasm');
		await (globalThis as any).self.onmessage({
			data: {
				code: 'AGFzbQEAAAABFgRgBH9/f38Bf2ABfwBgAABgAn9/AX8CRQIWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQdmZF9yZWFkAAAWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQlwcm9jX2V4aXQAAQMDAgIDBQMBAAIGCAF/AUGAgAQLBxMCBm1lbW9yeQIABl9zdGFydAACDAEBCoECAuwBAQJ/AkBBhIAEKAIARQRAQYSABEEBNgIAQYyABEGMgAQ2AgBBxIAEQQA2AgBBwIAEQYCABDYCAEG8gARBgIAENgIAQZSABEGMgAQ2AgBBkIAEQYyABDYCAEGYgARBiIAEKAIANgIAQYCABEGAgAQ2AgAjAEEgayIAJABBASEBIABBATYCDCAAQgA3AwAgACAAQR9qNgIIAkAgACAAQRhqEAMNACAAKAIYQQFHDQAgAC0AH0HBAEcNACAAIABBGGoQAyEBQQJBAkEAIAAoAhgbIAEbIQELIABBIGokACABIgANAQ8LAAsgABABAAsRAEEAIABBAiABEABB//8DcQsLCQEAQYKABAsBAgB7D3RhcmdldF9mZWF0dXJlcwcrD211dGFibGUtZ2xvYmFscysTbm9udHJhcHBpbmctZnB0b2ludCsLYnVsay1tZW1vcnkrCHNpZ24tZXh0Kw9yZWZlcmVuY2UtdHlwZXMrCm11bHRpdmFsdWUrDmV4dGVuZGVkLWNvbnN0',
				activePath: 'main.wasm',
				workspaceFiles: [],
				buffer: new Int32Array(new SharedArrayBuffer(16))
			}
		});
		expect(nextChunk).toHaveBeenCalledTimes(2);
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ results: true });
		expect(
			(globalThis as any).postMessage.mock.calls.some(([message]: [any]) => message.error)
		).toBe(false);
	} finally {
		vi.doUnmock('$lib/playground/stdinBuffer');
	}
});
