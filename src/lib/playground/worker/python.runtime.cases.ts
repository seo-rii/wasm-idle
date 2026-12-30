// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest';
import { supportsJspi } from '@wasm-idle/core/jspi';
import { PYTHON_FLUSH_HOOK_FACTORY } from './pythonStdio';
import { PYTHON_SNAPSHOT_RESTORE_SOURCE } from './pythonSnapshot';

const readyMessage = { load: true, ...(supportsJspi() ? { jspi: true } : {}) };

const workerAssets = vi.hoisted(() => ({
	configureWorkerRuntimeAssetAllowlist: vi.fn(),
	configureWorkerRuntimeAssets: vi.fn(),
	handleWorkerAssetMessage: vi.fn(() => false),
	loadWorkerRuntimeAsset: vi.fn(),
	hasWorkerRuntimeModuleBridge: vi.fn(() => true),
	loadWorkerRuntimeModule: vi.fn(
		async () => new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))
	)
}));
const compileBytecode = vi.hoisted(() => vi.fn());
const sessionKernel = vi.hoisted(() => ({
	execute: vi.fn(),
	cancel: vi.fn(),
	readFile: vi.fn(),
	listFiles: vi.fn(),
	writeFiles: vi.fn()
}));
const createSessionKernel = vi.hoisted(() => vi.fn());
const snapshotStore = vi.hoisted(() => new Map<string, Uint8Array>());

vi.mock('$lib/playground/worker/assets', () => workerAssets);
vi.mock('@wasm-idle/core', async (importOriginal) => ({
	...(await importOriginal<typeof import('@wasm-idle/core')>()),
	createRuntimeGeneratedAssetCacheBackend: () => ({
		read: async (key: string) => snapshotStore.get(key),
		write: async (key: string, bytes: Uint8Array) => {
			snapshotStore.set(key, Uint8Array.from(bytes));
			return true;
		},
		remove: async (key: string) => void snapshotStore.delete(key)
	})
}));
vi.mock('./pythonCompile', () => ({ compilePythonBytecode: compileBytecode }));
vi.mock('./pythonSession', () => ({ createPythonSessionKernel: createSessionKernel }));

afterEach(() => {
	vi.resetModules();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	workerAssets.configureWorkerRuntimeAssetAllowlist.mockReset();
	workerAssets.configureWorkerRuntimeAssets.mockReset();
	workerAssets.handleWorkerAssetMessage.mockReset().mockReturnValue(false);
	workerAssets.loadWorkerRuntimeAsset.mockReset();
	workerAssets.loadWorkerRuntimeModule.mockClear();
	compileBytecode.mockReset();
	createSessionKernel.mockReset();
	for (const method of Object.values(sessionKernel)) method.mockReset();
	snapshotStore.clear();
});

const packageAsset = 'demo-1.0-py3-none-any.whl';
let nextRuntimeModuleId = 0;

async function createRuntimeHarness({
	version = '314.0.7',
	lock = {
		info: {
			arch: 'wasm32',
			abi_version: 'test-abi',
			platform: 'test-platform',
			python: '3.14.2',
			version
		},
		packages: {
			demo: {
				depends: [],
				file_name: packageAsset,
				imports: ['demo'],
				install_dir: 'site',
				name: 'demo',
				package_type: 'package',
				sha256: 'a'.repeat(64),
				version: '1.0'
			}
		}
	}
}: {
	version?: string;
	lock?: Record<string, unknown>;
} = {}) {
	const postMessage = vi.fn();
	const runtimeOptions: Array<Record<string, unknown>> = [];
	const moduleEvaluations: string[] = [];
	const installFlushHooks = Object.assign(
		(drain: () => void) => Object.assign(() => drain(), { destroy: vi.fn() }),
		{ destroy: vi.fn() }
	);
	const pyodide = {
		setStdin: vi.fn(),
		setStdout: vi.fn<(options: { write: (bytes: Uint8Array) => number }) => void>(),
		setStderr: vi.fn<(options: { write: (bytes: Uint8Array) => number }) => void>(),
		FS: {
			mkdirTree: vi.fn(), writeFile: vi.fn(), cwd: () => '/home/pyodide',
			analyzePath: () => ({ exists: false }), unlink: vi.fn()
		},
		runPython: vi.fn((source: string) => {
			if (source === PYTHON_SNAPSHOT_RESTORE_SOURCE) return 2;
			if (source === "__import__('sys').implementation.cache_tag")
				return version === '0.29.3' ? 'cpython-313' : 'cpython-314';
			if (source !== PYTHON_FLUSH_HOOK_FACTORY)
				throw new Error('Unexpected Python initialization');
			return installFlushHooks;
		}),
		makeMemorySnapshot: vi.fn(() => {
			const heap = new Uint8Array(4096);
			heap.set([7, 7, 7], 100);
			return heap;
		}),
		loadPackagesFromImports: vi.fn(async () => undefined),
		runPythonAsync: vi.fn(async () => {
			const readyName = Object.keys(globalThis).find((name) =>
				name.startsWith('__wasm_idle_python_execution_ready_')
			);
			if (readyName) (globalThis as any)[readyName]();
		}),
		setInterruptBuffer: vi.fn()
	};
	const moduleSources: Record<string, string> = {
		'pyodide.asm.mjs': `
  globalThis.__pythonModuleEvaluations.push('asm');
  export default async function createPyodideModule() { return {}; }
`,
		'pyodide.mjs': `
globalThis.__pythonModuleEvaluations.push('entry');
export const version = ${JSON.stringify(version)};
export async function loadPyodide(options) {
  if (typeof options.createPyodideModule !== 'function') throw new Error('module factory missing');
  if (options._loadSnapshot && globalThis.__pythonRestoreFails) throw new Error('Snapshot build id mismatch');
  await options.createPyodideModule();
  globalThis.__pythonRuntimeOptions.push(options);
  return globalThis.__pythonRuntimeMock;
}
`,
		'pyodide-lock.json': JSON.stringify(lock)
	};
	workerAssets.loadWorkerRuntimeAsset.mockImplementation(async (asset: string) => ({
		bytes: new TextEncoder().encode(moduleSources[asset]),
		mimeType: asset.endsWith('.json') ? 'application/json' : 'text/javascript'
	}));

	class ModuleBlob {
		constructor(
			readonly parts: Array<ArrayBuffer | string>,
			readonly options?: BlobPropertyBag
		) {}
	}
	vi.stubGlobal('self', globalThis);
	vi.stubGlobal('postMessage', postMessage);
	vi.stubGlobal('__pythonRuntimeMock', pyodide);
	vi.stubGlobal('__pythonRuntimeOptions', runtimeOptions);
	vi.stubGlobal('__pythonModuleEvaluations', moduleEvaluations);
	vi.stubGlobal('Blob', ModuleBlob);
	vi.spyOn(URL, 'createObjectURL').mockImplementation((source: Blob | MediaSource) => {
		const bytes = (source as unknown as ModuleBlob).parts
			.map((part) =>
				typeof part === 'string' ? Buffer.from(part) : Buffer.from(new Uint8Array(part))
			)
			.reduce((left, right) => Buffer.concat([left, right]));
		return `data:text/javascript;base64,${bytes.toString('base64')}#${++nextRuntimeModuleId}`;
	});
	const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

	await import('./python');
	return {
		onmessage: (globalThis as any).self.onmessage as (event: {
			data: Record<string, unknown>;
		}) => Promise<void>,
		postMessage,
		pyodide,
		revokeObjectURL,
		runtimeOptions,
		moduleSources,
		moduleEvaluations
	};
}

describe('Python worker runtime dispatch', () => {
	it('returns transferable bytecode without preparing packages or executing source', async () => {
		const { onmessage, postMessage, pyodide } = await createRuntimeHarness();
		await onmessage({ data: {
			load: true,
			assets: { baseUrl: 'https://assets.example.test/python/', useAssetBridge: true }
		} });
		const compiled = {
			path: 'nested/main.pyc', data: new Uint8Array([1, 2, 3]),
			pythonVersion: '3.14.2', cacheTag: 'cpython-314', magicNumber: '2b0f0d0a'
		};
		compileBytecode.mockReturnValue(compiled);
		await onmessage({ data: {
			compile: true, code: 'import missing\nraise RuntimeError()', fileName: 'nested/main.py',
			optimize: 1, maxArtifactBytes: 4096, language: 'python'
		} });
		expect(compileBytecode).toHaveBeenCalledWith(
			pyodide, 'import missing\nraise RuntimeError()', 'nested/main.py', 1, 4096,
			{ invalidationMode: undefined, timestamp: undefined }
		);
		expect(postMessage).toHaveBeenCalledWith({ compiled }, [compiled.data.buffer]);
		expect(pyodide.loadPackagesFromImports).not.toHaveBeenCalled();
		expect(pyodide.runPythonAsync).not.toHaveBeenCalled();
		expect(pyodide.FS.writeFile).not.toHaveBeenCalled();
	});

	it('loads the glibc module only for Linux compilation with CPython 3.13', async () => {
		const { onmessage, postMessage, pyodide } = await createRuntimeHarness({
			version: '0.29.3'
		});
		await onmessage({
			data: {
				load: true,
				assets: { baseUrl: 'https://assets.example.test/python/', useAssetBridge: true }
			}
		});
		expect(workerAssets.loadWorkerRuntimeModule).toHaveBeenCalledExactlyOnceWith(
			'pyodide.asm.wasm'
		);
		const compiled = { data: new Uint8Array([1, 2, 3]) };
		compileBytecode.mockReturnValue(compiled);
		const request = {
			compile: true,
			code: 'x = (1+3j)**.5',
			fileName: 'Main.py',
			optimize: 0,
			target: 'linux-x86_64-glibc',
			maxArtifactBytes: 4096
		};
		await onmessage({ data: request });
		expect(workerAssets.loadWorkerRuntimeModule).toHaveBeenLastCalledWith(
			'libm-x86_64-glibc.wasm'
		);
		expect(compileBytecode).toHaveBeenCalledExactlyOnceWith(
			pyodide,
			request.code,
			'Main.py',
			0,
			4096,
			expect.objectContaining({ linuxLibm: expect.any(WebAssembly.Module) })
		);
		expect(postMessage).toHaveBeenCalledWith({ compiled }, [compiled.data.buffer]);

		workerAssets.loadWorkerRuntimeModule.mockRejectedValueOnce(new Error('missing libm'));
		await onmessage({ data: request });
		expect(postMessage).toHaveBeenLastCalledWith({ error: 'missing libm' });
		expect(compileBytecode).toHaveBeenCalledOnce();
	});

	it('rejects the Linux target on CPython 3.14 before fetching libm', async () => {
		const { onmessage, postMessage } = await createRuntimeHarness();
		await onmessage({
			data: {
				load: true,
				assets: { baseUrl: 'https://assets.example.test/python/', useAssetBridge: true }
			}
		});
		await onmessage({
			data: {
				compile: true,
				code: 'pass',
				fileName: 'Main.py',
				optimize: 0,
				target: 'linux-x86_64-glibc',
				maxArtifactBytes: 4096
			}
		});
		expect(postMessage).toHaveBeenLastCalledWith({
			error: expect.stringContaining('CPython 3.13')
		});
		expect(workerAssets.loadWorkerRuntimeModule).toHaveBeenCalledExactlyOnceWith(
			'pyodide.asm.wasm'
		);
		expect(compileBytecode).not.toHaveBeenCalled();
	});

	it.each([
		['checked hash', 'checked-hash', undefined],
		['unchecked hash', 'unchecked-hash', undefined],
		['normalized', 'normalized', undefined],
		['default timestamp', 'timestamp', undefined],
		['zero timestamp', 'timestamp', 0],
		['custom timestamp', 'timestamp', 1_700_000_000],
		['maximum timestamp', 'timestamp', 0xffff_ffff]
	] as const)(
		'forwards %s options to the bytecode compiler',
		async (_label, invalidationMode, timestamp) => {
			const { onmessage, postMessage, pyodide } = await createRuntimeHarness();
			await onmessage({
				data: {
					load: true,
					assets: { baseUrl: 'https://assets.example.test/python/', useAssetBridge: true }
				}
			});
			const compiled = {
				path: 'main.pyc',
				data: new Uint8Array([1, 2, 3]),
				pythonVersion: '3.14.2',
				cacheTag: 'cpython-314',
				magicNumber: '2b0f0d0a'
			};
			compileBytecode.mockReturnValue(compiled);
			await onmessage({
				data: {
					compile: true,
					language: 'python',
					code: 'pass',
					fileName: 'main.py',
					optimize: 0,
					maxArtifactBytes: 4096,
					invalidationMode,
					timestamp
				}
			});
			expect(compileBytecode).toHaveBeenCalledExactlyOnceWith(
				pyodide,
				'pass',
				'main.py',
				0,
				4096,
				{ invalidationMode, timestamp }
			);
			expect(postMessage).toHaveBeenCalledWith({ compiled }, [compiled.data.buffer]);
		}
	);

	it.each(['hy', 'coconut', 'aheui', 'apecode', 'unrecognized'])('rejects bytecode requests for %s', async (language) => {
		const { onmessage, postMessage, runtimeOptions } = await createRuntimeHarness();
		await onmessage({ data: {
			compile: true, code: 'pass', fileName: 'main.py', optimize: 0,
			maxArtifactBytes: 4096, language
		} });
		expect(compileBytecode).not.toHaveBeenCalled();
		expect(runtimeOptions).toHaveLength(0);
		expect(postMessage).toHaveBeenCalledWith({ error: 'Bytecode compilation is supported only for Python' });
	});

	it('preserves bytecode output-limit details across the worker boundary', async () => {
		const { onmessage, postMessage } = await createRuntimeHarness();
		await onmessage({ data: {
			load: true,
			assets: { baseUrl: 'https://assets.example.test/python/', useAssetBridge: true }
		} });
		compileBytecode.mockImplementation(() => {
			throw Object.assign(new Error('Bytecode too large'), { code: 'output-limit', actual: 200, limit: 16 });
		});
		await onmessage({ data: {
			compile: true, code: 'pass', fileName: 'main.py', optimize: 0,
			maxArtifactBytes: 16, language: 'python'
		} });
		expect(postMessage).toHaveBeenCalledWith({ error: 'Bytecode too large', outputLimit: { actual: 200, limit: 16 } });
	});

	it('returns compiler errors without running the source', async () => {
		const { onmessage, postMessage, pyodide } = await createRuntimeHarness();
		await onmessage({ data: {
			load: true,
			assets: { baseUrl: 'https://assets.example.test/python/', useAssetBridge: true }
		} });
		compileBytecode.mockImplementation(() => { throw new Error('SyntaxError: invalid source'); });
		await onmessage({ data: {
			compile: true, code: 'if', fileName: 'main.py', optimize: 0,
			maxArtifactBytes: 4096, language: 'python'
		} });
		expect(postMessage).toHaveBeenCalledWith({ error: 'SyntaxError: invalid source' });
		expect(pyodide.runPythonAsync).not.toHaveBeenCalled();
	});

	it('rejects an asm module without the exported factory before initializing Python', async () => {
		const { moduleSources, onmessage, postMessage, runtimeOptions } = await createRuntimeHarness();
		moduleSources['pyodide.asm.mjs'] = 'export const unrelated = true;';
		await onmessage({ data: {
			load: true,
			assets: { baseUrl: 'https://assets.example.test/python/', useAssetBridge: true }
		} });
		expect(runtimeOptions).toHaveLength(0);
		expect(postMessage).toHaveBeenCalledWith({ error: 'Pyodide module factory is unavailable' });
	});

	it.each([
		{
			name: 'bridged',
			assetConfig: { baseUrl: 'https://wasm-idle.invalid/python/', maxAssetBytes: 4096, useAssetBridge: true },
			expectedAssets: ['pyodide.asm.mjs', 'pyodide.mjs', 'python_stdlib.zip'],
			expectedPackageBaseUrl: 'https://wasm-idle.invalid/python/'
		},
		{
			name: 'direct',
			assetConfig: { baseUrl: 'https://assets.example.test/python/', maxAssetBytes: 4096, useAssetBridge: false },
			expectedAssets: ['pyodide.asm.mjs', 'pyodide.mjs', 'pyodide-lock.json', 'python_stdlib.zip'],
			expectedPackageBaseUrl: 'https://cdn.jsdelivr.net/pyodide/v314.0.7/full/'
		}
	])('loads $name runtime assets with bounded package configuration and settles empty code',
		async ({ assetConfig, expectedAssets, expectedPackageBaseUrl }) => {
			const { onmessage, postMessage, pyodide, revokeObjectURL, runtimeOptions } = await createRuntimeHarness();
			await onmessage({ data: { load: true, assets: assetConfig } });
			expect(workerAssets.configureWorkerRuntimeAssets).toHaveBeenCalledWith(assetConfig);
			expect(workerAssets.loadWorkerRuntimeAsset.mock.calls.map(([asset]) => asset)).toEqual(expectedAssets);
			expect(runtimeOptions).toHaveLength(1);
			expect(runtimeOptions[0]).toMatchObject({ indexURL: assetConfig.baseUrl, packageBaseUrl: expectedPackageBaseUrl, createPyodideModule: expect.any(Function) });
			if (assetConfig.useAssetBridge) {
				expect(runtimeOptions[0]).not.toHaveProperty('lockFileContents');
				expect(workerAssets.configureWorkerRuntimeAssetAllowlist).not.toHaveBeenCalled();
			} else {
				expect(runtimeOptions[0]).toHaveProperty('lockFileContents.packages.demo.file_name', packageAsset);
				expect(workerAssets.configureWorkerRuntimeAssetAllowlist).toHaveBeenCalledWith({
					baseUrl: expectedPackageBaseUrl,
					assets: [packageAsset],
					runtimeAssets: [
						'pyodide.mjs',
						'pyodide.asm.mjs',
						'pyodide-lock.json',
						'pyodide.asm.wasm',
						'python_stdlib.zip',
						'libm-x86_64-glibc.wasm'
					]
				});
			}
			expect(revokeObjectURL).toHaveBeenCalledTimes(2);
			expect(postMessage).toHaveBeenCalledWith(readyMessage);
			postMessage.mockClear();
			await onmessage({ data: {
				code: '', prepare: false,
				buffer: new SharedArrayBuffer(4096), debugBuffer: new SharedArrayBuffer(4096),
				watchBuffer: new SharedArrayBuffer(4096), watchResultBuffer: new SharedArrayBuffer(4096),
				interrupt: new SharedArrayBuffer(1), workspaceFiles: []
			} });
			expect(pyodide.runPythonAsync).toHaveBeenCalledOnce();
			expect(postMessage).toHaveBeenCalledWith({ results: true });
		}
	);

	it.each([
		{ name: 'untrusted runtime version', version: '314.0.7/../../untrusted', lock: undefined, error: 'Pyodide runtime version is invalid', expectedAssets: ['pyodide.asm.mjs', 'pyodide.mjs', 'pyodide-lock.json', 'python_stdlib.zip'] },
		{ name: 'unsafe lock package path', version: '314.0.7', lock: { packages: { demo: { file_name: '../untrusted.whl' } } }, error: 'Python runtime lock file has an unsafe package asset name', expectedAssets: ['pyodide.asm.mjs', 'pyodide.mjs', 'pyodide-lock.json', 'python_stdlib.zip'] }
	])('fails closed for an $name', async ({ version, lock, error, expectedAssets }) => {
		const { onmessage, postMessage, runtimeOptions } = await createRuntimeHarness({ version, ...(lock ? { lock } : {}) });
		await onmessage({ data: { load: true, assets: { baseUrl: 'https://assets.example.test/python/', maxAssetBytes: 4096, useAssetBridge: false } } });
		expect(workerAssets.loadWorkerRuntimeAsset.mock.calls.map(([asset]) => asset)).toEqual(expectedAssets);
		expect(workerAssets.configureWorkerRuntimeAssetAllowlist).not.toHaveBeenCalled();
		expect(runtimeOptions).toHaveLength(0);
		expect(postMessage).toHaveBeenCalledWith({ error });
	});
});

const directAssets = { baseUrl: 'https://assets.example.test/python/', maxAssetBytes: 4096, useAssetBridge: false };

function executionData(code = 'import demo', workspaceFiles: { path: string; content: string }[] = [], activePath = 'main.py') {
	return { code, activePath, workspaceFiles,
		buffer: new SharedArrayBuffer(4096), debugBuffer: new SharedArrayBuffer(4096),
		watchBuffer: new SharedArrayBuffer(4096), watchResultBuffer: new SharedArrayBuffer(4096), interrupt: new SharedArrayBuffer(1) };
}

describe('Python preparation output', () => {
	it.each([false, true])('reports loading and preparation only through progress messages (log=%s)', async (log) => {
		const { onmessage, postMessage, pyodide } = await createRuntimeHarness();
		await onmessage({ data: { load: true, assets: directAssets, log } });
		expect(postMessage.mock.calls.map(([message]) => message)).toEqual([
			{ progress: { percent: 2, stage: 'Loading Pyodide module' } },
			{ progress: { percent: 100, stage: 'Pyodide runtime ready' } }, readyMessage
		]);
		postMessage.mockClear();
		await onmessage({ data: { ...executionData(), prepare: true, log } });
		expect(pyodide.loadPackagesFromImports).toHaveBeenCalledOnce();
		expect(pyodide.runPythonAsync).not.toHaveBeenCalled();
		expect(postMessage.mock.calls.map(([message]) => message)).toEqual([
			{ progress: { percent: 5, stage: 'Preparing Python workspace' } },
			{ progress: { percent: 15, stage: 'Resolving Python imports' } },
			{ progress: { percent: 100, stage: 'Python packages ready' } }, { results: true }
		]);
	});

	it('preserves user output that matches a former preparation message', async () => {
		const { onmessage, postMessage, pyodide } = await createRuntimeHarness();
		await onmessage({ data: { load: true, assets: directAssets } });
		const data = executionData('print("Done.")');
		await onmessage({ data: { ...data, prepare: true, log: false } });
		postMessage.mockClear();
		const runPython = pyodide.runPythonAsync.getMockImplementation()!;
		pyodide.runPythonAsync.mockImplementationOnce(async () => {
			await runPython();
			// Native Python writes bytes through Pyodide, not an emulated print callback.
			pyodide.setStdout.mock.calls.at(-1)![0].write(new TextEncoder().encode('Done.\n'));
		});
		await onmessage({ data: { ...data, log: false } });
		expect(postMessage.mock.calls.map(([message]) => message).filter((message) => 'output' in message)).toEqual([{ output: 'Done.\n' }]);
		expect(postMessage).toHaveBeenCalledWith({ results: true });
	});

	it('preserves preparation errors without writing status text to user output', async () => {
		const { onmessage, postMessage, pyodide } = await createRuntimeHarness();
		await onmessage({ data: { load: true, assets: directAssets } });
		postMessage.mockClear();
		pyodide.loadPackagesFromImports.mockRejectedValueOnce(new Error('package unavailable'));
		await onmessage({ data: { ...executionData(), prepare: true, log: false } });
		expect(postMessage.mock.calls.map(([message]) => message)).toEqual([
			{ progress: { percent: 5, stage: 'Preparing Python workspace' } },
			{ progress: { percent: 15, stage: 'Resolving Python imports' } }, { error: 'package unavailable' }
		]);
		expect(pyodide.runPythonAsync).not.toHaveBeenCalled();
	});
});

describe('Python bootstrap scheduling', () => {
	it.each([false, true])('fetches independent assets concurrently and evaluates asm first (bridge=%s)', async (useAssetBridge) => {
		const harness = await createRuntimeHarness();
		const loadAsset = workerAssets.loadWorkerRuntimeAsset.getMockImplementation()!;
		const pending = new Map<string, () => void>();
		workerAssets.loadWorkerRuntimeAsset.mockImplementation((asset: string) => new Promise((resolve) => {
			pending.set(asset, () => resolve(loadAsset(asset)));
		}));
		const loading = harness.onmessage({ data: { load: true, assets: { ...directAssets, useAssetBridge } } });
		const expected = ['pyodide.asm.mjs', 'pyodide.mjs'];
		if (!useAssetBridge) expected.push('pyodide-lock.json');
		// The standard library and Wasm module start with the scripts, not after them.
		expected.push('python_stdlib.zip');
		expect([...pending.keys()]).toEqual(expected);
		expect(workerAssets.loadWorkerRuntimeModule).toHaveBeenCalledWith('pyodide.asm.wasm');
		expect(harness.moduleEvaluations).toEqual([]);
		expect(harness.runtimeOptions).toHaveLength(0);
		expect(harness.postMessage).not.toHaveBeenCalledWith(readyMessage);
		// Reverse completion order must not change module evaluation dependencies.
		for (const asset of [...expected].reverse()) pending.get(asset)!();
		await loading;
		expect(harness.moduleEvaluations).toEqual(['asm', 'entry']);
		expect(harness.runtimeOptions).toHaveLength(1);
		expect(harness.revokeObjectURL).toHaveBeenCalledTimes(2);
		expect(harness.postMessage).toHaveBeenCalledWith(readyMessage);
	});

	it.each(['pyodide.asm.mjs', 'pyodide.mjs', 'pyodide-lock.json', 'python_stdlib.zip'])('fails closed and can retry when %s cannot be downloaded', async (failedAsset) => {
		const harness = await createRuntimeHarness();
		const loadAsset = workerAssets.loadWorkerRuntimeAsset.getMockImplementation()!;
		workerAssets.loadWorkerRuntimeAsset.mockImplementation((asset: string) => asset === failedAsset ? Promise.reject(new Error('asset unavailable')) : loadAsset(asset));
		await harness.onmessage({ data: { load: true, assets: directAssets } });
		expect(harness.runtimeOptions).toHaveLength(0);
		expect(harness.moduleEvaluations).toEqual([]);
		expect(workerAssets.configureWorkerRuntimeAssetAllowlist).not.toHaveBeenCalled();
		expect(harness.postMessage).toHaveBeenCalledWith({ error: 'asset unavailable' });
		expect(harness.postMessage).not.toHaveBeenCalledWith(readyMessage);
		workerAssets.loadWorkerRuntimeAsset.mockImplementation(loadAsset);
		await harness.onmessage({ data: { load: true, assets: directAssets } });
		expect(harness.runtimeOptions).toHaveLength(1);
		expect(harness.postMessage).toHaveBeenCalledWith(readyMessage);
	});

	it('revokes both module URLs when the entry module throws during evaluation', async () => {
		const harness = await createRuntimeHarness();
		harness.moduleSources['pyodide.mjs'] = "throw new Error('entry failed');";
		await harness.onmessage({ data: { load: true, assets: directAssets } });
		expect(harness.revokeObjectURL).toHaveBeenCalledTimes(2);
		expect(harness.runtimeOptions).toHaveLength(0);
		expect(harness.postMessage).toHaveBeenCalledWith({ error: 'entry failed' });
	});
});

describe('Python prepare-to-run reuse', () => {
	it.each([false, true])('reuses import analysis only for the next matching run (bridge=%s)', async (useAssetBridge) => {
		const { onmessage, pyodide, postMessage } = await createRuntimeHarness();
		await onmessage({ data: { load: true, assets: { ...directAssets, useAssetBridge } } });
		const data = executionData('import demo', [{ path: 'helper.py', content: 'import demo' }]);
		await onmessage({ data: { ...data, prepare: true } });
		expect(pyodide.loadPackagesFromImports).toHaveBeenCalledOnce();
		expect(pyodide.runPythonAsync).not.toHaveBeenCalled();
		await onmessage({ data });
		expect(pyodide.loadPackagesFromImports).toHaveBeenCalledOnce();
		expect(pyodide.runPythonAsync).toHaveBeenCalledOnce();
		// Rewriting files is intentional: preparation does not change workspace semantics.
		expect(pyodide.FS.writeFile.mock.calls).toEqual([
			['helper.py', 'import demo'], ['main.py', 'import demo'],
			['helper.py', 'import demo'], ['main.py', 'import demo']
		]);
		expect(postMessage).toHaveBeenCalledWith({ results: true });
		await onmessage({ data });
		expect(pyodide.loadPackagesFromImports).toHaveBeenCalledTimes(2);
		expect(pyodide.runPythonAsync).toHaveBeenCalledTimes(2);
	});

	it.each([
		['active source', executionData('import another', [{ path: 'a.py', content: 'import demo' }])],
		['active path', executionData('import demo', [{ path: 'a.py', content: 'import demo' }], 'other.py')],
		['workspace source', executionData('import demo', [{ path: 'a.py', content: 'import other' }])],
		['workspace path', executionData('import demo', [{ path: 'b.py', content: 'import demo' }])],
		['removed file', executionData('import demo')]
	])('reanalyzes imports after a changed %s', async (_label, changed) => {
		const { onmessage, pyodide } = await createRuntimeHarness();
		await onmessage({ data: { load: true, assets: directAssets } });
		const data = executionData('import demo', [{ path: 'a.py', content: 'import demo' }]);
		await onmessage({ data: { ...data, prepare: true } });
		await onmessage({ data: changed });
		expect(pyodide.loadPackagesFromImports).toHaveBeenCalledTimes(2);
		expect(pyodide.runPythonAsync).toHaveBeenCalledOnce();
	});

	it('does not confuse source boundaries that produce the same joined text', async () => {
		const { onmessage, pyodide } = await createRuntimeHarness();
		await onmessage({ data: { load: true, assets: directAssets } });
		await onmessage({ data: { ...executionData('import demo', [{ path: 'a.py', content: 'import other' }]), prepare: true } });
		await onmessage({ data: executionData('import demo\nimport other') });
		expect(pyodide.loadPackagesFromImports).toHaveBeenCalledTimes(2);
		expect(pyodide.loadPackagesFromImports.mock.calls[0]).toEqual(pyodide.loadPackagesFromImports.mock.calls[1]);
	});

	it('does not reuse an old preparation after a later preparation fails', async () => {
		const { onmessage, pyodide, postMessage } = await createRuntimeHarness();
		await onmessage({ data: { load: true, assets: directAssets } });
		const data = executionData();
		await onmessage({ data: { ...data, prepare: true } });
		pyodide.loadPackagesFromImports.mockRejectedValueOnce(new Error('package failed'));
		await onmessage({ data: { ...data, prepare: true } });
		expect(postMessage).toHaveBeenCalledWith({ error: 'package failed' });
		await onmessage({ data });
		expect(pyodide.loadPackagesFromImports).toHaveBeenCalledTimes(3);
		expect(pyodide.runPythonAsync).toHaveBeenCalledOnce();
	});

	it('consumes preparation even when user execution fails', async () => {
		const { onmessage, pyodide, postMessage } = await createRuntimeHarness();
		await onmessage({ data: { load: true, assets: directAssets } });
		const data = executionData();
		await onmessage({ data: { ...data, prepare: true } });
		pyodide.runPythonAsync.mockRejectedValueOnce(new Error('user code failed'));
		await onmessage({ data });
		expect(postMessage).toHaveBeenCalledWith({ error: 'user code failed' });
		expect(pyodide.loadPackagesFromImports).toHaveBeenCalledOnce();
		await onmessage({ data });
		expect(pyodide.loadPackagesFromImports).toHaveBeenCalledTimes(2);
	});

	it('clears preparation when a new load message is received', async () => {
		const { onmessage, pyodide } = await createRuntimeHarness();
		await onmessage({ data: { load: true, assets: directAssets } });
		const data = executionData();
		await onmessage({ data: { ...data, prepare: true } });
		await onmessage({ data: { load: true, assets: directAssets } });
		await onmessage({ data });
		expect(pyodide.loadPackagesFromImports).toHaveBeenCalledTimes(2);
	});

	it('keeps empty prepared programs executable', async () => {
		const { onmessage, pyodide, postMessage } = await createRuntimeHarness();
		await onmessage({ data: { load: true, assets: directAssets } });
		const data = executionData('');
		await onmessage({ data: { ...data, prepare: true } });
		await onmessage({ data });
		expect(pyodide.loadPackagesFromImports).not.toHaveBeenCalled();
		expect(pyodide.runPythonAsync).toHaveBeenCalledOnce();
		expect(postMessage).toHaveBeenCalledWith({ results: true });
	});
});

describe('Python memory snapshots', () => {
	const cache = { enabled: true, namespace: 'test' };
	const bridged = { baseUrl: 'https://wasm-idle.invalid/python/', useAssetBridge: true };

	it('boots normally and reports a snapshot key when none is stored', async () => {
		const { onmessage, postMessage, runtimeOptions } = await createRuntimeHarness();
		await onmessage({ data: { load: true, assets: bridged, persistentCache: cache } });
		expect(runtimeOptions).toHaveLength(1);
		expect(runtimeOptions[0]).not.toHaveProperty('_loadSnapshot');
		expect(runtimeOptions[0]).not.toHaveProperty('_makeSnapshot');
		expect(postMessage).toHaveBeenCalledWith({
			...readyMessage,
			pythonSnapshotKey: expect.stringContaining('wasm-idle-pyodide-memory-snapshot-v1')
		});
	});

	it.each([undefined, { enabled: false }])(
		'never reads or reports snapshots when the persistent cache is %j',
		async (persistentCache) => {
			const { onmessage, postMessage, runtimeOptions } = await createRuntimeHarness();
			await onmessage({ data: { load: true, assets: bridged, persistentCache } });
			expect(runtimeOptions[0]).not.toHaveProperty('_loadSnapshot');
			expect(postMessage).toHaveBeenCalledWith(readyMessage);
		}
	);

	async function buildSnapshot() {
		const first = await createRuntimeHarness();
		await first.onmessage({ data: { load: true, assets: bridged, persistentCache: cache } });
		const key = first.postMessage.mock.calls.find(([message]) => message?.pythonSnapshotKey)![0]
			.pythonSnapshotKey as string;
		vi.resetModules();
		const builder = await createRuntimeHarness();
		await builder.onmessage({
			data: { buildSnapshot: key, assets: bridged, persistentCache: cache }
		});
		return { key, builder };
	}

	it('builds the snapshot in a helper without running the normal runtime setup', async () => {
		const { key, builder } = await buildSnapshot();
		expect(builder.runtimeOptions[0]).toMatchObject({ _makeSnapshot: true });
		expect(builder.pyodide.makeMemorySnapshot).toHaveBeenCalledOnce();
		expect(builder.pyodide.runPython).not.toHaveBeenCalled();
		expect(builder.postMessage).toHaveBeenCalledWith({ pythonSnapshot: { stored: true } });
		expect(snapshotStore.has(key)).toBe(true);
	});

	it('refuses to store a snapshot under a key for different runtime bytes', async () => {
		const builder = await createRuntimeHarness();
		await builder.onmessage({
			data: { buildSnapshot: 'other-key', assets: bridged, persistentCache: cache }
		});
		expect(builder.pyodide.makeMemorySnapshot).not.toHaveBeenCalled();
		expect(builder.postMessage).toHaveBeenCalledWith({
			pythonSnapshot: {
				stored: false,
				error: 'Python snapshot runtime does not match the request'
			}
		});
		expect(snapshotStore.size).toBe(0);
	});

	it('restores a stored snapshot, re-seeds it and does not ask for another build', async () => {
		await buildSnapshot();
		vi.resetModules();
		const restored = await createRuntimeHarness();
		await restored.onmessage({ data: { load: true, assets: bridged, persistentCache: cache } });
		const heap = restored.runtimeOptions[0]._loadSnapshot as Uint8Array;
		expect(heap).toBeInstanceOf(Uint8Array);
		expect([...heap.subarray(100, 103)]).toEqual([7, 7, 7]);
		expect(restored.pyodide.runPython).toHaveBeenNthCalledWith(
			1,
			PYTHON_SNAPSHOT_RESTORE_SOURCE
		);
		expect(restored.postMessage).toHaveBeenCalledWith(readyMessage);
	});

	it('falls back to a normal boot and requests a rebuild when restoring fails', async () => {
		const { key } = await buildSnapshot();
		vi.resetModules();
		vi.stubGlobal('__pythonRestoreFails', true);
		const restored = await createRuntimeHarness();
		await restored.onmessage({ data: { load: true, assets: bridged, persistentCache: cache } });
		expect(restored.runtimeOptions).toHaveLength(1);
		expect(restored.runtimeOptions[0]).not.toHaveProperty('_loadSnapshot');
		expect(snapshotStore.has(key)).toBe(false);
		expect(restored.postMessage).toHaveBeenCalledWith({ ...readyMessage, pythonSnapshotKey: key });
	});
});

describe('Python session dispatch', () => {
	const bridged = { baseUrl: 'https://assets.example.test/python/', useAssetBridge: true };
	const session = (postMessage: ReturnType<typeof vi.fn>) =>
		postMessage.mock.calls.flatMap(([message]) => (message.session ? [message.session] : []));

	async function createSessionHarness() {
		createSessionKernel.mockReturnValue(sessionKernel);
		const harness = await createRuntimeHarness();
		await harness.onmessage({ data: { load: true, assets: bridged } });
		harness.postMessage.mockClear();
		return harness;
	}

	it('prepares the workspace and packages, then forwards cell output and the result', async () => {
		const { onmessage, postMessage, pyodide } = await createSessionHarness();
		const interrupt = new SharedArrayBuffer(1);
		sessionKernel.execute.mockImplementation(async (request) => {
			await request.prepare();
			request.onStart();
			request.onStream('stderr', 'warning');
			request.onDisplay({ type: 'display_data', data: { 'text/html': '<b>x</b>' }, metadata: {} });
			// An interrupt that lands as the cell finishes must not reach the next request.
			new Uint8Array(interrupt)[0] = 2;
			return { status: 'ok', error: null };
		});
		await onmessage({
			data: {
				session: {
					id: 7,
					type: 'execute',
					code: 'import demo',
					executionCount: 3,
					stdin: 'typed',
					maxDisplayBytes: 99,
					interrupt,
					workspaceFiles: [
						{ path: 'helper.py', content: 'import other' },
						{ path: 'data.csv', content: 'import nothing' }
					]
				}
			}
		});
		expect(createSessionKernel).toHaveBeenCalledExactlyOnceWith(pyodide, {
			installFlushHooks: expect.any(Function)
		});
		expect(sessionKernel.execute).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				code: 'import demo',
				executionCount: 3,
				stdin: 'typed',
				maxDisplayBytes: 99
			})
		);
		const installedInterrupt = new Uint8Array(interrupt);
		expect(pyodide.setInterruptBuffer.mock.calls).toEqual([[installedInterrupt], []]);
		expect(pyodide.setInterruptBuffer.mock.calls[0][0].buffer).toBe(interrupt);
		expect(pyodide.FS.writeFile.mock.calls).toEqual([
			['helper.py', 'import other'],
			['data.csv', 'import nothing']
		]);
		// Only Python sources are scanned for packages.
		expect(pyodide.loadPackagesFromImports).toHaveBeenCalledExactlyOnceWith(
			'import demo\nimport other'
		);
		expect(session(postMessage)).toEqual([
			{ id: 7, event: 'started' },
			{ id: 7, event: 'stream', name: 'stderr', text: 'warning' },
			{
				id: 7,
				event: 'display',
				type: 'display_data',
				data: { 'text/html': '<b>x</b>' },
				metadata: {}
			},
			{ id: 7, done: { status: 'ok', error: null } }
		]);
		expect(new Uint8Array(interrupt)[0]).toBe(0);
		// The ordinary run path was not involved.
		expect(pyodide.runPythonAsync).not.toHaveBeenCalled();
		expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ results: true }));

		// The kernel, and with it the namespace, is created once per worker.
		sessionKernel.execute.mockResolvedValue({ status: 'error', error: { ename: 'E' } });
		await onmessage({
			data: { session: { id: 8, type: 'execute', code: '1', executionCount: 4, interrupt } }
		});
		expect(createSessionKernel).toHaveBeenCalledOnce();
		expect(session(postMessage).at(-1)).toEqual({
			id: 8,
			done: { status: 'error', error: { ename: 'E' } }
		});
		// A copied buffer cannot deliver signals and is not installed.
		await onmessage({
			data: {
				session: {
					id: 9,
					type: 'execute',
					code: '1',
					executionCount: 5,
					interrupt: new ArrayBuffer(1)
				}
			}
		});
		expect(pyodide.setInterruptBuffer.mock.calls).toEqual([
			[installedInterrupt],
			[],
			[installedInterrupt],
			[]
		]);
	});

	it('reports preparation and kernel failures without posting a run result', async () => {
		const { onmessage, postMessage, pyodide } = await createSessionHarness();
		sessionKernel.execute.mockImplementation(async (request) => {
			await request.prepare();
			return { status: 'ok' };
		});
		const execute = { type: 'execute', code: '1', executionCount: 1, interrupt: new ArrayBuffer(1) };
		for (const path of ['/absolute.py', '../outside.py']) {
			await onmessage({
				data: { session: { ...execute, id: 1, workspaceFiles: [{ path, content: '' }] } }
			});
			expect(session(postMessage).at(-1)).toEqual({
				id: 1,
				failed: `Invalid workspace path: ${path}`
			});
		}
		await onmessage({
			data: {
				session: {
					...execute,
					id: 2,
					workspaceFiles: [{ path: 'big.py', content: '12345' }],
					workspaceLimits: { maxFileBytes: 4 }
				}
			}
		});
		expect(session(postMessage).at(-1).failed).toContain('limit is 4');
		expect(pyodide.FS.writeFile).not.toHaveBeenCalled();
		pyodide.loadPackagesFromImports.mockRejectedValueOnce(new Error('package unavailable'));
		await onmessage({ data: { session: { ...execute, id: 3 } } });
		expect(session(postMessage).at(-1)).toEqual({ id: 3, failed: 'package unavailable' });
		await onmessage({ data: { session: { id: 4, type: 'unknown' } } });
		expect(session(postMessage).at(-1)).toEqual({
			id: 4,
			failed: 'Unknown Python session request'
		});
		expect(postMessage.mock.calls.every(([message]) => message.session)).toBe(true);
	});

	it('clears the interrupt signal and cancels a waiting cell on an interrupt message', async () => {
		const { onmessage, postMessage } = await createSessionHarness();
		// No session exists yet: nothing to cancel, nothing to report.
		await onmessage({ data: { session: { type: 'interrupt' } } });
		expect(createSessionKernel).not.toHaveBeenCalled();
		const interrupt = new SharedArrayBuffer(1);
		const signal = new Uint8Array(interrupt);
		let interrupted!: Promise<void>;
		sessionKernel.execute.mockImplementation(async () => {
			signal[0] = 2;
			interrupted = onmessage({ data: { session: { type: 'interrupt' } } });
			await interrupted;
			return { status: 'interrupted' };
		});
		sessionKernel.cancel.mockImplementation(() => {
			// The buffer is cleared first: cancelling runs Python, which would see the signal.
			expect(signal[0]).toBe(0);
			return true;
		});
		await onmessage({
			data: { session: { id: 5, type: 'execute', code: '1', executionCount: 1, interrupt } }
		});
		expect(sessionKernel.cancel).toHaveBeenCalledOnce();
		expect(session(postMessage)).toEqual([{ id: 5, done: { status: 'interrupted' } }]);
	});

	it('serves file requests from the session kernel', async () => {
		const { onmessage, postMessage } = await createSessionHarness();
		const data = new Uint8Array([1, 2, 3]);
		const listing = { entries: [{ path: 'a.txt', type: 'file', size: 3 }], truncated: false };
		sessionKernel.readFile.mockReturnValueOnce(data).mockImplementation(() => {
			throw new Error('No such file or directory: missing.txt');
		});
		sessionKernel.listFiles.mockReturnValue(listing);
		await onmessage({ data: { session: { id: 1, type: 'readFile', path: 'a.txt', maxBytes: 10 } } });
		expect(sessionKernel.readFile).toHaveBeenCalledWith('a.txt', 10);
		expect(postMessage).toHaveBeenLastCalledWith({ session: { id: 1, done: data } }, [data.buffer]);
		await onmessage({
			data: { session: { id: 2, type: 'readFile', path: 'missing.txt', maxBytes: 10 } }
		});
		expect(session(postMessage).at(-1)).toEqual({
			id: 2,
			failed: 'No such file or directory: missing.txt'
		});
		await onmessage({
			data: {
				session: { id: 3, type: 'listFiles', directory: 'out', recursive: true, maxEntries: 5 }
			}
		});
		expect(sessionKernel.listFiles).toHaveBeenCalledWith('out', { recursive: true, maxEntries: 5 });
		expect(session(postMessage).at(-1)).toEqual({ id: 3, done: listing });
		const files = [{ path: 'in.txt', content: 'x' }];
		await onmessage({
			data: {
				session: { id: 4, type: 'writeFiles', files, workspaceLimits: { maxFiles: 1 } }
			}
		});
		expect(sessionKernel.writeFiles).toHaveBeenCalledWith(files, { maxFiles: 1 });
		expect(session(postMessage).at(-1)).toEqual({ id: 4, done: true });
	});
});
