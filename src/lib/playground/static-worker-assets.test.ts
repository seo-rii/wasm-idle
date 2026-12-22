// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const release = vi.hoisted(() => ({ files: new Map<string, string>(), urls: vi.fn() }));
vi.mock('@wasm-idle/core', async (original) => ({
	...(await original<typeof import('@wasm-idle/core')>()),
	loadLockedRuntimeAsset: async (url: string) =>
		release.files.has(url)
			? { bytes: new TextEncoder().encode(release.files.get(url)) }
			: undefined,
	createLockedRuntimeAssetUrls: release.urls
}));
import Dart from './dart';
import Gleam from './gleam';
import { StaticWorkerRuntimeSandbox } from './staticWorkerRuntime';
import { WASM_DART_RUNTIME } from './wasmDartVersion';

const base = 'https://assets.test/wasm-x/';
const workers: TestWorker[] = [];
const blobs = new Map<string, Blob>();
const revoked: string[] = [];

class TestWorker {
	onmessage: ((event: MessageEvent) => void) | null = null;
	onerror = null;
	onmessageerror = null;
	terminate = vi.fn();
	constructor(readonly url: string) {
		workers.push(this);
		queueMicrotask(() =>
			this.onmessage?.({ data: { __wasmIdleStaticWorkerReady: true } } as MessageEvent)
		);
	}
	postMessage({ runId }: { runId: string }) {
		queueMicrotask(() => this.onmessage?.({ data: { runId, results: true } } as MessageEvent));
	}
}

const list = vi.fn(async () => [`${base}engine.wasm`]);
const sandbox = () =>
	new StaticWorkerRuntimeSandbox({
		languageId: 'GLEAM',
		displayName: 'fixture',
		defaultActivePath: 'main.x',
		stdin: { mode: 'none' },
		workerLifetime: { mode: 'per-run' },
		workerAssets: { assetPrefix: 'wasm-x', list },
		resolveRuntimeAssets: () => ({ baseUrl: base, workerUrl: `${base}runner-worker.js` })
	});

beforeEach(() => {
	workers.length = 0;
	blobs.clear();
	revoked.length = 0;
	release.files.clear();
	release.urls.mockReset();
	list.mockClear();
	vi.stubGlobal('Worker', TestWorker);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response('self.onmessage = () => {};'))
	);
	vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
		const url = `blob:bootstrap-${blobs.size}`;
		blobs.set(url, blob as Blob);
		return url;
	});
	vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void revoked.push(url));
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('static worker release files', () => {
	it('hands cached files to the Worker and releases them with it', async () => {
		release.urls.mockResolvedValue(new Map([[`${base}engine.wasm`, 'blob:engine']]));
		const runtime = sandbox();
		await runtime.load('/');
		expect(release.urls).toHaveBeenCalledWith(
			[`${base}engine.wasm`],
			expect.objectContaining({
				assetRoot: base,
				assetPrefix: 'wasm-x',
				signal: expect.any(AbortSignal)
			})
		);
		const source = await blobs.get(workers[0].url)!.text();
		expect(source).toContain('blob:engine');
		expect(source.indexOf('blob:engine')).toBeLessThan(source.indexOf('importScripts("'));
		expect(revoked).not.toContain('blob:engine');
		await runtime.run('source', false);
		await runtime.dispose();
		expect(revoked.filter((url) => url === 'blob:engine')).toHaveLength(1);
	});

	it('starts the ordinary Worker when no file is available', async () => {
		release.urls.mockResolvedValue(new Map());
		const runtime = sandbox();
		await runtime.load('/');
		await runtime.run('source', false);
		expect(await blobs.get(workers[0].url)!.text()).not.toContain('const assets=new Map(');
		await runtime.dispose();
	});

	it('lists the Dart and Gleam files that their Workers download', async () => {
		const configuration = (runtime: unknown) =>
			(runtime as { config: { workerAssets: any } }).config.workerAssets;
		const dart = configuration(new Dart());
		expect(dart.assetPrefix).toBe('wasm-dart');
		expect(dart.list({ baseUrl: 'https://assets.test/wasm-dart/' })).toEqual(
			WASM_DART_RUNTIME.assets.map((name) => `https://assets.test/wasm-dart/${name}`)
		);

		const gleam = configuration(new Gleam());
		const urls = {
			baseUrl: 'https://assets.test/wasm-gleam/',
			manifestUrl: 'https://assets.test/wasm-gleam/source-manifest.v2.json?v=f1',
			manifestFingerprint: 'f1'
		};
		expect(await gleam.list(urls, {})).toEqual([]);
		release.files.set(
			urls.manifestUrl,
			JSON.stringify({ assets: [{ path: 'gleam_wasm_bg.wasm' }] })
		);
		expect(await gleam.list(urls, {})).toEqual([
			urls.manifestUrl,
			'https://assets.test/wasm-gleam/gleam_wasm_bg.wasm?v=f1'
		]);
	});
});
