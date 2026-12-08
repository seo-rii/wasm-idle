import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { WASM_RUST_EXECUTABLE_GRAPH_PROFILE } from './wasmRustVersion';
import { WASM_TINYGO_EXECUTABLE_GRAPH_PROFILE } from './wasmTinyGoVersion';

const serviceWorkerSource = await readFile(path.resolve('static/worker.js'), 'utf8');
const scope = 'https://example.com/wasm-idle/';
const receipt = 'a'.repeat(64);

type ExactResponseRuntimeContract = {
	runtime: string;
	assetPaths: readonly string[];
	assetReceipts?: Readonly<Record<string, string>>;
};

// Keep the runtime grouping data-driven so receipt-backed Rust graph deliveries can be
// added as another contract once their generated profile is available.
const exactResponseRuntimeContracts: readonly ExactResponseRuntimeContract[] = [
	{
		runtime: 'AWK',
		assetPaths: [
			'wasm-awk/goawk.wasm.gz.bin',
			'wasm-awk/runner-worker.v2.js',
			'wasm-awk/runtime-manifest.v2.json',
			'wasm-awk/wasm_exec.js'
		]
	},
	{
		runtime: 'TinyGo',
		assetPaths: Object.keys(WASM_TINYGO_EXECUTABLE_GRAPH_PROFILE.modules).map(
			(modulePath) => `wasm-tinygo/${modulePath}`
		),
		assetReceipts: Object.fromEntries(
			Object.entries(WASM_TINYGO_EXECUTABLE_GRAPH_PROFILE.modules).map(
				([modulePath, module]) => [`wasm-tinygo/${modulePath}`, module.sha256]
			)
		)
	},
	{
		runtime: 'Rust',
		assetPaths: Object.values(WASM_RUST_EXECUTABLE_GRAPH_PROFILE.modules).map(
			(module) => `wasm-rust/${module.delivery.storagePath}`
		),
		assetReceipts: Object.fromEntries(
			Object.values(WASM_RUST_EXECUTABLE_GRAPH_PROFILE.modules).map((module) => [
				`wasm-rust/${module.delivery.storagePath}`,
				module.storage.sha256
			])
		)
	}
];

type FetchListener = (event: {
	request: Request;
	respondWith(response: Promise<Response | undefined>): void;
}) => void;

function createServiceWorkerHarness() {
	const listeners = new Map<string, FetchListener[]>();
	const fetchedResponses = new Map<string, Response>();
	const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (url.href === `${scope}compressed-runtime-assets.v1.json`) {
			return new Response(JSON.stringify({ assets: [], sizes: {} }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}
		if (url.href === `${scope}layered-runtime-assets.v1.json`) {
			return new Response(JSON.stringify({ schemaVersion: 1, assets: {}, layers: {} }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}

		const response = new Response('network response', {
			status: 200,
			headers: { 'x-network-response': 'true' }
		});
		Object.defineProperty(response, 'url', { value: url.href });
		fetchedResponses.set(url.href, response);
		return response;
	});
	const workerSelf = {
		addEventListener(type: string, listener: FetchListener) {
			const registered = listeners.get(type) ?? [];
			registered.push(listener);
			listeners.set(type, registered);
		},
		clients: { claim: vi.fn() },
		registration: { scope },
		skipWaiting: vi.fn()
	};

	const matchesPinnedDelivery = runInNewContext(
		serviceWorkerSource + '\nshouldPreserveExactResponseUrl',
		{
			Date,
			DecompressionStream,
			Headers,
			Request,
			Response,
			URL,
			caches: { open: vi.fn() },
			console,
			fetch: fetchMock,
			self: workerSelf
		}
	);

	const fetchListener = listeners.get('fetch')?.[0];
	if (!fetchListener) throw new Error('service worker did not register a fetch listener');

	return {
		async request(input: string, init?: RequestInit, destination = '', navigate = false) {
			const request = new Request(new URL(input, scope), {
				credentials: 'omit',
				...init
			});
			Object.defineProperty(request, 'destination', { value: destination });
			if (navigate) Object.defineProperty(request, 'mode', { value: 'navigate' });
			let responsePromise: Promise<Response | undefined> | undefined;
			fetchListener({
				request,
				respondWith(response) {
					responsePromise = Promise.resolve(response);
				}
			});
			if (!responsePromise) throw new Error('service worker did not respond to the request');
			const response = await responsePromise;
			if (!response) throw new Error('service worker response failed');
			const fetchedResponse = fetchedResponses.get(request.url);
			if (!fetchedResponse)
				throw new Error(`network response was not fetched for ${request.url}`);
			return {
				fetchedResponse,
				response,
				pinned: matchesPinnedDelivery(request, new URL(request.url))
			};
		}
	};
}

describe('service worker exact network responses', () => {
	it.each([
		['', false],
		['?isolated=1', true]
	] as const)('selects the document isolation policy for %s', async (query, isolated) => {
		const { response } = await createServiceWorkerHarness().request(
			query,
			undefined,
			'document',
			true
		);
		expect(response.headers.get('cross-origin-embedder-policy')).toBe(
			isolated ? 'require-corp' : null
		);
		expect(response.headers.get('cross-origin-opener-policy')).toBe(
			isolated ? 'same-origin' : null
		);
	});

	it.each(
		exactResponseRuntimeContracts.flatMap(({ runtime, assetPaths, assetReceipts }) =>
			assetPaths.map((assetPath) => ({
				assetPath,
				assetReceipt: assetReceipts?.[assetPath] ?? receipt,
				runtime
			}))
		)
	)(
		'preserves the fetched $runtime response object for $assetPath',
		async ({ assetPath, assetReceipt }) => {
			const harness = createServiceWorkerHarness();
			const { fetchedResponse, response, pinned } = await harness.request(
				`${assetPath}?v=${assetReceipt}`
			);

			expect(pinned).toBe(true);
			expect(response).toBe(fetchedResponse);
			expect(response.url).toBe(new URL(`${assetPath}?v=${assetReceipt}`, scope).href);
			expect(response.headers.get('cross-origin-embedder-policy')).toBeNull();
			expect(response.headers.get('cross-origin-opener-policy')).toBeNull();
		}
	);

	it.each(
		Object.values(WASM_RUST_EXECUTABLE_GRAPH_PROFILE.modules).map((module) => ({
			assetPath: `wasm-rust/${module.delivery.storagePath}`,
			wrongReceipt: module.storage.sha256 === receipt ? 'b'.repeat(64) : receipt
		}))
	)(
		'uses the ordinary network response on a cache miss with the wrong receipt for $assetPath',
		async ({ assetPath, wrongReceipt }) => {
			const harness = createServiceWorkerHarness();
			const { fetchedResponse, response, pinned } = await harness.request(
				`${assetPath}?v=${wrongReceipt}`
			);

			expect(pinned).toBe(false);
			expect(response).toBe(fetchedResponse);
			expect(response.headers.get('cross-origin-embedder-policy')).toBeNull();
			expect(response.headers.get('cross-origin-opener-policy')).toBeNull();
		}
	);

	it('preserves a network response on cache miss for an obsolete Rust executable URL', async () => {
		const entry = Object.entries(WASM_RUST_EXECUTABLE_GRAPH_PROFILE.modules).find(
			([modulePath, module]) => module.delivery.storagePath === `${modulePath}.bin`
		);
		if (!entry) throw new Error('Rust executable graph has no identity fixture');
		const [modulePath, module] = entry;
		const harness = createServiceWorkerHarness();
		const { fetchedResponse, response, pinned } = await harness.request(
			`wasm-rust/${modulePath}?v=${module.storage.sha256}`
		);

		expect(pinned).toBe(false);
		expect(response).toBe(fetchedResponse);
		expect(response.headers.get('cross-origin-embedder-policy')).toBeNull();
		expect(response.headers.get('cross-origin-opener-policy')).toBeNull();
	});

	it.each([
		{
			case: 'POST',
			input: `wasm-awk/wasm_exec.js?v=${receipt}`,
			init: { method: 'POST' }
		},
		{
			case: 'an extra query parameter',
			input: `wasm-awk/wasm_exec.js?v=${receipt}&extra=1`
		},
		{
			case: 'a duplicate receipt query parameter',
			input: `wasm-awk/wasm_exec.js?v=${receipt}&v=${receipt}`
		},
		{
			case: 'an uppercase receipt',
			input: `wasm-awk/wasm_exec.js?v=${receipt.toUpperCase()}`
		},
		{
			case: 'a matching basename outside the service worker scope',
			input: `https://example.com/wasm-awk/wasm_exec.js?v=${receipt}`
		},
		{
			case: 'an otherwise matching cross-origin path',
			input: `https://cdn.example.com/wasm-idle/wasm-awk/wasm_exec.js?v=${receipt}`
		},
		{
			case: 'an unlisted in-scope path',
			input: `wasm-awk/unlisted.js?v=${receipt}`
		},
		{
			case: 'a range request',
			input: `wasm-awk/wasm_exec.js?v=${receipt}`,
			init: { headers: { range: 'bytes=0-10' } }
		},
		{
			case: 'an authenticated request',
			input: `wasm-awk/wasm_exec.js?v=${receipt}`,
			init: { credentials: 'same-origin' }
		},
		{
			case: 'a script destination',
			input: `wasm-awk/wasm_exec.js?v=${receipt}`,
			destination: 'script'
		}
	])(
		'preserves network responses without imposing isolation for $case',
		async ({ input, init, destination }) => {
			const harness = createServiceWorkerHarness();
			const { fetchedResponse, response, pinned } = await harness.request(
				input,
				init as RequestInit | undefined,
				destination
			);

			expect(pinned).toBe(false);
			expect(response).toBe(fetchedResponse);
			expect(response.headers.get('cross-origin-embedder-policy')).toBeNull();
			expect(response.headers.get('cross-origin-opener-policy')).toBeNull();
		}
	);
});
