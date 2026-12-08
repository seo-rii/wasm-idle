import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => {
	const workers: FakeWorker[] = [];
	const readers: MockReader[] = [];
	const writers: MockWriter[] = [];
	const behavior = { respondToInit: true };

	class FakeWorker {
		listeners = {
			message: new Set<(event: MessageEvent<unknown>) => void>(),
			error: new Set<(event: ErrorEvent) => void>()
		};
		messages: unknown[] = [];
		terminateCalls = 0;

		constructor() {
			workers.push(this);
		}

		addEventListener(
			type: 'message' | 'error',
			handler: ((event: MessageEvent<unknown>) => void) | ((event: ErrorEvent) => void)
		) {
			if (type === 'message') {
				this.listeners.message.add(handler as (event: MessageEvent<unknown>) => void);
			} else {
				this.listeners.error.add(handler as (event: ErrorEvent) => void);
			}
		}

		removeEventListener(
			type: 'message' | 'error',
			handler: ((event: MessageEvent<unknown>) => void) | ((event: ErrorEvent) => void)
		) {
			if (type === 'message') {
				this.listeners.message.delete(handler as (event: MessageEvent<unknown>) => void);
			} else {
				this.listeners.error.delete(handler as (event: ErrorEvent) => void);
			}
		}

		postMessage(message: { type?: string }) {
			this.messages.push(message);
			if (message.type !== 'init' || !behavior.respondToInit) return;
			for (const handler of this.listeners.message) {
				handler({ data: { type: 'ready' } } as MessageEvent<unknown>);
			}
		}

		terminate() {
			this.terminateCalls += 1;
		}
	}

	class MockReader {
		onError = undefined;
		onClose = undefined;
		onPartialMessage = undefined;
		disposeCalls = 0;

		constructor(public worker: unknown) {
			readers.push(this);
		}

		listen() {
			return { dispose() {} };
		}

		dispose() {
			this.disposeCalls += 1;
		}
	}

	class MockWriter {
		disposeCalls = 0;
		write = vi.fn(async (_message: unknown) => {});

		constructor(public worker: unknown) {
			writers.push(this);
		}

		dispose() {
			this.disposeCalls += 1;
		}
	}

	class MockEmitter {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	}

	return { workers, readers, writers, behavior, FakeWorker, MockReader, MockWriter, MockEmitter };
});

vi.mock('../src/jsonrpc.js', async () => ({
	BrowserMessageReader: mockState.MockReader,
	BrowserMessageWriter: mockState.MockWriter,
	ReadableStreamMessageReader: mockState.MockReader,
	WriteableStreamMessageWriter: mockState.MockWriter,
	Emitter: (await import('vscode-jsonrpc')).Emitter
}));

const rubyRuntimeMocks = vi.hoisted(() => ({
	preflightRubyRuntimeAssets: vi.fn((request: { signal?: AbortSignal }) => {
		if (request.signal?.aborted) return Promise.reject(request.signal.reason);
		return Promise.resolve({
			protocol: 'wasm-idle-ruby-preflight',
			protocolVersion: 1,
			profileId: 'ruby-3.4.1-ruby-wasm-2.9.3-2.9.4',
			artifactRevision: 'a'.repeat(40),
			rubyVersion: '3.4.1',
			rubyRevision: 'b'.repeat(40),
			rubyWasmVersion: '2.9.3-2.9.4',
			rubyWasmRevision: 'a'.repeat(40),
			wasiSdkVersion: '22.0',
			manifestFingerprint: 'c'.repeat(64),
			manifestBytes: Uint8Array.of(1),
			moduleJavaScriptBytes: Uint8Array.of(2),
			wasmBytes: Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)
		});
	})
}));

vi.mock('@wasm-idle/core', async (importOriginal) => ({
	...(await importOriginal<typeof import('@wasm-idle/core')>()),
	preflightRubyRuntimeAssets: rubyRuntimeMocks.preflightRubyRuntimeAssets
}));

import { editorLanguageServerProviders } from '../src/registry.js';
import type { DOuterAssetReceipts } from '../src/d/assets.js';
import type { C3LspAssetReceipts } from '../src/c3/assets.js';
import type { VLspAssetReceipts } from '../src/v/assets.js';
import type { EditorLanguageServerRuntimeOptions } from '../src/types.js';
import { createJanetTestAssetResponse } from './janet-fixture.js';
import { createAwkTestAssetResponse } from './awk-fixture.js';
import { createPascalTestAssetResponse } from './pascal-fixture.js';
import { createPerlTestAssetResponse } from './perl-fixture.js';
import { createPrologTestAssetResponse } from './prolog-fixture.js';
import { createTclTestAssetResponse } from './tcl-fixture.js';

// The fake Worker exercises host lifecycle only; real upstream semantics have a browser suite.
const phpWasmFixture = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
const forthWasmFixture = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
// These verified fixtures cover the fake Worker's lifecycle; real semantics have a browser suite.
const c3AssetFixtures = {
	'c3_lsp.mjs': new TextEncoder().encode('export default async () => ({});'),
	'c3_lsp.wasm': Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0),
	'stdlib.json.gz.bin': Uint8Array.from(gzipSync('{}'))
};
const c3AssetReceipts = Object.fromEntries(
	Object.entries(c3AssetFixtures).map(([name, bytes]) => [
		name,
		{ bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
	])
) as C3LspAssetReceipts;
// These verified fixtures cover the fake Worker's lifecycle; real semantics have a browser suite.
const vAssetFixtures = {
	'v_analyzer.mjs': new TextEncoder().encode('export default async () => ({});'),
	'v_analyzer.wasm': Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0),
	'stdlib.json.gz.bin': Uint8Array.from(gzipSync('{}'))
};
const vAssetReceipts = Object.fromEntries(
	Object.entries(vAssetFixtures).map(([name, bytes]) => [
		name,
		{ bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
	])
) as VLspAssetReceipts;
const applicationOrigin = 'https://app.example.com';
const lispStaticDir = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	'../../../static/wasm-lisp'
);
const lispStaticBytes = Object.fromEntries(
	[
		'runtime-manifest.v2.json',
		'index.js.gz',
		'puppyc.core.wasm',
		'puppyc.core2.wasm.gz',
		'puppyc.js'
	].map((file) => [file, Uint8Array.from(readFileSync(path.join(lispStaticDir, file)))])
) as Record<string, Uint8Array>;
const dAssetBytes = {
	'index.js': new TextEncoder().encode('export const createDCompiler = () => undefined;'),
	'runtime/runtime-manifest.v1.json': new TextEncoder().encode('{}')
} as const;
const createDReceipt = (bytes: Uint8Array) => {
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	return {
		bytes: bytes.byteLength,
		sha256,
		uncompressedBytes: bytes.byteLength,
		uncompressedSha256: sha256
	};
};
const dAssetIntegrity = {
	'index.js': createDReceipt(dAssetBytes['index.js']),
	'runtime/runtime-manifest.v1.json': createDReceipt(
		dAssetBytes['runtime/runtime-manifest.v1.json']
	)
} satisfies DOuterAssetReceipts;
const deploymentBases = [
	{ label: 'root', rootUrl: '/', currentUrl: `${applicationOrigin}/` },
	{
		label: 'one-segment',
		rootUrl: '/wasm-idle/',
		currentUrl: `${applicationOrigin}/wasm-idle/`
	},
	{
		label: 'nested',
		rootUrl: '/foo/bar/',
		currentUrl: `${applicationOrigin}/foo/bar/`
	}
] as const;

const createProviderOptions = (
	deployment = deploymentBases[1]
): EditorLanguageServerRuntimeOptions => ({
	rootUrl: deployment.rootUrl,
	currentUrl: deployment.currentUrl,
	createWorker: () => new mockState.FakeWorker() as unknown as Worker,
	php: {
		wasmReceipt: {
			bytes: phpWasmFixture.byteLength,
			sha256: createHash('sha256').update(phpWasmFixture).digest('hex')
		}
	},
	forth: {
		wasmReceipt: {
			bytes: forthWasmFixture.byteLength,
			sha256: createHash('sha256').update(forthWasmFixture).digest('hex')
		}
	},
	c3: { integrity: c3AssetReceipts },
	v: { integrity: vAssetReceipts },
	cpp: {
		loader: async ({ asset }) =>
			asset === 'clangd.wasm.gz'
				? Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)
				: Uint8Array.of(0)
	},
	typescript: {
		libUrl: `${deployment.rootUrl}typescript-libs.json.gz`
	},
	javascript: {
		libUrl: `${deployment.rootUrl}typescript-libs.json.gz`
	},
	rust: {
		compilerUrl: 'blob:https://app.example/verified-rust-entry',
		expectedNetworkModuleUrls: [
			`${applicationOrigin}${deployment.rootUrl}wasm-rust/index.js?v=${'b'.repeat(64)}`
		],
		verifiedModuleUrls: {
			[`${applicationOrigin}${deployment.rootUrl}wasm-rust/index.js?v=${'b'.repeat(64)}`]:
				'blob:https://app.example/verified-rust-entry'
		},
		graphFingerprint: 'a'.repeat(64),
		runtimeProfile: {
			profileId: 'rust-runtime-v1',
			protocolVersion: 1,
			manifestPath: 'runtime/runtime-manifest.v3.json',
			manifestFingerprint: 'b'.repeat(64),
			manifestReceipt: { bytes: 42, sha256: 'c'.repeat(64) },
			moduleUrl: `${applicationOrigin}${deployment.rootUrl}wasm-rust/index.js?v=${'b'.repeat(64)}`
		}
	},
	gleam: {
		manifestFingerprint: 'a'.repeat(64)
	},
	d: {
		integrity: dAssetIntegrity
	}
});

const collectUrls = (value: unknown, urls: URL[] = []): URL[] => {
	if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return urls;
	if (
		value &&
		typeof value === 'object' &&
		'format' in value &&
		value.format === 'wasm-lisp-runtime-manifest-v2'
	) {
		return urls;
	}
	if (typeof value === 'string') {
		if (!value.startsWith('/') && !/^https?:\/\//u.test(value)) return urls;
		try {
			urls.push(new URL(value, applicationOrigin));
		} catch {
			// Non-URL initialization values are outside this deployment contract.
		}
		return urls;
	}
	if (Array.isArray(value)) {
		for (const item of value) collectUrls(item, urls);
		return urls;
	}
	if (value && typeof value === 'object') {
		for (const item of Object.values(value)) collectUrls(item, urls);
	}
	return urls;
};

const providerDeploymentCases = deploymentBases.flatMap((deployment) =>
	editorLanguageServerProviders.map((provider) => ({
		title: `${provider.id} at ${deployment.label}`,
		deployment,
		provider
	}))
);

describe('registered LSP provider lifecycle contract', () => {
	beforeEach(() => {
		mockState.workers.splice(0, mockState.workers.length);
		mockState.readers.splice(0, mockState.readers.length);
		mockState.writers.splice(0, mockState.writers.length);
		mockState.behavior.respondToInit = true;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL | Request) => {
				const requestUrl = new URL(
					typeof input === 'string' || input instanceof URL ? input : input.url
				);
				if (requestUrl.pathname.endsWith('/wasm-phpantom-lsp/phpantom_lsp.wasm')) {
					const response = new Response(phpWasmFixture, {
						headers: { 'content-length': String(phpWasmFixture.byteLength) }
					});
					Object.defineProperty(response, 'url', { value: requestUrl.href });
					return response;
				}
				if (requestUrl.pathname.endsWith('/wasm-forth-lsp/forth_lsp.wasm')) {
					const response = new Response(forthWasmFixture, {
						headers: { 'content-length': String(forthWasmFixture.byteLength) }
					});
					Object.defineProperty(response, 'url', { value: requestUrl.href });
					return response;
				}
				if (requestUrl.pathname.includes('/wasm-c3-lsp/')) {
					const bytes =
						c3AssetFixtures[
							path.basename(requestUrl.pathname) as keyof typeof c3AssetFixtures
						];
					if (!bytes) throw new Error('Unexpected C3 lifecycle asset');
					const response = new Response(bytes, {
						headers: { 'content-length': String(bytes.length) }
					});
					Object.defineProperty(response, 'url', { value: requestUrl.href });
					return response;
				}
				if (requestUrl.pathname.includes('/wasm-v-lsp/')) {
					const bytes =
						vAssetFixtures[
							path.basename(requestUrl.pathname) as keyof typeof vAssetFixtures
						];
					if (!bytes) throw new Error('Unexpected V lifecycle asset');
					const response = new Response(bytes, {
						headers: { 'content-length': String(bytes.length) }
					});
					Object.defineProperty(response, 'url', { value: requestUrl.href });
					return response;
				}
				if (requestUrl.pathname.includes('/wasm-prolog/')) {
					const response = createPrologTestAssetResponse(requestUrl);
					if (response) return response;
				}
				if (requestUrl.pathname.includes('/wasm-awk/')) {
					const response = createAwkTestAssetResponse(requestUrl);
					if (response) return response;
				}
				if (requestUrl.pathname.includes('/wasm-tcl/')) {
					const response = createTclTestAssetResponse(requestUrl);
					if (response) return response;
				}
				if (requestUrl.pathname.includes('/wasm-janet/')) {
					const response = createJanetTestAssetResponse(requestUrl);
					if (response) return response;
				}
				if (requestUrl.pathname.includes('/wasm-perl/')) {
					const response = createPerlTestAssetResponse(requestUrl);
					if (response) return response;
				}
				if (requestUrl.pathname.includes('/wasm-pascal/')) {
					const response = createPascalTestAssetResponse(requestUrl);
					if (response) return response;
				}
				const dAsset = requestUrl.pathname.endsWith('/runtime/runtime-manifest.v1.json')
					? 'runtime/runtime-manifest.v1.json'
					: requestUrl.pathname.endsWith('/index.js')
						? 'index.js'
						: undefined;
				const lispAsset = lispStaticBytes[path.basename(requestUrl.pathname)]
					? path.basename(requestUrl.pathname)
					: undefined;
				if (!dAsset && !lispAsset)
					throw new Error(`Unexpected lifecycle asset request: ${requestUrl.href}`);
				const bytes = dAsset ? dAssetBytes[dAsset] : lispStaticBytes[lispAsset!];
				const response = new Response(bytes, {
					headers: { 'content-length': String(bytes.byteLength) }
				});
				Object.defineProperty(response, 'url', { value: requestUrl.href });
				return response;
			})
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each(editorLanguageServerProviders)(
		'$id initializes and disposes idempotently',
		async (provider) => {
			const handle = await provider.create(createProviderOptions());
			const worker = mockState.workers[0];

			expect(worker, provider.id).toBeDefined();
			expect(worker?.messages[0], provider.id).toMatchObject({ type: 'init' });
			expect(handle.transport.reader, provider.id).toBeDefined();
			expect(handle.transport.writer, provider.id).toBeDefined();

			handle.dispose();
			handle.dispose();

			expect(worker?.terminateCalls, provider.id).toBe(1);
			expect(mockState.readers[0]?.disposeCalls, provider.id).toBe(1);
			expect(mockState.writers[0]?.disposeCalls, provider.id).toBe(1);
		}
	);

	it.each(providerDeploymentCases)(
		'$title keeps application assets under the deployment base',
		async ({ deployment, provider }) => {
			const handle = await provider.create(createProviderOptions(deployment));
			const initMessage = mockState.workers[0]?.messages[0];
			const expectedPath = new URL(deployment.rootUrl, deployment.currentUrl).pathname;

			for (const url of collectUrls(initMessage)) {
				expect(url.origin, `${provider.id} escaped ${applicationOrigin}: ${url.href}`).toBe(
					applicationOrigin
				);
				expect(
					url.pathname === expectedPath || url.pathname.startsWith(expectedPath),
					`${provider.id} escaped ${expectedPath}: ${url.href}`
				).toBe(true);
			}

			handle.dispose();
		}
	);

	it.each(editorLanguageServerProviders)(
		'$id terminates a worker that exceeds the startup timeout',
		async (provider) => {
			mockState.behavior.respondToInit = false;

			await expect(
				provider.create({ ...createProviderOptions(), startupTimeoutMs: 1 })
			).rejects.toMatchObject({ name: 'LanguageServerStartupTimeoutError' });

			expect(mockState.workers, provider.id).toHaveLength(1);
			expect(mockState.workers[0]?.terminateCalls, provider.id).toBe(1);
			expect(mockState.readers, provider.id).toHaveLength(0);
			expect(mockState.writers, provider.id).toHaveLength(0);
		}
	);

	it.each(editorLanguageServerProviders)(
		'$id does not create a worker for an already-aborted startup',
		async (provider) => {
			const controller = new AbortController();
			const reason = new DOMException(`${provider.id} startup cancelled`, 'AbortError');
			controller.abort(reason);

			await expect(
				provider.create({ ...createProviderOptions(), signal: controller.signal })
			).rejects.toBe(reason);
			expect(mockState.workers, provider.id).toHaveLength(0);
			expect(mockState.readers, provider.id).toHaveLength(0);
			expect(mockState.writers, provider.id).toHaveLength(0);
		}
	);
});
