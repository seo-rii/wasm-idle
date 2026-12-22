// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => new Map<string, string>());
const loads = vi.hoisted(() => [] as string[]);
vi.mock('../../packages/core/src/locked-runtime-asset.js', async (original) => ({
	...(await original<typeof import('../../packages/core/src/locked-runtime-asset.js')>()),
	loadLockedRuntimeAsset: async (url: string) => {
		loads.push(url);
		const source = files.get(new URL(url).pathname);
		if (source === undefined) return undefined;
		return {
			bytes: new TextEncoder().encode(source),
			sha256: createHash('sha256').update(source).digest('hex'),
			mediaType: 'text/javascript'
		};
	}
}));
import {
	createLockedRuntimeModuleUrl,
	importLockedRuntimeModule,
	runtimeModuleSiblingUrl
} from '../../packages/core/src/locked-runtime-module.js';
import {
	RUNTIME_MODULE_ENTRIES,
	createRuntimeModuleGraph
} from '../../scripts/generate-runtime-module-graph.mjs';
import { RUNTIME_ASSET_LOCK } from '../../packages/core/src/runtime-asset-lock.generated.js';
import { RUNTIME_MODULE_GRAPH } from '../../packages/core/src/runtime-module-graph.generated.js';

const sources: Record<string, string> = {
	'wasm-x/index.js': `import { name } from './lib/name.js';
export { name };
export const wasm = new URL('./x.wasm', import.meta.url).href;
export const later = () => import('./lib/later.js');`,
	'wasm-x/lib/name.js': `export const name = 'pinned';`,
	'wasm-x/lib/later.js': `import { name } from './name.js';
export const text = name + ' ' + import.meta.url;`
};
let release = 0;
let root = '';
const readSource = async (path: string) => Buffer.from(sources[path]);
/** The prepared Blob URLs, as data: URLs that Node.js can import. */
const importModule = vi.fn((url: string) => import(/* @vite-ignore */ url));

beforeEach(() => {
	// Prepared modules live as long as the realm, so each test uses its own release URL.
	root = `https://app.test/release-${++release}/`;
	files.clear();
	for (const [path, source] of Object.entries(sources))
		files.set(`/release-${release}/${path}`, source);
	loads.length = 0;
	importModule.mockClear();
	vi.stubGlobal(
		'Blob',
		class {
			constructor(readonly parts: string[]) {}
		}
	);
	vi.spyOn(URL, 'createObjectURL').mockImplementation(
		(blob) =>
			`data:text/javascript,${encodeURIComponent((blob as unknown as { parts: string[] }).parts.join(''))}`
	);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const options = async () => ({
	assetPrefix: 'wasm-x',
	persistentCache: { enabled: true },
	graph: (await createRuntimeModuleGraph(readSource, ['wasm-x/index.js'])) as never,
	importModule
});

describe('locked runtime modules', () => {
	it('imports a pinned module graph and keeps its release URLs', async () => {
		const module = await importLockedRuntimeModule<any>(
			`${root}wasm-x/index.js?v=7`,
			await options()
		);
		expect(module.name).toBe('pinned');
		expect(module.wasm).toBe(`${root}wasm-x/x.wasm`);
		expect(loads.toSorted()).toEqual([
			`${root}wasm-x/index.js?v=7`,
			`${root}wasm-x/lib/name.js`
		]);
		// A dynamic import is prepared when the module asks for it, and shares its dependency.
		expect((await module.later()).text).toBe(`pinned ${root}wasm-x/lib/later.js`);
		expect(loads).toHaveLength(3);
		expect(importModule.mock.calls.every(([url]) => url.startsWith('data:'))).toBe(true);
	});

	it('uses the native import for a module that is not the pinned release', async () => {
		importModule.mockImplementation(async (url: string) => ({ url }));
		files.set(`/release-${release}/wasm-x/lib/name.js`, `export const name = 'rebuilt';`);
		const url = `${root}wasm-x/index.js`;
		expect(await importLockedRuntimeModule(url, await options())).toEqual({ url });
		const other = `${root}custom/other.js`;
		expect(await importLockedRuntimeModule(other, await options())).toEqual({ url: other });
		loads.length = 0;
		expect(
			await importLockedRuntimeModule(url, {
				...(await options()),
				persistentCache: { enabled: false }
			})
		).toEqual({ url });
		expect(loads).toEqual([]);
	});

	it('uses the native import when a policy forbids Blob modules', async () => {
		importModule.mockImplementation(async (url: string) => {
			if (url.startsWith('data:')) throw new TypeError('blocked by content security policy');
			return { url };
		});
		const url = `${root}wasm-x/index.js`;
		expect(await importLockedRuntimeModule(url, await options())).toEqual({ url });
	});

	it('requires the body that the caller has a receipt for', async () => {
		const url = `${root}wasm-x/index.js`;
		const shared = await options();
		expect(
			await createLockedRuntimeModuleUrl(url, { ...shared, sha256: '0'.repeat(64) })
		).toBeUndefined();
		expect(loads).toEqual([]);
		const sha256 = createHash('sha256').update(sources['wasm-x/index.js']).digest('hex');
		expect(await createLockedRuntimeModuleUrl(url, { ...shared, sha256 })).toMatch(/^data:/u);
	});

	it('resolves files next to hosted modules only', () => {
		expect(runtimeModuleSiblingUrl('./worker.js', 'https://app.test/x/index.js?v=1')).toBe(
			'https://app.test/x/worker.js'
		);
		expect(runtimeModuleSiblingUrl('./worker.js', 'data:text/javascript,')).toBeUndefined();
	});

	it('describes the module bodies of the release lock', () => {
		for (const entry of RUNTIME_MODULE_ENTRIES)
			expect(RUNTIME_MODULE_GRAPH).toHaveProperty([entry]);
		for (const [path, node] of Object.entries(RUNTIME_MODULE_GRAPH)) {
			expect(RUNTIME_ASSET_LOCK.assets[path]?.sha256, path).toBe(node.sha256);
			for (const [, , target] of node.edits)
				if (target !== undefined) expect(RUNTIME_MODULE_GRAPH).toHaveProperty([target]);
		}
	});
});
