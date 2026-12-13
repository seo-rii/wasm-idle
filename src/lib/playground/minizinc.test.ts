// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { resolveExecutionLimits, createRuntimeAssetsKey } from '@wasm-idle/core';
import { editorDefaults } from '../../routes/editor-defaults';
import MiniZinc, { MINIZINC_STDIN_HINT } from './minizinc';
import {
	preflightMiniZincRuntimeAssets,
	resolveMiniZincRuntimeAssetConfig,
	MINIZINC_RUNTIME_MANIFEST
} from './minizincAssets';
import { WASM_MINIZINC_PROFILE as profile } from './wasmMiniZincVersion';

const helpers = async () =>
	new Function(
		'self',
		(
			await readFile(
				new URL(
					'../../../scripts/runtime-workers/wasm-minizinc-runner-worker.js',
					import.meta.url
				),
				'utf8'
			)
		).replace('__WASM_IDLE_MINIZINC_ASSET_LOCK__', '{}') +
			'\nreturn {boundMiniZincMemory,workspacePath,validateMiniZincArgs,stdinDataFile,minizincDiagnostics};'
	)({ postMessage() {} });

describe('MiniZinc official npm consumer', () => {
	it('pins the npm release, its Wasm program and every bundled solver notice', () => {
		expect(profile.package).toMatchObject({
			name: 'minizinc',
			version: '4.6.0',
			tarball: 'https://registry.npmjs.org/minizinc/-/minizinc-4.6.0.tgz',
			sha256: 'd985b47de2795c692e0d4c5ac93f05e927e60bd9389f79884b664ccc9aa17197'
		});
		expect(profile.upstream['package/dist/minizinc.wasm'].sha256).toBe(
			'349dea7288c4ec61271fc69e96519aa302aa2457bfd711ff06567c48f287e61c'
		);
		expect(profile.assets['minizinc.wasm']).toEqual(
			profile.upstream['package/dist/minizinc.wasm']
		);
		expect(profile.assets['minizinc.data']).toEqual(
			profile.upstream['package/dist/minizinc.data']
		);
		expect(profile.upstream['package/LICENSE'].sha256).toBe(profile.notices.LICENSE.sha256);
		expect(Object.keys(profile.solvers).sort()).toEqual([
			'chuffed',
			'coin-bc',
			'gecode',
			'highs'
		]);
		expect(Object.keys(profile.notices).sort()).toEqual([
			'LICENSE',
			'LICENSE.chuffed',
			'LICENSE.coin-or',
			'LICENSE.gecode',
			'LICENSE.highs',
			'THIRD_PARTY_NOTICES.md'
		]);
		expect(profile.verifiedBuildInput).toBe(false);
		expect(MINIZINC_RUNTIME_MANIFEST.runtimes[0].capabilities.stdin).toBe('prebuffered');
	});

	it('relocates one coherent bundle under the application root and cache key', () => {
		expect(
			resolveMiniZincRuntimeAssetConfig(
				{ minizinc: { baseUrl: '/mirror' } },
				'https://example.org/'
			).baseUrl
		).toBe('https://example.org/mirror/');
		const config = resolveMiniZincRuntimeAssetConfig(
			{ rootUrl: '/app' },
			'https://example.org/'
		);
		expect(config.baseUrl).toBe('https://example.org/app/wasm-minizinc/');
		expect(config.workerUrl).toBe(
			`https://example.org/app/wasm-minizinc/runner-worker.js?v=${profile.workerReceipt.sha256}`
		);
		expect(createRuntimeAssetsKey({ minizinc: { baseUrl: '/a' } })).not.toBe(
			createRuntimeAssetsKey({ minizinc: { baseUrl: '/b' } })
		);
		for (const baseUrl of [
			'file:///tmp',
			'https://user:pass@example.org/',
			'https://example.org/?a=1'
		])
			expect(() =>
				resolveMiniZincRuntimeAssetConfig({ minizinc: { baseUrl } }, 'https://example.org')
			).toThrow();
	});

	it('rejects insufficient memory before asset downloads', async () => {
		const fetch = vi.fn();
		await expect(
			preflightMiniZincRuntimeAssets('https://example.org/', {
				limits: resolveExecutionLimits({ maxWasmMemoryBytes: 16 * 1024 * 1024 }),
				fetch
			})
		).rejects.toMatchObject({ code: 'resource-limit' });
		expect(fetch).not.toHaveBeenCalled();
	});

	it('rejects tampered runtime bytes before evaluation', async () => {
		const fetch = vi.fn(async (url: RequestInfo | URL) => {
			const name = new URL(String(url)).pathname
				.split('/')
				.pop() as keyof typeof profile.storage;
			const res = new Response(new Uint8Array(profile.storage[name].bytes));
			Object.defineProperty(res, 'url', { value: String(url) });
			return res;
		});
		await expect(
			preflightMiniZincRuntimeAssets('https://example.org/', {
				limits: resolveExecutionLimits(),
				fetch
			})
		).rejects.toMatchObject({ code: 'asset-integrity' });
	});

	it('lowers only the declared memory maximum of the upstream program', async () => {
		const { boundMiniZincMemory } = await helpers();
		// A memory-only module with the reviewed declaration: 512 initial and 32768 maximum pages.
		const original = Uint8Array.from([
			0, 97, 115, 109, 1, 0, 0, 0, 5, 7, 1, 1, 128, 4, 128, 128, 2, 7, 10, 1, 6, 109, 101,
			109, 111, 114, 121, 2, 0
		]);
		const memory = new WebAssembly.Instance(
			new WebAssembly.Module(boundMiniZincMemory(original, 40 * 1024 * 1024))
		).exports.memory as WebAssembly.Memory;
		expect(memory.buffer.byteLength).toBe(32 * 1024 * 1024);
		expect(memory.grow(128)).toBe(512);
		expect(() => memory.grow(1)).toThrow(RangeError);
		expect(() => boundMiniZincMemory(original, 31 * 1024 * 1024)).toThrow(/at least 32 MiB/);
		const changed = original.slice();
		changed[13] = 5;
		expect(() => boundMiniZincMemory(changed, 128 * 1024 * 1024)).toThrow(/Unexpected/);
	});

	it('maps preloaded stdin to a dzn or JSON data file, and empty input to none', async () => {
		const { stdinDataFile } = await helpers();
		expect(stdinDataFile(undefined)).toBe(null);
		expect(stdinDataFile('')).toBe(null);
		expect(stdinDataFile('n = 8;\n')).toEqual({
			path: '/stdin/stdin.dzn',
			content: 'n = 8;\n'
		});
		expect(stdinDataFile(' {"n": 8}\n')).toEqual({
			path: '/stdin/stdin.json',
			content: ' {"n": 8}\n'
		});
		// Not a JSON object: MiniZinc's dzn parser reports the error.
		expect(stdinDataFile('{"n": 8')!.path).toBe('/stdin/stdin.dzn');
		expect(stdinDataFile('[1, 2]')!.path).toBe('/stdin/stdin.dzn');
		expect(stdinDataFile('\n')!.path).toBe('/stdin/stdin.dzn');
	});

	it('accepts only documented driver options that work in the browser build', async () => {
		const { validateMiniZincArgs } = await helpers();
		expect(validateMiniZincArgs(undefined)).toEqual([]);
		const accepted = [
			'--solver',
			'chuffed',
			'-a',
			'-s',
			'--time-limit',
			'1000',
			'-n',
			'3',
			'-r',
			'-5',
			'--output-mode',
			'json',
			'-D',
			'n = 3;',
			'-O3',
			'data/in.dzn',
			'-d',
			'extra.json'
		];
		expect(validateMiniZincArgs(accepted)).toEqual(accepted);
		for (const args of [
			['-p', '2'],
			['--parallel', '2'],
			['--input-from-stdin'],
			['-'],
			['-o', 'out.txt'],
			['--fzn', 'x.fzn'],
			['--stdlib-dir', '/tmp'],
			['--time-limit=10'],
			['--time-limit'],
			['--time-limit', '-1'],
			['-n', '0'],
			['--solver', '../x.msc'],
			['--output-mode', 'html'],
			['../main.mzn'],
			['/stdin/stdin.dzn'],
			['notes.txt'],
			[1]
		])
			expect(() => validateMiniZincArgs(args), JSON.stringify(args)).toThrow(
				expect.objectContaining({ code: 'runtime-configuration' })
			);
		expect(() => validateMiniZincArgs(Array(65).fill('-a'))).toThrow(/at most 64/);
	});

	it('turns MiniZinc errors in workspace files into editor diagnostics', async () => {
		const { minizincDiagnostics } = await helpers();
		expect(
			minizincDiagnostics(
				[
					"Error: type error: undefined identifier `y', did you mean `x'?",
					'/workspace/main.mzn:2.12',
					'',
					'/workspace/lib/m.mzn:1.13-17:',
					'var 1..3: x solve satisfy;',
					'            ^^^^^',
					"Error: unexpected item, expecting ';' or end of file",
					'Warning: model inconsistency detected',
					'/workspace/main.mzn:3.1-4.2',
					'  in binary',
					'Error: assertion failed',
					'/usr/share/minizinc/std/stdlib.mzn:9.1-5'
				].join('\n')
			)
		).toEqual([
			{
				fileName: '/workspace/main.mzn',
				lineNumber: 2,
				columnNumber: 12,
				severity: 'error',
				message: "type error: undefined identifier `y', did you mean `x'?"
			},
			{
				fileName: '/workspace/lib/m.mzn',
				lineNumber: 1,
				columnNumber: 13,
				endColumnNumber: 18,
				severity: 'error',
				message: "unexpected item, expecting ';' or end of file"
			},
			{
				fileName: '/workspace/main.mzn',
				lineNumber: 3,
				columnNumber: 1,
				severity: 'warning',
				message: 'model inconsistency detected'
			}
		]);
	});

	it('waits for terminal input only when the model declares data without a value', async () => {
		expect(MINIZINC_STDIN_HINT.test(editorDefaults.minizinc)).toBe(true);
		for (const source of [
			'int: n;',
			'  array[1..n] of int: weights;  % data',
			'set of int: S;',
			'enum Colour;'
		])
			expect(MINIZINC_STDIN_HINT.test(source), source).toBe(true);
		for (const source of [
			'int: n = 3;',
			'var 1..3: x;',
			'array[1..3] of var int: x;',
			'% int: n;',
			'constraint forall(i in 1..3)(true);',
			'predicate p(int: x);',
			'solve satisfy;'
		])
			expect(MINIZINC_STDIN_HINT.test(source), source).toBe(false);
		const { workspacePath } = await helpers();
		for (const path of ['../x.mzn', '/a.mzn', 'a//b', 'a\\b', 'a/./b'])
			expect(() => workspacePath(path)).toThrow();
		expect(workspacePath('lib/data.dzn')).toBe('/workspace/lib/data.dzn');
	});

	it('runs each solve in a fresh, verified module Worker with prebuffered stdin', () => {
		const sandbox = new MiniZinc();
		expect(sandbox.stdinMode).toBe('prebuffered');
		const config = (sandbox as unknown as { config: Record<string, unknown> }).config;
		expect(config).toMatchObject({
			languageId: 'MINIZINC',
			defaultActivePath: 'main.mzn',
			workerLifetime: { mode: 'per-run' },
			inlineVerifiedWorker: true,
			moduleWorker: true,
			includeExecutionLimits: true,
			runtimePreflightDelivery: 'transfer-owned'
		});
	});
});
