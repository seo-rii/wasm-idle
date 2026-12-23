import { loadLockedRuntimeAsset, type LockedRuntimeAssetOptions } from './locked-runtime-asset.js';
import { createLockedRuntimeWorker, type LockedRuntimeWorker } from './locked-runtime-worker.js';

export interface LockedOctaveWorkerOptions extends Pick<
	LockedRuntimeAssetOptions,
	'persistentCache' | 'signal' | 'fetch' | 'lookup'
> {
	workerUrl: string;
	/** Directory of the runtime files that the manifest names. */
	baseUrl: string;
	manifestUrl: string;
}

/**
 * Prepare the Octave Worker with its interpreter from the persistent cache.
 *
 * Octave opens its 1,100 library files with synchronous requests when a program first uses
 * them. They stay network requests: which files a program needs is not known at startup.
 */
export async function createLockedOctaveWorker({
	workerUrl,
	baseUrl,
	manifestUrl,
	...cache
}: LockedOctaveWorkerOptions): Promise<LockedRuntimeWorker | undefined> {
	const options = { ...cache, assetRoot: new URL('./', workerUrl), assetPrefix: 'wasm-octave' };
	const manifest = await loadLockedRuntimeAsset(manifestUrl, options);
	if (!manifest) return undefined;
	const { fingerprint, entryScript, entryWasm } = JSON.parse(
		new TextDecoder().decode(manifest.bytes)
	) as Record<'fingerprint' | 'entryScript' | 'entryWasm', string>;
	const files = [entryScript, entryWasm].map((path) => {
		const url = new URL(path, baseUrl);
		url.searchParams.set('v', fingerprint);
		return url.href;
	});
	return await createLockedRuntimeWorker(workerUrl, [manifestUrl, ...files], options);
}
