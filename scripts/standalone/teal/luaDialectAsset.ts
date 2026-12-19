import {
	fetchPinnedRuntimeAsset,
	resolveRuntimeAssetLockEntry,
	verifyRuntimeAssetIntegrity
} from '@wasm-idle/core';

export {
	loadLuaDialectSource,
	verifyLuaDialectSourceBytes
} from '../../../src/lib/playground/luaDialectAsset';

async function fetchLuaFile(url: URL, name: string) {
	const receipt = resolveRuntimeAssetLockEntry('wasm-lua/' + name, { assetRoot: url.origin });
	if (!receipt) throw new Error('Missing Lua runtime receipt: ' + name);
	return fetchPinnedRuntimeAsset({
		url: url.href,
		receipt: { bytes: receipt.bytes, sha256: receipt.sha256 },
		maxAssetBytes: receipt.bytes
	});
}

/** Raw static hosts serve JS as plain text. Import verified Wasmoon bytes in this Worker. */
export async function loadLuaModule(url: string) {
	const [source, compressed] = await Promise.all([
		fetchLuaFile(new URL(url), 'index.js'),
		fetchLuaFile(new URL('./glue.wasm.gz', url), 'glue.wasm.gz')
	]);
	const decoded = new Response(compressed.slice()).body!.pipeThrough(
		new DecompressionStream('gzip')
	);
	const bytes = new Uint8Array(await new Response(decoded).arrayBuffer());
	const expected = resolveRuntimeAssetLockEntry('wasm-lua/glue.wasm', { assetRoot: url });
	if (!expected) throw new Error('Missing Lua Wasm receipt');
	await verifyRuntimeAssetIntegrity({
		asset: 'glue.wasm',
		bytes,
		expected: { bytes: expected.bytes, sha256: expected.sha256 }
	});
	const moduleUrl = URL.createObjectURL(new Blob([source.slice()], { type: 'text/javascript' }));
	try {
		const lua = await import(/* @vite-ignore */ moduleUrl);
		// Compiler and each fresh execution engine share this Worker-owned Wasm URL.
		const wasmUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/wasm' }));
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
