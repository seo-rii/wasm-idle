import { describe, expect, it, vi } from 'vitest';

import {
	createGraphqlWorkerService,
	createHaskellWorkerService,
	createZigWorkerService,
	createTypeScriptWorkerService,
	startWorkerLanguageServer,
	type WorkerLanguageService
} from '../src/index.js';

class FakeWorkerScope {
	readonly messages: unknown[] = [];
	private readonly listeners = new Set<(event: MessageEvent<unknown>) => void>();

	addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void) {
		if (type === 'message') this.listeners.add(listener);
	}

	postMessage(message: unknown) {
		this.messages.push(message);
	}

	dispatch(message: unknown) {
		for (const listener of this.listeners) {
			listener({ data: message } as MessageEvent<unknown>);
		}
	}
}

describe('startWorkerLanguageServer', () => {
	it.each(['zig', 'haskell'] as const)(
		'compiles only the selected %s entry and rechecks it when a dependency changes',
		async (language) => {
			const scope = new FakeWorkerScope();
			const ext = language === 'zig' ? 'zig' : 'hs';
			const main = 'file:///workspace/main.' + ext;
			const sibling = 'file:///workspace/src/Helper.' + ext;
			const ambiguous = 'file:///workspace/other/Helper.' + ext;
			const error = {
				fileName: 'src/Helper.' + ext,
				message: 'in dependency',
				severity: 'error' as const
			};
			const compile = vi.fn(async () => ({
				success: false,
				diagnostics: [error, { ...error, fileName: 'Helper.' + ext, message: 'ambiguous' }]
			}));
			const host = async () => ({ compile });
			const service =
				language === 'zig'
					? createZigWorkerService(host)
					: createHaskellWorkerService(host);
			service.diagnosticDelay = 0;
			startWorkerLanguageServer(service, scope);
			scope.dispatch({
				type: 'init',
				options: {
					compilerUrl: 'zig',
					stdlibUrl: 'stdlib',
					moduleUrl: 'ghc',
					rootfsUrl: 'rootfs',
					bsdtarUrl: 'tar'
				}
			});
			await vi.waitFor(() => expect(scope.messages).toContainEqual({ type: 'ready' }));
			const notify = (method: string, params: unknown) =>
				scope.dispatch({ jsonrpc: '2.0', method, params });
			const select = (uri: string) => notify('$/wasmIdle/diagnosticEntry', { uri });
			select(main);
			for (const uri of [sibling, ambiguous, main])
				notify('textDocument/didOpen', {
					textDocument: { uri, languageId: language, version: 1, text: 'original' }
				});
			await vi.waitFor(() =>
				expect(scope.messages).toContainEqual({
					jsonrpc: '2.0',
					method: 'textDocument/publishDiagnostics',
					params: {
						uri: sibling,
						diagnostics: [expect.objectContaining({ message: 'in dependency' })]
					}
				})
			);
			expect(compile).toHaveBeenCalledOnce();
			expect(compile).toHaveBeenCalledWith(
				expect.objectContaining({ activePath: 'main.' + ext })
			);
			notify('textDocument/didChange', {
				textDocument: { uri: sibling, version: 2 },
				contentChanges: [{ text: 'fixed' }]
			});
			await vi.waitFor(() => expect(compile).toHaveBeenCalledTimes(2));
			expect(compile).toHaveBeenLastCalledWith(
				expect.objectContaining({
					activePath: 'main.' + ext,
					workspaceFiles: expect.arrayContaining([
						{ path: 'src/Helper.' + ext, content: 'fixed' }
					])
				})
			);
			select(sibling);
			await vi.waitFor(() => expect(compile).toHaveBeenCalledTimes(3));
			expect(compile).toHaveBeenLastCalledWith(
				expect.objectContaining({ activePath: 'src/Helper.' + ext })
			);
			notify('exit', {});
		}
	);

	it('drops a late entry report after switching active files', async () => {
		const scope = new FakeWorkerScope();
		const first = 'file:///a.zig';
		const second = 'file:///b.zig';
		const error = {
			range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
			message: 'obsolete'
		};
		let finish!: () => void;
		const pending = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const entryDiagnostics = vi.fn(async ({ uri }: { uri: string }) => {
			if (uri === first) await pending;
			return new Map([[uri, uri === first ? [error] : []]]);
		});
		startWorkerLanguageServer(
			{ name: 'test', entryDiagnostics, diagnosticScheduling: 'latest-only' },
			scope
		);
		scope.dispatch({ type: 'init' });
		await vi.waitFor(() => expect(scope.messages).toContainEqual({ type: 'ready' }));
		for (const uri of [first, second]) {
			scope.dispatch({
				jsonrpc: '2.0',
				method: '$/wasmIdle/diagnosticEntry',
				params: { uri }
			});
			scope.dispatch({
				jsonrpc: '2.0',
				method: 'textDocument/didOpen',
				params: { textDocument: { uri, text: 'source' } }
			});
			if (uri === first)
				await vi.waitFor(() => expect(entryDiagnostics).toHaveBeenCalledOnce());
		}
		finish();
		await vi.waitFor(() => expect(entryDiagnostics).toHaveBeenCalledTimes(2));
		expect(JSON.stringify(scope.messages)).not.toContain('obsolete');
		scope.dispatch({ jsonrpc: '2.0', method: 'exit' });
	});

	it('defers background diagnostics during Run, keeps requests live and resumes only dirty documents', async () => {
		const scope = new FakeWorkerScope();
		let finish!: (result: []) => void;
		const diagnostics = vi
			.fn(() => Promise.resolve([] as []))
			.mockImplementationOnce(
				() =>
					new Promise<[]>((resolve) => {
						finish = resolve;
					})
			);
		const uri = 'file:///main.ts';
		const textDocument = { uri, languageId: 'typescript', version: 1, text: 'first' };
		startWorkerLanguageServer(
			{
				name: 'example',
				diagnosticScheduling: 'latest-only',
				diagnostics,
				hover: () => ({ contents: 'available' })
			},
			scope
		);
		scope.dispatch({ type: 'init', options: {} });
		await vi.waitFor(() => expect(scope.messages).toContainEqual({ type: 'ready' }));
		const pause = (paused: boolean) =>
			scope.dispatch({
				jsonrpc: '2.0',
				method: '$/wasmIdle/diagnosticsPaused',
				params: { paused }
			});
		scope.dispatch({
			jsonrpc: '2.0',
			method: 'textDocument/didOpen',
			params: { textDocument }
		});
		await vi.waitFor(() => expect(diagnostics).toHaveBeenCalledOnce());
		pause(true);
		scope.dispatch({
			jsonrpc: '2.0',
			method: 'textDocument/didChange',
			params: { textDocument: { uri, version: 2 }, contentChanges: [{ text: 'latest' }] }
		});
		scope.dispatch({
			jsonrpc: '2.0',
			method: 'textDocument/hover',
			id: 1,
			params: { textDocument: { uri }, position: { line: 0, character: 1 } }
		});
		finish([]);
		await vi.waitFor(() =>
			expect(scope.messages).toContainEqual({
				jsonrpc: '2.0',
				id: 1,
				result: { contents: 'available' }
			})
		);
		expect(scope.messages).not.toContainEqual(
			expect.objectContaining({ method: 'textDocument/publishDiagnostics' })
		);
		pause(false);
		await vi.waitFor(() => expect(diagnostics).toHaveBeenCalledTimes(2));
		expect(diagnostics).toHaveBeenLastCalledWith(
			expect.objectContaining({ text: 'latest' }),
			expect.anything()
		);
		pause(true);
		pause(false);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(diagnostics).toHaveBeenCalledTimes(2);
		scope.dispatch({ jsonrpc: '2.0', method: 'exit' });
	});

	it('reports method not found for unimplemented workspace requests without a document', async () => {
		const scope = new FakeWorkerScope();
		startWorkerLanguageServer({ name: 'example' }, scope);
		scope.dispatch({ type: 'init', options: {} });
		await vi.waitFor(() => expect(scope.messages).toContainEqual({ type: 'ready' }));
		scope.dispatch({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
		scope.dispatch({
			jsonrpc: '2.0',
			id: 2,
			method: 'workspace/symbol',
			params: { query: 'a' }
		});
		await vi.waitFor(() =>
			expect(scope.messages).toContainEqual({
				jsonrpc: '2.0',
				id: 2,
				error: { code: -32601, message: 'Method not found: workspace/symbol' }
			})
		);
		scope.dispatch({ jsonrpc: '2.0', method: 'exit' });
	});
	it.each(['rootUri', 'workspaceFolders', 'configured'] as const)(
		'resolves GraphQL sibling schemas against the %s project root',
		async (rootSource) => {
			const scope = new FakeWorkerScope();
			const project = 'file:///User/Graph%20QL';
			const uri = project + '/src/query.graphql';
			startWorkerLanguageServer(createGraphqlWorkerService(), scope);
			scope.dispatch({
				type: 'init',
				options: {
					workspaceRootUri: rootSource === 'configured' ? project : undefined,
					workspaceFiles: [
						{ path: 'schema.graphql', content: 'type Query { root: String }' },
						{ path: 'src/schema.graphql', content: 'type Query { nested: String }' }
					]
				}
			});
			await vi.waitFor(() => expect(scope.messages).toContainEqual({ type: 'ready' }));
			scope.dispatch({
				jsonrpc: '2.0',
				id: 1,
				method: 'initialize',
				params:
					rootSource === 'workspaceFolders'
						? {
								rootUri: null,
								workspaceFolders: [{ uri: project + '/', name: 'Graph QL' }]
							}
						: { rootUri: rootSource === 'configured' ? project + '/src' : project }
			});
			scope.dispatch({
				jsonrpc: '2.0',
				method: 'textDocument/didOpen',
				params: {
					textDocument: { uri, version: 1, languageId: 'graphql', text: '{ nested }' }
				}
			});
			await vi.waitFor(() =>
				expect(scope.messages).toContainEqual({
					jsonrpc: '2.0',
					method: 'textDocument/publishDiagnostics',
					params: { uri, diagnostics: [] }
				})
			);
			scope.dispatch({ jsonrpc: '2.0', method: 'exit' });
		}
	);

	it('publishes compiler results at the owning URI and clears removed dependency errors', async () => {
		const scope = new FakeWorkerScope();
		const entry = 'file:///workspace/main.ts';
		const helper = 'file:///workspace/a%20b.ts';
		const error = {
			range: { start: { line: 3, character: 4 }, end: { line: 3, character: 5 } },
			message: 'Missing symbol'
		};
		const service = {
			name: 'project compiler',
			diagnosticsByUri: vi.fn((document: { text: string }) =>
				document.text === 'invalid'
					? new Map([[helper, [error]]])
					: new Map<string, (typeof error)[]>()
			)
		};
		startWorkerLanguageServer(service, scope);
		const publish = (uri: string, diagnostics: unknown[]) =>
			expect(scope.messages).toContainEqual({
				jsonrpc: '2.0',
				method: 'textDocument/publishDiagnostics',
				params: { uri, diagnostics }
			});
		scope.dispatch({
			jsonrpc: '2.0',
			method: 'textDocument/didOpen',
			params: { textDocument: { uri: entry, version: 1, text: 'invalid' } }
		});
		await vi.waitFor(() => publish(helper, [error]));
		publish(entry, []);
		scope.messages.length = 0;
		scope.dispatch({
			jsonrpc: '2.0',
			method: 'textDocument/didChange',
			params: {
				textDocument: { uri: entry, version: 2 },
				contentChanges: [{ text: 'valid' }]
			}
		});
		await vi.waitFor(() => publish(helper, []));
		scope.dispatch({ jsonrpc: '2.0', method: 'exit' });
	});

	it('updates TypeScript importers after dependency edits, closes and version-one reopens', async () => {
		const scope = new FakeWorkerScope();
		startWorkerLanguageServer(createTypeScriptWorkerService('typescript'), scope);
		scope.dispatch({
			type: 'init',
			options: { libFiles: {}, compilerOptions: { noLib: true } }
		});
		await vi.waitFor(() => expect(scope.messages).toContainEqual({ type: 'ready' }));
		const main = 'file:///workspace/main.ts',
			helper = 'file:///workspace/value.ts';
		const open = (uri: string, text: string) =>
			scope.dispatch({
				jsonrpc: '2.0',
				method: 'textDocument/didOpen',
				params: { textDocument: { uri, languageId: 'typescript', version: 1, text } }
			});
		const has = (uri: string, code?: number) =>
			expect(scope.messages).toContainEqual(
				expect.objectContaining({
					method: 'textDocument/publishDiagnostics',
					params: {
						uri,
						diagnostics: code
							? expect.arrayContaining([expect.objectContaining({ code })])
							: []
					}
				})
			);
		open(helper, 'export const value = 42;');
		open(main, 'import { value } from "./value"; export const n: number = value;');
		await vi.waitFor(() => has(main), { timeout: 4000 });
		scope.messages.length = 0;
		scope.dispatch({
			jsonrpc: '2.0',
			method: 'textDocument/didChange',
			params: {
				textDocument: { uri: helper, version: 2 },
				contentChanges: [{ text: 'export const value = "changed";' }]
			}
		});
		await vi.waitFor(() => has(main, 2322), { timeout: 4000 });
		scope.messages.length = 0;
		scope.dispatch({
			jsonrpc: '2.0',
			method: 'textDocument/didClose',
			params: { textDocument: { uri: helper } }
		});
		await vi.waitFor(() => has(main, 2307), { timeout: 4000 });
		scope.messages.length = 0;
		open(helper, 'export const value: number = "reopened";');
		await vi.waitFor(() => has(helper, 2322), { timeout: 4000 });
		await vi.waitFor(() => has(main), { timeout: 4000 });
		scope.dispatch({ jsonrpc: '2.0', method: 'exit' });
	});

	it('waits for service disposal once across shutdown and exit', async () => {
		const scope = new FakeWorkerScope();
		let release!: () => void;
		const dispose = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				})
		);
		startWorkerLanguageServer({ name: 'test', dispose }, scope);
		scope.dispatch({ jsonrpc: '2.0', id: 42, method: 'shutdown' });
		scope.dispatch({ jsonrpc: '2.0', method: 'exit' });
		await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
		expect(scope.messages).not.toContainEqual({ jsonrpc: '2.0', id: 42, result: null });
		release();
		await vi.waitFor(() =>
			expect(scope.messages).toContainEqual({ jsonrpc: '2.0', id: 42, result: null })
		);
		scope.dispatch({ jsonrpc: '2.0', method: 'exit' });
		expect(dispose).toHaveBeenCalledOnce();
	});

	it('releases partially initialized resources on exit and suppresses a late ready message', async () => {
		const scope = new FakeWorkerScope();
		let finish!: () => void;
		const initialize = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				})
		);
		const dispose = vi.fn();
		startWorkerLanguageServer({ name: 'test', initialize, dispose }, scope);
		scope.dispatch({ type: 'init' });
		await vi.waitFor(() => expect(initialize).toHaveBeenCalledOnce());
		scope.dispatch({ jsonrpc: '2.0', method: 'exit' });
		expect(dispose).not.toHaveBeenCalled();
		finish();
		await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
		expect(scope.messages).not.toContainEqual({ type: 'ready' });
	});

	it('accepts Monaco didChange notifications that arrive before didOpen', async () => {
		const source = '<?php\nfunction main() {\n';
		const scope = new FakeWorkerScope();
		const diagnostics = vi.fn<WorkerLanguageService['diagnostics']>((document) => [
			{
				range: {
					start: { line: 1, character: 0 },
					end: { line: 1, character: 1 }
				},
				severity: 1,
				source: 'test-lsp',
				message: `saw ${document.text.length} bytes`
			}
		]);

		startWorkerLanguageServer(
			{
				name: 'test-lsp',
				diagnosticDelay: 0,
				diagnostics
			},
			scope
		);

		scope.dispatch({ type: 'init' });
		scope.dispatch({
			jsonrpc: '2.0',
			method: 'textDocument/didChange',
			params: {
				textDocument: { uri: 'file:///workspace/main.php', version: 3 },
				contentChanges: [{ text: source }]
			}
		});

		await vi.waitFor(() =>
			expect(scope.messages).toContainEqual({
				jsonrpc: '2.0',
				method: 'textDocument/publishDiagnostics',
				params: {
					uri: 'file:///workspace/main.php',
					diagnostics: [
						{
							range: {
								start: { line: 1, character: 0 },
								end: { line: 1, character: 1 }
							},
							severity: 1,
							source: 'test-lsp',
							message: `saw ${source.length} bytes`
						}
					]
				}
			})
		);
		expect(diagnostics).toHaveBeenCalledWith(
			expect.objectContaining({
				uri: 'file:///workspace/main.php',
				languageId: '',
				version: 3,
				text: source
			}),
			expect.any(Object)
		);
	});

	it('returns neutral responses for feature requests before a document is open', async () => {
		const scope = new FakeWorkerScope();

		startWorkerLanguageServer({ name: 'test-lsp' }, scope);
		scope.dispatch({ type: 'init' });
		scope.dispatch({
			jsonrpc: '2.0',
			id: 1,
			method: 'textDocument/documentSymbol',
			params: {
				textDocument: { uri: 'file:///workspace/main.php' }
			}
		});
		scope.dispatch({
			jsonrpc: '2.0',
			id: 2,
			method: 'textDocument/hover',
			params: {
				textDocument: { uri: 'file:///workspace/main.php' },
				position: { line: 0, character: 0 }
			}
		});

		expect(scope.messages).toContainEqual({ jsonrpc: '2.0', id: 1, result: [] });
		expect(scope.messages).toContainEqual({ jsonrpc: '2.0', id: 2, result: null });
	});

	it('reports numeric progress for worker initialization stages', async () => {
		const scope = new FakeWorkerScope();

		startWorkerLanguageServer(
			{
				name: 'test-lsp',
				initialize(_options, context) {
					context.reportProgress('load-test-runtime');
					context.reportProgress('download-test-runtime', 3, 6);
				}
			},
			scope
		);
		scope.dispatch({ type: 'init' });

		await vi.waitFor(() => expect(scope.messages).toContainEqual({ type: 'ready' }));
		expect(scope.messages).toContainEqual({
			type: 'progress',
			stage: 'startup',
			loaded: 0,
			total: 1
		});
		expect(scope.messages).toContainEqual({
			type: 'progress',
			stage: 'load-test-runtime',
			loaded: 0.45,
			total: 1
		});
		expect(scope.messages).toContainEqual({
			type: 'progress',
			stage: 'download-test-runtime',
			loaded: 3,
			total: 6
		});
		expect(scope.messages).toContainEqual({
			type: 'progress',
			stage: 'ready',
			loaded: 1,
			total: 1
		});
	});

	it('treats structured-clone notifications with id undefined as notifications', async () => {
		const scope = new FakeWorkerScope();
		const diagnostics = vi.fn<WorkerLanguageService['diagnostics']>(() => []);

		startWorkerLanguageServer(
			{
				name: 'test-lsp',
				diagnosticDelay: 0,
				diagnostics
			},
			scope
		);

		scope.dispatch({ type: 'init' });
		scope.dispatch({
			jsonrpc: '2.0',
			id: undefined,
			method: 'textDocument/didOpen',
			params: {
				textDocument: {
					uri: 'file:///workspace/main.ts',
					languageId: 'typescript',
					version: 1,
					text: 'const value: number = "x";\n'
				}
			}
		});

		await vi.waitFor(() => expect(diagnostics).toHaveBeenCalledTimes(1));
		expect(scope.messages).not.toContainEqual(
			expect.objectContaining({
				jsonrpc: '2.0',
				id: null,
				error: expect.any(Object)
			})
		);
	});

	it('skips stale diagnostics before invoking a language service', async () => {
		const scope = new FakeWorkerScope();
		const diagnostics = vi.fn<WorkerLanguageService['diagnostics']>(() => []);

		startWorkerLanguageServer(
			{
				name: 'test-lsp',
				diagnosticDelay: 0,
				diagnostics
			},
			scope
		);

		scope.dispatch({ type: 'init' });
		scope.dispatch({
			jsonrpc: '2.0',
			method: 'textDocument/didOpen',
			params: {
				textDocument: {
					uri: 'file:///workspace/main.ts',
					languageId: 'typescript',
					version: 1,
					text: 'const value = 1;\n'
				}
			}
		});
		scope.dispatch({
			jsonrpc: '2.0',
			method: 'textDocument/didChange',
			params: {
				textDocument: { uri: 'file:///workspace/main.ts', version: 2 },
				contentChanges: [{ text: 'const value: number = "x";\n' }]
			}
		});

		await vi.waitFor(() => expect(diagnostics).toHaveBeenCalledTimes(1));
		expect(diagnostics).toHaveBeenCalledWith(
			expect.objectContaining({
				version: 2,
				text: 'const value: number = "x";\n'
			}),
			expect.any(Object)
		);
	});
});

it.each(['cancel', 'edit', 'close'] as const)(
	'answers exactly once for stale completion after %s',
	async (reason) => {
		const scope = new FakeWorkerScope();
		const uri = 'file:///workspace/main.ts';
		let release!: (result: string[]) => void;
		let signal!: AbortSignal;
		startWorkerLanguageServer(
			{
				name: 'slow',
				completion(_document, _position, context) {
					signal = context.signal!;
					return new Promise<string[]>((resolve) => {
						release = resolve;
					});
				}
			},
			scope
		);
		const dispatch = (method: string, params: unknown, id?: number) =>
			scope.dispatch({ jsonrpc: '2.0', method, params, id });
		dispatch('textDocument/didOpen', { textDocument: { uri, text: 'abc', version: 1 } });
		dispatch(
			'textDocument/completion',
			{ textDocument: { uri }, position: { line: 0, character: 1 } },
			4
		);
		if (reason === 'cancel') dispatch('$/cancelRequest', { id: 4 });
		if (reason === 'edit')
			dispatch('textDocument/didChange', {
				textDocument: { uri, version: 2 },
				contentChanges: [{ text: 'def' }]
			});
		if (reason === 'close') dispatch('textDocument/didClose', { textDocument: { uri } });
		expect(signal.aborted).toBe(true);
		release(['stale']);
		await Promise.resolve();
		expect(scope.messages.filter((m) => (m as { id?: number }).id === 4)).toEqual([
			expect.objectContaining({
				error: expect.objectContaining({ code: reason === 'cancel' ? -32800 : -32801 })
			})
		]);
	}
);
