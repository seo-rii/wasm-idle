import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WASM_TEAL_COMPILER_RECEIPT } from './wasmTealVersion';

const workerInstances: MockWorker[] = [];
class MockWorker {
	onmessage: ((event: MessageEvent<any>) => void) | null = null;
	onerror: ((event: ErrorEvent) => void) | null = null;
	onmessageerror: ((event: MessageEvent<any>) => void) | null = null;
	postMessage = vi.fn((message: any) => {
		if (message.load) {
			queueMicrotask(() => this.onmessage?.({ data: { load: true } } as MessageEvent<any>));
			return;
		}
		if (message.prepare) {
			queueMicrotask(() => {
				for (const diagnostic of [
					{
						fileName: 'main.tl',
						lineNumber: 1,
						columnNumber: 7,
						severity: 'warning',
						message: 'unused variable unused: integer'
					},
					{
						fileName: 'main.tl',
						lineNumber: 2,
						columnNumber: 20,
						severity: 'error',
						message: 'in local declaration: n: got string "five", expected integer'
					}
				]) {
					this.onmessage?.({ data: { diagnostic } } as MessageEvent<any>);
				}
				this.onmessage?.({
					data: { error: 'Teal compilation failed' }
				} as MessageEvent<any>);
			});
			return;
		}
		queueMicrotask(() =>
			this.onmessage?.({
				data: { output: 'fibonacci=92\n', results: true }
			} as MessageEvent<any>)
		);
	});
	terminate = vi.fn();

	constructor() {
		workerInstances.push(this);
	}
}

vi.mock('$lib/playground/worker/lua?worker', () => ({
	default: MockWorker
}));

import Teal from './teal';

describe('Teal sandbox', () => {
	beforeEach(() => {
		vi.useRealTimers();
		workerInstances.length = 0;
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('loads the wasm-lua worker with the receipt-pinned Teal compiler', async () => {
		const sandbox = new Teal();
		const outputs: string[] = [];
		sandbox.output = (chunk: string) => outputs.push(chunk);

		await sandbox.load('/absproxy/5173');
		await expect(
			sandbox.run('print(io.read())', false, true, undefined, ['10'], { stdin: '10\n' })
		).resolves.toBe(true);

		expect(workerInstances).toHaveLength(1);
		expect(workerInstances[0].postMessage).toHaveBeenNthCalledWith(1, {
			load: true,
			moduleUrl: expect.stringMatching(/\/absproxy\/5173\/wasm-lua\/index\.js$/),
			tealCompiler: {
				url: expect.stringMatching(
					/\/absproxy\/5173\/wasm-teal\/tl-0\.24\.8\.lua\.gz\.bin$/
				),
				receipt: { ...WASM_TEAL_COMPILER_RECEIPT }
			},
			persistentCache: expect.objectContaining({ enabled: true })
		});
		expect(workerInstances[0].postMessage).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				prepare: false,
				code: 'print(io.read())',
				args: ['10'],
				stdin: '10\n',
				activePath: 'main.tl'
			})
		);
		expect(outputs).toEqual(['fibonacci=92\n']);
	});

	it('prefers explicit runtime asset URLs for the Lua VM and Teal compiler', async () => {
		const sandbox = new Teal();
		await sandbox.load({
			lua: { moduleUrl: 'https://cdn.example.com/wasm-lua/index.js' },
			teal: { compilerUrl: 'https://cdn.example.com/tl.lua.gz.bin?v=1' }
		});
		expect(workerInstances[0].postMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				moduleUrl: 'https://cdn.example.com/wasm-lua/index.js',
				tealCompiler: expect.objectContaining({
					url: 'https://cdn.example.com/tl.lua.gz.bin?v=1'
				})
			})
		);
	});

	it('replaces the worker when the Teal compiler URL changes', async () => {
		const sandbox = new Teal();
		const lua = { moduleUrl: '/wasm-lua/index.js' };
		await sandbox.load({ lua, teal: { compilerUrl: '/wasm-teal/a.lua.gz.bin' } });
		await sandbox.load({ lua, teal: { compilerUrl: '/wasm-teal/a.lua.gz.bin' } });
		expect(workerInstances).toHaveLength(1);
		await sandbox.load({ lua, teal: { compilerUrl: '/wasm-teal/b.lua.gz.bin' } });
		expect(workerInstances).toHaveLength(2);
		expect(workerInstances[0].terminate).toHaveBeenCalled();
	});

	it('rejects startup when the Teal compiler is not configured', async () => {
		const sandbox = new Teal();
		await expect(
			sandbox.load({ lua: { moduleUrl: '/wasm-lua/index.js' } })
		).rejects.toMatchObject({
			name: 'RuntimeConfigurationError',
			message: expect.stringContaining('Teal compiler is not configured')
		});
		expect(workerInstances).toHaveLength(0);
	});

	it('forwards type-check diagnostics and labels runtime errors as Teal', async () => {
		const sandbox = new Teal();
		const diagnostics: any[] = [];
		sandbox.oncompilerdiagnostic = (diagnostic) => diagnostics.push(diagnostic);
		await sandbox.load('/');
		await expect(sandbox.run('local n: integer = "five"', true)).rejects.toBe(
			'Teal compilation failed'
		);
		expect(diagnostics).toEqual([
			expect.objectContaining({ fileName: 'main.tl', lineNumber: 1, severity: 'warning' }),
			expect.objectContaining({
				fileName: 'main.tl',
				lineNumber: 2,
				columnNumber: 20,
				severity: 'error'
			})
		]);

		workerInstances[0].postMessage.mockImplementationOnce(() => undefined);
		const running = sandbox.run('print(1)', false);
		await expect(sandbox.run('print(2)', false)).rejects.toMatchObject({
			name: 'BusyError',
			message: 'Teal runtime already has an active operation',
			runtimeId: 'TEAL'
		});
		sandbox.terminate('stopped');
		await expect(running).rejects.toBe('stopped');
	});
});
