import type { RuntimeAssetCacheOptions } from '@wasm-idle/core';
import { loadLuaDialectSource, verifyLuaDialectSourceBytes } from '$lib/playground/luaDialectAsset';
import type { WasmFennelCompilerReceipt } from '$lib/playground/wasmFennelVersion';

/**
 * Fennel runs the official, receipt-verified `fennel.lua` compiler on the wasm-lua VM.
 * These helpers build the Lua entry chunks that load that compiler and hand it the user's
 * Fennel source; they never parse or translate Fennel themselves.
 */

export interface FennelCompilerAsset {
	url: string;
	receipt: WasmFennelCompilerReceipt;
}

export interface FennelDiagnostic {
	fileName: string | null;
	lineNumber: number;
	columnNumber?: number;
	severity: 'error';
	message: string;
}

const FENNEL_COMPILER_LABEL = 'Fennel compiler';

export function luaQuotedString(value: string) {
	let quoted = '"';
	for (const character of value) {
		const codePoint = character.codePointAt(0)!;
		if (character === '\\') quoted += '\\\\';
		else if (character === '"') quoted += '\\"';
		else if (codePoint < 0x20 || codePoint === 0x7f)
			quoted += `\\${String(codePoint).padStart(3, '0')}`;
		else quoted += character;
	}
	return `${quoted}"`;
}

function fennelLoaderChunk(fennelSource: string) {
	// fennel.lua is a single chunk ending in `return mod`; wrapping it in a vararg function
	// keeps it byte-for-byte unmodified while letting the entry chunk reuse the module.
	return `local fennel = (function(...)\n${fennelSource}\nend)("fennel")\npackage.loaded.fennel = fennel\n`;
}

function fennelOptions(fileName: string) {
	return `{ filename = ${luaQuotedString(fileName)}, ["error-pinpoint"] = false }`;
}

/** Lua chunk that only compiles the Fennel source, raising the compiler error on failure. */
export function buildFennelCompileChunk(fennelSource: string, code: string, fileName: string) {
	return (
		fennelLoaderChunk(fennelSource) +
		`local options = ${fennelOptions(fileName)}\n` +
		// Match fennel.eval, which rejects unknown globals against the current environment.
		`options.allowedGlobals = require("fennel.specials")["current-global-names"]()\n` +
		`local ok, err = pcall(fennel.compileString, ${luaQuotedString(code)}, options)\n` +
		`if not ok then error(tostring(err), 0) end\n`
	);
}

/** Lua chunk that evaluates the Fennel program through `fennel.eval`. */
export function buildFennelRunChunk(fennelSource: string, code: string, fileName: string) {
	return (
		fennelLoaderChunk(fennelSource) +
		`local ok, err = xpcall(fennel.eval, function(e) return tostring(e) end, ${luaQuotedString(code)}, ${fennelOptions(fileName)})\n` +
		`if not ok then error(err, 0) end\n`
	);
}

/** Drops the host Lua traceback that wasmoon appends to errors raised by the entry chunk. */
export function stripHostLuaTraceback(message: string) {
	const index = message.indexOf('\nstack traceback:');
	return (index === -1 ? message : message.slice(0, index)).trimEnd();
}

export function parseFennelDiagnostic(message: string, fileName: string): FennelDiagnostic {
	const clean = stripHostLuaTraceback(message.replace(/^Error:\s*/u, ''));
	const firstLine = clean.split('\n', 1)[0] ?? '';
	const match = /^([^:\n]+):(\d+):(?:(\d+):)?\s*([\s\S]*)$/u.exec(firstLine);
	return {
		fileName: match?.[1] || fileName,
		lineNumber: Math.max(1, Number(match?.[2] || 1)),
		columnNumber: match?.[3] ? Math.max(1, Number(match[3]) + 1) : undefined,
		severity: 'error',
		message: (match?.[4] || clean || message).trim()
	};
}

/**
 * Verifies the fetched fennel.lua asset against its pinned receipt. Accepts either the
 * gzip delivery bytes or bytes a server already decoded via Content-Encoding.
 */
export async function verifyFennelCompilerBytes(
	bytes: Uint8Array,
	receipt: WasmFennelCompilerReceipt
): Promise<string> {
	return await verifyLuaDialectSourceBytes(bytes, receipt, FENNEL_COMPILER_LABEL);
}

export async function loadFennelCompilerSource(
	asset: FennelCompilerAsset,
	persistentCache?: RuntimeAssetCacheOptions
): Promise<string> {
	return await loadLuaDialectSource(asset, FENNEL_COMPILER_LABEL, persistentCache);
}
