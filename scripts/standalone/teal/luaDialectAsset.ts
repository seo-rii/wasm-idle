import {
	fetchPinnedRuntimeAsset,
	type ImportLockedRuntimeModuleOptions,
	loadPersistentRuntimeAsset,
	resolveRuntimeAssetLockEntry,
	verifyRuntimeAssetIntegrity
} from '@wasm-idle/core';
import { createBoundedAssetResponse } from '../../../src/lib/playground/worker/boundedAssetResponse';

export {
	loadLuaDialectSource,
	verifyLuaDialectSourceBytes
} from '../../../src/lib/playground/luaDialectAsset';

function luaReceipt(url: URL, name: string) {
	const receipt = resolveRuntimeAssetLockEntry('wasm-lua/' + name, { assetRoot: url.origin });
	if (!receipt) throw new Error('Missing Lua runtime receipt: ' + name);
	return { bytes: receipt.bytes, sha256: receipt.sha256 };
}

// A .gz URL can yield gzip or already-decoded Wasm. Cross-origin hosts do not
// always expose Content-Encoding, and Content-Length can describe the wire bytes.
async function readLuaWasm(url: URL, decodedBytes: number, network = globalThis.fetch) {
	const compressed = luaReceipt(url, 'glue.wasm.gz');
	const response = await network.call(globalThis, url.href, {
		credentials: 'omit',
		redirect: 'error',
		referrerPolicy: 'no-referrer'
	});
	if (
		response.status !== 200 ||
		response.redirected ||
		response.url !== url.href ||
		!response.body
	) {
		void response.body?.cancel().catch(() => {});
		throw new Error('Expected a complete Lua Wasm response from the pinned URL');
	}
	const length = response.headers.get('content-length');
	const bounded = await createBoundedAssetResponse(response, {
		asset: 'glue.wasm.gz',
		maxAssetBytes: Math.max(compressed.bytes, decodedBytes),
		total: length === null ? undefined : Number(length)
	});
	const bytes = new Uint8Array(await bounded.arrayBuffer());
	if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
	await verifyRuntimeAssetIntegrity({ asset: 'glue.wasm.gz', bytes, expected: compressed });
	const decoded = new Response(bytes).body!.pipeThrough(new DecompressionStream('gzip'));
	return new Uint8Array(await new Response(decoded).arrayBuffer());
}

/** Verify and cache the logical Wasm bytes for either delivery form. */
export async function fetchLuaWasm(url: URL, options?: ImportLockedRuntimeModuleOptions) {
	if (!/^https?:$/u.test(url.protocol) || url.username || url.password || url.hash)
		throw new Error('Lua Wasm requires an uncredentialed HTTP(S) URL');
	const expected = luaReceipt(url, 'glue.wasm');
	return loadPersistentRuntimeAsset({
		identity: { url: url.href, ...expected, validationKey: 'lua-wasm-exact-url-v1' },
		cache: options?.persistentCache,
		load: () => readLuaWasm(url, expected.bytes, options?.fetch)
	});
}

/** Raw static hosts serve JS as plain text. Import verified Wasmoon bytes in this Worker. */
export async function loadLuaModule(url: string, options?: ImportLockedRuntimeModuleOptions) {
	const receipt = luaReceipt(new URL(url), 'index.js');
	// Both loaders verify the response URL. Use the original fetch saved by the Lua Worker
	// because its global cache reconstructs responses without the network URL.
	const [source, bytes] = await Promise.all([
		fetchPinnedRuntimeAsset({
			url,
			receipt,
			maxAssetBytes: receipt.bytes,
			fetch: options?.fetch,
			persistentCache: options?.persistentCache
		}),
		fetchLuaWasm(new URL('./glue.wasm.gz', url), options)
	]);
	const moduleUrl = URL.createObjectURL(new Blob([source.slice()], { type: 'text/javascript' }));
	try {
		const lua = await import(/* @vite-ignore */ moduleUrl);
		// Compiler and each fresh execution engine share this Worker-owned Wasm URL.
		const wasmUrl = URL.createObjectURL(
			new Blob([bytes.slice()], { type: 'application/wasm' })
		);
		return {
			createLuaCompiler: () => lua.createLuaCompiler({ wasmUrl }),
			supportsLuaMessageInput: lua.supportsLuaMessageInput,
			executeBrowserLuaArtifact: (artifact: unknown, options: object) =>
				lua.executeBrowserLuaArtifact(artifact, { ...options, wasmUrl })
		};
	} finally {
		URL.revokeObjectURL(moduleUrl);
	}
}
