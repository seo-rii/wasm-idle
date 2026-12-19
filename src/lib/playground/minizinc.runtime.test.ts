// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { editorDefaults } from '../../routes/editor-defaults';
import { WASM_MINIZINC_PROFILE as profile } from './wasmMiniZincVersion';

type WorkerMessage = {
	output?: string;
	stream?: string;
	results?: boolean;
	error?: string;
	failure?: { code?: string };
	diagnostic?: { fileName?: string; lineNumber: number; severity: string; message: string };
	type?: string;
};

const enabled = process.env.WASM_IDLE_RUN_REAL_NODE_MINIZINC === '1';
const base = new URL('../../../static/wasm-minizinc/', import.meta.url);

/**
 * Drives the synced runner Worker's message handler with the pinned payload. Node cannot import
 * blob: modules, so only the dynamic import of the verified loader is redirected; the loader is
 * evaluated with Node's CommonJS helpers it expects in that environment.
 */
async function createRunner() {
	const [workerSource, loader, wasm, data] = await Promise.all([
		readFile(new URL('runner-worker.js', base), 'utf8'),
		readFile(new URL('minizinc.mjs.gz.bin', base)),
		readFile(new URL('minizinc.wasm.gz.bin', base)),
		readFile(new URL('minizinc.data.gz.bin', base))
	]);
	const loaderSource = gunzipSync(loader).toString('utf8');
	const factory = new Function(
		'require',
		'__filename',
		'__dirname',
		loaderSource.replace(
			/\nexport default createMiniZincModule;\n$/u,
			'\nreturn createMiniZincModule;'
		)
	)(createRequire(import.meta.url), 'minizinc.cjs', '.');
	const payload = {
		fingerprint: profile.assets['minizinc.wasm'].sha256,
		'minizinc.mjs': new TextEncoder().encode(loaderSource),
		'minizinc.wasm': new Uint8Array(gunzipSync(wasm)),
		'minizinc.data': new Uint8Array(gunzipSync(data))
	};
	return async (message: Record<string, unknown>) => {
		const messages: WorkerMessage[] = [];
		const self: {
			postMessage: (value: WorkerMessage) => void;
			onmessage?: (event: { data: Record<string, unknown> }) => Promise<void>;
		} = {
			postMessage: (value) => messages.push(value)
		};
		new Function(
			'self',
			'__importVerifiedLoader',
			workerSource.replace(
				'await import(moduleUrl)',
				'await __importVerifiedLoader(moduleUrl)'
			)
		)(self, async () => ({ default: factory }));
		await self.onmessage!({
			data: {
				run: true,
				runtimePreflight: payload,
				limits: { maxWasmMemoryBytes: 512 * 1024 * 1024 },
				activePath: 'main.mzn',
				...message
			}
		});
		const stdout = messages
			.filter((m) => m.stream === 'stdout')
			.map((m) => m.output)
			.join('');
		const stderr = messages
			.filter((m) => m.stream === 'stderr')
			.map((m) => m.output)
			.join('');
		return {
			stdout,
			stderr,
			results: messages.find((m) => m.results !== undefined)?.results,
			error: messages.find((m) => m.error)?.error,
			failure: messages.find((m) => m.failure)?.failure,
			diagnostics: messages.flatMap((m) => (m.diagnostic ? [m.diagnostic] : []))
		};
	};
}

describe.skipIf(!enabled)('real pinned MiniZinc compiler in Node', () => {
	it(
		'solves with the bundled solvers and maps stdin to instance data',
		{ timeout: 120000 },
		async () => {
			const run = await createRunner();
			const sample = await run({ code: editorDefaults.minizinc, stdin: 'n = 4;\n' });
			expect(sample).toMatchObject({ results: true });
			expect(sample.stdout).toMatch(/^4 queens: \[\d, \d, \d, \d\]\n----------\n$/u);

			const json = await run({ code: editorDefaults.minizinc, stdin: '{"n": 5}\n' });
			expect(json.stdout).toMatch(/^5 queens: /u);

			const noData = await run({ code: editorDefaults.minizinc, stdin: '' });
			expect(noData).toMatchObject({ failure: { code: 'runtime' } });
			expect(noData.stderr).toContain("variable `n' must be defined");

			const fixed = await run({
				code: 'var 1..3: x;\nconstraint x > 1;\nsolve maximize x;\n',
				args: ['--solver', 'chuffed', '-a']
			});
			expect(fixed).toMatchObject({
				results: true,
				stdout: 'x = 3;\n----------\n==========\n'
			});

			for (const solver of ['highs', 'cbc']) {
				const mip = await run({
					code: 'var 0..10: x;\nvar 0..10: y;\nconstraint x + 2 * y <= 14;\nsolve maximize 3 * x + 4 * y;\n',
					args: ['--solver', solver]
				});
				expect(mip).toMatchObject({ results: true });
				expect(mip.stdout).toContain('==========');
			}

			const unsat = await run({ code: 'var 1..3: x;\nconstraint x > 5;\nsolve satisfy;\n' });
			expect(unsat).toMatchObject({ results: true });
			expect(unsat.stdout).toContain('=====UNSATISFIABLE=====');

			const typeError = await run({
				code: 'var 1..3: x;\nconstraint x = "a";\nsolve satisfy;\n'
			});
			expect(typeError.failure).toMatchObject({ code: 'runtime' });
			expect(typeError.error).toMatch(/^MiniZinc exited with status 1: Error: type error/u);
			expect(typeError.diagnostics[0]).toMatchObject({
				fileName: '/workspace/main.mzn',
				lineNumber: 2,
				severity: 'error'
			});

			const syntax = await run({ code: 'var 1..3: x solve satisfy;\n' });
			expect(syntax.diagnostics[0]).toMatchObject({
				fileName: '/workspace/main.mzn',
				lineNumber: 1,
				columnNumber: 13,
				endColumnNumber: 18,
				severity: 'error'
			});

			const workspace = await run({
				code: 'int: n;\noutput ["\\(n * 2)\\n"];\n',
				workspaceFiles: [{ path: 'data/input.dzn', content: 'n = 21;' }],
				args: ['data/input.dzn']
			});
			expect(workspace).toMatchObject({ results: true, stdout: '42\n----------\n' });

			const badArgs = await run({ code: 'solve satisfy;', args: ['-o', 'out.txt'] });
			expect(badArgs.failure).toMatchObject({ code: 'runtime-configuration' });

			const lowMemory = await run({
				code: 'solve satisfy;',
				limits: { maxWasmMemoryBytes: 16 * 1024 * 1024 }
			});
			expect(lowMemory.failure).toMatchObject({ code: 'resource-limit' });
		}
	);
});
