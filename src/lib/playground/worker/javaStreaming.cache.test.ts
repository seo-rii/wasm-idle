// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const wasm = vi.hoisted(() => new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
const storage = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock('@wasm-idle/core', async (original) => {
	const { createHash } = await import('node:crypto');
	const actual = await original<typeof import('@wasm-idle/core')>();
	return {
		...actual,
		readPersistentRuntimeAsset: storage.read,
		writePersistentRuntimeAsset: storage.write,
		TEAVM_RUNTIME_ASSET_RECEIPTS: {
			...actual.TEAVM_RUNTIME_ASSET_RECEIPTS,
			'compiler.wasm': {
				bytes: wasm.byteLength,
				sha256: createHash('sha256').update(wasm).digest('hex')
			}
		}
	};
});

const network = vi.fn(async () => new Response(wasm.slice()));
const persistentCache = { enabled: true };
const url = 'https://assets.test/teavm/compiler.wasm';
let load: typeof import('./javaStreaming').loadStreamingJavaCompiler;

beforeEach(async () => {
	vi.resetModules();
	vi.stubGlobal('fetch', network);
	({ loadStreamingJavaCompiler: load } = await import('./javaStreaming'));
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetAllMocks();
	network.mockImplementation(async () => new Response(wasm.slice()));
});

describe('streamed Java compiler cache', () => {
	it('stores a verified download and compiles the next session from it', async () => {
		storage.write.mockResolvedValue(true);
		expect(
			await load('https://assets.test/teavm/', wasm.byteLength, persistentCache)
		).toBeInstanceOf(WebAssembly.Module);
		expect(storage.write).toHaveBeenCalledWith({
			identity: expect.objectContaining({ url, bytes: wasm.byteLength }),
			cache: persistentCache,
			bytes: wasm
		});
		storage.read.mockResolvedValue(wasm.slice());
		expect(
			await load('https://assets.test/teavm/', wasm.byteLength, persistentCache)
		).toBeInstanceOf(WebAssembly.Module);
		expect(network).toHaveBeenCalledOnce();
		expect(storage.write).toHaveBeenCalledOnce();
	});

	it('does not depend on storage and never stores a wrong body', async () => {
		storage.write.mockRejectedValue(new Error('quota'));
		expect(
			await load('https://assets.test/teavm/', wasm.byteLength, persistentCache)
		).toBeInstanceOf(WebAssembly.Module);
		storage.write.mockClear();
		network.mockResolvedValueOnce(new Response(new Uint8Array(wasm.byteLength)));
		await expect(
			load('https://assets.test/teavm/', wasm.byteLength, persistentCache)
		).rejects.toThrow();
		expect(storage.write).not.toHaveBeenCalled();
	});
});
