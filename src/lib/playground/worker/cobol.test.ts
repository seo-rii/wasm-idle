// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	compile: vi.fn(),
	createCobolCompiler: vi.fn(),
	executeBrowserCobolArtifact: vi.fn(),
	configureWorkerRuntimeAssets: vi.fn(),
	handleWorkerAssetMessage: vi.fn(() => false),
	waitForBufferedStdin: vi.fn(),
	createLockVerifiedFetch: vi.fn()
}));

vi.mock('@wasm-idle/llvm-core/cobol', () => ({
	createCobolCompiler: mocks.createCobolCompiler,
	executeBrowserCobolArtifact: mocks.executeBrowserCobolArtifact
}));

vi.mock('$lib/playground/worker/assets', () => ({
	configureWorkerRuntimeAssets: mocks.configureWorkerRuntimeAssets,
	handleWorkerAssetMessage: mocks.handleWorkerAssetMessage
}));

vi.mock('./lockVerifiedFetch', () => ({
	createLockVerifiedFetch: mocks.createLockVerifiedFetch
}));

vi.mock('$lib/playground/stdinBuffer', () => ({
	waitForBufferedStdin: mocks.waitForBufferedStdin
}));

describe('COBOL worker', () => {
	beforeEach(() => {
		vi.resetModules();
		vi.clearAllMocks();
		(globalThis as any).self = globalThis;
		(globalThis as any).postMessage = vi.fn();
		mocks.createCobolCompiler.mockResolvedValue({ compile: mocks.compile });
		mocks.compile.mockResolvedValue({
			success: true,
			artifact: { sourceLanguage: 'COBOL' }
		});
		mocks.executeBrowserCobolArtifact.mockImplementation(async (_artifact, options) => {
			options.stdout(`stdin=${options.stdin()}`);
			return { exitCode: 0, stdout: '', stderr: '' };
		});
	});

	it.each([true, false, undefined])(
		'settles empty source with log=%s and leaves the worker ready for another request',
		async (log) => {
			await import('./cobol');
			await (globalThis as any).self.onmessage({
				data: { code: '', prepare: true, log }
			});
			await (globalThis as any).self.onmessage({
				data: { code: '', prepare: false, log }
			});

			expect((globalThis as any).postMessage.mock.calls).toEqual([
				[{ results: true }],
				[{ results: true }]
			]);
		},
		30_000
	);

	it('loads GnuCOBOL through llvm-core, compiles workspace source, and executes stdin', async () => {
		const cachedFetch = vi.fn();
		mocks.createLockVerifiedFetch.mockReturnValue(cachedFetch);
		await import('./cobol');
		await (globalThis as any).self.onmessage({
			data: {
				load: true,
				log: false,
				clangAssets: {
					baseUrl: '/wasm-clang/',
					maxAssetBytes: 4096,
					useAssetBridge: true
				},
				cobolBaseUrl: '/wasm-cobol/',
				persistentCache: { enabled: true },
				maxAssetBytes: 4096
			}
		});

		const buffer = new SharedArrayBuffer(1024);
		await (globalThis as any).self.onmessage({
			data: {
				code: 'identification division.\nprogram-id. main.\nprocedure division.\nstop run.',
				buffer,
				stdin: '73\n',
				prepare: false,
				log: false,
				compileArgs: ['-Wall'],
				programArgs: ['demo'],
				activePath: 'src/main.cob',
				workspaceFiles: [{ path: 'copy/demo.cpy', content: '01 VALUE PIC 9.' }]
			}
		});

		expect(mocks.configureWorkerRuntimeAssets).toHaveBeenCalledWith({
			baseUrl: '/wasm-clang/',
			maxAssetBytes: 4096,
			useAssetBridge: true
		});
		expect(mocks.createCobolCompiler).toHaveBeenCalledWith({
			runtimeBaseUrl: '/wasm-cobol/',
			clangRuntimeBaseUrl: '/wasm-clang/',
			maxAssetBytes: 4096,
			fetchImpl: cachedFetch,
			log: false
		});
		expect(mocks.createLockVerifiedFetch).toHaveBeenCalledWith({
			assetRoot: '/wasm-cobol/',
			assetPrefix: 'wasm-cobol',
			validationKey: 'wasm-cobol-worker-v1',
			persistentCache: { enabled: true }
		});
		expect(mocks.compile).toHaveBeenCalledWith(
			expect.objectContaining({
				fileName: 'src/main.cob',
				sourceFormat: 'free',
				compileArgs: ['-Wall'],
				workspaceFiles: [{ path: 'copy/demo.cpy', content: '01 VALUE PIC 9.' }]
			})
		);
		expect(mocks.executeBrowserCobolArtifact).toHaveBeenCalledWith(
			expect.objectContaining({ sourceLanguage: 'COBOL' }),
			expect.objectContaining({ args: ['demo'] })
		);
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ output: 'stdin=73\n' });
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ results: true });
	});

	it('posts non-Error load and execution failures as error text', async () => {
		mocks.createCobolCompiler.mockRejectedValueOnce('COBOL runtime fetch failed');
		await import('./cobol');
		const load = { load: true, log: false, cobolBaseUrl: '/wasm-cobol/', maxAssetBytes: 4096 };
		await (globalThis as any).self.onmessage({ data: load });
		expect((globalThis as any).postMessage).toHaveBeenLastCalledWith({
			error: 'COBOL runtime fetch failed'
		});

		await (globalThis as any).self.onmessage({ data: load });
		const trap = new WebAssembly.Exception(new WebAssembly.Tag({ parameters: [] }), []);
		mocks.executeBrowserCobolArtifact.mockRejectedValueOnce(trap);
		await (globalThis as any).self.onmessage({
			data: {
				code: 'identification division.\nprogram-id. main.\nprocedure division.\nstop run.',
				buffer: new SharedArrayBuffer(1024),
				prepare: false,
				log: false
			}
		});
		expect((globalThis as any).postMessage).toHaveBeenLastCalledWith({
			error: '[object WebAssembly.Exception]'
		});
	});
});
