export interface PrebuiltPrivateProfile {
	wasm: {
		bytes: number;
		sha256: string;
		uncompressedBytes: number;
		uncompressedSha256: string;
	};
	jspi: PrebuiltPrivateProfile['wasm'];
	sync: PrebuiltPrivateProfile['wasm'];
}

export type PrivateToolProfiles = Partial<Record<'clangd' | 'nim', PrebuiltPrivateProfile>>;

// The application injects receipts for the exact artifacts it builds. Standalone
// SDKs and development servers keep the verified adapter for existing releases.
declare const __WASM_IDLE_PRIVATE_LSP__: PrivateToolProfiles;
export function privateToolProfile(tool: keyof PrivateToolProfiles) {
	return typeof __WASM_IDLE_PRIVATE_LSP__ === 'undefined'
		? undefined
		: __WASM_IDLE_PRIVATE_LSP__[tool];
}

/** Fail the producer if Emscripten changed the expected glue. */
export function patchGlue(source: string, patches: [string | RegExp, string][]) {
	for (const [pattern, replacement] of patches) {
		const match = typeof pattern === 'string' ? pattern : pattern.exec(source)?.[0];
		if (
			!match ||
			source.indexOf(match) < 0 ||
			source.indexOf(match) !== source.lastIndexOf(match)
		)
			throw new Error(`Expected exactly one private LSP glue site: ${String(pattern)}`);
		source = source.replace(match, () => replacement);
	}
	return source;
}
