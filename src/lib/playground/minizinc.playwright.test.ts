// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startBrowserPreviewServer } from '../../../scripts/browser-preview-server.mjs';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';
import { prepareContainerRuntimePage } from '../../../scripts/container-runtime-browser-observer.mjs';
import { editorDefaults } from '../../routes/editor-defaults';

const enabled = process.env.WASM_IDLE_RUN_REAL_BROWSER_MINIZINC === '1';
const browserMeta = { browser: true, requiredBrowser: enabled };
// Optimisation that keeps improving for far longer than the test runs.
const LONG_SOLVE = `include "globals.mzn";
int: n = 40;
array[1..n] of var 1..n: q;
constraint all_different(q);
constraint all_different([q[i] + i | i in 1..n]);
constraint all_different([q[i] - i | i in 1..n]);
var int: score = sum(i in 1..n)(i * q[i]);
solve maximize score;
output ["score=\\(score)\\n"];
`;

describe.skipIf(!enabled)('real MINIZINC browser compiler', () => {
	let server: Awaited<ReturnType<typeof startBrowserPreviewServer>>, browser: Browser;
	beforeAll(async () => {
		server = await startBrowserPreviewServer({
			origin: 'http://127.0.0.1:4981',
			serverMode: 'dev'
		});
		browser = await chromium.launch({
			headless: true,
			executablePath: await resolveChromiumExecutable(
				process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
			)
		});
	}, 120000);
	afterAll(async () => {
		await browser?.close();
		await server?.close();
	});

	it(
		'solves with stdin data, EOF, solver options, diagnostics, limits and cancellation',
		{ timeout: 300000, meta: browserMeta },
		async () => {
			const context = await browser.newContext();
			await addBrowserTestCookies(context, server.browserUrl);
			const page = await context.newPage();
			try {
				const base = server.browserUrl.replace(/\/$/, '') + '/';
				const url = base + 'minizinc-consumer-harness';
				await context.route(url, (route) =>
					route.fulfill({
						contentType: 'text/html',
						body: '<!doctype html><title>MiniZinc consumer</title>'
					})
				);
				await page.goto(url, { waitUntil: 'domcontentloaded' });
				await page.addScriptTag({
					type: 'module',
					content: `import MiniZinc from ${JSON.stringify(base + 'src/lib/playground/minizinc.ts')};globalThis.__MiniZinc=MiniZinc;`
				});
				await page.waitForFunction(() => Boolean((globalThis as any).__MiniZinc));
				const result = await page.evaluate(
					async ({ base, sample, longSolve }) => {
						const sandbox = new (globalThis as any).__MiniZinc();
						await sandbox.load({ rootUrl: new URL(base).pathname.replace(/\/$/, '') });
						const results: Record<string, any> = {};
						async function run(
							code: string,
							options: Record<string, unknown> = {},
							onOutput?: (text: string) => void,
							args: string[] = []
						) {
							let output = '';
							const diagnostics: unknown[] = [];
							sandbox.output = (text: string) => {
								output += text;
								onOutput?.(output);
							};
							sandbox.oncompilerdiagnostic = (diagnostic: unknown) =>
								diagnostics.push(diagnostic);
							const started = performance.now();
							try {
								return {
									value: await sandbox.run(code, false, true, undefined, args, {
										activePath: 'main.mzn',
										limits: { runTimeoutMs: 60000, compileTimeoutMs: 60000 },
										...options
									}),
									output,
									diagnostics,
									ms: Math.round(performance.now() - started)
								};
							} catch (error) {
								return {
									error: (error as any).code,
									message: String((error as Error)?.message || error),
									output,
									diagnostics
								};
							}
						}
						try {
							results.dzn = await run(sample, { stdin: 'n = 4;\n' });
							results.json = await run(sample, { stdin: '{"n": 5}' });
							// No stdin option: the model declares `int: n;`, so the run waits for
							// terminal input until EOF, then passes it as the data file.
							let settled = false;
							const delayed = run(sample).finally(() => (settled = true));
							const waitStarted = performance.now();
							await new Promise((resolve) => setTimeout(resolve, 300));
							results.waitedForEof = !settled;
							sandbox.write('n = ');
							setTimeout(() => {
								sandbox.write('6;\n');
								setTimeout(() => sandbox.eof(), 100);
							}, 100);
							results.delayed = await delayed;
							results.delayedMs = Math.round(performance.now() - waitStarted);
							results.empty = await run(sample, { stdin: '' });
							// Terminal EOF without any input: no data file is passed.
							const eofOnly = run(sample);
							setTimeout(() => sandbox.eof(), 100);
							results.eofOnly = await eofOnly;
							results.noData = await run('var 1..3: x;\nsolve maximize x;\n');
							results.allSolutions = await run(
								'var 1..3: x;\nsolve satisfy;\n',
								{ stdin: '' },
								undefined,
								['--solver', 'chuffed', '-a']
							);
							results.mip = await run(
								'var 0..10: x;\nvar 0..10: y;\nconstraint x + 2 * y <= 14;\nsolve maximize 3 * x + 4 * y;\noutput ["\\(x) \\(y)\\n"];\n',
								{ stdin: '' },
								undefined,
								['--solver', 'highs']
							);
							results.unsat = await run(
								'var 1..3: x;\nconstraint x > 5;\nsolve satisfy;\n',
								{ stdin: '' }
							);
							results.typeError = await run(
								'var 1..3: x;\nconstraint x = "a";\nsolve satisfy;\n',
								{ stdin: '' }
							);
							results.syntax = await run('var 1..3: x solve satisfy;\n', {
								stdin: ''
							});
							results.badData = await run(sample, { stdin: 'n = ;' });
							results.badArgs = await run(
								'solve satisfy;\n',
								{ stdin: '' },
								undefined,
								['-p', '2']
							);
							results.lowMemory = await run('solve satisfy;\n', {
								stdin: '',
								limits: { maxWasmMemoryBytes: 16 * 1024 * 1024 }
							});
							results.outputLimit = await run(
								'var 1..300: x;\nsolve satisfy;\n',
								{ stdin: '', limits: { maxOutputBytes: 64 } },
								undefined,
								['-a']
							);
							results.timeout = await run(longSolve, {
								stdin: '',
								limits: { compileTimeoutMs: 1, runTimeoutMs: 3000 }
							});
							let cancelled = false;
							const cancellation = new AbortController();
							results.cancel = await run(
								longSolve,
								{ stdin: '', signal: cancellation.signal },
								(output) => {
									if (!cancelled && output.includes('----------')) {
										cancelled = true;
										setTimeout(() => cancellation.abort(), 20);
									}
								},
								['--intermediate']
							);
							results.afterCancel = await run(sample, { stdin: 'n = 1;' });
							return results;
						} finally {
							await sandbox.dispose();
						}
					},
					{ base, sample: editorDefaults.minizinc, longSolve: LONG_SOLVE }
				);
				process.stdout.write(
					'MiniZinc browser acceptance: ' + JSON.stringify(result) + '\n'
				);
				expect(result.dzn).toMatchObject({ value: true });
				expect(result.dzn.output).toMatch(/^4 queens: \[\d, \d, \d, \d\]\n----------\n$/u);
				expect(result.json.output).toMatch(/^5 queens: \[/u);
				expect(result.waitedForEof).toBe(true);
				expect(result.delayed).toMatchObject({ value: true });
				expect(result.delayed.output).toMatch(/^6 queens: \[/u);
				expect(result.delayedMs).toBeGreaterThanOrEqual(200);
				for (const key of ['empty', 'eofOnly']) {
					expect(result[key]).toMatchObject({ error: 'runtime' });
					expect(result[key].message).toContain('MiniZinc exited with status 1');
					expect(result[key].output).toContain("variable `n' must be defined");
				}
				expect(result.noData).toMatchObject({
					value: true,
					output: 'x = 3;\n----------\n==========\n'
				});
				expect(result.allSolutions).toMatchObject({ value: true });
				// Chuffed enumerates every solution, in its own search order.
				expect(result.allSolutions.output.split('----------\n').sort()).toEqual([
					'==========\n',
					'x = 1;\n',
					'x = 2;\n',
					'x = 3;\n'
				]);
				expect(result.mip).toMatchObject({ value: true });
				expect(result.mip.output).toContain('==========');
				expect(result.unsat).toMatchObject({ value: true });
				expect(result.unsat.output).toContain('=====UNSATISFIABLE=====');
				expect(result.typeError).toMatchObject({ error: 'runtime' });
				expect(result.typeError.message).toMatch(/status 1: Error: type error/u);
				expect(result.typeError.diagnostics).toEqual([
					expect.objectContaining({
						fileName: '/workspace/main.mzn',
						lineNumber: 2,
						severity: 'error'
					})
				]);
				expect(result.syntax).toMatchObject({ error: 'runtime' });
				expect(result.syntax.diagnostics).toEqual([
					expect.objectContaining({ lineNumber: 1, columnNumber: 13, severity: 'error' })
				]);
				expect(result.badData).toMatchObject({ error: 'runtime' });
				expect(result.badData.output).toContain('/stdin/stdin.dzn');
				expect(result.badArgs).toMatchObject({ error: 'runtime-configuration' });
				expect(result.badArgs.message).toContain('single-threaded');
				expect(result.lowMemory).toMatchObject({ error: 'resource-limit' });
				expect(result.outputLimit).toMatchObject({ error: 'output-limit' });
				expect(result.timeout).toMatchObject({ error: 'timeout' });
				expect(result.cancel).toMatchObject({ error: 'cancelled' });
				expect(result.cancel.output).toMatch(/^score=\d+\n----------\n/u);
				expect(result.afterCancel).toMatchObject({
					value: true,
					output: '1 queens: [1]\n----------\n'
				});
			} finally {
				await context.close();
			}
		}
	);

	async function runFromPage(page: Page, stdin: string, args = '') {
		await page.getByLabel('Preloaded stdin').fill(stdin);
		await page.getByLabel('Program arguments').fill(args);
		const previous = await page.evaluate(
			() => (window as any).__wasmIdleDebug.getExecutionState().id
		);
		await page.locator('button.action-button--run').first().click();
		return previous as number;
	}

	async function finished(page: Page, previous: number) {
		await page.waitForFunction(
			(previous) => {
				const state = (window as any).__wasmIdleDebug.getExecutionState();
				return state.id > previous && state.endedAt !== null;
			},
			previous,
			{ timeout: 120000 }
		);
		return page.evaluate(() => ({
			state: (window as any).__wasmIdleDebug.getExecutionState(),
			transcript:
				document.querySelector('[data-testid="terminal-debug-output"]')?.textContent || ''
		}));
	}

	it(
		'runs the registered sample through the page with stdin data, empty input, errors and Stop',
		{ timeout: 300000, meta: browserMeta },
		async () => {
			const context = await browser.newContext();
			await addBrowserTestCookies(context, server.browserUrl);
			const page = await context.newPage();
			page.setDefaultTimeout(120000);
			try {
				await prepareContainerRuntimePage(page, server.browserUrl);
				await page.locator('#language-select').selectOption('MINIZINC');
				await page.waitForFunction(() =>
					(window as any).__wasmIdleDebug.getEditorValue().includes('queen')
				);
				expect(
					await page.evaluate(() => (window as any).__wasmIdleDebug.getEditorValue())
				).toBe(editorDefaults.minizinc);

				let previous = await runFromPage(page, 'n = 8;\n');
				let snapshot = await finished(page, previous);
				expect(snapshot.state).toMatchObject({
					language: 'MINIZINC',
					status: 'completed',
					exitCode: 0
				});
				expect(snapshot.transcript).toMatch(
					/8 queens: \[\d, \d, \d, \d, \d, \d, \d, \d\]/u
				);

				previous = await runFromPage(page, '{"n": 3}', '-a');
				snapshot = await finished(page, previous);
				expect(snapshot.state).toMatchObject({ status: 'completed', exitCode: 0 });
				expect(snapshot.transcript).toContain('=====UNSATISFIABLE=====');

				// Empty preloaded stdin: the model's data is missing, so MiniZinc exits nonzero.
				previous = await runFromPage(page, '');
				snapshot = await finished(page, previous);
				expect(snapshot.state).toMatchObject({ language: 'MINIZINC', status: 'failed' });
				expect(snapshot.transcript).toContain("variable `n' must be defined");

				await page.evaluate(
					(source) => (window as any).__wasmIdleDebug.setEditorValue(source),
					'var 1..3: x;\nconstraint x = "a";\nsolve satisfy;\n'
				);
				previous = await runFromPage(page, '');
				snapshot = await finished(page, previous);
				expect(snapshot.state).toMatchObject({ status: 'failed' });
				expect(snapshot.transcript).toContain('Error: type error');

				await page.evaluate(
					(source) => (window as any).__wasmIdleDebug.setEditorValue(source),
					LONG_SOLVE
				);
				previous = await runFromPage(page, '', '--intermediate');
				await page.waitForFunction(() =>
					document
						.querySelector('[data-testid="terminal-debug-output"]')
						?.textContent?.includes('score=')
				);
				await page.locator('button.action-button--stop').first().click();
				snapshot = await finished(page, previous);
				expect(snapshot.state.status).toBe('cancelled');
			} finally {
				await context.close();
			}
		}
	);
});
