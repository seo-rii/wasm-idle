// @vitest-environment node

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPyodide, type PyodideInterface } from 'pyodide';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WASM_COCONUT_VERSION, WASM_COCONUT_WHEELS } from '../wasmCoconutVersion';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const wheelBytes = new Map(
	WASM_COCONUT_WHEELS.map((wheel) => [
		wheel.fileName,
		new Uint8Array(readFileSync(path.join(repoRoot, 'static/wasm-coconut', wheel.fileName)))
	])
);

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
// The worker fetches the committed wheels through its receipt-checking fetcher.
const assetFetch = vi.hoisted(() => ({
	fetchRuntimeAssetBytes: vi.fn<(options: any) => Promise<Uint8Array>>()
}));
vi.mock('$lib/playground/worker/assets', () => workerAssets);
vi.mock('./runtimeAssetFetch', () => assetFetch);

let runtime: PyodideInterface;
beforeAll(async () => {
	// One real Pyodide for the file; each test gets a fresh worker module around it.
	runtime = await loadPyodide();
}, 120_000);

afterEach(() => {
	vi.resetModules();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	assetFetch.fetchRuntimeAssetBytes.mockReset();
	workerAssets.loadWorkerRuntimeAsset.mockReset();
});

let nextRuntimeModuleId = 0;
const bridgedAssets = {
	baseUrl: 'https://wasm-idle.invalid/python/',
	maxAssetBytes: 4 * 1024 * 1024,
	useAssetBridge: true
};
const coconutExtension = (wheels = WASM_COCONUT_WHEELS) => ({
	language: 'coconut',
	version: WASM_COCONUT_VERSION,
	wheels: wheels.map((wheel) => ({
		...wheel,
		url: `https://idle.example.test/wasm-coconut/${wheel.fileName}`
	}))
});

async function createWorker(pyodide: unknown = runtime) {
	const postMessage = vi.fn();
	assetFetch.fetchRuntimeAssetBytes.mockImplementation(async (options) => {
		const bytes = wheelBytes.get(options.integrityContext.asset);
		if (!bytes || bytes.length !== options.expected.bytes) throw new Error('unexpected asset');
		return bytes;
	});
	const moduleSources: Record<string, string> = {
		'pyodide.asm.mjs': 'export default async function createPyodideModule() { return {}; }',
		'pyodide.mjs': `export const version = '314.0.7';
export async function loadPyodide() { return globalThis.__pythonRuntimeMock; }`
	};
	workerAssets.loadWorkerRuntimeAsset.mockImplementation(async (asset: string) => ({
		bytes: new TextEncoder().encode(moduleSources[asset] ?? ''),
		mimeType: 'text/javascript'
	}));
	class ModuleBlob {
		constructor(readonly parts: Array<ArrayBuffer | string>) {}
	}
	vi.stubGlobal('self', globalThis);
	vi.stubGlobal('postMessage', postMessage);
	vi.stubGlobal('__pythonRuntimeMock', pyodide);
	vi.stubGlobal('Blob', ModuleBlob);
	vi.spyOn(URL, 'createObjectURL').mockImplementation((source: Blob | MediaSource) => {
		const bytes = Buffer.concat(
			(source as unknown as ModuleBlob).parts.map((part) =>
				typeof part === 'string' ? Buffer.from(part) : Buffer.from(new Uint8Array(part))
			)
		);
		return `data:text/javascript;base64,${bytes.toString('base64')}#${++nextRuntimeModuleId}`;
	});
	vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
	await import('./python');
	const onmessage = (globalThis as any).self.onmessage as (event: {
		data: Record<string, unknown>;
	}) => Promise<void>;
	return { onmessage, postMessage };
}

const executionData = (code: string, extra: Record<string, unknown> = {}) => ({
	code,
	language: 'coconut',
	activePath: 'main.coco',
	workspaceFiles: [{ path: 'main.coco', content: code }],
	buffer: new SharedArrayBuffer(4096),
	debugBuffer: new SharedArrayBuffer(4096),
	watchBuffer: new SharedArrayBuffer(4096),
	watchResultBuffer: new SharedArrayBuffer(4096),
	interrupt: new SharedArrayBuffer(1),
	...extra
});

const outputOf = (postMessage: ReturnType<typeof vi.fn>) =>
	postMessage.mock.calls
		.map(([message]) => message?.output)
		.filter((output): output is string => typeof output === 'string')
		.join('');
const finalMessage = (postMessage: ReturnType<typeof vi.fn>) =>
	postMessage.mock.calls
		.map(([message]) => message)
		.findLast((message) => 'results' in message || 'error' in message);

describe('Coconut on the real Pyodide worker', { timeout: 120_000 }, () => {
	it('installs the receipt-verified wheels and compiles and runs Coconut with stdin', async () => {
		const { onmessage, postMessage } = await createWorker();
		await onmessage({
			data: { load: true, assets: bridgedAssets, extension: coconutExtension() }
		});
		expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ load: true }));
		expect(
			assetFetch.fetchRuntimeAssetBytes.mock.calls.map(([options]) => ({
				url: options.url,
				expected: options.expected
			}))
		).toEqual(
			WASM_COCONUT_WHEELS.map((wheel) => ({
				url: `https://idle.example.test/wasm-coconut/${wheel.fileName}`,
				expected: { bytes: wheel.bytes, sha256: wheel.sha256 }
			}))
		);
		// Coconut fell back to the bundled pure-Python pyparsing, not a CPython extension.
		expect(
			runtime
				.runPython(
					'from coconut._pyparsing import PYPARSING_INFO, CPYPARSING\n(PYPARSING_INFO, CPYPARSING)'
				)
				.toJs()
		).toEqual(['Python pyparsing v2.4.7', false]);

		postMessage.mockClear();
		const code = [
			'import sys',
			'data Point(x, y)',
			'def total(Point(x, y)) = x + y',
			'name, *rest = input().split()',
			'nums = rest |> map$(int) |> list',
			'match [a, b, *_] in nums:',
			'    print(f"{name}:{Point(a, b) |> total}")',
			'print(sys.argv[0].rsplit("/", 1)[-1], __name__)',
			'try:',
			'    input()',
			'except EOFError:',
			'    print("eof")'
		].join('\n');
		await onmessage({ data: { ...executionData(code), prepare: true } });
		await onmessage({ data: executionData(code, { stdin: 'coco 4 5 6\n' }) });
		expect(finalMessage(postMessage)).toEqual({ results: true });
		expect(outputOf(postMessage)).toBe('coco:9\nmain.py __main__\neof\n');
	});

	it('reports compile errors as diagnostics with exit status 1 and keeps sys.exit statuses', async () => {
		const { onmessage, postMessage } = await createWorker();
		await onmessage({
			data: { load: true, assets: bridgedAssets, extension: coconutExtension() }
		});
		postMessage.mockClear();
		await onmessage({ data: executionData('x = 1\ny = (1 +\nprint(y)\n') });
		expect(postMessage).toHaveBeenCalledWith({
			compilerDiagnostic: {
				fileName: 'main.coco',
				lineNumber: 2,
				columnNumber: 5,
				severity: 'error',
				message: "unclosed open '('"
			}
		});
		expect(outputOf(postMessage)).toContain("CoconutSyntaxError: unclosed open '(' (line 2)");
		expect(finalMessage(postMessage)).toEqual({ results: false, exitCode: 1 });

		postMessage.mockClear();
		await onmessage({ data: executionData('import sys\nprint("bye")\nsys.exit(3)\n') });
		expect(outputOf(postMessage)).toBe('bye\n');
		expect(finalMessage(postMessage)).toEqual({ results: false, exitCode: 3 });

		postMessage.mockClear();
		await onmessage({
			data: executionData('def boom(x):\n    raise ValueError(x)\n"kaboom" |> boom\n')
		});
		const failure = finalMessage(postMessage);
		expect(failure.error).toContain('ValueError: kaboom');
		expect(failure.error).toContain('main.py');

		// The worker recovers for the next run.
		postMessage.mockClear();
		await onmessage({ data: executionData('range(4) |> map$(x -> x * x) |> list |> print\n') });
		expect(outputOf(postMessage)).toBe('[0, 1, 4, 9]\n');
		expect(finalMessage(postMessage)).toEqual({ results: true });
	});

	it('refuses Coconut runs before installation and Coconut debug sessions', async () => {
		const { onmessage, postMessage } = await createWorker();
		await onmessage({ data: { load: true, assets: bridgedAssets } });
		await onmessage({ data: executionData('print("never")\n') });
		expect(postMessage).toHaveBeenCalledWith({ error: 'Coconut runtime is not installed' });
		await onmessage({
			data: { load: true, assets: bridgedAssets, extension: coconutExtension() }
		});
		await onmessage({ data: executionData('print("never")\n', { debug: true }) });
		expect(postMessage).toHaveBeenCalledWith({ error: 'Coconut debugging is not supported' });
		expect(outputOf(postMessage)).not.toContain('never');
	});

	it('fails closed for a tampered wheel receipt before fetching', async () => {
		const { onmessage, postMessage } = await createWorker();
		await onmessage({
			data: {
				load: true,
				assets: bridgedAssets,
				extension: coconutExtension([{ ...WASM_COCONUT_WHEELS[0], sha256: 'abc' }])
			}
		});
		expect(postMessage).toHaveBeenCalledWith({
			error: 'Coconut runtime wheel receipt is invalid'
		});
		expect(assetFetch.fetchRuntimeAssetBytes).not.toHaveBeenCalled();
	});
});
