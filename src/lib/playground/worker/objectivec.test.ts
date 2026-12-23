import { beforeEach, describe, expect, it, vi } from 'vitest';

const installObjectiveCWorker = vi.fn();
const configureWorkerRuntimeAssets = vi.fn();
const handleWorkerAssetMessage = vi.fn();
const waitForBufferedStdin = vi.fn();
const verifyRuntimeAssetIntegrity = vi.fn();
const loadLockedRuntimeAsset = vi.fn();

vi.mock('@wasm-idle/llvm-core/objective-c', () => ({ installObjectiveCWorker }));
vi.mock('$lib/playground/worker/assets', () => ({
	configureWorkerRuntimeAssets,
	handleWorkerAssetMessage
}));
vi.mock('$lib/playground/stdinBuffer', () => ({ waitForBufferedStdin }));
vi.mock('@wasm-idle/core', () => ({ loadLockedRuntimeAsset, verifyRuntimeAssetIntegrity }));

describe('Objective-C worker adapter', () => {
	beforeEach(() => {
		vi.resetModules();
		installObjectiveCWorker.mockClear();
		(globalThis as any).self = globalThis;
	});

	it('installs the llvm-core worker runtime with wasm-idle asset and stdin hooks', async () => {
		await import('./objectivec');

		expect(installObjectiveCWorker).toHaveBeenCalledOnce();
		expect(installObjectiveCWorker).toHaveBeenCalledWith(globalThis, {
			configureRuntimeAssets: configureWorkerRuntimeAssets,
			handleAssetMessage: handleWorkerAssetMessage,
			waitForStdin: waitForBufferedStdin,
			verifyRuntimeAssetIntegrity,
			loadCachedAsset: expect.any(Function)
		});
	});

	it('supplies pinned Objective-C libraries from the persistent cache', async () => {
		await import('./objectivec');
		const { loadCachedAsset } = installObjectiveCWorker.mock.calls[0]![1];
		const url = 'https://assets.example/wasm-objectivec/libobjc.a';
		const bytes = Uint8Array.of(1, 2, 3);
		loadLockedRuntimeAsset.mockResolvedValueOnce({ bytes }).mockResolvedValueOnce(undefined);

		const persistentCache = { enabled: true };
		await expect(loadCachedAsset({ url, maxAssetBytes: 3, persistentCache })).resolves.toBe(
			bytes
		);
		expect(loadLockedRuntimeAsset).toHaveBeenCalledWith(url, {
			assetRoot: new URL('https://assets.example/wasm-objectivec/'),
			assetPrefix: 'wasm-objectivec',
			maxAssetBytes: 3,
			persistentCache
		});
		await expect(loadCachedAsset({ url, maxAssetBytes: 3 })).resolves.toBeUndefined();
	});
});
