import {
	loadLockedRuntimeAsset,
	lockedRuntimeAssetUrl,
	type LockedRuntimeAssetOptions
} from './locked-runtime-asset.js';
import {
	resolveRuntimeAssetCacheOptions,
	type RuntimeAssetCacheOptions
} from './persistent-asset-cache.js';

/**
 * Source ranges of one pinned ES module that depend on its URL, in ascending order.
 * `[start, end]` is `import.meta`, `[start, end, path]` is a static specifier with its quotes,
 * and `[start, end, path, 1]` is `import(` with its literal specifier. Paths are lock paths.
 */
export type RuntimeModuleEdit = readonly [start: number, end: number, path?: string, dynamic?: 1];

export interface RuntimeModuleGraphNode {
	/** The ranges apply only to these exact bytes. */
	readonly sha256: string;
	readonly edits: readonly RuntimeModuleEdit[];
}

export type RuntimeModuleGraph = Readonly<Record<string, RuntimeModuleGraphNode>>;

export interface ImportLockedRuntimeModuleOptions extends Pick<
	LockedRuntimeAssetOptions,
	'fetch' | 'lookup'
> {
	/** Top-level release directory that contains the module, for example `wasm-php`. */
	assetPrefix: string;
	persistentCache?: RuntimeAssetCacheOptions;
	graph?: RuntimeModuleGraph;
	/** Accept only this module body, for a caller that has its own receipt for the module. */
	sha256?: string;
	/** Evaluates a module URL. The default is the native `import()`. */
	importModule?: (url: string) => Promise<unknown>;
}

const DYNAMIC_IMPORT = Symbol.for('wasm-idle.locked-runtime-import');

/** Dynamic imports of pinned modules in this realm, by the URL that the module would request. */
const dynamicImports = new Map<string, () => Promise<unknown>>();
/** Blob URLs of prepared modules, by their release URL. Sharing them keeps one instance each. */
const moduleUrls = new Map<string, Promise<string>>();

const nativeImport = (url: string): Promise<unknown> => import(/* @vite-ignore */ url);

function moduleSource(
	source: string,
	href: string,
	edits: readonly RuntimeModuleEdit[],
	resolve: (path: string, dynamic: boolean) => string
) {
	let result = '';
	let offset = 0;
	for (const [start, end, path, dynamic] of edits) {
		result += source.slice(offset, start);
		if (path === undefined) {
			const url = JSON.stringify(href);
			result += `({url:${url},resolve:(s)=>new URL(s,${url}).href})`;
		} else if (dynamic) {
			result += `globalThis[Symbol.for(${JSON.stringify(DYNAMIC_IMPORT.description)})](${JSON.stringify(resolve(path, true))}`;
		} else result += JSON.stringify(resolve(path, false));
		offset = end;
	}
	return `${result}${source.slice(offset)}\n//# sourceURL=${href}`;
}

/**
 * Import a pinned ES module of the bundled release from the persistent cache.
 *
 * A native `import()` never consults the cache, so its module graph is downloaded again
 * whenever the browser's HTTP cache has no copy. This verifies the same files against the
 * release lock and imports them from Blob URLs. Module URLs outside the bundled release, a
 * disabled cache, a mismatch or a policy that forbids Blob modules use the native import.
 */
export async function importLockedRuntimeModule<T>(
	moduleUrl: string,
	options: ImportLockedRuntimeModuleOptions
): Promise<T> {
	const importModule = options.importModule ?? nativeImport;
	const cached = await createLockedRuntimeModuleUrl(moduleUrl, options);
	if (cached) {
		try {
			return (await importModule(cached)) as T;
		} catch {
			// Content security policies may allow the runtime origin but not blob: modules.
			// A module that fails to evaluate reports the same error from its own URL.
		}
	}
	return (await importModule(moduleUrl)) as T;
}

/** URL of a file next to a runtime module, or `undefined` for a `blob:` or `data:` module. */
export function runtimeModuleSiblingUrl(path: string, moduleUrl: string): string | undefined {
	try {
		return new URL(path, new URL(moduleUrl, globalThis.location?.href)).href;
	} catch {
		return undefined;
	}
}

/**
 * Prepare a pinned ES module and its static imports as Blob URLs, and return the URL of the
 * module. A module Worker can start from it as well, if the module has no dynamic imports. The
 * result is `undefined` when the module is not available from the bundled release. The URL stays
 * valid for as long as this realm exists.
 */
export async function createLockedRuntimeModuleUrl(
	moduleUrl: string,
	options: ImportLockedRuntimeModuleOptions
): Promise<string | undefined> {
	return await prepareLockedRuntimeModule(
		moduleUrl,
		options,
		options.importModule ?? nativeImport
	).catch(() => undefined);
}

async function prepareLockedRuntimeModule(
	moduleUrl: string,
	options: ImportLockedRuntimeModuleOptions,
	importModule: (url: string) => Promise<unknown>
): Promise<string | undefined> {
	const persistentCache = resolveRuntimeAssetCacheOptions(options.persistentCache);
	if (!persistentCache.enabled || typeof URL.createObjectURL !== 'function') return undefined;
	const entryUrl = new URL(moduleUrl, globalThis.location?.href);
	const pinned = lockedRuntimeAssetUrl(entryUrl);
	if (!pinned || !/^https?:$/u.test(pinned.protocol)) return undefined;
	const graph =
		options.graph ?? (await import('./runtime-module-graph.generated.js')).RUNTIME_MODULE_GRAPH;
	const prefix = `${options.assetPrefix}/`;
	const entry = Object.keys(graph)
		.filter(
			(path) =>
				path.startsWith(prefix) && pinned.pathname.endsWith(`/${path.slice(prefix.length)}`)
		)
		.sort((a, b) => b.length - a.length)[0];
	if (!entry || (options.sha256 !== undefined && options.sha256 !== graph[entry].sha256))
		return undefined;
	const assetRoot = new URL(pinned);
	assetRoot.pathname = pinned.pathname.slice(0, prefix.length - entry.length);
	const hrefOf = (path: string) =>
		path === entry ? entryUrl.href : new URL(path.slice(prefix.length), assetRoot).href;

	const prepare = (path: string): Promise<string> => {
		const href = hrefOf(path);
		const existing = moduleUrls.get(href);
		if (existing) return existing;
		const pending = (async () => {
			const node = graph[path];
			if (!node) throw new Error(`Runtime module graph does not contain ${path}`);
			const loading = loadLockedRuntimeAsset(href, {
				assetRoot,
				assetPrefix: options.assetPrefix,
				persistentCache,
				fetch: options.fetch,
				lookup: options.lookup
			});
			const dependencies = new Map(
				await Promise.all(
					[
						...new Set(
							node.edits.flatMap(([, , target, dynamic]) =>
								target !== undefined && !dynamic ? [target] : []
							)
						)
					].map(async (target) => [target, await prepare(target)] as const)
				)
			);
			const asset = await loading;
			if (asset?.sha256 !== node.sha256)
				throw new Error(`Runtime module ${path} is not the pinned release file`);
			const source = moduleSource(
				new TextDecoder().decode(asset.bytes),
				href,
				node.edits,
				(target, dynamic) => {
					if (!dynamic) return dependencies.get(target)!;
					const targetUrl = hrefOf(target);
					dynamicImports.set(targetUrl, async () => {
						const url = await prepare(target).catch(() => targetUrl);
						return await importModule(url);
					});
					return targetUrl;
				}
			);
			// Modules imported later may still link against this URL, so it lives as long as
			// the runtime's Worker.
			return URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
		})();
		moduleUrls.set(href, pending);
		pending.catch(() => {
			if (moduleUrls.get(href) === pending) moduleUrls.delete(href);
		});
		return pending;
	};
	(globalThis as Record<symbol, unknown>)[DYNAMIC_IMPORT] = (url: string) =>
		dynamicImports.get(url)?.() ?? importModule(url);
	return await prepare(entry);
}
