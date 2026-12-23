import { supportsBlobWorkers } from './blob-worker-support.js';
import {
	createLockedRuntimeAssetUrls,
	loadLockedRuntimeAsset,
	type LockedRuntimeAssetOptions
} from './locked-runtime-asset.js';
import { resolveRuntimeAssetCacheOptions } from './persistent-asset-cache.js';

export interface LockedRuntimeWorker {
	/** Blob URL of the Worker script. */
	readonly url: string;
	/** Release every Blob URL. Call it when no Worker uses them any more. */
	dispose(): void;
}

/**
 * Runs before a runtime's own Worker script. The script then sees its release URL as
 * `location`, and requests for the supplied files read their Blob URLs instead of the network.
 * A `.gz` request for a supplied file receives the decompressed body, as it does from a host
 * that sends `Content-Encoding: gzip`.
 */
export function lockedRuntimeWorkerPrelude(scriptUrl: string, assets: ReadonlyMap<string, string>) {
	const literal = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');
	return `(()=>{const assets=new Map(${literal([...assets])});const location=new URL(${literal(scriptUrl)});
Object.defineProperty(self,'location',{configurable:true,enumerable:true,value:location});
const absolute=(url)=>{try{return new URL(url,location).href}catch{return String(url)}};
const find=(url)=>{const href=absolute(url);return assets.get(href)??assets.get(href.replace(/\\.gz(?=$|\\?)/u,''))};
const nativeFetch=self.fetch.bind(self);
self.fetch=async(input,init)=>{const request=input instanceof Request?input:undefined;
const asset=/^get$/iu.test(init?.method??request?.method??'GET')?find(request?.url??input):undefined;
if(!asset)return nativeFetch(request??absolute(input),init);
const {body,headers}=await nativeFetch(asset,{signal:init?.signal??request?.signal});
return new Response(body,{status:200,headers});};
const open=XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(method,url,...rest){
return open.call(this,method,(/^get$/iu.test(method)?find(url):undefined)??absolute(url),...rest)};
const load=self.importScripts;
if(typeof load==='function')self.importScripts=(...urls)=>load.apply(self,urls.map((url)=>find(url)??absolute(url)));
})();`;
}

/** Put the prelude in front of a Worker script without disabling its strict-mode directive. */
function lockedRuntimeWorkerSource(
	source: string,
	scriptUrl: string,
	assets: ReadonlyMap<string, string>
) {
	const directive = /^\s*(?:'use strict'|"use strict");?/u.exec(source)?.[0] ?? '';
	return `${directive}${lockedRuntimeWorkerPrelude(scriptUrl, assets)}${source.slice(directive.length)}\n//# sourceURL=${scriptUrl}`;
}

/**
 * Prepare a pinned Worker script and the files that it downloads at startup from the
 * persistent cache. A nested Worker, `importScripts()` and synchronous requests cannot consult
 * the cache themselves. The result is `undefined` when the script is not available from the
 * bundled release or a content security policy forbids Blob Workers; the caller then starts the
 * original URL.
 */
export async function createLockedRuntimeWorker(
	scriptUrl: string,
	assetUrls: readonly string[],
	options: LockedRuntimeAssetOptions
): Promise<LockedRuntimeWorker | undefined> {
	if (
		typeof URL.createObjectURL !== 'function' ||
		!resolveRuntimeAssetCacheOptions(options.persistentCache).enabled ||
		!(await supportsBlobWorkers())
	)
		return undefined;
	const [script, assets] = await Promise.all([
		loadLockedRuntimeAsset(scriptUrl, options),
		createLockedRuntimeAssetUrls(assetUrls, options)
	]);
	const revoke = () => {
		for (const url of assets.values()) URL.revokeObjectURL(url);
	};
	if (!script) {
		revoke();
		return undefined;
	}
	const source = lockedRuntimeWorkerSource(
		new TextDecoder().decode(script.bytes),
		scriptUrl,
		assets
	);
	const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
	return {
		url,
		dispose() {
			URL.revokeObjectURL(url);
			revoke();
		}
	};
}

/**
 * Run `start` so that a Worker it constructs from `scriptUrl` uses the prepared script. Runtime
 * modules such as webR construct their Worker themselves, or download its script first when the
 * assets have another origin.
 */
export async function withLockedRuntimeWorker<T>(
	scriptUrl: string | undefined,
	worker: Pick<LockedRuntimeWorker, 'url'> | undefined,
	start: () => Promise<T>
): Promise<T> {
	if (!worker || !(await supportsBlobWorkers())) return await start();
	const NativeWorker = globalThis.Worker;
	const resolve = (url: string | URL) => (String(url) === scriptUrl ? worker.url : url);
	const requests = globalThis.XMLHttpRequest?.prototype;
	const open = requests?.open;
	const LockedWorker = class extends NativeWorker {
		constructor(url: string | URL, options?: WorkerOptions) {
			super(resolve(url), options);
		}
	};
	globalThis.Worker = LockedWorker;
	if (requests)
		requests.open = function (method: string, url: string | URL, ...rest: unknown[]) {
			return Reflect.apply(open, this, [method, resolve(url), ...rest]);
		};
	try {
		return await start();
	} finally {
		if (globalThis.Worker === LockedWorker) globalThis.Worker = NativeWorker;
		if (requests) requests.open = open;
	}
}
