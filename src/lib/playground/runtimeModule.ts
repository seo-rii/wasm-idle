import { importLockedRuntimeModule, type ImportLockedRuntimeModuleOptions } from '@wasm-idle/core';

/**
 * Import a hosted runtime module. With `cache`, the module and its dependencies come from the
 * persistent runtime cache when they are files of the bundled release.
 */
export async function importRuntimeModule<T>(
	moduleUrl: string,
	cache?: ImportLockedRuntimeModuleOptions
): Promise<T> {
	if (!moduleUrl) throw new Error('Runtime module URL is not configured.');
	if (cache) return await importLockedRuntimeModule<T>(moduleUrl, cache);
	return (await import(/* @vite-ignore */ moduleUrl)) as T;
}
