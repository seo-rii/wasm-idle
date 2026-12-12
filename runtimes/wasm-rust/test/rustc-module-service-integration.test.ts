import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import * as runtimePacks from '../src/runtime-asset-store.js';
import { compileRust } from '../src/compiler.js';
import {
	clearVerifiedRuntimeExecutableModuleUrls,
	configureVerifiedRuntimeExecutableModuleUrls
} from '../src/runtime-manifest.js';
import type { CompileWorkerRequest } from '../src/worker-protocol.js';
import { FakeWorker, createRuntimeManifest } from './helpers.js';

class TransferCapturingWorker extends FakeWorker {
	lastTransfer: Transferable[] | undefined;

	override postMessage(message: unknown, transfer?: Transferable[]) {
		this.lastTransfer = transfer;
		super.postMessage(message);
	}
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	clearVerifiedRuntimeExecutableModuleUrls();
});

function loadDeployedManifest() {
	const manifest = JSON.parse(
		readFileSync(
			new URL('../../../static/wasm-rust/runtime/runtime-manifest.v3.json', import.meta.url),
			'utf8'
		)
	);
	manifest.compiler.workerSharedOutputBytes = 1024;
	manifest.compiler.workerSharedWorkspaceBytes = 1024;
	return manifest;
}

function configureGraph() {
	configureVerifiedRuntimeExecutableModuleUrls(
		{
			'https://example.test/wasm-rust/compiler.js?v=test':
				'blob:https://example.test/compiler'
		},
		'a'.repeat(64)
	);
}

describe('rustc module service compiler integration', () => {
	it('activates the threaded compiler module service when JSPI is unavailable', async () => {
		vi.stubGlobal(
			'WebAssembly',
			Object.create(WebAssembly, { promising: { value: undefined } })
		);
		configureGraph();
		const worker = new TransferCapturingWorker((_message, currentWorker) => {
			currentWorker.emitMessage({ type: 'error', message: 'expected test stop' });
		});
		const deployedManifest = loadDeployedManifest();

		const result = await compileRust(
			{ code: 'fn main() {}' },
			{
				loadManifest: async () => deployedManifest,
				createWorker: () => worker,
				sleep: async () => Promise.resolve()
			}
		);

		expect(result.success).toBe(false);
		expect(worker.lastRequest, result.stderr).not.toBeNull();
		const posted = worker.lastRequest as CompileWorkerRequest;
		expect(posted.rustcModulePort).toBeInstanceOf(MessagePort);
		expect(worker.lastTransfer).toEqual([posted.rustcModulePort]);
	});

	it('forwards a host-owned private channel to the threaded compiler and closes it after failure', async () => {
		vi.stubGlobal(
			'WebAssembly',
			Object.create(WebAssembly, { promising: { value: undefined } })
		);
		configureGraph();
		const manifest = loadDeployedManifest();
		const channel = new MessageChannel();
		const close = vi.fn(() => {
			channel.port1.close();
			channel.port2.close();
		});
		const createRustcModuleService = vi.fn(() => ({ port: channel.port2, close }));
		const worker = new TransferCapturingWorker((_message, currentWorker) => {
			currentWorker.emitMessage({ type: 'error', message: 'expected test stop' });
		});
		const result = await compileRust(
			{ code: 'fn main() {}' },
			{
				loadManifest: async () => manifest,
				createWorker: () => worker,
				createRustcModuleService,
				sleep: async () => Promise.resolve()
			}
		);
		expect(result.success).toBe(false);
		expect(createRustcModuleService).toHaveBeenCalledWith(
			manifest.assetReceipts['wasm-rust/runtime/rustc/rustc.wasm.gz']
		);
		expect(worker.lastRequest?.rustcModulePort).toBe(channel.port2);
		expect(worker.lastTransfer).toEqual([channel.port2]);
		expect(close).toHaveBeenCalledTimes(1);
		expect(worker.terminated).toBe(true);
	});

	it('uses the private receipt and transfers the retained compiler with owned sysroot files', async () => {
		vi.stubGlobal('SharedArrayBuffer', undefined);
		vi.stubGlobal(
			'WebAssembly',
			Object.create(WebAssembly, {
				promising: { value: Function },
				Suspending: { value: Function }
			})
		);
		configureGraph();
		const manifest = loadDeployedManifest();
		const rustcModule = await WebAssembly.compile(
			new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])
		);
		const archive = new TextEncoder().encode('!<arch>\n');
		vi.spyOn(runtimePacks, 'loadRuntimePackEntries').mockResolvedValue([
			{ runtimePath: '/lib.rlib', bytes: archive }
		]);
		const channel = new MessageChannel();
		channel.port1.onmessage = (event) => {
			expect(event.data.type).toBe('lookup');
			channel.port1.postMessage({ type: 'module', module: rustcModule });
		};
		const close = vi.fn(() => {
			channel.port1.close();
			channel.port2.close();
		});
		const createRustcModuleService = vi.fn(() => ({ port: channel.port2, close }));
		const worker = new TransferCapturingWorker((_message, currentWorker) =>
			currentWorker.emitMessage({ type: 'error', message: 'expected test stop' })
		);
		const sleep = vi.fn(() => new Promise<void>(() => {}));
		const result = await compileRust(
			{ code: 'fn main() {}' },
			{
				loadManifest: async () => manifest,
				createWorker: () => worker,
				createRustcModuleService,
				now: () => 0,
				sleep
			}
		);
		expect(sleep).toHaveBeenCalledOnce();
		expect(sleep).toHaveBeenCalledWith(manifest.compiler.compileTimeoutMs);
		expect(result.stderr).toBe('expected test stop');
		expect(createRustcModuleService).toHaveBeenCalledWith(
			manifest.assetReceipts['wasm-rust/runtime/rustc/rustc-private.wasm.gz']
		);
		expect(worker.lastRequest).toMatchObject({
			type: 'compile-private',
			rustcModule: expect.any(WebAssembly.Module),
			sysroot: [{ runtimePath: '/lib.rlib', buffer: expect.any(ArrayBuffer) }]
		});
		expect(worker.lastRequest).not.toHaveProperty('sharedBitcodeBuffer');
		expect(worker.lastTransfer).toHaveLength(1);
		expect(worker.lastTransfer![0]).not.toBe(archive.buffer);
		expect(close).toHaveBeenCalledOnce();
	});

	it('does not request a host module channel for an unverified executable topology', async () => {
		const createRustcModuleService = vi.fn();
		const worker = new TransferCapturingWorker((_message, currentWorker) => {
			currentWorker.emitMessage({ type: 'error', message: 'expected test stop' });
		});
		await compileRust(
			{ code: 'fn main() {}' },
			{
				loadManifest: async () => createRuntimeManifest(),
				createWorker: () => worker,
				createRustcModuleService,
				sleep: async () => Promise.resolve()
			}
		);
		expect(createRustcModuleService).not.toHaveBeenCalled();
		expect(worker.lastRequest?.rustcModulePort).toBeUndefined();
		expect(worker.lastTransfer).toEqual([]);
	});
});
