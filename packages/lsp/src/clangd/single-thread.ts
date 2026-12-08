// These two LLVM 22 release modules have the same Emscripten 6 glue and imports.
// The compiler and all AST, diagnostic and completion code stay byte-for-byte
// identical. The single changed byte is the limits flag of import a.a (memory).
// Only apply the profile after verifying the complete uncompressed module.
const moduleDigests = new Set([
	'f2bef5c4b4aa8691f0b996286231c5778a17119c41537ae4108c7ff2795f7fc3',
	'f712eb98cba42f560121a09b655567a5fbc900e6568a29a9c6949d81a17fec5c'
]);
const glueDigest = '92dce989f2623a6e8930369dd205301c2815d70cf81312c64de1c47a16302b27';

export function hasSingleThreadClangdProfile(digest: string) {
	return moduleDigests.has(digest);
}

export async function clangdDigest(bytes: Uint8Array<ArrayBuffer>) {
	return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
		b.toString(16).padStart(2, '0')
	).join('');
}

/** Takes ownership of verified bytes. Flags 3 and 1 both retain the declared maximum. */
export function usePrivateClangdMemory(bytes: Uint8Array<ArrayBuffer>, digest: string) {
	if (!hasSingleThreadClangdProfile(digest) || bytes[3733] !== 3)
		throw new Error('Unsupported clangd memory import');
	bytes[3733] = 1;
}

// DirectoryBasedGlobalCompilationDatabase always starts a broadcast thread,
// even with --sync. Use clangd's LSP compile-command overlay and .clangd flags.
export const singleThreadClangdArgs = [
	'--sync',
	'--background-index=false',
	'--compile_args_from=lsp'
];

export async function singleThreadClangdSource(bytes: Uint8Array<ArrayBuffer>, jspi: boolean) {
	if ((await clangdDigest(bytes)) !== glueDigest)
		throw new Error('Single-thread clangd requires the glue matching the pinned Wasm module');
	let source = new TextDecoder()
		.decode(bytes)
		.replace('maximum:65536,shared:true', 'maximum:65536,shared:false')
		.replace(
			'var pthreadPoolSize=Math.max(navigator.hardwareConcurrency,8)',
			'var pthreadPoolSize=0'
		)
		// Emscripten's main-thread mailbox has no senders in this profile.
		.replace(/var waitAsyncPolyfilled=[^;]+;/, 'var waitAsyncPolyfilled=true;');
	if (jspi) {
		// The release also contains Asyncify. Use the engine's promise boundary
		// directly at its stdin import and guest main export when available.
		source = source
			.replace(
				'ca:__asyncjs__waitForStdin',
				'ca:new WebAssembly.Suspending(()=>Module.stdinReady())'
			)
			.replace(
				'registerTLSInit(wasmExports[',
				'wasmExports.fa=WebAssembly.promising(instance.exports.fa);registerTLSInit(wasmExports['
			)
			.replace(
				'exitJS(ret,true);return ret',
				'if(ret instanceof Promise)return ret.then(code=>exitJS(code,true)).catch(handleException);exitJS(ret,true);return ret'
			);
	}
	return source;
}
