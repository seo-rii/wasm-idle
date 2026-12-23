import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ readBuffer: vi.fn(), addFile: vi.fn() }));
vi.mock('../../core/src/wasm.js', async (original) => ({
	...(await original<typeof import('../../core/src/wasm.js')>()),
	readBuffer: mocks.readBuffer
}));
vi.mock('../../clang/src/index.js', async (original) => ({
	...(await original<typeof import('../../clang/src/index.js')>()),
	loadRuntimeManifest: async () => ({}),
	BrowserClangRuntime: class {
		ready = Promise.resolve();
		memfs = { addFile: mocks.addFile, addDirectory: () => {} };
	}
}));
import { installObjectiveCWorker, type ObjectiveCWorkerScope } from '../src/index.js';

const file = new TextEncoder().encode('{}');
const receipt = { bytes: file.byteLength, sha256: 'a'.repeat(64) };
const url = (name: string) => `https://cdn.test/${name}`;

async function load(loadCachedAsset: (request: any) => Promise<Uint8Array | undefined>) {
	const verifyRuntimeAssetIntegrity = vi.fn(async (_request: any) => undefined);
	const scope: ObjectiveCWorkerScope = { onmessage: null, postMessage: vi.fn() };
	installObjectiveCWorker(scope, {
		configureRuntimeAssets: vi.fn(),
		handleAssetMessage: vi.fn(() => false),
		waitForStdin: vi.fn(() => null),
		verifyRuntimeAssetIntegrity,
		loadCachedAsset
	});
	await scope.onmessage?.({
		data: {
			load: true,
			log: false,
			clangAssets: { baseUrl: 'https://cdn.test/clang/' },
			objectivecAssets: {
				libobjcUrl: url('libobjc.a'),
				headersUrl: url('headers.json'),
				libgnustepBaseUrl: url('libgnustep-base.a'),
				libgnustepBaseObjectUrl: url('libgnustep-base.o'),
				foundationHeadersUrl: url('foundation-headers.json'),
				libffiUrl: url('libffi.a'),
				integrity: Object.fromEntries(
					[
						'libobjc.a',
						'headers.json',
						'libgnustep-base.a',
						'libgnustep-base.o',
						'foundation-headers.json',
						'libffi.a'
					].map((name) => [name, receipt])
				),
				persistentCache: { enabled: true }
			}
		}
	});
	return { scope, verifyRuntimeAssetIntegrity };
}

afterEach(() => vi.clearAllMocks());

describe('Objective-C host cache', () => {
	it('verifies files from the host cache and downloads only the others', async () => {
		mocks.readBuffer.mockResolvedValue(file);
		const loadCachedAsset = vi.fn(async (request: { url: string }) =>
			request.url === url('libobjc.a') ? file : undefined
		);
		const { scope, verifyRuntimeAssetIntegrity } = await load(loadCachedAsset);
		expect(scope.postMessage).not.toHaveBeenCalledWith(
			expect.objectContaining({ error: expect.anything() })
		);
		expect(loadCachedAsset).toHaveBeenCalledWith({
			url: url('libobjc.a'),
			maxAssetBytes: file.byteLength,
			persistentCache: { enabled: true }
		});
		expect(mocks.readBuffer.mock.calls.map(([requested]) => requested)).toEqual([
			url('headers.json')
		]);
		expect(
			verifyRuntimeAssetIntegrity.mock.calls.map(([request]) => request.asset).sort()
		).toEqual(['headers.json', 'libobjc.a']);
		expect(mocks.addFile).toHaveBeenCalledWith('libobjc.a', file);
	});
});
