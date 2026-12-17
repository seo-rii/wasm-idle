// Pinned by scripts/sync-wasm-coconut.mjs. Both wheels are pure Python and install into the bundled
// Pyodide runtime; they are served from static/wasm-coconut/ and never fetched from PyPI at runtime.
// pyparsing 2.4.7 is the pure-Python parser Coconut selects when cPyparsing is unavailable.
export const WASM_COCONUT_VERSION = '3.3.1';

export interface CoconutWheelReceipt {
	readonly fileName: string;
	readonly bytes: number;
	readonly sha256: string;
}

export const WASM_COCONUT_WHEELS: readonly CoconutWheelReceipt[] = Object.freeze([
	Object.freeze({
		fileName: 'pyparsing-2.4.7-py2.py3-none-any.whl',
		bytes: 67842,
		sha256: 'ef9d7589ef3c200abe66653d3f1ab1033c3c419ae9b9bdb1240a85b024efc88b'
	}),
	Object.freeze({
		fileName: 'coconut-3.3.1-py2.py3-none-any.whl',
		bytes: 601166,
		sha256: '7ec71128c707bb7db9c92b53ad4dcfb32446e0a6cfb04fc2859a9287d245577c'
	})
]);
