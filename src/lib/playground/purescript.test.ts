// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
	createRuntimeAssetsKey,
	normalizeLanguageId,
	isDeferredProgressLanguage,
	resolveExecutionLimits
} from '@wasm-idle/core';
import { editorDefaults } from '../../routes/editor-defaults';
import { normalizeRequestedLanguage, selectStdinTransport } from '../../routes/language-registry';
import PureScript from './purescript';
import { judgeInput } from '../../../scripts/runtime-workers/purescript-input.mjs';
import {
	PURESCRIPT_MEMORY_BYTES,
	PURESCRIPT_RUNTIME_MANIFEST,
	preflightPureScriptRuntimeAssets,
	resolvePureScriptRuntimeAssetConfig
} from './purescriptAssets';
import { WASM_PURESCRIPT_PROFILE as profile } from './wasmPureScriptVersion';

const root = 'https://example.org/demo/wasm-purescript/';
const limits = resolveExecutionLimits({ maxWasmMemoryBytes: PURESCRIPT_MEMORY_BYTES });

describe('PureScript browser adapter', () => {
	it('selects message stdin, pins the worker, and isolates roots', async () => {
		expect(normalizeLanguageId('purs')).toBe('PURESCRIPT');
		expect(normalizeRequestedLanguage('purs')).toBe('PURESCRIPT');
		expect(isDeferredProgressLanguage('purs')).toBe(true);
		const sandbox = new PureScript();
		expect(sandbox.stdinMode).toBe('streaming');
		expect(sandbox.defaultExecutionLimits).toMatchObject({
			compileTimeoutMs: 120_000,
			maxWasmMemoryBytes: 320 * 1024 ** 2
		});
		expect(
			selectStdinTransport('PURESCRIPT', { jspi: false, shared: false, service: false })
		).toBe('message');
		expect(editorDefaults.purescript).toContain('import Judge (readInt)');
		expect(PURESCRIPT_RUNTIME_MANIFEST.runtimes[0]).toMatchObject({
			runtimeId: 'PURESCRIPT',
			workerLifetime: { mode: 'per-run' },
			capabilities: { stdin: 'streaming', abort: true }
		});
		expect(resolvePureScriptRuntimeAssetConfig({ rootUrl: '/demo' }, root)).toMatchObject({
			baseUrl: root,
			workerUrl: root + 'runner-worker.js?v=' + profile.workerReceipt.sha256
		});
		expect(
			resolvePureScriptRuntimeAssetConfig({ purescript: { baseUrl: '/custom' } }, root)
				.baseUrl
		).toBe('https://example.org/custom/');
		expect(createRuntimeAssetsKey({ purescript: { baseUrl: '/a' } })).not.toEqual(
			createRuntimeAssetsKey({ purescript: { baseUrl: '/b' } })
		);
		for (const baseUrl of [
			'file:///tmp',
			'https://user@example.org',
			'https://example.org/?x',
			'https://example.org/#x'
		])
			expect(() =>
				resolvePureScriptRuntimeAssetConfig({ purescript: { baseUrl } }, root)
			).toThrow();
		await sandbox.dispose();
	});

	it('checks memory and asset limits before fetching the toolchain', async () => {
		const fetch = vi.fn();
		await expect(
			preflightPureScriptRuntimeAssets(root, {
				fetch,
				limits: { ...limits, maxWasmMemoryBytes: PURESCRIPT_MEMORY_BYTES - 1 }
			})
		).rejects.toMatchObject({ code: 'resource-limit', resource: 'wasm-memory' });
		await expect(
			preflightPureScriptRuntimeAssets(root, {
				fetch,
				limits: { ...limits, maxAssetBytes: 1 }
			})
		).rejects.toMatchObject({ code: 'asset-too-large' });
		expect(fetch).not.toHaveBeenCalled();
	});

	it('verifies size and digest before evaluating fetched assets', async () => {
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
		await expect(
			preflightPureScriptRuntimeAssets(root, { limits, fetch })
		).rejects.toMatchObject({
			code: 'asset-integrity'
		});
		expect([...urls].some((url) => url.startsWith(root + 'purs.wasm.gz.bin?v='))).toBe(true);
	});
});

describe('Judge stdin', () => {
	function input(...chunks: string[]) {
		return judgeInput(async () => chunks.shift() ?? null, 1024);
	}

	it('preserves Unicode, partial lines, empty lines and the final bare carriage return', async () => {
		const stream = input('한', '글\r', '\n\nlast', '\r');
		expect(await stream.readLine()).toBe('한글');
		expect(await stream.readLine()).toBe('');
		expect(await stream.readLine()).toBe('last\r');
		expect(await stream.readLine()).toBe('');
		expect(await stream.readAll()).toBe('');
	});

	it('consumes exactly one trailing delimiter per signed integer, including split CRLF', async () => {
		const stream = input(' \t-214748', '3648\r', '\n+2147483647\t', '  -0\r', '\n tail\n\n');
		expect(await stream.readInt()).toBe(-2147483648);
		expect(await stream.readInt()).toBe(2147483647);
		expect(await stream.readInt()).toBe(0);
		expect(await stream.readAll()).toBe(' tail\n\n');
		await expect(stream.readInt()).rejects.toThrow(/readInt/);
	});

	it('does not wait for EOF or consume the following line after an integer', async () => {
		const next = vi.fn().mockResolvedValueOnce('20 22\r').mockResolvedValueOnce('\nnext\n');
		const stream = judgeInput(next, 1024);
		expect(await stream.readInt()).toBe(20);
		expect(await stream.readInt()).toBe(22);
		expect(next).toHaveBeenCalledTimes(1);
		expect(await stream.readLine()).toBe('next');
	});

	it.each(['+', '-', '3.5', '12x', '0xF', '2147483648', '-2147483649', '12\u00a0', ''])(
		'rejects invalid decimal input %j',
		async (text) => {
			await expect(input(text).readInt()).rejects.toThrow(/readInt/);
		}
	);

	it('bounds the cumulative UTF-8 bytes of streamed input', async () => {
		const chunks = ['한', '글'];
		const stream = judgeInput(async () => chunks.shift() ?? null, 5);
		await expect(stream.readAll()).rejects.toThrow(/workspace limit/);
	});
});
