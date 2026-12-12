// Only this module associates a compiled module with its private, immutable linker bytes.
// Structured clone does not carry the association across worker boundaries.
const sources = new WeakMap<WebAssembly.Module, Uint8Array<ArrayBuffer>>();

export async function compileArtifactModule(bytes: Uint8Array<ArrayBuffer>) {
	const module = await WebAssembly.compile(bytes);
	sources.set(module, bytes);
	return module;
}

export function matchingArtifactBytes(module: WebAssembly.Module, bytes: Uint8Array) {
	const source = sources.get(module);
	if (!source || bytes.length !== source.length) return undefined;
	for (let i = 0; i < bytes.length; ++i) if (bytes[i] !== source[i]) return undefined;
	return source;
}
