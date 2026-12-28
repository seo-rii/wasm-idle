// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createRuntimeAssetsKey, resolveExecutionLimits } from '@wasm-idle/core';
import { selectStdinTransport } from '../../routes/language-registry';
import Blood from './blood';
import {
	BLOOD_MEMORY_BYTES,
	BLOOD_RUNTIME_MANIFEST,
	preflightBloodRuntimeAssets,
	resolveBloodRuntimeAssetConfig
} from './bloodAssets';
import { WASM_BLOOD_PROFILE as profile } from './wasmBloodVersion';

const root = 'https://example.org/demo/wasm-blood/';
const clang = 'https://example.org/demo/clang/';
const limits = resolveExecutionLimits({ maxWasmMemoryBytes: BLOOD_MEMORY_BYTES });

describe('Blood browser adapter', () => {
	it('streams stdin through every transport and starts a fresh worker per run', async () => {
		const sandbox = new Blood();
		expect(sandbox.stdinMode).toBe('streaming');
		for (const [available, transport] of [
			[{ jspi: true, shared: true, service: true }, 'message'],
			[{ jspi: false, shared: true, service: true }, 'shared'],
			[{ jspi: false, shared: false, service: true }, 'service']
		] as const)
			expect(selectStdinTransport('BLOOD', available)).toBe(transport);
		expect(BLOOD_RUNTIME_MANIFEST.runtimes[0]).toMatchObject({
			runtimeId: 'BLOOD',
			workerLifetime: { mode: 'per-run' },
			capabilities: { stdin: 'streaming', workspace: true, abort: true }
		});
		await sandbox.dispose();
	});

	it('resolves its own assets and the shared Clang directory', () => {
		expect(resolveBloodRuntimeAssetConfig({ rootUrl: '/demo' }, root)).toMatchObject({
			baseUrl: root,
			workerUrl: `${root}runner-worker.js?v=${profile.workerReceipt.sha256}`,
			preflightKey: clang
		});
		expect(
			resolveBloodRuntimeAssetConfig(
				{
					rootUrl: '/demo',
					blood: { baseUrl: '/custom' },
					clang: { baseUrl: '/llvm' }
				},
				root
			)
		).toMatchObject({
			baseUrl: 'https://example.org/custom/',
			preflightKey: 'https://example.org/llvm/'
		});
		expect(createRuntimeAssetsKey({ blood: { baseUrl: '/a' } })).not.toEqual(
			createRuntimeAssetsKey({ blood: { baseUrl: '/b' } })
		);
		for (const baseUrl of [
			'file:///tmp',
			'https://user@example.org',
			'https://example.org/?x',
			'https://example.org/#x'
		])
			expect(() => resolveBloodRuntimeAssetConfig({ blood: { baseUrl } }, root)).toThrow();
	});

	it('checks the limits before it fetches the toolchain', async () => {
		const fetch = vi.fn();
		await expect(
			preflightBloodRuntimeAssets(root, clang, {
				fetch,
				limits: { ...limits, maxWasmMemoryBytes: BLOOD_MEMORY_BYTES - 1 }
			})
		).rejects.toMatchObject({ code: 'resource-limit', resource: 'wasm-memory' });
		await expect(
			preflightBloodRuntimeAssets(root, clang, {
				fetch,
				limits: { ...limits, maxAssetBytes: 1 }
			})
		).rejects.toMatchObject({ code: 'asset-too-large' });
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each([
		['Clang', clang],
		['Blood', root]
	])('rejects altered %s deliveries', async (_name, altered) => {
		const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
			// Leave the other download pending, so the rejection comes from the altered one.
			if (!String(url).startsWith(altered))
				return new Promise<Response>((_resolve, reject) =>
					init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
				);
			const response = new Response(new Uint8Array(10), {
				headers: { 'content-type': 'application/octet-stream' }
			});
			Object.defineProperty(response, 'url', { value: String(url) });
			return response;
		});
		await expect(
			preflightBloodRuntimeAssets(root, clang, { limits, fetch })
		).rejects.toMatchObject({ code: 'asset-integrity' });
	});
});
