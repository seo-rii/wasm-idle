// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => new Map<string, string>());
const supportsBlobWorkers = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../../packages/core/src/blob-worker-support.js', () => ({ supportsBlobWorkers }));
vi.mock('../../packages/core/src/locked-runtime-asset.js', async (original) => {
	const load = async (url: string) => {
		const source = files.get(url);
		return source === undefined
			? undefined
			: { bytes: new TextEncoder().encode(source), sha256: '', mediaType: 'text/plain' };
	};
	return {
		...(await original<typeof import('../../packages/core/src/locked-runtime-asset.js')>()),
		loadLockedRuntimeAsset: vi.fn(load),
		createLockedRuntimeAssetUrls: vi.fn(
			async (urls: string[]) =>
				new Map(
					urls.filter((url) => files.has(url)).map((url) => [url, `blob:asset-${url}`])
				)
		)
	};
});
import {
	createLockedRuntimeWorker,
	lockedRuntimeWorkerPrelude,
	withLockedRuntimeWorker
} from '../../packages/core/src/locked-runtime-worker.js';
import { createLockedOctaveWorker } from '../../packages/core/src/locked-octave-worker.js';

const script = 'https://app.test/wasm-x/worker.js?v=1';
const options = { assetRoot: 'https://app.test/', persistentCache: { enabled: true } };

/** Run the prelude in a stand-in for a classic Worker's global scope. */
function start(assets: Map<string, string>) {
	const nativeFetch = vi.fn(async (input: any, _init?: RequestInit) => {
		const url = input instanceof Request ? input.url : String(input);
		return new Response(url, { headers: { 'content-type': 'text/plain' } });
	});
	const open = vi.fn();
	const importScripts = vi.fn();
	class XMLHttpRequest {
		open(...args: unknown[]) {
			open(...args);
		}
	}
	const self: any = { fetch: nativeFetch, importScripts };
	new Function('self', 'XMLHttpRequest', lockedRuntimeWorkerPrelude(script, assets))(
		self,
		XMLHttpRequest
	);
	return { self, nativeFetch, open, importScripts, XMLHttpRequest };
}

afterEach(() => {
	files.clear();
	supportsBlobWorkers.mockImplementation(async () => true);
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('locked runtime Workers', () => {
	it('shows the script its release URL and serves the supplied files', async () => {
		const worker = start(
			new Map([
				['https://app.test/wasm-x/engine.wasm?v=1', 'blob:engine'],
				['https://app.test/wasm-x/engine.js', 'blob:script']
			])
		);
		expect(worker.self.location.href).toBe(script);
		const response = await worker.self.fetch('engine.wasm?v=1');
		expect(await response.text()).toBe('blob:engine');
		expect(response.headers.get('content-type')).toBe('text/plain');
		// A runtime that asks for the compressed file receives the file itself.
		expect(await (await worker.self.fetch('engine.wasm.gz?v=1')).text()).toBe('blob:engine');
		expect(await (await worker.self.fetch(new Request(`${script}`))).text()).toBe(script);
		expect(await (await worker.self.fetch('other.wasm')).text()).toBe(
			'https://app.test/wasm-x/other.wasm'
		);
		await worker.self.fetch('engine.js', { method: 'POST' });
		expect(worker.nativeFetch).toHaveBeenLastCalledWith('https://app.test/wasm-x/engine.js', {
			method: 'POST'
		});

		const request = new worker.XMLHttpRequest();
		request.open('GET', 'engine.js', false);
		request.open('GET', 'share/library.m', false);
		request.open('HEAD', 'engine.js');
		expect(worker.open.mock.calls).toEqual([
			['GET', 'blob:script', false],
			['GET', 'https://app.test/wasm-x/share/library.m', false],
			['HEAD', 'https://app.test/wasm-x/engine.js']
		]);

		worker.self.importScripts('engine.js', './helper.js');
		expect(worker.importScripts).toHaveBeenCalledWith(
			'blob:script',
			'https://app.test/wasm-x/helper.js'
		);
	});

	it('keeps the strict directive of the script and releases every Blob URL', async () => {
		files.set(script, `'use strict';\nself.started = true;`);
		files.set('https://app.test/wasm-x/engine.wasm', 'engine');
		let source: Blob | undefined;
		vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
			source = blob as Blob;
			return 'blob:worker';
		});
		const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
		const worker = await createLockedRuntimeWorker(
			script,
			['https://app.test/wasm-x/engine.wasm', 'https://app.test/wasm-x/absent.wasm'],
			options
		);
		expect(worker?.url).toBe('blob:worker');
		const text = await source!.text();
		expect(text).toMatch(/^'use strict';\(\(\)=>/u);
		expect(text).toContain('self.started = true;');
		worker!.dispose();
		expect(revoke.mock.calls.flat()).toEqual([
			'blob:worker',
			'blob:asset-https://app.test/wasm-x/engine.wasm'
		]);
	});

	it('is unavailable when the script is not a release file', async () => {
		files.set('https://app.test/wasm-x/engine.wasm', 'engine');
		const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
		expect(
			await createLockedRuntimeWorker(
				script,
				['https://app.test/wasm-x/engine.wasm'],
				options
			)
		).toBeUndefined();
		expect(revoke).toHaveBeenCalledOnce();
	});

	it('starts the release URL when the content security policy forbids Blob Workers', async () => {
		supportsBlobWorkers.mockImplementation(async () => false);
		files.set(script, 'self.started = true;');
		const createUrl = vi.spyOn(URL, 'createObjectURL');
		expect(await createLockedRuntimeWorker(script, [], options)).toBeUndefined();
		expect(createUrl).not.toHaveBeenCalled();
		// The OCaml tools supply a module URL that was prepared without this check.
		class NativeWorker {}
		vi.stubGlobal('Worker', NativeWorker);
		await withLockedRuntimeWorker(script, { url: 'blob:worker' }, async () => {
			expect(globalThis.Worker).toBe(NativeWorker);
		});
	});

	it('replaces only the prepared Worker while the runtime starts', async () => {
		const created: unknown[] = [];
		class NativeWorker {
			constructor(url: string | URL, init?: WorkerOptions) {
				created.push([String(url), init]);
			}
		}
		vi.stubGlobal('Worker', NativeWorker);
		await withLockedRuntimeWorker(script, { url: 'blob:worker' }, async () => {
			new Worker(new URL(script), { type: 'module' });
			new Worker('https://app.test/other.js');
		});
		expect(created).toEqual([
			['blob:worker', { type: 'module' }],
			['https://app.test/other.js', undefined]
		]);
		expect(globalThis.Worker).toBe(NativeWorker);
		await expect(
			withLockedRuntimeWorker(script, { url: 'blob:worker' }, async () => {
				throw new Error('startup failed');
			})
		).rejects.toThrow('startup failed');
		expect(globalThis.Worker).toBe(NativeWorker);
		await withLockedRuntimeWorker(script, undefined, async () => {
			expect(globalThis.Worker).toBe(NativeWorker);
		});
	});

	it('supplies the Octave interpreter that the pinned manifest names', async () => {
		const base = 'https://app.test/wasm-octave/';
		files.set(`${base}runner-worker.js`, 'self.octave = true;');
		files.set(
			`${base}runtime/runtime-manifest.v1.json`,
			JSON.stringify({
				fingerprint: 'f1',
				entryScript: 'bin/octave.js',
				entryWasm: 'bin/octave.wasm'
			})
		);
		files.set(`${base}runtime/bin/octave.js?v=f1`, 'script');
		files.set(`${base}runtime/bin/octave.wasm?v=f1`, 'wasm');
		let source: Blob | undefined;
		vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
			source = blob as Blob;
			return 'blob:octave';
		});
		const request = {
			workerUrl: `${base}runner-worker.js`,
			baseUrl: `${base}runtime/`,
			manifestUrl: `${base}runtime/runtime-manifest.v1.json`,
			persistentCache: { enabled: true }
		};
		expect((await createLockedOctaveWorker(request))?.url).toBe('blob:octave');
		const text = await source!.text();
		for (const path of ['octave.js?v=f1', 'octave.wasm?v=f1'])
			expect(text).toContain(`blob:asset-${base}runtime/bin/${path}`);
		files.delete(`${base}runtime/runtime-manifest.v1.json`);
		expect(await createLockedOctaveWorker(request)).toBeUndefined();
	});
});
