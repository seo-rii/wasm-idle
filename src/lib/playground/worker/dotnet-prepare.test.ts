// @vitest-environment node

import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { createWorkerOutput } from './workerOutput';

const source = readFileSync(new URL('./dotnet.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, {
	compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText;
function harness(prepare?: (request?: { language?: string }) => Promise<void>) {
	const compile = vi.fn();
	const execute = vi.fn();
	const messages: any[] = [];
	const create = vi.fn((_options: { onFatalError: (error: Error) => void }) => ({
		prepare,
		compile
	}));
	const moduleCache = { assetPrefix: 'wasm-dotnet' };
	const installCache = vi.fn((..._args: unknown[]) => moduleCache);
	const importModule = vi.fn(async (..._args: unknown[]) => ({
		createDotnetCompiler: create,
		executeBrowserDotnetArtifact: execute
	}));
	const context: any = {
		exports: {},
		postMessage: (message: unknown) => messages.push(message),
		console,
		fetch: vi.fn(),
		require: (id: string) => {
			if (id === './workerOutput')
				return {
					createWorkerOutput: (emit: (text: string) => void) =>
						createWorkerOutput(emit, { now: () => 0 })
				};
			if (id === '../syncWorkerChannel') return { readSyncChannel: () => '입력' };
			if (id === './moduleAssetCache') return { installModuleAssetCache: installCache };
			if (id === '$lib/playground/runtimeModule')
				return { importRuntimeModule: importModule };
			throw new Error(`Unexpected worker import: ${id}`);
		}
	};
	vm.runInNewContext(code, context);
	const load = (language = 'csharp', persistentCache?: unknown) =>
		context.onmessage({
			data: {
				load: true,
				moduleUrl: 'https://test.invalid/index.js',
				language,
				persistentCache
			}
		});
	return {
		load,
		messages,
		compile,
		execute,
		create,
		installCache,
		importModule,
		moduleCache,
		context
	};
}
describe('.NET worker load readiness', () => {
	it.each(['csharp', 'fsharp', 'vbnet'])(
		'waits for actual %s compiler readiness',
		async (language) => {
			let ready!: () => void;
			const prepare = vi.fn(
				() =>
					new Promise<void>((resolve) => {
						ready = resolve;
					})
			);
			const h = harness(prepare);
			const loading = h.load(language);
			await vi.waitFor(() => expect(prepare).toHaveBeenCalled());
			expect(prepare).toHaveBeenCalledWith({ language });
			expect(h.messages).toEqual([]);
			ready();
			await loading;
			expect(h.messages).toEqual([{ load: true }]);
			expect(h.compile).not.toHaveBeenCalled();
			expect(h.execute).not.toHaveBeenCalled();
		}
	);
	it('keeps legacy runtime modules without prepare compatible', async () => {
		const h = harness();
		await h.load();
		expect(h.messages).toEqual([{ load: true }]);
	});
	it('reports preparation failure without load success and retries the next load', async () => {
		const prepare = vi
			.fn()
			.mockRejectedValueOnce(new Error('prepare failed'))
			.mockResolvedValue(undefined);
		const h = harness(prepare);
		await h.load();
		expect(h.messages.some((m) => m.load)).toBe(false);
		expect(String(h.messages[0].error)).toContain('prepare failed');
		await h.load();
		expect(h.messages.at(-1)).toEqual({ load: true });
		expect(prepare).toHaveBeenCalledTimes(2);
	});

	it('serves pinned wasm-dotnet files through the persistent cache before importing the runtime', async () => {
		const h = harness(async () => {});
		const policy = { enabled: true, maxEntryBytes: 1024 };
		await h.load('csharp', policy);
		const moduleUrl = 'https://test.invalid/index.js';
		expect(h.installCache).toHaveBeenCalledWith(moduleUrl, 'wasm-dotnet', policy);
		expect(h.importModule).toHaveBeenCalledWith(moduleUrl, h.moduleCache);
		expect(h.installCache.mock.invocationCallOrder[0]).toBeLessThan(
			h.importModule.mock.invocationCallOrder[0]!
		);
		expect(h.create).toHaveBeenCalled();
	});
});

it.each(['completed', 'error', 'fatal'] as const)(
	'batches managed console writes and flushes before input and %s',
	async (outcome) => {
		const h = harness();
		await h.load();
		h.compile.mockResolvedValue({ success: true, artifact: {} });
		h.execute.mockImplementation(async (_artifact, { stdout, stderr, readStdin }) => {
			stdout('첫 출력');
			expect(h.messages.at(-1)).toEqual({ output: '첫 출력' });
			for (let i = 0; i < 1_000_000; i++) stdout('x');
			stdout('\uD83D');
			stdout('\uDE42');
			stderr('error ');
			stdout('value?');
			expect(readStdin()).toBe('입력');
			expect(h.messages.at(-1)).toEqual({ requestStdin: true });
			const beforeRead = h.messages.flatMap((message) =>
				message.output ? [message.output] : []
			);
			expect(beforeRead.length).toBeLessThan(70);
			expect(beforeRead.every((text) => text.length <= 16384)).toBe(true);
			expect(beforeRead.join('')).toBe('첫 출력' + 'x'.repeat(1_000_000) + '🙂error value?');
			stdout('last');
			if (outcome === 'fatal') h.create.mock.calls[0]![0].onFatalError(new Error('fatal'));
			if (outcome !== 'completed') throw new Error(outcome);
			return { exitCode: 0 };
		});
		await h.context.onmessage({ data: { code: 'main', stdinChannel: 'stdin' } });
		const read = h.messages.findIndex((message) => message.requestStdin);
		expect(h.messages.slice(read + 1)).toEqual([
			{ output: 'last' },
			...(outcome === 'fatal' ? [{ error: 'fatal', fatal: true }] : []),
			outcome === 'completed' ? { results: true } : { error: outcome }
		]);
	}
);
