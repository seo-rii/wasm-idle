import {
	createLockedRuntimeModuleUrl,
	createLockedRuntimeWorker,
	importLockedRuntimeModule,
	lockedRuntimeAssetUrl,
	type ImportLockedRuntimeModuleOptions,
	type LockedRuntimeWorker
} from '@wasm-idle/core';
import { installPersistentModuleAssetFetch, networkFetch } from './module-asset-fetch.js';
import { resolveLanguageToolPersistentOptions } from './persistent-assets.js';

/** Bundled release that this worker may read from the persistent cache. */
export function bundledRelease() {
	const { assetRoot, persistentCache } = resolveLanguageToolPersistentOptions();
	if (!assetRoot || !persistentCache.enabled) return undefined;
	return {
		assetRoot: assetRoot.endsWith('/') ? assetRoot : `${assetRoot}/`,
		persistentCache,
		fetch: networkFetch()
	};
}

function bundledModule(moduleUrl: string): ImportLockedRuntimeModuleOptions | undefined {
	const release = bundledRelease();
	if (!release) return undefined;
	const pinned = lockedRuntimeAssetUrl(new URL(moduleUrl, globalThis.location?.href));
	if (!pinned?.href.startsWith(release.assetRoot)) return undefined;
	const assetPrefix = pinned.href.slice(release.assetRoot.length).split('/')[0];
	return { assetPrefix, persistentCache: release.persistentCache, fetch: release.fetch };
}

/**
 * Import the runtime module that this language server worker owns. The module, its dependencies
 * and the files that it fetches come from the persistent cache when they belong to the bundled
 * release at the configured root. Any other module uses the native `import()`.
 */
export async function importLanguageToolModule<T>(moduleUrl: string): Promise<T> {
	installPersistentModuleAssetFetch(moduleUrl);
	const options = bundledModule(moduleUrl);
	if (options) return await importLockedRuntimeModule<T>(moduleUrl, options);
	return (await import(/* @vite-ignore */ moduleUrl)) as T;
}

/** Blob URL of a bundled release module, or `undefined` to load `moduleUrl` itself. */
export async function createLanguageToolModuleUrl(moduleUrl: string): Promise<string | undefined> {
	const options = bundledModule(moduleUrl);
	return options && (await createLockedRuntimeModuleUrl(moduleUrl, options));
}

/** Prepare a nested Worker of the bundled release, or `undefined` to start `workerUrl` itself. */
export async function createLanguageToolWorker(
	workerUrl: string,
	assetUrls: readonly string[]
): Promise<LockedRuntimeWorker | undefined> {
	const release = bundledRelease();
	return (
		release &&
		(await createLockedRuntimeWorker(workerUrl, assetUrls, release).catch(() => undefined))
	);
}
