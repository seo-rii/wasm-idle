import { beforeEach, describe, expect, it, vi } from 'vitest';

const { importRuntimeModuleMock } = vi.hoisted(() => ({
	importRuntimeModuleMock: vi.fn()
}));

vi.mock('$lib/playground/runtimeModule', () => ({
	importRuntimeModule: importRuntimeModuleMock
}));

async function loadWorker() {
	await import('./sqlite');
	await (globalThis as any).self.onmessage({
		data: {
			load: true,
			moduleUrl: '/wasm-sqlite/runtime.mjs'
		}
	});
}

describe('SQLite worker', () => {
	beforeEach(() => {
		vi.resetModules();
		importRuntimeModuleMock.mockReset();
		importRuntimeModuleMock.mockImplementation(async () => ({
			default: (await import('sql.js')).default,
			sqliteWasmUrl: '/node_modules/sql.js/dist/sql-wasm.wasm'
		}));
		(globalThis as any).self = globalThis as any;
		(globalThis as any).postMessage = vi.fn();
	});

	it('executes SQL and prints result sets as tab-separated tables', async () => {
		await loadWorker();
		await (globalThis as any).self.onmessage({
			data: {
				code: 'SELECT 1;',
				prepare: true,
				activePath: 'main.sql',
				workspaceFiles: []
			}
		});
		expect((globalThis as any).postMessage).not.toHaveBeenCalledWith({
			progress: expect.objectContaining({ kind: 'ready' })
		});
		await (globalThis as any).self.onmessage({
			data: {
				code: `CREATE TABLE numbers (n INTEGER NOT NULL);
INSERT INTO numbers VALUES (4);
SELECT 'factorial_plus_bonus=' || 27 AS result;`,
				prepare: false,
				activePath: 'main.sql',
				workspaceFiles: []
			}
		});

		const messages = (globalThis as any).postMessage.mock.calls.map(
			([message]: [any]) => message
		);
		const readyIndex = messages.findIndex((message: any) => message.progress?.kind === 'ready');
		expect(messages.filter((message: any) => message.progress?.kind === 'ready')).toEqual([
			{
				progress: {
					kind: 'ready',
					state: 'running',
					reason: 'started',
					label: 'SQLite query started'
				}
			}
		]);
		expect(readyIndex).toBeGreaterThanOrEqual(0);
		expect(readyIndex).toBeLessThan(
			messages.findIndex(
				(message: any) => message.output === 'result\nfactorial_plus_bonus=27\n'
			)
		);
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ load: true });
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({
			output: 'result\nfactorial_plus_bonus=27\n'
		});
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ results: true });
	}, 15000);

	it('prints the exact signed 64-bit integer range without changing the other SQLite types', async () => {
		await loadWorker();
		await (globalThis as any).self.onmessage({
			data: {
				code: "SELECT 9007199254740993 AS n, 9223372036854775807 AS hi, -9223372036854775808 AS lo, 1.25 AS f, NULL AS missing, x'00ff' AS bytes;"
			}
		});
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({
			output: "n\thi\tlo\tf\tmissing\tbytes\n9007199254740993\t9223372036854775807\t-9223372036854775808\t1.25\tNULL\tx'00ff'\n"
		});
	});

	it.each([
		['query.sql', 'main.sql'],
		['reports/query.SQL', 'schema.SQL'],
		['reports/query.sql', 'nested/Schema.SqL']
	])(
		'excludes the active %s and executes the auxiliary %s',
		async (activePath, schemaPath) => {
			await loadWorker();
			await (globalThis as any).self.onmessage({
				data: {
					code: 'SELECT n FROM numbers;',
					activePath,
					workspaceFiles: [
						{
							path: schemaPath,
							content:
								'CREATE TABLE numbers(n INTEGER); INSERT INTO numbers VALUES(7);'
						},
						{ path: activePath, content: 'INSERT INTO numbers VALUES(99);' }
					]
				}
			});

			expect((globalThis as any).postMessage).not.toHaveBeenCalledWith({
				error: expect.anything()
			});
			expect((globalThis as any).postMessage).toHaveBeenCalledWith({ output: 'n\n7\n' });
			expect((globalThis as any).postMessage).toHaveBeenCalledWith({ results: true });
		},
		15000
	);

	it('runs UTF-8 workspace setup supplied as bytes', async () => {
		await loadWorker();
		await (globalThis as any).self.onmessage({
			data: {
				code: 'SELECT n FROM example;',
				workspaceFiles: [{
					path: 'setup.sql',
					content: new TextEncoder().encode("CREATE TABLE example AS SELECT '한글' AS n;")
				}]
			}
		});
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ output: 'n\n한글\n' });
	});

	it('reports ready after every workspace setup query and before the main query', async () => {
		const exec = vi.fn(() => []);
		const iterateStatements = vi.fn(() => []);
		const close = vi.fn();
		importRuntimeModuleMock.mockResolvedValue({
			default: vi.fn(async () => ({
				Database: vi.fn(function MockDatabase() {
					return { close, exec, iterateStatements };
				})
			})),
			sqliteWasmUrl: '/sqlite.wasm'
		});

		await loadWorker();
		await (globalThis as any).self.onmessage({
			data: {
				code: 'SELECT * FROM numbers;',
				prepare: false,
				activePath: 'main.sql',
				workspaceFiles: [
					{ path: 'schema.sql', content: 'CREATE TABLE numbers(n INTEGER);' },
					{ path: 'seed.sql', content: 'INSERT INTO numbers VALUES (5);' },
					{ path: 'main.sql', content: 'SELECT 0;' }
				]
			}
		});

		const readyCall = (globalThis as any).postMessage.mock.calls.findIndex(
			([message]: [any]) => message.progress?.kind === 'ready'
		);
		expect(exec).toHaveBeenNthCalledWith(1, 'CREATE TABLE numbers(n INTEGER);');
		expect(exec).toHaveBeenNthCalledWith(2, 'INSERT INTO numbers VALUES (5);');
		expect(iterateStatements).toHaveBeenCalledWith('SELECT * FROM numbers;');
		expect(exec.mock.invocationCallOrder[1]).toBeLessThan(
			(globalThis as any).postMessage.mock.invocationCallOrder[readyCall]
		);
		expect((globalThis as any).postMessage.mock.invocationCallOrder[readyCall]).toBeLessThan(
			iterateStatements.mock.invocationCallOrder[0]
		);
		expect(close).toHaveBeenCalledOnce();
	});

	it('does not report ready when a workspace setup query fails', async () => {
		const exec = vi.fn((sql: string) => {
			if (sql.includes('BROKEN SETUP')) throw new Error('bad sqlite setup');
			return [];
		});
		const close = vi.fn();
		importRuntimeModuleMock.mockResolvedValue({
			default: vi.fn(async () => ({
				Database: vi.fn(function MockDatabase() {
					return { close, exec };
				})
			})),
			sqliteWasmUrl: '/sqlite.wasm'
		});

		await loadWorker();
		await (globalThis as any).self.onmessage({
			data: {
				code: 'SELECT 1;',
				prepare: false,
				activePath: 'main.sql',
				workspaceFiles: [{ path: 'setup.sql', content: 'BROKEN SETUP;' }]
			}
		});

		expect((globalThis as any).postMessage).not.toHaveBeenCalledWith({
			progress: expect.objectContaining({ kind: 'ready' })
		});
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ error: 'setup.sql: bad sqlite setup' });
		expect(exec).toHaveBeenCalledOnce();
		expect(close).toHaveBeenCalledOnce();
	});

	it('finishes the iterator after a step failure without executing later statements', async () => {
		const laterStep = vi.fn();
		const next = vi.fn()
			.mockReturnValueOnce({ value: { step: () => { throw new Error('first failure'); } } })
			.mockReturnValueOnce({ value: { step: laterStep } })
			.mockImplementationOnce(() => { throw new Error('later prepare failure'); });
		const statements = { next, [Symbol.iterator]() { return this; } };
		const close = vi.fn();
		importRuntimeModuleMock.mockResolvedValue({
			default: async () => ({
				Database: class {
					iterateStatements() { return statements; }
					close = close;
				}
			}),
			sqliteWasmUrl: '/sqlite.wasm'
		});
		await loadWorker();
		await (globalThis as any).self.onmessage({ data: { code: 'test script' } });
		expect(next).toHaveBeenCalledTimes(3);
		expect(laterStep).not.toHaveBeenCalled();
		expect(close).toHaveBeenCalledOnce();
		expect((globalThis as any).postMessage).toHaveBeenCalledWith({ error: 'first failure' });
	});

	it('reports SQLite execution failures as worker errors', async () => {
		await loadWorker();
		await (globalThis as any).self.onmessage({
			data: {
				code: 'select missing from nowhere;',
				prepare: false,
				activePath: 'main.sql',
				workspaceFiles: []
			}
		});

		expect((globalThis as any).postMessage).toHaveBeenCalledWith({
			error: expect.stringContaining('no such table')
		});
	}, 15000);
});
