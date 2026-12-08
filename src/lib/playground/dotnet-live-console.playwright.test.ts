// @vitest-environment node
import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { openWorkerBrowserPage } from '../../../scripts/worker-browser-page';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';

const cases = [
	[
		'CSHARP',
		'Console.WriteLine("value?"); var n = Console.ReadLine(); Console.WriteLine(n + ":" + (Console.ReadLine() == null));'
	],
	[
		'FSHARP',
		'open System\nprintfn "value?"\nlet n = Console.ReadLine()\nprintfn "%s:%b" n (isNull (Console.ReadLine()))'
	],
	[
		'VBNET',
		'Imports System\nModule Program\n Sub Main()\n Console.WriteLine("value?")\n Dim n = Console.ReadLine()\n Console.WriteLine(n & ":" & (Console.ReadLine() Is Nothing).ToString())\n End Sub\nEnd Module'
	]
] as const;

it.each(cases)(
	'runs %s with live console input and EOF without shared memory',
	{
		skip: process.env.WASM_IDLE_RUN_DOTNET_LIVE !== '1',
		timeout: 200_000
	},
	async (language, source) => {
		const base = process.env.WASM_IDLE_BROWSER_URL!;
		const browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable()
		});
		try {
			const context = await browser.newContext();
			await addBrowserTestCookies(context, base);
			const page = await context.newPage();
			await openWorkerBrowserPage(page, base, false);
			const result = await page.evaluate(
				async ({ base, language, source }) => {
					const { default: Dotnet } = await new Function('url', 'return import(url)')(
						new URL('src/lib/playground/dotnet.ts', base).href
					);
					const sandbox = new Dotnet(language);
					let output = '';
					let sent = false;
					sandbox.output = (text: string) => {
						output += text;
						if (!sent && output.includes('value?')) {
							sent = true;
							sandbox.write('47\n');
							sandbox.eof();
						}
					};
					try {
						await sandbox.load({
							dotnet: { moduleUrl: new URL('wasm-dotnet/index.js', base).href }
						});
						await sandbox.run(source, false, false);
						return output;
					} finally {
						sandbox.terminate();
					}
				},
				{ base, language, source }
			);
			expect(result).toMatch(/value\?\s+47:true/i);
		} finally {
			await browser.close();
		}
	}
);

const languageServers = [
	[
		'csharp',
		'getCSharpLanguageServer',
		'Program.cs',
		'System.Console.WriteLine(MissingDemoValue);'
	],
	['fsharp', 'getFSharpLanguageServer', 'Program.fs', 'printfn "%d" MissingDemoValue'],
	[
		'vbnet',
		'getVisualBasicLanguageServer',
		'Program.vb',
		'Module Program\n Sub Main()\n System.Console.WriteLine(MissingDemoValue)\n End Sub\nEnd Module'
	]
] as const;

it.each(languageServers)(
	'publishes %s compiler diagnostics over the editor protocol without shared memory',
	{ skip: process.env.WASM_IDLE_RUN_DOTNET_LIVE !== '1', timeout: 180_000 },
	async (language, entry, file, source) => {
		const base = process.env.WASM_IDLE_BROWSER_URL!;
		const browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable()
		});
		try {
			const context = await browser.newContext();
			await addBrowserTestCookies(context, base);
			const paths = new Set<string>();
			context.on('request', (request) => paths.add(new URL(request.url()).pathname));
			const page = await context.newPage();
			await openWorkerBrowserPage(page, base, false);
			const diagnostics = await page.evaluate(
				async ({ base, language, entry, file, source }) => {
					const servers = await new Function('url', 'return import(url)')(
						new URL('packages/lsp/dist/dotnet/language-server.js', base).href
					);
					const server = await servers[entry]({ rootUrl: base });
					const uri = 'file:///workspace/' + file;
					const { reader, writer } = server.transport;
					try {
						return await new Promise<Array<{ message: string; severity: number }>>(
							(resolve, reject) => {
								reader.listen(
									(message: {
										id?: number;
										method?: string;
										error?: { message: string };
										params?: {
											uri: string;
											diagnostics: Array<{
												message: string;
												severity: number;
											}>;
										};
									}) => {
										if (message.error)
											return reject(new Error(message.error.message));
										if (message.id === 1) {
											writer.write({
												jsonrpc: '2.0',
												method: 'initialized',
												params: {}
											});
											writer.write({
												jsonrpc: '2.0',
												method: 'textDocument/didOpen',
												params: {
													textDocument: {
														uri,
														languageId: language,
														version: 1,
														text: source
													}
												}
											});
										} else if (
											message.method === 'textDocument/publishDiagnostics' &&
											message.params?.uri === uri
										) {
											resolve(message.params.diagnostics);
										}
									}
								);
								writer.write({
									jsonrpc: '2.0',
									method: 'initialize',
									id: 1,
									params: { rootUri: 'file:///workspace', capabilities: {} }
								});
							}
						);
					} finally {
						server.dispose();
					}
				},
				{ base, language, entry, file, source }
			);
			expect(diagnostics).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						severity: 1,
						message: expect.stringContaining('MissingDemoValue')
					})
				])
			);
			expect([...paths].some((path) => path.includes('/' + language + '-single'))).toBe(true);
		} finally {
			await browser.close();
		}
	}
);
