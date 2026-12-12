// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function createMockWatRuntimeModule(source: string) {
	return `data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`;
}

describe('WAT worker', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});
	beforeEach(() => {
		vi.resetModules();
		(globalThis as any).self = globalThis as any;
		(globalThis as any).document = undefined;
		(globalThis as any).postMessage = vi.fn();
		(globalThis as any).__lastCompileOptions = undefined;
		(globalThis as any).__lastExecution = undefined;
	});

	it.runIf(typeof (WebAssembly as any).Suspending === 'function')(
		'suspends env and WASI reads while a real WAT artifact waits for the current run',
		async () => {
			await import('./wat');
			const worker = globalThis as any;
			vi.stubGlobal(
				'__watExecution',
				(await import('../../../../runtimes/wasm-wat/src/execution.js'))
					.executeBrowserWatArtifact
			);
			for (const wasm of [
				'AGFzbQEAAAABBQFgAAF/AhABA2VudghyZWFkQnl0ZQAAAwIBAAcIAQRtYWluAAEKBgEEABAACw==',
				'AGFzbQEAAAABDQJgBH9/f38Bf2AAAX8CIgEWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQdmZF9yZWFkAAADAgEBBQMBAAEHEQIGbWVtb3J5AgAEbWFpbgABCiIBIABBAEEQNgIAQQRBATYCAEEAQQBBAUEIEAAaQRAtAAAL'
			]) {
				const moduleUrl = await createMockWatRuntimeModule(`
				export function createWatCompiler(){return {compile(){return {success:true,artifact:{wasm:Uint8Array.from([${Buffer.from(wasm, 'base64').join(',')}])}}}}}
				export const supportsSuspendingImports=true;export const executeBrowserWatArtifact=globalThis.__watExecution;
			`);
				await worker.self.onmessage({ data: { load: true, moduleUrl } });
				worker.postMessage.mockClear();
				const run = worker.self.onmessage({ data: { code: '(module)', runId: 31 } });
				await vi.waitFor(
					() =>
						expect(worker.postMessage).toHaveBeenCalledWith({
							buffer: true,
							runId: 31
						}),
					{ timeout: 10000 }
				);
				await worker.self.onmessage({ data: { control: 'stdin', runId: 31, chunk: 'A' } });
				await run;
				expect(worker.postMessage).toHaveBeenCalledWith({ output: 'main=65\n' });
			}
		}
	);

	it('loads a wasm-wat-style compiler module and runs the returned artifact', async () => {
		const moduleUrl = await createMockWatRuntimeModule(`
			export async function createWatCompiler() {
				return {
					async compile(options) {
						globalThis.__lastCompileOptions = options;
						return {
							stdout: 'compile log\\n',
							success: true,
							diagnostics: [
								{
									fileName: options.fileName,
									lineNumber: 1,
									columnNumber: 2,
									severity: 'warning',
									message: 'demo warning'
								}
							],
							artifact: {
								wasm: new Uint8Array([0, 97, 115, 109]),
								fileName: options.fileName,
								source: options.code
							}
						};
					}
				};
			}

			export async function executeBrowserWatArtifact(artifact, options = {}) {
				globalThis.__lastExecution = { artifact, options };
				options.onReady?.();
				options.stdout?.('answer=45\\n');
				return {
					exitCode: 0,
					stdout: 'answer=45\\n',
					stderr: ''
				};
			}

			export default createWatCompiler;
		`);

		await import('./wat');
		await (globalThis as any).self.onmessage({
			data: {
				load: true,
				moduleUrl
			}
		});
		await Promise.resolve();

		const request = {
			code: '(module)',
			activePath: 'main.wat',
			workspaceFiles: [{ path: 'lib.wat', content: '(module)' }],
			log: true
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
		await Promise.resolve();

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
					label: 'WAT program started'
				}
			}
		]);
		expect(readyIndex).toBeGreaterThanOrEqual(0);
		expect(readyIndex).toBeLessThan(
			messages.findIndex((message: any) => message.output === 'answer=45\n')
		);
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({
			load: true,
			jspi: false
		});
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({
			diagnostic: {
				fileName: 'main.wat',
				lineNumber: 1,
				columnNumber: 2,
				severity: 'warning',
				message: 'demo warning'
			}
		});
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ output: 'compile log\n' });
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ output: 'answer=45\n' });
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ results: true });
		expect((globalThis as any).__lastCompileOptions).toEqual({
			code: '(module)',
			fileName: 'main.wat',
			log: true
		});
		expect((globalThis as any).__lastExecution.options.activePath).toBe('main.wat');
		expect(typeof (globalThis as any).__lastExecution.options.imports.env.readByte).toBe(
			'function'
		);
	});

	it('provides injected stdin through the env readByte import', async () => {
		const moduleUrl = await createMockWatRuntimeModule(`
			export async function createWatCompiler() {
				return {
					async compile(options) {
						return {
							stdout: '',
							success: true,
							diagnostics: [],
							artifact: {
								wasm: new Uint8Array([0, 97, 115, 109]),
								fileName: options.fileName,
								source: options.code
							}
						};
					}
				};
			}

			export async function executeBrowserWatArtifact(_artifact, options = {}) {
				const readByte = options.imports.env.readByte;
				options.stdout?.(\`bytes=\${readByte()},\${readByte()},\${readByte()}\\n\`);
				return {
					exitCode: 0,
					stdout: '',
					stderr: ''
				};
			}

			export default createWatCompiler;
		`);

		await import('./wat');
		await (globalThis as any).self.onmessage({
			data: {
				load: true,
				moduleUrl
			}
		});
		await Promise.resolve();

		await (globalThis as any).self.onmessage({
			data: {
				code: '(module (import "env" "readByte" (func $readByte (result i32))))',
				prepare: false,
				stdin: 'A\n',
				activePath: 'main.wat'
			}
		});
		await Promise.resolve();

		expect((globalThis as any).postMessage).toHaveBeenCalledWith({
			output: 'bytes=65,10,-1\n'
		});
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ results: true });
	});

	it('reports compiler failures as worker errors after forwarding diagnostics', async () => {
		const moduleUrl = await createMockWatRuntimeModule(`
			export async function createWatCompiler() {
				return {
					async compile() {
						return {
							success: false,
							stderr: 'error: bad wat',
							diagnostics: [
								{
									fileName: 'bad.wat',
									lineNumber: 1,
									severity: 'error',
									message: 'bad wat'
								}
							]
						};
					}
				};
			}

			export async function executeBrowserWatArtifact() {
				throw new Error('should not execute');
			}

			export default createWatCompiler;
		`);

		await import('./wat');
		await (globalThis as any).self.onmessage({
			data: {
				load: true,
				moduleUrl
			}
		});
		await Promise.resolve();
		await (globalThis as any).self.onmessage({
			data: {
				code: '(bad)',
				prepare: false,
				activePath: 'bad.wat'
			}
		});
		await Promise.resolve();

		expect((globalThis as any).postMessage).toHaveBeenCalledWith({
			diagnostic: {
				fileName: 'bad.wat',
				lineNumber: 1,
				columnNumber: undefined,
				endColumnNumber: undefined,
				severity: 'error',
				message: 'bad wat'
			}
		});
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ error: 'error: bad wat' });
	});

	it('reports a nonzero exit without repeating already-streamed stderr', async () => {
		const moduleUrl = await createMockWatRuntimeModule(`
			export async function createWatCompiler() {
				return {
					async compile(options) {
						return {
							success: true,
							artifact: {
								wasm: new Uint8Array([0, 97, 115, 109]),
								fileName: options.fileName,
								source: options.code
							}
						};
					}
				};
			}

			export async function executeBrowserWatArtifact(_artifact, options = {}) {
				options.stderr?.('unreachable\\n');
				return { exitCode: 1, stdout: '', stderr: 'unreachable\\n' };
			}

			export default createWatCompiler;
		`);

		await import('./wat');
		await (globalThis as any).self.onmessage({ data: { load: true, moduleUrl } });
		await (globalThis as any).self.onmessage({
			data: {
				code: '(module (func (export "_start") unreachable))',
				prepare: false,
				stdin: '',
				activePath: 'main.wat'
			}
		});

		const messages = (globalThis as any).postMessage.mock.calls.map(
			([message]: [any]) => message
		);
		expect(messages.filter((message: any) => 'output' in message)).toEqual([
			{ output: 'unreachable\n' }
		]);
		expect(messages.at(-1)).toEqual({ error: 'WAT module exited with code 1' });
	});
});
