/**
 * Pinned receipt for the official single-file Teal compiler (`tl.lua`).
 *
 * The asset is the unmodified `tl.lua` from the `v0.24.8` tag of
 * https://github.com/teal-language/tl (MIT), gzip-compressed with `gzip -9 -n` and stored as
 * `.gz.bin`. It must equal `scripts/wasm-teal-assets.lock.json`; `pnpm run sync:wasm-teal`
 * verifies the committed files and `--upstream` reproduces them. Teal runs on the bundled
 * wasm-lua (wasmoon) Lua 5.4 VM, so this receipt only covers the compiler source.
 */
export const WASM_TEAL_COMPILER_RECEIPT = Object.freeze({
	tealVersion: '0.24.8',
	path: 'wasm-teal/tl-0.24.8.lua.gz.bin',
	bytes: 75034,
	sha256: 'fd5cd0b1d18de708c54b81f9d7ba7835775145e7e1494b21601a6bbe048f9bbf',
	uncompressedBytes: 435346,
	uncompressedSha256: 'ddb28d177f057ebe4face7aa69d92e9f8ad9bd17004fa88c53ec9370f1862c29'
});

export type WasmTealCompilerReceipt = {
	readonly tealVersion: string;
	readonly bytes: number;
	readonly sha256: string;
	readonly uncompressedBytes: number;
	readonly uncompressedSha256: string;
};

export const WASM_TEAL_ASSET_VERSION = WASM_TEAL_COMPILER_RECEIPT.sha256.slice(0, 16);
