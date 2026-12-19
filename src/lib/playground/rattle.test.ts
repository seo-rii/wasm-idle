// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRuntimeAssetsKey, resolveExecutionLimits } from '@wasm-idle/core';
import { editorDefaults } from '../../routes/editor-defaults';
import { selectStdinTransport } from '../../routes/language-registry';
import Rattle from './rattle';
import {
	RATTLE_MEMORY_BYTES,
	RATTLE_RUNTIME_MANIFEST,
	preflightRattleRuntimeAssets,
	resolveRattleRuntimeAssetConfig
} from './rattleAssets';
import { WASM_RATTLE_PROFILE as profile } from './wasmRattleVersion';

const root = 'https://example.org/demo/wasm-rattle/';
const limits = resolveExecutionLimits({ maxWasmMemoryBytes: RATTLE_MEMORY_BYTES });
afterEach(() => vi.unstubAllGlobals());

describe('Rattle Linux browser adapter', () => {
	it('selects message stdin, pins the worker, and isolates roots', async () => {
		const sandbox = new Rattle();
		expect(sandbox.stdinMode).toBe('streaming');
		expect(sandbox.defaultExecutionLimits).toMatchObject({
			compileTimeoutMs: 300_000,
			maxWasmMemoryBytes: 836 * 1024 ** 2
		});
		expect(selectStdinTransport('RATTLE', { jspi: true, shared: false, service: false })).toBe(
			'message'
		);
		expect(editorDefaults.rattle).toContain('io::stdin()');
		expect(RATTLE_RUNTIME_MANIFEST.runtimes[0]).toMatchObject({
			runtimeId: 'RATTLE',
			workerLifetime: { mode: 'per-run' },
			capabilities: { stdin: 'streaming', abort: true }
		});
		expect(resolveRattleRuntimeAssetConfig({ rootUrl: '/demo' }, root)).toMatchObject({
			baseUrl: root,
			workerUrl: root + 'runner-worker.js?v=' + profile.workerReceipt.sha256
		});
		expect(
			resolveRattleRuntimeAssetConfig({ rattle: { baseUrl: '/custom' } }, root).baseUrl
		).toBe('https://example.org/custom/');
		expect(createRuntimeAssetsKey({ rattle: { baseUrl: '/a' } })).not.toEqual(
			createRuntimeAssetsKey({ rattle: { baseUrl: '/b' } })
		);
		for (const baseUrl of [
			'file:///tmp',
			'https://user@example.org',
			'https://example.org/?x',
			'https://example.org/#x'
		])
			expect(() => resolveRattleRuntimeAssetConfig({ rattle: { baseUrl } }, root)).toThrow();
		await sandbox.dispose();
	});

	it('requires JSPI and enough memory before fetching the toolchain', async () => {
		const fetch = vi.fn();
		vi.stubGlobal(
			'WebAssembly',
			Object.create(WebAssembly, { promising: { value: undefined } })
		);
		await expect(preflightRattleRuntimeAssets(root, { limits, fetch })).rejects.toThrow(/JSPI/);
		await expect(
			preflightRattleRuntimeAssets(root, {
				fetch,
				limits: { ...limits, maxWasmMemoryBytes: RATTLE_MEMORY_BYTES - 1 }
			})
		).rejects.toMatchObject({ code: 'resource-limit', resource: 'wasm-memory' });
		await expect(
			preflightRattleRuntimeAssets(root, {
				fetch,
				limits: { ...limits, maxAssetBytes: 1 }
			})
		).rejects.toMatchObject({ code: 'asset-too-large' });
		expect(fetch).not.toHaveBeenCalled();
	});

	it('rejects altered deliveries from both the pinned external kernel and local root', async () => {
		vi.stubGlobal(
			'WebAssembly',
			Object.create(WebAssembly, {
				promising: { value: () => {} },
				Suspending: { value: () => {} }
			})
		);
		const urls = new Set<string>();
		const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
			urls.add(String(url));
			expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' });
			const response = new Response(new Uint8Array(10), {
				headers: { 'content-type': 'application/octet-stream' }
			});
			Object.defineProperty(response, 'url', { value: String(url) });
			return response;
		});
		await expect(preflightRattleRuntimeAssets(root, { limits, fetch })).rejects.toMatchObject({
			code: 'asset-integrity'
		});
		expect(urls.has(profile.kernel.url)).toBe(true);
		expect([...urls].some((url) => url.startsWith(root + 'cpu.wasm.gz.bin?v='))).toBe(true);
	});
});
