self.addEventListener('install', function () {
	self.skipWaiting();
});

// Content-addressed application code never changes at its URL. Keep it per Service Worker build
// so a revisit does not revalidate every module and worker chunk in import-depth round trips.
const immutableCachePrefix = 'wasm-idle-immutable-';
const immutableCacheName = `${immutableCachePrefix}${
	(self.location && new URL(self.location.href).searchParams.get('build')) || 'default'
}`;

self.addEventListener('activate', (event) => {
	event.waitUntil(
		Promise.all([self.clients.claim(), deleteStaleImmutableCaches()]).then(() => undefined)
	);
});

async function deleteStaleImmutableCaches() {
	try {
		if (typeof caches?.keys !== 'function') return;
		for (const name of await caches.keys()) {
			if (name.startsWith(immutableCachePrefix) && name !== immutableCacheName)
				await caches.delete(name);
		}
	} catch (e) {
		console.error(e);
	}
}

function isImmutableAppAsset(request, url) {
	if (request.method !== 'GET' || request.headers.has('range') || url.search) return false;
	const assetPath = relativePathInScope(url);
	return (
		assetPath !== null &&
		(assetPath.startsWith('_app/immutable/') ||
			/^container-app\/host\/[a-f0-9]{64}\//u.test(assetPath))
	);
}

async function matchImmutableAppAsset(request) {
	try {
		return (await (await caches.open(immutableCacheName)).match(request)) || null;
	} catch {
		// Unavailable storage only disables this shortcut.
		return null;
	}
}

async function storeImmutableAppAsset(request, response) {
	try {
		await (await caches.open(immutableCacheName)).put(request, response);
	} catch {
		// Quota or storage failures keep the ordinary network path.
	}
}

const precompressedExtension = /\.(br|brotli|gz|tgz|zip|zst)$/i;
const exactResponseUrlAssetPaths = new Set([
	'wasm-awk/goawk.wasm.gz.bin',
	'wasm-awk/runner-worker.v2.js',
	'wasm-awk/runtime-manifest.v2.json',
	'wasm-awk/wasm_exec.js',
	'wasm-tinygo/assets/upstream-binaryen-48916159e6bb29f4.wasm.gz.bin',
	'wasm-tinygo/assets/upstream-compile-worker-CbXtAM7H.js',
	'wasm-tinygo/assets/upstream-compile-worker-CjBUBLVc.js',
	'wasm-tinygo/assets/upstream-compile-worker-CtGm-AK6.js',
	'wasm-tinygo/assets/upstream-compile-worker-Dsn9Eg6C.js',
	'wasm-tinygo/upstream.js'
]);
const exactResponseUrlAssetReceipts = new Map([
	['wasm-rust/asset-url.js.bin', '0cfc9638ca814251f9ddf117a5cef1832a1ee1c5035226f6538cdf739c55772a'],
	['wasm-rust/browser-component-tools.js.bin', '9770d2fffb914557ec2728728271ce7c66794fd4e8b8e3f93c7a9cba4fa3bc9f'],
	['wasm-rust/browser-execution.js.bin', '2a64b8608d1b5c1507a228dfbc01b19b04a0927b1721783b23bdbe55da7a6d02'],
	['wasm-rust/browser-linker.js.bin', 'e01a93da60e7901416a57dfdbd71b299f92aa42382ded5371bf1a9ff8a33d009'],
	['wasm-rust/browser-stdin.js.bin', '940e152613c0f7a6fc2bdf0cfbee8ecb447e1e7208201ae972271322ce68e29b'],
	['wasm-rust/compiler-preload.js.bin', '8bcfe3a288fcd7f84196afbc6e6e5c591adae5f8e19f36168554401488d20e5f'],
	['wasm-rust/compiler-runtime.js.bin', '86f2b34128ce97c050f8c9245781b211e229073cef6a3ed4c6cfef92652902c7'],
	['wasm-rust/compiler-support.js.bin', '8933c8f043fb3dbee28d4f61d8a3ea16a372b2c833b1071a6531071388fed730'],
	['wasm-rust/compiler-worker.js.bin', 'dea0b8ea0af0b1f7886bf8880162f30f840a4179c2b8e641e351d409e949b253'],
	['wasm-rust/compiler.js.bin', '7d06674fee0bc0c5f7c49a911d2865316cba97ea1c5acdad44b25d0f2bca45eb'],
	['wasm-rust/cooperative-rustc.js.bin', '851ae2d4c28202117eb84ad973ae45c65483acd9326fff6fc3255e35814b2430'],
	['wasm-rust/index.js.bin', '4d3e122259c17411fcb356bdfb2c97996a84302a5742c487870d5cceeaad1d83'],
	['wasm-rust/module-worker.js.bin', '317eee43c55be3923ffc9630342deeac9ff1030abb2cb2d222e1036ca796b3fc'],
	['wasm-rust/retryable-failure-kind.js.bin', '32d49e791d1c35329e8aa8dc16cc372ee0c52ba8570c7488c7f7a5a99e1e003c'],
	['wasm-rust/runtime-asset-cache-service.js.bin', '10b01ffd98193be3e7506586fc8886f881b7a3459cbbbc4311b51e1485f4f917'],
	['wasm-rust/runtime-asset-cache.js.bin', '47d7369975b19ef51a0c85da30638b995c9c5ba40b6cabe2979ec2d2b7ba8fef'],
	['wasm-rust/runtime-asset-store.js.bin', '95278dcb0e836d460c657bffcd8ae429e7e8e0508e60665d377a69aaa27e10b4'],
	['wasm-rust/runtime-asset.js.bin', '5f09c428431e3f3226673b537fc1277ba71dc42bdaf2937e18275a8844e044f8'],
	['wasm-rust/runtime-delivery-budget.js.bin', '53958cfcfd2091408694825055e277f71057ec3c7d0cb7276b10262da19d8fda'],
	['wasm-rust/runtime-manifest.js.bin', 'b9737acf6e1768e83d74f6879f973a91972526b75d14be7eb31a02cfe4baf4ad'],
	['wasm-rust/rustc-module-service.js.bin', '61c6806aedef576cc38bbb2492122d036faf13996b21f69f60c7cd2960c06740'],
	['wasm-rust/rustc-module.js.bin', '81dee74032dd10187e9b576f2d2fe9291cee1ea6a829d0db37429dabd06c0d1e'],
	['wasm-rust/rustc-runtime.js.bin', '6b95fd597689897a91a68910de8573c5ef7e9d20928b0968224b37fbf174d104'],
	['wasm-rust/rustc-thread-worker.js.bin', '0b41ccb2c0053b860ac4297545e5f3ffcbb4a11525dfca6f495bd43b7e2a7bb6'],
	['wasm-rust/shared-workspace.js.bin', '3c2fc2ef6af3ae54274742aac504b6e7a4e45703817e69e11e3634a057a7af53'],
	['wasm-rust/thread-startup.js.bin', '2c407a04ed387991ff4c770d3ba8af6f493217ba48c57df381ab13909799e258'],
	['wasm-rust/thread-worker-budget.js.bin', '3e188eda32c36119716a85164da79451a3283574464db0bfbd8016363c5f5129'],
	['wasm-rust/vendor/browser_wasi_shim/debug.js.bin', 'a91848ee180529e2a60c05dfb9584cad19cd4e1c6f391fdb76a938bcae4c0328'],
	['wasm-rust/vendor/browser_wasi_shim/fd.js.bin', '9e82e1fc1bfd3e3573f64349dc42b4b624ed61d24e5c553f2bb4d041444f166c'],
	['wasm-rust/vendor/browser_wasi_shim/fs_mem.js.bin', '85dbc9e0ee784d9ff8b55452644e00bf7058e32355aab974f8b71d7d85772324'],
	['wasm-rust/vendor/browser_wasi_shim/fs_opfs.js.bin', '4b96aaeb5ac5986cf802cbf22b975c656682d22a38248160c96fc2ded5644869'],
	['wasm-rust/vendor/browser_wasi_shim/index.js.bin', '7e2fd52ee3f728bb0b1d6e449724e0f13e3d586bb25bde6e02a66366175b5605'],
	['wasm-rust/vendor/browser_wasi_shim/strace.js.bin', 'ece435d3784d928d02bff4d015b7cb686f8c06de8536ff9f8ebc38a8f403a3be'],
	['wasm-rust/vendor/browser_wasi_shim/wasi.js.bin', '168eb977a826f75ab0c39f9322f78cc58dbd5b233019ad1d6a7e940af8a7c4aa'],
	['wasm-rust/vendor/browser_wasi_shim/wasi_defs.js.bin', '0db0f42ba330749a7b05095ea1fd0ff63fd2b30e84cead30fe4c28359d15f194'],
	['wasm-rust/vendor/jco/obj/js-component-bindgen-component.js.gz.bin', '7b5f36771a9bbcb47576d45d00629c59e9046166e5c6b686a2e3b77f0058e612'],
	['wasm-rust/vendor/jco/obj/wasm-tools.js.gz.bin', '9bf222d2dfc2006ee0ffe2a79f5d0d15816f44938458e0e0f6eec4ba820b0ff0'],
	['wasm-rust/vendor/jco/src/browser.js.bin', '7d8d056dedc4327245520d7b3b2ce1930953f017fe0335902899e8aa5dbd3f8e'],
	['wasm-rust/vendor/preview2-shim/lib/browser/cli.js.bin', 'fc73e8c872db6e100522ae1b41c1b7ae5160ac97629610cae53eb2bc2d320266'],
	['wasm-rust/vendor/preview2-shim/lib/browser/clocks.js.bin', '3a44508f62ce3cd3fb2adbabf8cc70be0c3fd962bb0e77cbc8125b6d5bba3f35'],
	['wasm-rust/vendor/preview2-shim/lib/browser/config.js.bin', 'ef5271f78522c5ecb7fee3579f73f12a43e85874f6bfcb24d449d0d6e1c9e813'],
	['wasm-rust/vendor/preview2-shim/lib/browser/environment.js.bin', '6a755f21d705e98caede66bb86e5aa880deff71c1721c39a641a59d287123298'],
	['wasm-rust/vendor/preview2-shim/lib/browser/filesystem.js.bin', '083e8c1be5c4b11264c3be7e15477fc37894723a649445daeaabfb973460acc5'],
	['wasm-rust/vendor/preview2-shim/lib/browser/http.js.bin', '270e10d75628add4d96878b705dbf0ce3121648540c2c8df331796f809c7d84a'],
	['wasm-rust/vendor/preview2-shim/lib/browser/io.js.bin', 'c2429defe2de286efe7579c76e17a627d68846fb9c100260b1f5ea4ddb370096'],
	['wasm-rust/vendor/preview2-shim/lib/browser/random.js.bin', '10ca591c575a43051f205ef953861e2bcba3a917e1ffbb40d74c0bc6985c4eb2'],
	['wasm-rust/vendor/preview2-shim/lib/browser/sockets.js.bin', 'a9a6ba4c7847c8109924447d36ec3087d410237e0728832f1de14625d03969e3'],
	['wasm-rust/vendor/wasi-host.js.bin', '72c078917d66c4254a213d1ce7c0abb914b8a223961b17f0cb45c37e3455c4bc'],
	['wasm-rust/worker-status.js.bin', '8c345945f87eb1305fca69d4b99cca7a3df90a8f5b4ac334cd04e5d5b5be7041']
]);
const runtimeAssetAliases = [
	{
		from: 'wasm-tinygo/vendor/wasm-rust-runtime/',
		to: 'wasm-rust/runtime/'
	}
];
const dynamicModuleCacheName = 'wasm-idle-dynamic-modules-v1';
const dynamicModulePathPrefix = '__wasm_idle_dynamic_modules__/';
let compressedRuntimeAssetManifestPromise = null;
let compressedRuntimeAssetManifestMissRefreshAt = 0;
let layeredRuntimeAssetManifestPromise = null;
// A failed refresh keeps the last manifest that loaded, instead of replacing it with an empty one
// that would send compressed or layered assets to undeployed logical paths.
let lastCompressedRuntimeAssetManifest = null;
let lastLayeredRuntimeAssetManifest = null;
let layeredRuntimeAssetManifestLoadedAt = 0;
let layeredRuntimeAssetManifestMissRefreshAt = 0;
// Only retained, completed layers count against the LRU byte budget.
const decompressedLayerPromises = new Map();
const maxDecompressedLayerBytes = 64 * 1024 * 1024;
const maxDecompressedLayerCacheBytes = 64 * 1024 * 1024;
const layerLoadTimeoutMs = 30000;
let decompressedLayerCacheBytes = 0;
let layerDecompressionQueue = Promise.resolve();
let currentLayerKeys = new Set();
const runtimeAssetManifestMaxAgeMs = 5000;

function shouldPreserveExactResponseUrl(request, url) {
	const scopeUrl = new URL(self.registration.scope);
	const assetPath = url.pathname.startsWith(scopeUrl.pathname)
		? url.pathname.slice(scopeUrl.pathname.length)
		: '';
	const version = url.searchParams.get('v') || '';
	const exactReceipt = exactResponseUrlAssetReceipts.get(assetPath);
	const containerObject = /^container-app\/objects\/[a-f0-9]{64}\/(?:sdk\.wasm|bash\.webc(?:\.bin)?|busybox\.wasm|clang\.wasm\.gz\.bin|lld\.wasm\.gz\.bin|sysroot\.tar)$/.test(assetPath);
	return (
		request.method === 'GET' &&
		request.destination === '' &&
		request.credentials === 'omit' &&
		!request.headers.has('range') &&
		url.origin === scopeUrl.origin &&
		((containerObject && url.search === '') ||
			(!containerObject &&
				((exactReceipt !== undefined && version === exactReceipt) ||
					(exactReceipt === undefined &&
						exactResponseUrlAssetPaths.has(assetPath) &&
						/^[a-f0-9]{64}$/u.test(version))) &&
				url.search === `?v=${version}`))
	);
}

function relativePathInScope(url) {
	const scopeUrl = new URL(self.registration.scope);
	if (url.origin !== scopeUrl.origin || !url.pathname.startsWith(scopeUrl.pathname)) {
		return null;
	}
	return url.pathname.slice(scopeUrl.pathname.length);
}

async function compressedRuntimeAssetManifest(forceRefresh = false) {
	if (forceRefresh) compressedRuntimeAssetManifestPromise = null;
	if (!compressedRuntimeAssetManifestPromise) {
		compressedRuntimeAssetManifestPromise = fetch(
			new URL('compressed-runtime-assets.v1.json', self.registration.scope),
			{
				cache: 'no-cache'
			}
		)
			.then((response) => {
				if (!response.ok) throw new Error(`Compressed asset manifest ${response.status}`);
				return response.json();
			})
			.then(
				(manifest) =>
					(lastCompressedRuntimeAssetManifest = {
						assets: new Set(Array.isArray(manifest.assets) ? manifest.assets : []),
						sizes:
							manifest.sizes && typeof manifest.sizes === 'object' ? manifest.sizes : {}
					})
			)
			.catch(() => lastCompressedRuntimeAssetManifest ?? { assets: new Set(), sizes: {} });
	}
	return compressedRuntimeAssetManifestPromise;
}

async function layeredRuntimeAssetManifest(forceRefresh = false) {
	const now = Date.now();
	if (
		forceRefresh ||
		!layeredRuntimeAssetManifestPromise ||
		now - layeredRuntimeAssetManifestLoadedAt >= runtimeAssetManifestMaxAgeMs
	) {
		layeredRuntimeAssetManifestLoadedAt = now;
		layeredRuntimeAssetManifestPromise = fetch(
			new URL('layered-runtime-assets.v1.json', self.registration.scope),
			{
				cache: 'no-cache'
			}
		)
			.then((response) => {
				if (!response.ok) throw new Error(`Layered asset manifest ${response.status}`);
				return response.json();
			})
			.then((manifest) => {
				if (
					manifest?.schemaVersion !== 1 ||
					!manifest.assets ||
					typeof manifest.assets !== 'object' ||
					Array.isArray(manifest.assets) ||
					!manifest.layers ||
					typeof manifest.layers !== 'object' ||
					Array.isArray(manifest.layers)
				) {
					throw new Error('Layered asset manifest is invalid');
				}

				const assets = new Map();
				for (const [logicalPath, entry] of Object.entries(manifest.assets)) {
					if (
						!entry ||
						typeof entry !== 'object' ||
						typeof entry.layer !== 'string' ||
						!Object.prototype.hasOwnProperty.call(manifest.layers, entry.layer) ||
						!Number.isSafeInteger(entry.offset) ||
						entry.offset < 0 ||
						!Number.isSafeInteger(entry.length) ||
						entry.length < 0 ||
						!Number.isSafeInteger(entry.offset + entry.length)
					) {
						continue;
					}

					const layer = manifest.layers[entry.layer];
					let layerPath = entry.layer;
					let layerVersion = null;
					let layerLength = null;
					let layerCompressedLength = null;
					if (typeof layer === 'string') {
						layerPath = layer;
					} else if (layer && typeof layer === 'object') {
						if (typeof layer.path === 'string') layerPath = layer.path;
						if (/^[0-9a-f]{64}$/u.test(layer.sha256)) layerVersion = layer.sha256;
						if (Number.isSafeInteger(layer.length) && layer.length >= 0) {
							layerLength = layer.length;
						}
						if (Number.isSafeInteger(layer.compressedLength) && layer.compressedLength >= 0) {
							layerCompressedLength = layer.compressedLength;
						}
					}
					if (!layerPath || !layerVersion) continue;
					assets.set(logicalPath, {
						layerPath,
						layerVersion,
						layerLength,
						layerCompressedLength,
						offset: entry.offset,
						length: entry.length
					});
				}
				currentLayerKeys = new Set(
					Array.from(assets.values(), (asset) =>
						layerCacheKey(asset.layerPath, asset.layerVersion)
					)
				);
				for (const [key, entry] of decompressedLayerPromises) {
					if (!currentLayerKeys.has(key)) removeCachedLayer(key, entry);
				}
				return (lastLayeredRuntimeAssetManifest = { assets });
			})
			.catch(() => lastLayeredRuntimeAssetManifest ?? { assets: new Map() });
	}
	return layeredRuntimeAssetManifestPromise;
}

async function shouldTryCompressedRuntimeAsset(request, url) {
	if (request.method !== 'GET' && request.method !== 'HEAD') return false;
	if (request.headers.has('range')) return false;
	if (precompressedExtension.test(url.pathname)) return false;
	const relativePath = relativePathInScope(url);
	let manifest = await compressedRuntimeAssetManifest();
	if (
		!manifest.assets.has(relativePath) &&
		Date.now() - compressedRuntimeAssetManifestMissRefreshAt >= 5000
	) {
		compressedRuntimeAssetManifestMissRefreshAt = Date.now();
		manifest = await compressedRuntimeAssetManifest(true);
	}
	return manifest.assets.has(relativePath);
}

function originalContentLength(manifest, relativePath) {
	const size = manifest.sizes[relativePath];
	return Number.isSafeInteger(size) && size >= 0 ? size : null;
}

function contentTypeForPath(pathname) {
	if (pathname.endsWith('.js') || pathname.endsWith('.mjs')) return 'application/javascript';
	if (pathname.endsWith('.wasm')) return 'application/wasm';
	if (pathname.endsWith('.json')) return 'application/json';
	return 'application/octet-stream';
}

function aliasedRuntimeAssetUrl(url) {
	const relativePath = relativePathInScope(url);
	for (const alias of runtimeAssetAliases) {
		if (!relativePath.startsWith(alias.from)) continue;
		const aliasedUrl = new URL(
			`${alias.to}${relativePath.slice(alias.from.length)}`,
			self.registration.scope
		);
		aliasedUrl.search = url.search;
		return aliasedUrl;
	}
	return null;
}

function hasGzipContentEncoding(response) {
	const contentEncoding = response.headers.get('content-encoding') || '';
	return contentEncoding
		.toLowerCase()
		.split(',')
		.map((value) => value.trim())
		.includes('gzip');
}

function layerCacheKey(layerPath, layerVersion) {
	const url = new URL(layerPath, self.registration.scope);
	if (!url.pathname.endsWith('.gz')) url.pathname = `${url.pathname}.gz`;
	url.searchParams.set('__wasm_idle_layer', layerVersion);
	return url.href;
}

function removeCachedLayer(key, entry) {
	if (decompressedLayerPromises.get(key) !== entry) return;
	decompressedLayerPromises.delete(key);
	decompressedLayerCacheBytes -= entry.bytes;
}

// Layer failures answer with this status instead of falling through to the logical path,
// which is not deployed once its bytes live in a layer.
class RuntimeLayerError extends Error {
	constructor(status, statusText) {
		super(statusText);
		this.status = status;
		this.statusText = statusText;
	}
}

async function readLayerBytes(body, signal, maxBytes) {
	const reader = body.getReader();
	const chunks = [];
	let total = 0;
	const cancel = () => {
		// A stalled source may never settle cancel(); it must not hold up the queue.
		void reader.cancel(signal.reason).catch(() => {});
	};
	signal.addEventListener('abort', cancel, { once: true });
	try {
		signal.throwIfAborted();
		while (true) {
			const { done, value } = await reader.read();
			signal.throwIfAborted();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				throw new RuntimeLayerError(502, 'Runtime Layer Too Large');
			}
			chunks.push(value);
		}
		const bytes = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return bytes;
	} catch (error) {
		void reader.cancel(error).catch(() => {});
		throw error;
	} finally {
		signal.removeEventListener('abort', cancel);
		chunks.length = 0;
		reader.releaseLock();
	}
}

async function fetchLayerBytes(request, cacheKey, asset) {
	const controller = new AbortController();
	let timeout;
	const deadline = new Promise((_, reject) => {
		timeout = setTimeout(() => {
			const error = new RuntimeLayerError(504, 'Runtime Layer Timeout');
			controller.abort(error);
			reject(error);
		}, layerLoadTimeoutMs);
	});
	const loading = (async () => {
		const headers = new Headers(request.headers);
		headers.delete('range');
		const response = await fetch(new URL(cacheKey), {
			cache: request.cache,
			credentials: request.credentials,
			headers,
			mode: request.mode,
			redirect: request.redirect,
			referrer: request.referrer,
			referrerPolicy: request.referrerPolicy,
			signal: controller.signal
		});
		if (controller.signal.aborted) {
			void response.body?.cancel(controller.signal.reason).catch(() => {});
			controller.signal.throwIfAborted();
		}
		if (!response.ok || !response.body) {
			void response.body?.cancel().catch(() => {});
			throw new Error('layer fetch failed');
		}
		let body = response.body;
		// The manifest digest covers the gzip bytes. When fetch has already content-decoded the
		// body those bytes are gone, so only the decoded length can be checked.
		if (!hasGzipContentEncoding(response)) {
			const compressedBytes = await readLayerBytes(
				body,
				controller.signal,
				asset.layerCompressedLength ?? maxDecompressedLayerBytes
			);
			const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', compressedBytes));
			const digestHex = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
			if (digestHex !== asset.layerVersion) {
				throw new RuntimeLayerError(502, 'Runtime Layer Digest Mismatch');
			}
			body = new Response(compressedBytes).body.pipeThrough(new DecompressionStream('gzip'));
		}
		const bytes = await readLayerBytes(body, controller.signal, maxDecompressedLayerBytes);
		if (asset.layerLength !== null && bytes.byteLength !== asset.layerLength) {
			throw new RuntimeLayerError(502, 'Runtime Layer Length Mismatch');
		}
		return bytes;
	})();
	try {
		return await Promise.race([loading, deadline]);
	} finally {
		clearTimeout(timeout);
	}
}

function decompressedLayer(request, asset) {
	const cacheKey = layerCacheKey(asset.layerPath, asset.layerVersion);
	const cached = decompressedLayerPromises.get(cacheKey);
	if (cached) {
		decompressedLayerPromises.delete(cacheKey);
		decompressedLayerPromises.set(cacheKey, cached);
		return cached.promise;
	}
	const entry = { bytes: 0, promise: null };
	// Serial decompression also bounds temporary buffers from concurrent cold starts.
	entry.promise = layerDecompressionQueue.then(async () => {
		if (!currentLayerKeys.has(cacheKey)) {
			removeCachedLayer(cacheKey, entry);
			return null;
		}
		const bytes = await fetchLayerBytes(request, cacheKey, asset);
		if (decompressedLayerPromises.get(cacheKey) === entry && currentLayerKeys.has(cacheKey)) {
			if (bytes.byteLength === 0 || bytes.byteLength > maxDecompressedLayerCacheBytes) {
				removeCachedLayer(cacheKey, entry);
			} else {
				for (const [key, candidate] of decompressedLayerPromises) {
					if (decompressedLayerCacheBytes + bytes.byteLength <= maxDecompressedLayerCacheBytes) {
						break;
					}
					if (key !== cacheKey && candidate.bytes > 0) removeCachedLayer(key, candidate);
				}
				entry.bytes = bytes.byteLength;
				decompressedLayerCacheBytes += entry.bytes;
			}
		}
		return bytes;
	}).catch((error) => {
		// Rejected layers are never retained, so the next request fetches the layer again.
		removeCachedLayer(cacheKey, entry);
		return error instanceof RuntimeLayerError ? error : null;
	});
	layerDecompressionQueue = entry.promise.then(() => undefined);
	decompressedLayerPromises.set(cacheKey, entry);
	return entry.promise;
}

async function fetchLayeredRuntimeAsset(request, url) {
	if (request.method !== 'GET' && request.method !== 'HEAD') return null;
	const relativePath = relativePathInScope(url);
	let manifest = await layeredRuntimeAssetManifest();
	let asset = manifest.assets.get(relativePath);
	if (
		!asset &&
		Date.now() - layeredRuntimeAssetManifestMissRefreshAt >= runtimeAssetManifestMaxAgeMs
	) {
		layeredRuntimeAssetManifestMissRefreshAt = Date.now();
		manifest = await layeredRuntimeAssetManifest(true);
		asset = manifest.assets.get(relativePath);
	}
	if (!asset) return null;

	let rangeStart = 0;
	let rangeEnd = asset.length - 1;
	let status = 200;
	let statusText = 'OK';
	const rangeHeader = request.headers.get('range');
	if (rangeHeader !== null) {
		const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
		let invalid = !match || (!match[1] && !match[2]) || asset.length === 0;
		if (!invalid && match[1]) {
			rangeStart = Number(match[1]);
			invalid = !Number.isSafeInteger(rangeStart) || rangeStart >= asset.length;
			if (!invalid && match[2]) {
				rangeEnd = Number(match[2]);
				invalid = !Number.isSafeInteger(rangeEnd) || rangeEnd < rangeStart;
			} else if (!invalid) {
				rangeEnd = asset.length - 1;
			}
			if (!invalid) rangeEnd = Math.min(rangeEnd, asset.length - 1);
		} else if (!invalid) {
			const suffixLength = Number(match[2]);
			invalid = !Number.isSafeInteger(suffixLength) || suffixLength <= 0;
			if (!invalid) {
				rangeStart = Math.max(asset.length - suffixLength, 0);
				rangeEnd = asset.length - 1;
			}
		}

		if (invalid) {
			return new Response(null, {
				status: 416,
				statusText: 'Range Not Satisfiable',
				headers: {
					'accept-ranges': 'bytes',
					'content-length': '0',
					'content-range': `bytes */${asset.length}`
				}
			});
		}
		status = 206;
		statusText = 'Partial Content';
	}

	const contentLength = rangeEnd >= rangeStart ? rangeEnd - rangeStart + 1 : 0;
	const headers = new Headers({
		'accept-ranges': 'bytes',
		'content-length': String(contentLength),
		'content-type': contentTypeForPath(url.pathname)
	});
	if (status === 206) {
		headers.set('content-range', `bytes ${rangeStart}-${rangeEnd}/${asset.length}`);
	}
	if (request.method === 'HEAD') {
		return new Response(null, { status, statusText, headers });
	}

	const layerBytes = await decompressedLayer(request, asset);
	if (layerBytes instanceof RuntimeLayerError) {
		return new Response(`${layerBytes.statusText}: ${asset.layerPath}\n`, {
			status: layerBytes.status,
			statusText: layerBytes.statusText,
			headers: { 'content-type': 'text/plain; charset=utf-8' }
		});
	}
	if (!layerBytes || asset.offset + asset.length > layerBytes.byteLength) return null;
	const body = layerBytes.slice(asset.offset + rangeStart, asset.offset + rangeEnd + 1);
	return new Response(body, { status, statusText, headers });
}

async function fetchCompressedRuntimeAsset(request, url) {
	if (!(await shouldTryCompressedRuntimeAsset(request, url))) return null;
	if (request.method === 'HEAD') {
		const manifest = await compressedRuntimeAssetManifest();
		const relativePath = relativePathInScope(url);
		if (!manifest.assets.has(relativePath)) return null;
		const headers = new Headers({
			'content-type': contentTypeForPath(url.pathname)
		});
		const originalSize = originalContentLength(manifest, relativePath);
		if (originalSize !== null) headers.set('content-length', String(originalSize));
		return new Response(null, {
			status: 200,
			statusText: 'OK',
			headers
		});
	}
	const compressedUrl = new URL(url);
	compressedUrl.pathname = `${compressedUrl.pathname}.gz`;
	const compressedResponse = await fetch(compressedUrl, {
		cache: request.cache,
		credentials: request.credentials,
		headers: request.headers,
		mode: request.mode,
		redirect: request.redirect,
		referrer: request.referrer,
		referrerPolicy: request.referrerPolicy
	}).catch(() => null);
	if (!compressedResponse?.ok || !compressedResponse.body) return null;
	const headers = new Headers(compressedResponse.headers);
	headers.delete('content-encoding');
	headers.delete('content-length');
	headers.set('content-type', contentTypeForPath(url.pathname));
	const manifest = await compressedRuntimeAssetManifest();
	const originalSize = originalContentLength(manifest, relativePathInScope(url));
	if (originalSize !== null) headers.set('content-length', String(originalSize));
	const body = hasGzipContentEncoding(compressedResponse)
		? compressedResponse.body
		: compressedResponse.body.pipeThrough(new DecompressionStream('gzip'));
	return new Response(body, {
		status: 200,
		statusText: 'OK',
		headers
	});
}

async function fetchRuntimeAssetAlias(request, url) {
	if (request.method !== 'GET') return null;
	const aliasUrl = aliasedRuntimeAssetUrl(url);
	if (!aliasUrl) return null;
	const aliasRequest = new Request(aliasUrl, {
		cache: request.cache,
		credentials: request.credentials,
		headers: request.headers,
		mode: request.mode,
		redirect: request.redirect,
		referrer: request.referrer,
		referrerPolicy: request.referrerPolicy
	});
	return (
		(await fetchLayeredRuntimeAsset(aliasRequest, aliasUrl)) ||
		(await fetchCompressedRuntimeAsset(aliasRequest, aliasUrl)) ||
		fetch(aliasRequest).catch(() => null)
	);
}

async function fetchDynamicModule(request, url) {
	if (request.method !== 'GET') return null;
	if (!relativePathInScope(url).startsWith(dynamicModulePathPrefix)) return null;
	const cache = await caches.open(dynamicModuleCacheName);
	const response = await cache.match(request);
	return (
		response ||
		new Response('Generated module is no longer available.', {
			status: 404,
			statusText: 'Not Found',
			headers: {
				'content-type': 'text/plain; charset=utf-8'
			}
		})
	);
}

function withIsolationHeaders(response) {
	// Opaque, opaqueredirect, and error responses have status 0, which the Response
	// constructor rejects; they must reach the page unchanged.
	if (response.status === 0) return response;
	const newHeaders = new Headers(response.headers);
	newHeaders.set('Cross-Origin-Embedder-Policy', 'require-corp');
	newHeaders.set('Cross-Origin-Opener-Policy', 'same-origin');

	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers: newHeaders
	});
}

// The owner keeps input and EOF in its window so a service-worker restart cannot lose them.
self.addEventListener('message', (event) => {
	if (event.data?.type === 'wasm-idle:connect-sync-io' && event.source?.type === 'window') {
		event.ports[0]?.postMessage({ clientId: event.source.id, scope: self.registration.scope });
	}
});

async function readWorkerChannel(url) {
	const headers = {
		'X-Wasm-Idle-IO': '1',
		'Cache-Control': 'no-store',
		'Content-Type': 'application/json'
	};
	const client = await self.clients.get(url.searchParams.get('client'));
	if (!client || client.type !== 'window') return new Response(null, { status: 410, headers });
	const poll = url.searchParams.get('poll') === '1';
	url.searchParams.delete('poll');
	const { port1, port2 } = new MessageChannel();
	let checkOwner;
	try {
		const reply = await new Promise((resolve, reject) => {
			// Timers in background tabs can be throttled. Only a closed owner means EOF.
			checkOwner = setInterval(async () => {
				try {
					if (!(await self.clients.get(client.id))) resolve({ status: 410 });
				} catch (error) {
					reject(error);
				}
			}, 15000);
			port1.onmessage = ({ data }) => resolve(data);
			client.postMessage({ type: 'wasm-idle:read-sync-io', url: url.href, poll, binary: true }, [port2]);
		});
		if (reply.status === 200 && reply.value instanceof ArrayBuffer)
			return new Response(reply.value, {
				headers: { ...headers, 'Content-Type': 'application/octet-stream' }
			});
		return new Response(reply.status === 200 ? JSON.stringify(reply.value) : null, {
			status: reply.status,
			headers
		});
	} finally {
		clearInterval(checkOwner);
		port1.close();
	}
}

self.addEventListener('fetch', function (event) {
	if (event.request.cache === 'only-if-cached' && event.request.mode !== 'same-origin') {
		return;
	}
	const url = new URL(event.request.url);
	if (event.request.method === 'POST' && relativePathInScope(url) === '__wasm_idle_io__') {
		event.respondWith(readWorkerChannel(url));
		return;
	}

	event.respondWith(
		Promise.resolve()
			.then(async function () {
				if (shouldPreserveExactResponseUrl(event.request, url)) return fetch(event.request);
				// Local runtime assets only answer for this origin and registration scope.
				if (relativePathInScope(url) === null) return fetch(event.request);
				const immutable = isImmutableAppAsset(event.request, url);
				if (immutable) {
					const cached = await matchImmutableAppAsset(event.request);
					if (cached) return cached;
				}
				let localResponse = null;
				try {
					localResponse =
						(await fetchDynamicModule(event.request, url)) ||
						(await fetchRuntimeAssetAlias(event.request, url)) ||
						(await fetchLayeredRuntimeAsset(event.request, url)) ||
						(await fetchCompressedRuntimeAsset(event.request, url));
				} catch (e) {
					// A failed local lookup falls back to the network rather than becoming a
					// network error.
					console.error(e);
				}
				if (localResponse) return localResponse;
				const response = await fetch(event.request);
				// Store only complete same-origin network bodies, never locally synthesized ones.
				if (immutable && response.status === 200 && response.type === 'basic') {
					const storing = storeImmutableAppAsset(event.request, response.clone());
					if (typeof event.waitUntil === 'function') event.waitUntil(storing);
				}
				return response;
			})
			.then(function (response) {
				// Each navigation selects its own policy. Keep worker entries compatible with an
				// isolated parent, including nested workers started by a pthread runtime.
				const { destination, mode } = event.request;
				const isolatedPage = mode === 'navigate' && url.searchParams.get('isolated') === '1';
				if (relativePathInScope(url) !== null &&
					(isolatedPage || destination === 'worker' || destination === 'sharedworker')) {
					return withIsolationHeaders(response);
				}
				return response;
			})
			.catch(function (e) {
				console.error(e);
				throw e;
			})
	);
});
