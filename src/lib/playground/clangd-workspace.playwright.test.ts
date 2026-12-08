// @vitest-environment node
import { expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';

it(
	'uses the compilation database for native clangd symbols and references in unopened files',
	{
		skip: process.env.WASM_IDLE_RUN_CLANGD_WORKSPACE !== '1',
		timeout: 180_000
	},
	async () => {
		const browserUrl = process.env.WASM_IDLE_BROWSER_URL;
		if (!browserUrl)
			throw new Error('Set WASM_IDLE_BROWSER_URL to the running Vite dev server.');
		const browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable()
		});
		try {
			const context = await browser.newContext();
			await addBrowserTestCookies(context, browserUrl);
			const page = await context.newPage();
			const probe = new URL('__clangd_workspace__', browserUrl).href;
			await page.route(probe, (route) =>
				route.fulfill({ contentType: 'text/html', body: '<title>clangd workspace</title>' })
			);
			await page.goto(probe);
			const logs: string[] = [];
			page.on('console', (message) => {
				if (message.text().includes('[wasm-idle:clangd-worker] stderr'))
					logs.push(message.text());
			});
			const result = await page.evaluate(async (base) => {
				if (crossOriginIsolated || typeof SharedArrayBuffer !== 'undefined')
					throw new Error('Expected a document without shared memory');
				const { getCppLanguageServer } = await new Function('url', 'return import(url)')(
					new URL('packages/lsp/dist/clangd/index.js', base).href
				);
				const main = 'file:///workspace/main.cpp';
				const sibling = 'file:///workspace/src/sibling%20file.cpp';
				const snapshot = [
					'#include <project.h>',
					'#if ENABLE_SIBLING && __cplusplus >= 202002L',
					'int sibling_query_marker() { return project_value(); }',
					'#endif'
				].join('\n');
				const handle = await getCppLanguageServer({
					currentUrl: new URL('?lsp-test=1', base).href,
					cpp: { baseUrl: new URL('clangd/', base).href },
					requestTimeoutMs: 60_000,
					compileProfile: { sourceLanguage: 'CPP', cppVersion: 'CPP17' },
					workspaceFiles: [
						{ path: 'include dir/project.h', content: 'int project_value();' },
						{ path: 'src/sibling file.cpp', content: snapshot },
						{
							path: 'compile_commands.json',
							content: JSON.stringify([
								{
									directory: '/workspace',
									file: 'main.cpp',
									arguments: [
										'clang++',
										'-std=c++20',
										'-Imissing',
										'-DMAIN_FILE=1',
										'main.cpp'
									]
								},
								{
									directory: '/workspace',
									file: 'src/sibling file.cpp',
									command:
										'clang++ -std=c++20 -I"include dir" -DENABLE_SIBLING=1 "src/sibling file.cpp"'
								}
							])
						}
					]
				});
				const pending = new Map<number, (message: any) => void>();
				const diagnosticUris: string[] = [];
				const { reader, writer } = handle.transport;
				reader.listen((message: any) => {
					if (typeof message.id === 'number') pending.get(message.id)?.(message);
					if (message.method === 'textDocument/publishDiagnostics')
						diagnosticUris.push(message.params.uri);
				});
				let id = 0;
				const request = (method: string, params: unknown) =>
					new Promise<any>((resolve, reject) => {
						const next = ++id;
						pending.set(next, (message) => {
							pending.delete(next);
							if (message.error) reject(new Error(JSON.stringify(message.error)));
							else resolve(message.result);
						});
						writer.write({ jsonrpc: '2.0', id: next, method, params });
					});
				const notify = (method: string, params: unknown) =>
					writer.write({ jsonrpc: '2.0', method, params });
				const open = (uri: string, text: string) =>
					notify('textDocument/didOpen', {
						textDocument: { uri, text, languageId: 'cpp', version: 1 }
					});
				const symbol = async (query: string) =>
					(await request('workspace/symbol', { query })).map((item: any) => [
						item.name,
						item.location.uri
					]);
				try {
					await request('initialize', {
						processId: null,
						rootUri: 'file:///workspace',
						capabilities: {}
					});
					await notify('initialized', {});
					await open(
						main,
						'#if MAIN_FILE && __cplusplus >= 202002L\nint project_value() { return 7; }\n#endif'
					);
					const first = await symbol('sibling_query_marker');
					const references = (
						await request('textDocument/references', {
							textDocument: { uri: main },
							position: { line: 1, character: 7 },
							context: { includeDeclaration: true }
						})
					).map((location: any) => location.uri);
					const hiddenDiagnostics = diagnosticUris.filter((uri) => uri === sibling);
					await open(sibling, 'int edited_sibling_marker() {return 1;}');
					const edited = await symbol('edited_sibling_marker');
					const obsolete = await symbol('sibling_query_marker');
					await notify('textDocument/didClose', { textDocument: { uri: sibling } });
					const restored = await symbol('sibling_query_marker');
					return { first, references, hiddenDiagnostics, edited, obsolete, restored };
				} finally {
					handle.dispose();
				}
			}, browserUrl);
			const sibling = 'file:///workspace/src/sibling%20file.cpp';
			expect(result.first, logs.join('\n')).toContainEqual(['sibling_query_marker', sibling]);
			expect(result.references, logs.join('\n')).toContain(sibling);
			expect(result.hiddenDiagnostics).toEqual([]);
			expect(result.edited).toContainEqual(['edited_sibling_marker', sibling]);
			expect(result.obsolete).toEqual([]);
			expect(result.restored).toContainEqual(['sibling_query_marker', sibling]);
		} finally {
			await browser.close();
		}
	}
);
