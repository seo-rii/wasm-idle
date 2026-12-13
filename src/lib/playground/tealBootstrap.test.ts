// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { RUNTIME_ASSET_LOCK } from '../../../packages/core/src/runtime-asset-lock.generated';
import { executeBrowserLuaArtifact } from '../../../runtimes/wasm-lua/src/index';
import { editorDefaults } from '../../routes/editor-defaults';
import { stripHostLuaTraceback } from './fennelBootstrap';
import {
	buildTealCheckChunk,
	buildTealRunChunk,
	formatTealDiagnostics,
	parseTealCheckOutput,
	verifyTealCompilerBytes
} from './tealBootstrap';
import { WASM_TEAL_COMPILER_RECEIPT } from './wasmTealVersion';

const repoRoot = process.cwd();
const compilerAsset = new Uint8Array(
	readFileSync(resolve(repoRoot, 'static', WASM_TEAL_COMPILER_RECEIPT.path))
);
const wasmUrl = resolve(repoRoot, 'runtimes/wasm-lua/node_modules/wasmoon/dist/glue.wasm');
const tlSourcePromise = verifyTealCompilerBytes(compilerAsset, WASM_TEAL_COMPILER_RECEIPT);

async function runTeal(
	code: string,
	stdinChunks: string[] = [],
	args: string[] = [],
	workspaceFiles: { path: string; content: string }[] = [],
	fileName = 'main.tl'
) {
	const tlSource = await tlSourcePromise;
	const check = await executeBrowserLuaArtifact(
		{ source: buildTealCheckChunk(tlSource, code, fileName), fileName },
		{ wasmUrl, workspaceFiles, stdin: () => null }
	);
	const report = parseTealCheckOutput(check.stdout);
	if (check.exitCode !== 0 || report.lua === null) {
		return { phase: 'check' as const, report, ...check };
	}
	const pending = [...stdinChunks];
	const run = await executeBrowserLuaArtifact(
		{ source: buildTealRunChunk(tlSource, report.lua, fileName), fileName },
		{ wasmUrl, args, workspaceFiles, stdin: () => pending.shift() ?? null }
	);
	return { phase: 'run' as const, report, ...run };
}

describe('Teal bootstrap on the wasm-lua runtime', () => {
	it('verifies the pinned official tl.lua receipt against the lock files', async () => {
		const lock = JSON.parse(
			readFileSync(resolve(repoRoot, 'scripts/wasm-teal-assets.lock.json'), 'utf8')
		);
		const asset = lock.assets['tl-0.24.8.lua.gz.bin'];
		expect(WASM_TEAL_COMPILER_RECEIPT).toMatchObject({
			tealVersion: lock.upstream.version,
			path: 'wasm-teal/tl-0.24.8.lua.gz.bin',
			bytes: asset.bytes,
			sha256: asset.sha256,
			uncompressedBytes: lock.upstream.files['tl.lua'].bytes,
			uncompressedSha256: lock.upstream.files['tl.lua'].sha256
		});
		expect(RUNTIME_ASSET_LOCK.assets[WASM_TEAL_COMPILER_RECEIPT.path]).toMatchObject({
			sha256: WASM_TEAL_COMPILER_RECEIPT.sha256,
			bytes: WASM_TEAL_COMPILER_RECEIPT.bytes,
			encoding: 'gzip',
			uncompressedSha256: WASM_TEAL_COMPILER_RECEIPT.uncompressedSha256,
			uncompressedBytes: WASM_TEAL_COMPILER_RECEIPT.uncompressedBytes
		});
		const source = await tlSourcePromise;
		expect(source).toContain('local VERSION = "0.24.8"');
		expect(source.trimEnd().endsWith('return tl')).toBe(true);
	});

	it('accepts server-decoded compiler bytes and rejects tampered assets', async () => {
		const decoded = new Uint8Array(gunzipSync(compilerAsset));
		await expect(verifyTealCompilerBytes(decoded, WASM_TEAL_COMPILER_RECEIPT)).resolves.toBe(
			await tlSourcePromise
		);
		const tampered = compilerAsset.slice();
		tampered[tampered.length - 9] ^= 0xff;
		await expect(verifyTealCompilerBytes(tampered, WASM_TEAL_COMPILER_RECEIPT)).rejects.toThrow(
			/Teal compiler asset SHA-256/
		);
		decoded[100] ^= 0x01;
		await expect(verifyTealCompilerBytes(decoded, WASM_TEAL_COMPILER_RECEIPT)).rejects.toThrow(
			/Teal compiler source SHA-256/
		);
		await expect(
			verifyTealCompilerBytes(compilerAsset.slice(0, 100), WASM_TEAL_COMPILER_RECEIPT)
		).rejects.toThrow(/receipt expects/);
	});

	it('runs the editor default with stdin and stdout', async () => {
		const result = await runTeal(editorDefaults.teal, ['10\n']);
		expect(result.phase).toBe('run');
		expect(result.stderr).toBe('');
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toBe('fibonacci=92\n');
	});

	it('targets Lua 5.4 without the compat53 shim and keeps source line numbers', async () => {
		const tlSource = await tlSourcePromise;
		const check = await executeBrowserLuaArtifact(
			{
				source: buildTealCheckChunk(
					tlSource,
					'local t: {integer} = {1, 2}\nlocal a, b = table.unpack(t)\nlocal m = math.maxinteger // 2\nprint(a + b, m > 0, _VERSION)\n',
					'main.tl'
				),
				fileName: 'main.tl'
			},
			{ wasmUrl, stdin: () => null }
		);
		const report = parseTealCheckOutput(check.stdout);
		expect(check.exitCode).toBe(0);
		expect(report.diagnostics).toEqual([]);
		expect(report.lua).not.toContain('compat53');
		expect(report.lua).not.toContain('_tl_compat');
		expect(report.lua?.split('\n')[3]).toContain('print(a + b');
		const result = await runTeal(
			'local t: {integer} = {1, 2}\nlocal a, b = table.unpack(t)\nprint(a + b, math.type(a), _VERSION)\nerror("boom")\n'
		);
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toBe('3\tinteger\tLua 5.4\n');
		expect(stripHostLuaTraceback(result.stderr)).toBe('main.tl:4: boom');
	});

	it('streams multiple stdin lines, reads to EOF, and exposes program args', async () => {
		const result = await runTeal(
			`local name = io.read("l")
local rest: string = io.read("a")
local after_eof = io.read("l")
print("hello " .. name)
print("rest=" .. (rest:gsub("\\n", ",")))
print("eof=" .. tostring(after_eof))
print("arg1=" .. arg[1] .. " vararg=" .. select("#", ...))`,
			['teal\n', 'one\n', 'two\n'],
			['demo']
		);
		expect(result.stderr).toBe('');
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toBe('hello teal\nrest=one,two,\neof=nil\narg1=demo vararg=1\n');
	});

	it('supports records, generics and interfaces from the real type checker', async () => {
		const result = await runTeal(`local record Point
  x: number
  y: number
end
local function map<T, U>(xs: {T}, f: function(T): U): {U}
  local out: {U} = {}
  for i, v in ipairs(xs) do out[i] = f(v) end
  return out
end
local pts: {Point} = { { x = 1, y = 2 }, { x = 3, y = 4 } }
local sums = map(pts, function(p: Point): number return p.x + p.y end)
print(table.concat(sums, ","))`);
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toBe('3,7\n');
	});

	it('reports type errors with file positions and does not run the program', async () => {
		const result = await runTeal(
			'print("before")\nlocal n: integer = "five"\nlocal unused = 1\nprint(n)\n'
		);
		expect(result.phase).toBe('check');
		expect(result.stdout).not.toContain('before\n');
		expect(result.report.lua).toBeNull();
		expect(result.report.diagnostics).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: 'error',
					severity: 'error',
					fileName: 'main.tl',
					lineNumber: 2,
					columnNumber: expect.any(Number),
					message: expect.stringContaining('got string "five", expected integer')
				}),
				expect.objectContaining({
					kind: 'warning',
					severity: 'warning',
					tag: 'unused',
					lineNumber: 3,
					message: expect.stringContaining('unused variable unused')
				})
			])
		);
		const formatted = formatTealDiagnostics(result.report.diagnostics);
		expect(formatted).toContain('1 warning:\nmain.tl:3:');
		expect(formatted).toContain('1 error:\nmain.tl:2:');
	});

	it('reports syntax errors before type checking', async () => {
		const result = await runTeal('local x: integer = \nprint(x');
		expect(result.phase).toBe('check');
		expect(result.report.diagnostics.length).toBeGreaterThan(0);
		expect(result.report.diagnostics.every((d) => d.kind === 'syntax')).toBe(true);
		expect(formatTealDiagnostics(result.report.diagnostics)).toMatch(/syntax errors?:\n/u);
	});

	it('runs with warnings, which do not block execution', async () => {
		const result = await runTeal('local unused = 1\nprint("ran")\n');
		expect(result.phase).toBe('run');
		expect(result.report.diagnostics).toEqual([
			expect.objectContaining({ kind: 'warning', tag: 'unused', lineNumber: 1 })
		]);
		expect(result.stdout).toBe('ran\n');
	});

	it('type-checks and loads required Teal workspace modules like tl run', async () => {
		const files = [
			{
				path: 'util.tl',
				content:
					'local record M\n  double: function(integer): integer\nend\nfunction M.double(n: integer): integer return n * 2 end\nreturn M\n'
			}
		];
		const ok = await runTeal(
			'local util = require("util")\nprint(util.double(21))\n',
			[],
			[],
			files
		);
		expect(ok.stderr).toBe('');
		expect(ok.stdout).toBe('42\n');
		const bad = await runTeal(
			'local util = require("util")\nprint(util.double("x"))\n',
			[],
			[],
			files
		);
		expect(bad.phase).toBe('check');
		expect(bad.report.diagnostics).toEqual([
			expect.objectContaining({
				kind: 'error',
				fileName: 'main.tl',
				lineNumber: 2,
				message: expect.stringContaining('expected integer')
			})
		]);
	});
});
