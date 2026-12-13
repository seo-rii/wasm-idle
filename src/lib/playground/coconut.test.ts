import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RUNTIME_ASSET_LOCK } from '../../../packages/core/src/runtime-asset-lock.generated';
import { COCONUT_WHEEL_RECEIPTS } from '../../../scripts/sync-wasm-coconut.mjs';
import { WASM_COCONUT_VERSION, WASM_COCONUT_WHEELS } from './wasmCoconutVersion';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const workerInstances: MockWorker[] = [];
let runReplies: Array<Record<string, unknown>> = [{ output: 'main=coco\n', results: true }];

class MockWorker {
	onmessage: ((event: MessageEvent<any>) => void) | null = null;
	onerror: ((event: ErrorEvent) => void) | null = null;
	onmessageerror: ((event: MessageEvent<any>) => void) | null = null;
	postMessage = vi.fn((message: any) => {
		queueMicrotask(() => {
			for (const data of message.load ? [{ load: true }] : runReplies)
				this.onmessage?.({ data } as MessageEvent<any>);
		});
	});
	terminate = vi.fn();

	constructor() {
		workerInstances.push(this);
	}
}

vi.mock('$lib/playground/worker/python?worker', () => ({ default: MockWorker }));
import Coconut from './coconut';

describe('Coconut sandbox', () => {
	beforeEach(() => {
		workerInstances.length = 0;
		runReplies = [{ output: 'main=coco\n', results: true }];
	});

	it('pins committed wheels by size and SHA-256 in the runtime, sync script and asset lock', () => {
		expect(WASM_COCONUT_WHEELS.map((wheel) => ({ ...wheel }))).toEqual(COCONUT_WHEEL_RECEIPTS);
		expect(WASM_COCONUT_WHEELS.map((wheel) => wheel.fileName)).toEqual([
			'pyparsing-2.4.7-py2.py3-none-any.whl',
			`coconut-${WASM_COCONUT_VERSION}-py2.py3-none-any.whl`
		]);
		for (const wheel of WASM_COCONUT_WHEELS) {
			const bytes = readFileSync(path.join(repoRoot, 'static/wasm-coconut', wheel.fileName));
			expect({
				bytes: bytes.length,
				sha256: createHash('sha256').update(bytes).digest('hex')
			}).toEqual({ bytes: wheel.bytes, sha256: wheel.sha256 });
			expect(RUNTIME_ASSET_LOCK.assets[`wasm-coconut/${wheel.fileName}`]).toMatchObject({
				bytes: wheel.bytes,
				sha256: wheel.sha256,
				mediaType: 'application/zip'
			});
		}
	});

	it('loads the shared Pyodide worker with local Coconut wheel receipts and runs Coconut source', async () => {
		const sandbox = new Coconut();
		const outputs: string[] = [];
		sandbox.output = (chunk: string) => outputs.push(chunk);

		await sandbox.load({ rootUrl: 'https://idle.example.test/app' });
		expect(workerInstances[0].postMessage.mock.calls[0][0]).toMatchObject({
			load: true,
			assets: { baseUrl: 'https://idle.example.test/app/pyodide/' },
			extension: {
				language: 'coconut',
				version: WASM_COCONUT_VERSION,
				wheels: WASM_COCONUT_WHEELS.map((wheel) => ({
					...wheel,
					url: `https://idle.example.test/app/wasm-coconut/${wheel.fileName}`
				}))
			}
		});

		const code = '"main=" + input() |> print';
		await expect(
			sandbox.run(code, false, true, undefined, [], {
				stdin: 'coco\n',
				activePath: 'main.coco'
			})
		).resolves.toBe(true);
		expect(workerInstances[0].postMessage.mock.calls[1][0]).toMatchObject({
			code,
			language: 'coconut',
			stdin: 'coco\n',
			activePath: 'main.coco',
			prepare: false
		});
		expect(outputs).toEqual(['main=coco\n']);
		await sandbox.dispose();
	});

	it('forwards compiler diagnostics and rejects with the exit status', async () => {
		const sandbox = new Coconut();
		const diagnostics: unknown[] = [];
		sandbox.output = () => {};
		sandbox.oncompilerdiagnostic = (diagnostic) => diagnostics.push(diagnostic);
		await sandbox.load('/');
		const diagnostic = {
			fileName: 'main.coco',
			lineNumber: 2,
			columnNumber: 5,
			severity: 'error',
			message: "unclosed open '('"
		};
		runReplies = [
			{ output: "CoconutSyntaxError: unclosed open '(' (line 2)\n" },
			{ compilerDiagnostic: diagnostic },
			{ results: false, exitCode: 1 }
		];
		await expect(sandbox.run('y = (1 +\n', false)).rejects.toMatchObject({ exitCode: 1 });
		expect(diagnostics).toEqual([diagnostic]);
		await sandbox.dispose();
		expect(sandbox.oncompilerdiagnostic).toBeUndefined();
	});

	it('rejects program arguments and environment overrides like Python', async () => {
		const sandbox = new Coconut();
		await sandbox.load('/');
		await expect(
			sandbox.run('print(1)', false, true, undefined, [], { programArgs: ['x'] })
		).rejects.toThrow('Coconut does not support program arguments');
		await expect(
			sandbox.run('print(1)', false, true, undefined, [], { env: { A: '1' } })
		).rejects.toThrow('Coconut does not support environment overrides');
		expect(workerInstances[0].postMessage).toHaveBeenCalledTimes(1);
		await sandbox.dispose();
	});

	it('honors a configured Coconut wheel base URL and recreates the worker when it changes', async () => {
		const sandbox = new Coconut();
		await sandbox.load({ rootUrl: '/', coconut: { baseUrl: 'https://cdn.example.test/coco' } });
		expect(workerInstances[0].postMessage.mock.calls[0][0].extension.wheels[0].url).toBe(
			`https://cdn.example.test/coco/${WASM_COCONUT_WHEELS[0].fileName}`
		);
		await sandbox.load({ rootUrl: '/', coconut: { baseUrl: 'https://cdn.example.test/coco' } });
		expect(workerInstances).toHaveLength(1);
		await sandbox.load({
			rootUrl: '/',
			coconut: { baseUrl: 'https://mirror.example.test/coco/' }
		});
		expect(workerInstances).toHaveLength(2);
		expect(workerInstances[0].terminate).toHaveBeenCalledOnce();
		await sandbox.dispose();
	});
});
