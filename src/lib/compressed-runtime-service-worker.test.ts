import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { WASM_TINYGO_EXECUTABLE_GRAPH_PROFILE } from './playground/wasmTinyGoVersion';

const serviceWorkerPath = path.resolve('static/worker.js');
const scope = 'https://example.com/wasm-idle/';

type LayeredAsset = {
	layer: string;
	offset: number;
	length: number;
};

type LayerFixture = {
	bytes: Uint8Array;
	contentDecoded?: boolean;
};

type LayeredFixtures = {
	assets: Record<string, LayeredAsset>;
	layers: Record<string, LayerFixture>;
};

async function createServiceWorkerHarness(
	payloads: Record<string, Uint8Array>,
	layeredFixtures?: LayeredFixtures,
	networkPayloads: Record<string, Uint8Array> = {},
	cacheLimits?: { layerBytes: number; cacheBytes: number; timeoutMs?: number }
) {
	let source = await readFile(serviceWorkerPath, 'utf8');
	if (cacheLimits) {
		source = source
			.replace(
				'const maxDecompressedLayerBytes = 64 * 1024 * 1024;',
				`const maxDecompressedLayerBytes = ${cacheLimits.layerBytes};`
			)
			.replace(
				'const maxDecompressedLayerCacheBytes = 64 * 1024 * 1024;',
				`const maxDecompressedLayerCacheBytes = ${cacheLimits.cacheBytes};`
			)
			.replace(
				'const layerLoadTimeoutMs = 30000;',
				`const layerLoadTimeoutMs = ${cacheLimits.timeoutMs ?? 30000};`
			);
	}
	const listeners = new Map<string, Array<(event: any) => void>>();
	let compressedPayloads = payloads;
	let currentLayeredFixtures = layeredFixtures;
	const layeredManifest = () => ({
		schemaVersion: 1,
		assets: currentLayeredFixtures?.assets ?? {},
		layers: Object.fromEntries(
			Object.entries(currentLayeredFixtures?.layers ?? {}).map(([layer, fixture]) => {
				const compressed = gzipSync(fixture.bytes);
				return [
					layer,
					{
						length: fixture.bytes.byteLength,
						compressedLength: compressed.byteLength,
						sha256: createHash('sha256').update(compressed).digest('hex')
					}
				];
			})
		)
	});
	const fetchMock = vi.fn(async (input: unknown, _init?: RequestInit) => {
		const url =
			input instanceof Request
				? new URL(input.url)
				: input instanceof URL
					? input
					: new URL(String(input));
		if (url.href === `${scope}compressed-runtime-assets.v1.json`) {
			const manifest = {
				assets: Object.keys(compressedPayloads),
				sizes: Object.fromEntries(
					Object.entries(compressedPayloads).map(([assetPath, bytes]) => [
						assetPath,
						bytes.byteLength
					])
				)
			};
			return new Response(JSON.stringify(manifest), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
		if (url.href === `${scope}layered-runtime-assets.v1.json`) {
			return new Response(JSON.stringify(layeredManifest()), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
		const relativePath = url.pathname.slice(new URL(scope).pathname.length);
		const networkPayload = networkPayloads[relativePath];
		if (networkPayload) {
			const response = new Response(Uint8Array.from(networkPayload), { status: 200 });
			Object.defineProperty(response, 'url', { value: url.href });
			return response;
		}
		for (const [layerPath, fixture] of Object.entries(currentLayeredFixtures?.layers ?? {})) {
			const gzipPath = layerPath.endsWith('.gz') ? layerPath : `${layerPath}.gz`;
			if (relativePath !== gzipPath) continue;
			if (fixture.contentDecoded) {
				return new Response(fixture.bytes.slice().buffer, {
					status: 200,
					headers: { 'content-encoding': 'gzip' }
				});
			}
			const compressed = gzipSync(fixture.bytes);
			return new Response(new Uint8Array(compressed), {
				status: 200,
				headers: {
					'content-length': String(compressed.byteLength),
					'content-type': 'application/gzip'
				}
			});
		}
		if (relativePath.endsWith('.gz')) {
			const payload = compressedPayloads[relativePath.slice(0, -'.gz'.length)];
			if (payload) {
				const compressed = gzipSync(payload);
				return new Response(new Uint8Array(compressed), {
					status: 200,
					headers: {
						'content-length': String(compressed.byteLength),
						'content-type': 'application/gzip'
					}
				});
			}
		}
		return new Response('not found', { status: 404 });
	});
	const cachesOpen = vi.fn();
	const workerSelf = {
		addEventListener(type: string, listener: (event: any) => void) {
			const registered = listeners.get(type) ?? [];
			registered.push(listener);
			listeners.set(type, registered);
		},
		clients: { claim: vi.fn() },
		registration: { scope },
		skipWaiting: vi.fn()
	};
	const layerCacheState = runInNewContext(
		source +
			`
		(() => ({ bytes: decompressedLayerCacheBytes, entries: decompressedLayerPromises.size }))
	`,
		{
			AbortController,
			Date,
			DecompressionStream,
			Headers,
			Request,
			Response,
			URL,
			caches: { open: cachesOpen },
			console,
			fetch: fetchMock,
			setTimeout,
			clearTimeout,
			crypto,
			self: workerSelf
		}
	);

	const fetchListener = listeners.get('fetch')?.[0];
	if (!fetchListener) throw new Error('service worker did not register a fetch listener');
	return {
		cachesOpen,
		fetchMock,
		layerCacheState: layerCacheState as () => { bytes: number; entries: number },
		setCompressedPayloads(nextPayloads: Record<string, Uint8Array>) {
			compressedPayloads = nextPayloads;
		},
		setLayeredFixtures(nextFixtures: LayeredFixtures) {
			currentLayeredFixtures = nextFixtures;
		},
		async request(relativePath: string, init?: RequestInit) {
			let responsePromise: Promise<Response> | undefined;
			fetchListener({
				request: new Request(new URL(relativePath, scope), {
					credentials: 'omit',
					...init
				}),
				respondWith(response: Promise<Response>) {
					responsePromise = Promise.resolve(response);
				}
			});
			if (!responsePromise) throw new Error('service worker did not respond to the request');
			return await responsePromise;
		}
	};
}

describe('compressed runtime service worker', () => {
	it.each([
		['opaqueredirect', `${scope}redirected`],
		['opaque', 'https://cdn.example.net/no-cors.js']
	] as const)('passes %s responses through unchanged', async (type, href) => {
		const harness = await createServiceWorkerHarness({});
		const fetch = harness.fetchMock.getMockImplementation()!;
		// Status 0 cannot be constructed in Node; shadow the getters like a browser response.
		const response = new Response(null);
		Object.defineProperties(response, { status: { value: 0 }, type: { value: type } });
		harness.fetchMock.mockImplementation(async (input, init) =>
			input instanceof Request && input.url === href ? response : fetch(input, init)
		);

		expect(await harness.request(href)).toBe(response);
	});

	it('falls back to the network when local response synthesis throws', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const modulePath = '__wasm_idle_dynamic_modules__/generated.js';
			const harness = await createServiceWorkerHarness({}, undefined, {
				[modulePath]: new TextEncoder().encode('network module')
			});
			harness.cachesOpen.mockRejectedValue(new Error('Cache Storage unavailable'));

			const response = await harness.request(modulePath);

			expect(await response.text()).toBe('network module');
			expect(response.headers.get('cross-origin-embedder-policy')).toBeNull();
			expect(consoleError).toHaveBeenCalledOnce();
		} finally {
			consoleError.mockRestore();
		}
	});

	it('rejects instead of resolving undefined when the network fails', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const harness = await createServiceWorkerHarness({});
			const fetch = harness.fetchMock.getMockImplementation()!;
			harness.fetchMock.mockImplementation(async (input, init) => {
				if (input instanceof Request && input.url === `${scope}offline.js`) {
					throw new TypeError('Failed to fetch');
				}
				return fetch(input, init);
			});

			await expect(harness.request('offline.js')).rejects.toThrow('Failed to fetch');
			expect(
				harness.fetchMock.mock.calls.filter(
					([input]) => input instanceof Request && input.url === `${scope}offline.js`
				)
			).toHaveLength(1);
		} finally {
			consoleError.mockRestore();
		}
	});

	it.each([
		'https://cdn.example.net/wasm-idle/wasm-php/assets/php.wasm',
		'https://cdn.example.net/wasm-idle/wasm-rust/runtime/layered.wasm',
		'https://cdn.example.net/wasm-idle/wasm-tinygo/vendor/wasm-rust-runtime/layered.wasm',
		'https://cdn.example.net/wasm-idle/__wasm_idle_dynamic_modules__/generated.js',
		'https://example.com/wasm-php/assets/php.wasm',
		'https://example.com/wasm-rust/runtime/layered.wasm'
	])('sends out-of-scope %s straight to the network', async (href) => {
		const harness = await createServiceWorkerHarness(
			{ 'wasm-php/assets/php.wasm': new TextEncoder().encode('local compressed') },
			{
				assets: {
					'wasm-rust/runtime/layered.wasm': {
						layer: 'layers/local.gz',
						offset: 0,
						length: 5
					}
				},
				layers: { 'layers/local.gz': { bytes: new TextEncoder().encode('local') } }
			}
		);
		const fetch = harness.fetchMock.getMockImplementation()!;
		harness.fetchMock.mockImplementation(async (input, init) =>
			input instanceof Request && input.url === href
				? new Response('network')
				: fetch(input, init)
		);

		const response = await harness.request(href);

		expect(await response.text()).toBe('network');
		expect(
			harness.fetchMock.mock.calls.map(([input]) =>
				input instanceof Request ? input.url : String(input)
			)
		).toEqual([href]);
		expect(harness.cachesOpen).not.toHaveBeenCalled();
	});

	describe('content-addressed application code', () => {
		const chunk = '_app/immutable/workers/chunks/Abc123.js';
		const host = `container-app/host/${'b'.repeat(64)}/sdk/index.mjs`;
		function memoryCache() {
			const store = new Map<string, Response>();
			return {
				store,
				cache: {
					match: vi.fn(async (request: Request) => store.get(request.url)?.clone()),
					put: vi.fn(async (request: Request, response: Response) => {
						store.set(request.url, response);
					})
				}
			};
		}
		const assetFetches = (
			harness: Awaited<ReturnType<typeof createServiceWorkerHarness>>,
			path: string
		) =>
			harness.fetchMock.mock.calls.filter(([input]) =>
				String(input instanceof Request ? input.url : input).includes(path)
			).length;
		async function sameOriginHarness(payloads: Record<string, Uint8Array>) {
			const harness = await createServiceWorkerHarness({}, undefined, payloads);
			const fetch = harness.fetchMock.getMockImplementation()!;
			// Browser same-origin responses are basic; Node's constructed responses are default.
			harness.fetchMock.mockImplementation(async (input, init) => {
				const response = await fetch(input, init);
				Object.defineProperty(response, 'type', { value: 'basic' });
				return response;
			});
			return harness;
		}

		it.each([chunk, host])(
			'serves %s from the build cache after its first fetch',
			async (path) => {
				const harness = await sameOriginHarness({
					[path]: new TextEncoder().encode('module')
				});
				const { cache, store } = memoryCache();
				harness.cachesOpen.mockResolvedValue(cache);
				expect(await (await harness.request(path)).text()).toBe('module');
				await vi.waitFor(() => expect(store.size).toBe(1));
				expect(harness.cachesOpen).toHaveBeenCalledWith('wasm-idle-immutable-default');
				const cached = await harness.request(path);
				expect(await cached.text()).toBe('module');
				expect(cached.headers.get('cross-origin-embedder-policy')).toBeNull();
				expect(assetFetches(harness, path)).toBe(1);
			}
		);

		it.each([
			'_app/version.json',
			'wasm-go/index.js',
			`container-app/host/not-a-digest/sdk/index.mjs`,
			`${chunk}?v=1`
		])('keeps revalidating %s', async (path) => {
			const relative = path.split('?')[0];
			const harness = await sameOriginHarness({
				[relative]: new TextEncoder().encode('fresh')
			});
			const { cache } = memoryCache();
			harness.cachesOpen.mockResolvedValue(cache);
			await harness.request(path);
			await harness.request(path);
			expect(cache.put).not.toHaveBeenCalled();
			expect(
				harness.fetchMock.mock.calls.filter(([input]) =>
					String(input instanceof Request ? input.url : input).includes(relative)
				)
			).toHaveLength(2);
		});

		it('never stores locally decompressed responses or failed fetches', async () => {
			const compressed = '_app/immutable/assets/runtime.1234.wasm';
			const harness = await createServiceWorkerHarness({
				[compressed]: new TextEncoder().encode('wasm payload')
			});
			const { cache } = memoryCache();
			harness.cachesOpen.mockResolvedValue(cache);
			expect((await harness.request(compressed)).status).toBe(200);
			expect((await harness.request('_app/immutable/missing.js')).status).toBe(404);
			expect(cache.put).not.toHaveBeenCalled();
		});

		it('falls back to the network when Cache Storage is unavailable', async () => {
			const harness = await sameOriginHarness({
				[chunk]: new TextEncoder().encode('module')
			});
			harness.cachesOpen.mockRejectedValue(new Error('Cache Storage unavailable'));
			expect(await (await harness.request(chunk)).text()).toBe('module');
			expect(await (await harness.request(chunk)).text()).toBe('module');
			expect(assetFetches(harness, chunk)).toBe(2);
		});
	});

	it.each([
		'sdk.wasm',
		'bash.webc',
		'bash.webc.bin',
		'busybox.wasm',
		'clang.wasm.gz.bin',
		'lld.wasm.gz.bin',
		'sysroot.tar'
	])('preserves exact container object URLs for %s', async (name) => {
		const assetPath = `container-app/objects/${'a'.repeat(64)}/${name}`;
		const harness = await createServiceWorkerHarness({}, undefined, {
			[assetPath]: new TextEncoder().encode(name)
		});
		const response = await harness.request(assetPath);
		expect(response.url).toBe(`${scope}${assetPath}`);
		expect(await response.text()).toBe(name);
		expect(harness.fetchMock).toHaveBeenCalledTimes(1);
	});

	it.each([
		['container-app/objects/not-a-digest/sdk.wasm', {}],
		[`container-app/objects/${'a'.repeat(64)}/arbitrary.js`, {}],
		[`container-app/objects/${'a'.repeat(64)}/sdk.wasm`, { credentials: 'same-origin' }],
		[`container-app/objects/${'a'.repeat(64)}/sdk.wasm`, { headers: { range: 'bytes=0-3' } }]
	] as const)(
		'preserves network headers for unqualified container request %s',
		async (assetPath, init) => {
			const harness = await createServiceWorkerHarness({}, undefined, {
				[assetPath]: new TextEncoder().encode('network')
			});
			const response = await harness.request(assetPath, init);
			expect(response.url).toBe(new URL(assetPath, scope).href);
			expect(response.headers.get('cross-origin-embedder-policy')).toBeNull();
		}
	);

	it('preserves exact final URLs for pinned AWK v2 network responses', async () => {
		const receipt = 'a'.repeat(64);
		for (const assetName of [
			'goawk.wasm.gz.bin',
			'runner-worker.v2.js',
			'runtime-manifest.v2.json',
			'wasm_exec.js'
		]) {
			const assetPath = `wasm-awk/${assetName}`;
			const harness = await createServiceWorkerHarness({}, undefined, {
				[assetPath]: new TextEncoder().encode(assetName)
			});

			const response = await harness.request(`${assetPath}?v=${receipt}`, {
				credentials: 'omit'
			});

			expect(response.status).toBe(200);
			expect(response.url).toBe(`${scope}${assetPath}?v=${receipt}`);
		}
	});

	it('does not widen AWK exact-URL preservation to matching basenames or extra queries', async () => {
		const receipt = 'a'.repeat(64);
		const harness = await createServiceWorkerHarness({}, undefined, {
			'other/wasm_exec.js': new TextEncoder().encode('other'),
			'wasm-awk/wasm_exec.js': new TextEncoder().encode('awk')
		});

		expect((await harness.request(`other/wasm_exec.js?v=${receipt}`)).url).toBe(new URL(`other/wasm_exec.js?v=${receipt}`, scope).href);
		expect((await harness.request(`wasm-awk/wasm_exec.js?v=${receipt}&extra=1`)).url).toBe(new URL(`wasm-awk/wasm_exec.js?v=${receipt}&extra=1`, scope).href);
	});

	it('preserves exact final URLs for every pinned TinyGo executable graph module', async () => {
		const receipt = 'b'.repeat(64);
		for (const modulePath of Object.keys(WASM_TINYGO_EXECUTABLE_GRAPH_PROFILE.modules)) {
			const assetPath = `wasm-tinygo/${modulePath}`;
			const harness = await createServiceWorkerHarness({}, undefined, {
				[assetPath]: new TextEncoder().encode(assetPath)
			});

			const response = await harness.request(`${assetPath}?v=${receipt}`, {
				credentials: 'omit'
			});

			expect(response.status).toBe(200);
			expect(response.url).toBe(`${scope}${assetPath}?v=${receipt}`);
		}
	});

	it('does not widen TinyGo exact-URL preservation beyond canonical paths and pins', async () => {
		const receipt = 'b'.repeat(64);
		const assetPath = 'wasm-tinygo/upstream.js';
		const harness = await createServiceWorkerHarness({}, undefined, {
			[assetPath]: new TextEncoder().encode('entry'),
			'other/upstream.js': new TextEncoder().encode('other')
		});

		expect((await harness.request(`other/upstream.js?v=${receipt}`)).url).toBe(new URL(`other/upstream.js?v=${receipt}`, scope).href);
		expect((await harness.request(`${assetPath}?v=${receipt}&extra=1`)).url).toBe(new URL(`${assetPath}?v=${receipt}&extra=1`, scope).href);
		expect((await harness.request(`${assetPath}?v=${receipt.toUpperCase()}`)).url).toBe(new URL(`${assetPath}?v=${receipt.toUpperCase()}`, scope).href);
	});

	it('bypasses compressed synthesis for a pinned TinyGo graph module', async () => {
		const receipt = 'b'.repeat(64);
		const assetPath = 'wasm-tinygo/assets/upstream-compile-worker-CbXtAM7H.js';
		const compressedBytes = new TextEncoder().encode('stale compressed module');
		const networkBytes = new TextEncoder().encode('receipt-matched network module');
		const harness = await createServiceWorkerHarness(
			{ [assetPath]: compressedBytes },
			undefined,
			{ [assetPath]: networkBytes }
		);

		const response = await harness.request(`${assetPath}?v=${receipt}`, {
			credentials: 'omit'
		});

		expect(response.url).toBe(`${scope}${assetPath}?v=${receipt}`);
		expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual(
			Array.from(networkBytes)
		);
		expect(harness.fetchMock).toHaveBeenCalledTimes(1);
		const fetchedInput = harness.fetchMock.mock.calls[0]?.[0] as { url?: string } | undefined;
		expect(fetchedInput?.url).toBe(`${scope}${assetPath}?v=${receipt}`);
	});

	it('refreshes a stale manifest when a newly deployed logical asset is requested', async () => {
		const originalPath = 'wasm-php/assets/php-old.wasm';
		const nextPath = 'wasm-php/assets/php-next.wasm';
		const originalBytes = new TextEncoder().encode('old PHP payload');
		const nextBytes = new TextEncoder().encode('new PHP payload');
		const harness = await createServiceWorkerHarness({ [originalPath]: originalBytes });

		expect((await harness.request(originalPath)).status).toBe(200);
		harness.setCompressedPayloads({
			[originalPath]: originalBytes,
			[nextPath]: nextBytes
		});

		const response = await harness.request(nextPath);
		expect(response.status).toBe(200);
		expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual(
			Array.from(nextBytes)
		);
		expect(
			harness.fetchMock.mock.calls.filter(
				([input]) => String(input) === `${scope}compressed-runtime-assets.v1.json`
			)
		).toHaveLength(2);
	});

	it('resolves manifest-listed logical assets regardless of their extension', async () => {
		const payloads = {
			'wasm-bash/bash.webc': new TextEncoder().encode('webc payload'),
			'wasm-nim/sysroot.tar': new TextEncoder().encode('tar payload'),
			'wasm-octave/octave_interpreter.qch': new TextEncoder().encode('qch payload'),
			'wasm-octave/doc-cache': new TextEncoder().encode('extensionless payload'),
			'_app/immutable/assets/runtime.1234.wasm': new TextEncoder().encode('wasm payload')
		};
		const harness = await createServiceWorkerHarness(payloads);

		for (const [assetPath, expectedBytes] of Object.entries(payloads)) {
			const response = await harness.request(assetPath);
			expect(response.status).toBe(200);
			expect(response.headers.get('content-length')).toBe(String(expectedBytes.byteLength));
			expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual(
				Array.from(expectedBytes)
			);
		}
		const requestedUrls = harness.fetchMock.mock.calls.map(([input]) => String(input));
		for (const assetPath of Object.keys(payloads)) {
			expect(requestedUrls).toContain(`${scope}${assetPath}.gz`);
		}
	});

	it('answers HEAD with the original content length without downloading the gzip body', async () => {
		const assetPath = 'wasm-octave/doc-cache';
		const payload = new TextEncoder().encode('octave documentation cache');
		const harness = await createServiceWorkerHarness({ [assetPath]: payload });

		const response = await harness.request(assetPath, { method: 'HEAD' });

		expect(response.status).toBe(200);
		expect(response.headers.get('content-length')).toBe(String(payload.byteLength));
		expect(await response.text()).toBe('');
		expect(
			harness.fetchMock.mock.calls
				.map(([input]) => String(input))
				.filter((url) => url.endsWith('.gz'))
		).toEqual([]);
	});

	it('serves multiple logical assets from one decompressed layer fetch', async () => {
		const firstBytes = new TextEncoder().encode('first object');
		const separator = new TextEncoder().encode('unused');
		const secondBytes = new TextEncoder().encode('second wasm');
		const layerBytes = new Uint8Array(
			firstBytes.byteLength + separator.byteLength + secondBytes.byteLength
		);
		layerBytes.set(firstBytes, 0);
		layerBytes.set(separator, firstBytes.byteLength);
		layerBytes.set(secondBytes, firstBytes.byteLength + separator.byteLength);
		const layerPath = '_runtime-layers/shared.bin.gz';
		const harness = await createServiceWorkerHarness(
			{},
			{
				assets: {
					'wasm-rust/runtime/first.a': {
						layer: layerPath,
						offset: 0,
						length: firstBytes.byteLength
					},
					'wasm-rust/runtime/second.wasm': {
						layer: layerPath,
						offset: firstBytes.byteLength + separator.byteLength,
						length: secondBytes.byteLength
					}
				},
				layers: { [layerPath]: { bytes: layerBytes } }
			}
		);

		const firstResponse = await harness.request('wasm-rust/runtime/first.a');
		const secondResponse = await harness.request('wasm-rust/runtime/second.wasm');

		expect(firstResponse.status).toBe(200);
		expect(firstResponse.headers.get('content-type')).toBe('application/octet-stream');
		expect(firstResponse.headers.get('content-length')).toBe(String(firstBytes.byteLength));
		expect(Array.from(new Uint8Array(await firstResponse.arrayBuffer()))).toEqual(
			Array.from(firstBytes)
		);
		expect(secondResponse.status).toBe(200);
		expect(secondResponse.headers.get('content-type')).toBe('application/wasm');
		expect(secondResponse.headers.get('content-length')).toBe(String(secondBytes.byteLength));
		expect(Array.from(new Uint8Array(await secondResponse.arrayBuffer()))).toEqual(
			Array.from(secondBytes)
		);
		expect(
			harness.fetchMock.mock.calls
				.map(([input]) => new URL(String(input)).pathname)
				.filter((pathname) => pathname === new URL(layerPath, scope).pathname)
		).toHaveLength(1);
	});

	it.each(['fetch', 'stream'] as const)(
		'releases the next language after a stalled layer %s times out',
		async (stalledPhase) => {
			const bytes = Uint8Array.of(1, 2, 3, 4);
			const harness = await createServiceWorkerHarness(
				{},
				{
					assets: {
						'first/module.wasm': { layer: 'layers/first.gz', offset: 0, length: 4 },
						'next/module.wasm': { layer: 'layers/next.gz', offset: 0, length: 4 }
					},
					layers: {
						'layers/first.gz': { bytes, contentDecoded: true },
						'layers/next.gz': { bytes, contentDecoded: true }
					}
				},
				{},
				{ layerBytes: 16, cacheBytes: 16, timeoutMs: 30 }
			);
			const fetch = harness.fetchMock.getMockImplementation()!;
			let requested!: () => void;
			const firstRequested = new Promise<void>((resolve) => (requested = resolve));
			let signal: AbortSignal | undefined;
			const cancel = vi.fn(() => new Promise<void>(() => {}));
			harness.fetchMock.mockImplementation(async (input, init) => {
				if (!String(input).includes('/layers/first.gz')) return fetch(input, init);
				signal = init?.signal ?? undefined;
				requested();
				if (stalledPhase === 'fetch') return await new Promise<Response>(() => {});
				return new Response(new ReadableStream({ cancel }), {
					headers: { 'content-encoding': 'gzip' }
				});
			});
			const first = harness.request('first/module.wasm');
			await firstRequested;
			const next = harness.request('next/module.wasm');
			const timedOut = await first;
			expect(timedOut.status).toBe(504);
			expect(timedOut.statusText).toBe('Runtime Layer Timeout');
			const response = await next;
			expect(response.status).toBe(200);
			expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
			expect(signal?.aborted).toBe(true);
			if (stalledPhase === 'stream') expect(cancel).toHaveBeenCalledOnce();
			expect(harness.layerCacheState()).toEqual({ bytes: 4, entries: 1 });
			// A timed-out key is retryable; it must not poison later requests.
			harness.fetchMock.mockImplementation(fetch);
			expect((await harness.request('first/module.wasm')).status).toBe(200);
		}
	);

	it('does not retain completed zero-byte layers outside the byte budget', async () => {
		const names = Array.from({ length: 25 }, (_, index) => `layers/empty-${index}.gz`);
		const harness = await createServiceWorkerHarness(
			{},
			{
				assets: Object.fromEntries(
					names.map((layer) => [layer + '.txt', { layer, offset: 0, length: 0 }])
				),
				layers: Object.fromEntries(
					names.map((layer) => [layer, { bytes: new Uint8Array(), contentDecoded: true }])
				)
			}
		);
		for (const layer of names) {
			const response = await harness.request(layer + '.txt');
			expect(response.status).toBe(200);
			expect((await response.arrayBuffer()).byteLength).toBe(0);
			expect(harness.layerCacheState()).toEqual({ bytes: 0, entries: 0 });
		}
	});

	it('keeps retained bytes bounded across repeated language switches and evicts the least used layer', async () => {
		const assets = Object.fromEntries(
			['a', 'b', 'c'].map((name) => [
				`runtime/${name}.wasm`,
				{ layer: `layers/${name}.gz`, offset: 0, length: 8 }
			])
		);
		const layers = Object.fromEntries(
			['a', 'b', 'c'].map((name) => [
				`layers/${name}.gz`,
				{ bytes: new TextEncoder().encode(name.repeat(8)) }
			])
		);
		const harness = await createServiceWorkerHarness(
			{},
			{ assets, layers },
			{},
			{ layerBytes: 16, cacheBytes: 16 }
		);
		for (const name of ['a', 'b', 'a', 'c', 'a', 'b', 'c', 'a', 'b', 'c']) {
			expect(await (await harness.request(`runtime/${name}.wasm`)).text()).toBe(
				name.repeat(8)
			);
			expect(harness.layerCacheState().bytes).toBeLessThanOrEqual(16);
			expect(harness.layerCacheState().entries).toBeLessThanOrEqual(2);
		}
		const requests = harness.fetchMock.mock.calls
			.map(([input]) => new URL(String(input)).pathname)
			.filter((pathname) => pathname.includes('/layers/'));
		expect(requests.slice(0, 4)).toEqual(
			['a', 'b', 'c', 'b'].map((name) => new URL(`layers/${name}.gz`, scope).pathname)
		);
	});

	it.each([false, true])(
		'rejects oversized decompression (already decoded: %s) and does not retain it',
		async (contentDecoded) => {
			const assetPath = 'runtime/oversized.wasm';
			const layerPath = 'layers/large.gz';
			const harness = await createServiceWorkerHarness(
				{},
				{
					assets: { [assetPath]: { layer: layerPath, offset: 0, length: 17 } },
					layers: { [layerPath]: { bytes: new Uint8Array(17), contentDecoded } }
				},
				{},
				{ layerBytes: 16, cacheBytes: 8 }
			);
			const response = await harness.request(assetPath);
			expect(response.status).toBe(502);
			expect(response.statusText).toBe('Runtime Layer Too Large');
			expect(harness.layerCacheState()).toEqual({ bytes: 0, entries: 0 });
		}
	);

	it('serves layers larger than the cache budget without retaining their buffers', async () => {
		const assetPath = 'runtime/uncached.wasm';
		const layerPath = 'layers/uncached.gz';
		const bytes = new TextEncoder().encode('twelve bytes');
		const harness = await createServiceWorkerHarness(
			{},
			{
				assets: { [assetPath]: { layer: layerPath, offset: 0, length: bytes.byteLength } },
				layers: { [layerPath]: { bytes } }
			},
			{},
			{ layerBytes: 16, cacheBytes: 8 }
		);
		for (let index = 0; index < 2; index++) {
			expect(await (await harness.request(assetPath)).text()).toBe('twelve bytes');
			expect(harness.layerCacheState()).toEqual({ bytes: 0, entries: 0 });
		}
	});

	it('answers layered HEAD requests from manifest metadata', async () => {
		const assetPath = 'wasm-runtime/runtime.js';
		const bytes = new TextEncoder().encode('runtime body');
		const layerPath = '_runtime-layers/head.bin.gz';
		const harness = await createServiceWorkerHarness(
			{},
			{
				assets: {
					[assetPath]: { layer: layerPath, offset: 4, length: bytes.byteLength }
				},
				layers: { [layerPath]: { bytes: new Uint8Array(4 + bytes.byteLength) } }
			}
		);

		const response = await harness.request(assetPath, { method: 'HEAD' });

		expect(response.status).toBe(200);
		expect(response.headers.get('accept-ranges')).toBe('bytes');
		expect(response.headers.get('content-type')).toBe('application/javascript');
		expect(response.headers.get('content-length')).toBe(String(bytes.byteLength));
		expect(await response.text()).toBe('');
		expect(
			harness.fetchMock.mock.calls.map(([input]) => new URL(String(input)).pathname)
		).not.toContain(new URL(layerPath, scope).pathname);
	});

	it('serves a single byte range relative to the logical layered asset', async () => {
		const prefix = new TextEncoder().encode('layer-prefix');
		const bytes = new TextEncoder().encode('0123456789');
		const layerBytes = new Uint8Array(prefix.byteLength + bytes.byteLength);
		layerBytes.set(prefix);
		layerBytes.set(bytes, prefix.byteLength);
		const assetPath = 'wasm-runtime/data.bin';
		const layerPath = '_runtime-layers/range.bin.gz';
		const harness = await createServiceWorkerHarness(
			{},
			{
				assets: {
					[assetPath]: {
						layer: layerPath,
						offset: prefix.byteLength,
						length: bytes.byteLength
					}
				},
				layers: { [layerPath]: { bytes: layerBytes } }
			}
		);

		const response = await harness.request(assetPath, {
			headers: { range: 'bytes=2-5' }
		});

		expect(response.status).toBe(206);
		expect(response.headers.get('accept-ranges')).toBe('bytes');
		expect(response.headers.get('content-range')).toBe(`bytes 2-5/${bytes.byteLength}`);
		expect(response.headers.get('content-length')).toBe('4');
		expect(await response.text()).toBe('2345');
	});

	it('rejects invalid or multiple layered byte ranges without fetching the layer', async () => {
		const assetPath = 'wasm-runtime/data.bin';
		const layerPath = '_runtime-layers/invalid-range.bin.gz';
		const bytes = new TextEncoder().encode('0123456789');
		const harness = await createServiceWorkerHarness(
			{},
			{
				assets: {
					[assetPath]: { layer: layerPath, offset: 0, length: bytes.byteLength }
				},
				layers: { [layerPath]: { bytes } }
			}
		);

		for (const range of ['bytes=12-20', 'bytes=0-1,4-5']) {
			const response = await harness.request(assetPath, { headers: { range } });
			expect(response.status).toBe(416);
			expect(response.headers.get('content-range')).toBe(`bytes */${bytes.byteLength}`);
			expect(await response.text()).toBe('');
		}
		expect(
			harness.fetchMock.mock.calls.map(([input]) => new URL(String(input)).pathname)
		).not.toContain(new URL(layerPath, scope).pathname);
	});

	it('keeps serving the last loaded manifests when a refresh fails', async () => {
		const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(10_000);
		try {
			const compressedPath = 'wasm-php/assets/php.wasm';
			const compressedBytes = new TextEncoder().encode('compressed payload');
			const assetPath = 'wasm-runtime/layered.wasm';
			const layerPath = '_runtime-layers/layered.bin.gz';
			const layerBytes = new TextEncoder().encode('layer bytes');
			const harness = await createServiceWorkerHarness(
				{ [compressedPath]: compressedBytes },
				{
					assets: {
						[assetPath]: { layer: layerPath, offset: 0, length: layerBytes.byteLength }
					},
					layers: { [layerPath]: { bytes: layerBytes } }
				}
			);
			expect(await (await harness.request(compressedPath)).text()).toBe('compressed payload');
			expect(await (await harness.request(assetPath)).text()).toBe('layer bytes');

			const fetch = harness.fetchMock.getMockImplementation()!;
			const manifest = /\/(?:compressed|layered)-runtime-assets\.v1\.json$/u;
			harness.fetchMock.mockImplementation(async (input, init) =>
				manifest.test(input instanceof Request ? input.url : String(input))
					? new Response('unavailable', { status: 503 })
					: fetch(input, init)
			);
			nowSpy.mockReturnValue(16_000);
			// An unlisted path forces a compressed-manifest refresh; age forces a layered one.
			expect((await harness.request('wasm-php/assets/missing.wasm')).status).toBe(404);

			expect(await (await harness.request(compressedPath)).text()).toBe('compressed payload');
			expect(await (await harness.request(assetPath)).text()).toBe('layer bytes');
			const failedRefreshes = harness.fetchMock.mock.calls.filter(([input]) =>
				manifest.test(input instanceof Request ? input.url : String(input))
			);
			expect(failedRefreshes.length).toBeGreaterThanOrEqual(4);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it('refreshes layered manifests and cache-busts changed layer bytes', async () => {
		const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(10_000);
		try {
			const assetPath = 'wasm-runtime/redeployed.wasm';
			const layerPath = '_runtime-layers/redeployed.bin.gz';
			const originalBytes = new TextEncoder().encode('old layer bytes');
			const nextBytes = new TextEncoder().encode('new layer bytes after deploy');
			const harness = await createServiceWorkerHarness(
				{},
				{
					assets: {
						[assetPath]: {
							layer: layerPath,
							offset: 0,
							length: originalBytes.byteLength
						}
					},
					layers: { [layerPath]: { bytes: originalBytes } }
				}
			);

			expect(await (await harness.request(assetPath)).text()).toBe('old layer bytes');
			harness.setLayeredFixtures({
				assets: {
					[assetPath]: { layer: layerPath, offset: 0, length: nextBytes.byteLength }
				},
				layers: { [layerPath]: { bytes: nextBytes } }
			});
			nowSpy.mockReturnValue(16_000);

			expect(await (await harness.request(assetPath)).text()).toBe(
				'new layer bytes after deploy'
			);
			const layerRequests = harness.fetchMock.mock.calls
				.map(([input]) => new URL(String(input)))
				.filter((url) => url.pathname === new URL(layerPath, scope).pathname);
			expect(layerRequests).toHaveLength(2);
			expect(harness.layerCacheState()).toEqual({ bytes: nextBytes.byteLength, entries: 1 });
			expect(layerRequests[0]?.searchParams.get('__wasm_idle_layer')).not.toBe(
				layerRequests[1]?.searchParams.get('__wasm_idle_layer')
			);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it('uses layer bodies that fetch has already content-decoded', async () => {
		const assetPath = 'wasm-runtime/decoded.json';
		const bytes = new TextEncoder().encode('{"decoded":true}');
		const layerPath = '_runtime-layers/decoded.bin.gz';
		const harness = await createServiceWorkerHarness(
			{},
			{
				assets: {
					[assetPath]: { layer: layerPath, offset: 0, length: bytes.byteLength }
				},
				layers: {
					[layerPath]: {
						bytes,
						contentDecoded: true
					}
				}
			}
		);

		const response = await harness.request(assetPath);

		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('application/json');
		expect(await response.text()).toBe('{"decoded":true}');
	});

	const staleLayerBytes = new TextEncoder().encode('layer bytes from deploy 1');
	const longerStaleLayerBytes = new TextEncoder().encode('layer bytes from deploy 1 and more');
	it.each([
		[
			'a stale layer with matching sizes',
			'Runtime Layer Digest Mismatch',
			() => new Response(new Uint8Array(gzipSync(staleLayerBytes)))
		],
		[
			'a stale layer longer than its manifest',
			'Runtime Layer Too Large',
			() => new Response(new Uint8Array(gzipSync(longerStaleLayerBytes)))
		],
		[
			'a content-decoded layer of the wrong length',
			'Runtime Layer Length Mismatch',
			() => new Response(longerStaleLayerBytes, { headers: { 'content-encoding': 'gzip' } })
		]
	])('rejects %s without serving or caching it', async (_name, statusText, staleLayer) => {
		const assetPath = 'wasm-runtime/verified.wasm';
		const layerPath = '_runtime-layers/verified.bin.gz';
		const bytes = new TextEncoder().encode('layer bytes from deploy 2');
		// The sizes match, so only the digest can tell the stale deploy apart.
		expect(gzipSync(bytes).byteLength).toBe(gzipSync(staleLayerBytes).byteLength);
		const harness = await createServiceWorkerHarness(
			{},
			{
				assets: { [assetPath]: { layer: layerPath, offset: 0, length: bytes.byteLength } },
				layers: { [layerPath]: { bytes } }
			}
		);
		const fetch = harness.fetchMock.getMockImplementation()!;
		harness.fetchMock.mockImplementation(async (input, init) =>
			String(input).includes(`/${layerPath}?`) ? staleLayer() : fetch(input, init)
		);

		const rejected = await harness.request(assetPath);

		expect(rejected.status).toBe(502);
		expect(rejected.statusText).toBe(statusText);
		expect(await rejected.text()).toBe(`${statusText}: ${layerPath}\n`);
		expect(harness.layerCacheState()).toEqual({ bytes: 0, entries: 0 });

		harness.fetchMock.mockImplementation(fetch);
		const response = await harness.request(assetPath);

		expect(response.status).toBe(200);
		expect(await response.text()).toBe('layer bytes from deploy 2');
		expect(harness.layerCacheState()).toEqual({ bytes: bytes.byteLength, entries: 1 });
		expect(
			harness.fetchMock.mock.calls
				.map(([input]) => new URL(String(input)).pathname)
				.filter((pathname) => pathname === new URL(layerPath, scope).pathname)
		).toHaveLength(2);
	});
});
