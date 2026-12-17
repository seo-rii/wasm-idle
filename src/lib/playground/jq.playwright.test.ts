// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startBrowserPreviewServer } from '../../../scripts/browser-preview-server.mjs';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { disableBrowserPrewarm } from '../../../scripts/browser-test-prewarm.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';
import { isStdinEditorReady } from '../../../scripts/stdin-browser-probe-lib.mjs';
import { editorDefaults } from '../../routes/editor-defaults';

const enabled = process.env.WASM_IDLE_RUN_REAL_BROWSER_JQ === '1';
const browserMeta = { browser: true, requiredBrowser: enabled };
const sampleInput = '{"name": "Ada", "scores": [90, 85, 77]}\n';
const sampleOutput = '{\n  "name": "Ada",\n  "total": 252,\n  "average": 84,\n  "best": 90\n}\n';

async function runJqConsumer(page: Page, browserUrl: string) {
	const base = `${browserUrl.replace(/\/$/u, '')}/`;
	const harness = `${base}jq-runtime-harness`;
	await page.route(harness, (route) =>
		route.fulfill({
			contentType: 'text/html',
			body: '<!doctype html><title>jq runtime</title>'
		})
	);
	await page.goto(harness, { waitUntil: 'domcontentloaded' });
	expect(await page.evaluate(() => typeof SharedArrayBuffer)).toBe('undefined');
	await page.addScriptTag({
		type: 'module',
		content: `import Jq from ${JSON.stringify(base + 'src/lib/playground/jq.ts')}; globalThis.__Jq = Jq;`
	});
	await page.waitForFunction(() => Boolean((globalThis as any).__Jq));
	return await page.evaluate(
		async ({ base, sample, sampleInput }) => {
			const sandbox = new (globalThis as any).__Jq();
			const rootUrl = new URL(base).pathname.replace(/\/$/u, '');
			const run = async (
				code: string,
				options: Record<string, unknown> = {},
				input?: string[],
				abort?: AbortController
			) => {
				await sandbox.load({ rootUrl });
				let output = '';
				let inputRequests = 0;
				let scheduled = false;
				const seen: string[] = [];
				sandbox.output = (chunk: string) => (output += chunk);
				try {
					const value = await sandbox.run(
						code,
						false,
						false,
						{
							report(event: { kind?: string; reason?: string }) {
								if (event.kind !== 'ready' || event.reason !== 'stdin-request')
									return;
								inputRequests += 1;
								if (scheduled) return;
								scheduled = true;
								if (abort) setTimeout(() => abort.abort(), 20);
								if (input) {
									input.forEach((chunk, index) =>
										setTimeout(
											() => {
												// Record what jq has printed before each later chunk arrives.
												seen.push(output);
												sandbox.write(chunk);
											},
											60 * (index + 1)
										)
									);
									setTimeout(
										() => {
											seen.push(output);
											sandbox.eof();
										},
										60 * (input.length + 1)
									);
								}
							}
						},
						[],
						options
					);
					return { value, output, inputRequests, seen, error: '', code: '' };
				} catch (error) {
					return {
						value: false,
						output,
						inputRequests,
						seen,
						error: String(error),
						code: String((error as { code?: unknown })?.code || '')
					};
				}
			};
			try {
				const sampleRun = await run(sample, { stdin: sampleInput });
				const delayed = await run('.x * 2', { programArgs: ['-c'] }, [
					'{"x": 2',
					'0}\n{"x": "한글',
					'🙂"}\n'
				]);
				const eof = await run('[inputs] | length', { programArgs: ['-n'] }, []);
				const args = await run('"\\($greeting), \\(.name)!"', {
					stdin: '{"name": "jq"}',
					programArgs: ['-r', '--arg', 'greeting', '안녕']
				});
				const files = await run('import "lib" as lib; [inputs | lib::twice] + [$cfg]', {
					stdin: '',
					activePath: 'src/한글.jq',
					programArgs: [
						'-n',
						'-c',
						'-L',
						'/modules',
						'--slurpfile',
						'cfg',
						'config.json',
						'data/input.json'
					],
					workspaceFiles: [
						{ path: 'data/input.json', content: '20 1' },
						{ path: 'config.json', content: '{"k": true}' },
						{ path: 'modules/lib.jq', content: 'def twice: . * 2;' }
					]
				});
				const regex = await run(
					'[match("(?<w>[a-z]+)-(?<n>\\\\d+)"; "g") | .captures | map(.string)]',
					{
						stdin: '"ab-12 cd-345"',
						programArgs: ['-c']
					}
				);
				const compileError = await run('.a +', { stdin: '{}' });
				const runtimeError = await run(
					'.[] | if . > 1 then error("too big: \\(.)") else . end',
					{
						stdin: '[1, 2]'
					}
				);
				const limited = await run('range(100000)', {
					stdin: '',
					programArgs: ['-n'],
					limits: { maxOutputBytes: 16 }
				});
				const afterLimit = await run('"after limit"', { stdin: '', programArgs: ['-n'] });
				const abort = new AbortController();
				const cancelled = await run('.', { signal: abort.signal }, undefined, abort);
				const recovered = await run('"after cancellation"', {
					stdin: '',
					programArgs: ['-nr']
				});
				const timeout = await run('.', {
					limits: { runTimeoutMs: 250, compileTimeoutMs: 250 }
				});
				const afterTimeout = await run('"after timeout"', {
					stdin: '',
					programArgs: ['-nr']
				});
				return {
					sampleRun,
					delayed,
					eof,
					args,
					files,
					regex,
					compileError,
					runtimeError,
					limited,
					afterLimit,
					cancelled,
					recovered,
					timeout,
					afterTimeout
				};
			} finally {
				await sandbox.dispose();
			}
		},
		{ base, sample: editorDefaults.jq, sampleInput }
	);
}

async function waitForRun(page: Page, previousId: number) {
	await page.waitForFunction((id) => {
		const state = (window as any).__wasmIdleDebug.getExecutionState();
		return state.id > id && !['idle', 'preparing'].includes(state.status);
	}, previousId);
}

async function waitForEnd(page: Page, previousId: number) {
	await page.waitForFunction((id) => {
		const state = (window as any).__wasmIdleDebug.getExecutionState();
		return state.id > id && state.endedAt !== null;
	}, previousId);
	return await page.evaluate(() => (window as any).__wasmIdleDebug.getExecutionState());
}

async function terminalText(page: Page) {
	return (
		(await page.locator('[data-testid="terminal-debug-output"]').textContent()) ?? ''
	).replaceAll('\r', '');
}

describe.skipIf(!enabled)('real jq 1.8.2 in Chromium', () => {
	let server: Awaited<ReturnType<typeof startBrowserPreviewServer>>;
	let browser: Browser;
	beforeAll(async () => {
		server = await startBrowserPreviewServer({
			origin: 'http://127.0.0.1:4866',
			serverMode: 'dev',
			isolated: false
		});
		browser = await chromium.launch({
			headless: true,
			executablePath: await resolveChromiumExecutable(
				process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
			)
		});
	}, 120_000);
	afterAll(async () => {
		await browser?.close();
		await server?.close();
	});

	it(
		'streams stdin JSON through the original filter with options, files, errors, exit codes and recovery',
		{ timeout: 180_000, meta: browserMeta },
		async () => {
			const context = await browser.newContext();
			await addBrowserTestCookies(context, server.browserUrl);
			const page = await context.newPage();
			page.setDefaultTimeout(60_000);
			try {
				const result = await runJqConsumer(page, server.browserUrl);
				expect(result.sampleRun).toMatchObject({ value: true, output: sampleOutput });
				expect(result.delayed).toMatchObject({
					value: true,
					output: '40\n"한글🙂한글🙂"\n'
				});
				expect(result.delayed.inputRequests).toBeGreaterThan(0);
				// The first value is printed while jq still waits for the rest of the stream.
				expect(result.delayed.seen.at(-2)).toBe('40\n');
				expect(result.eof).toMatchObject({ value: true, output: '0\n' });
				expect(result.args).toMatchObject({ value: true, output: '안녕, jq!\n' });
				expect(result.files).toMatchObject({
					value: true,
					output: '[40,2,[{"k":true}]]\n'
				});
				expect(result.regex).toMatchObject({
					value: true,
					output: '[["ab","12"],["cd","345"]]\n'
				});
				expect(result.compileError.value).toBe(false);
				expect(result.compileError.output).toContain('jq: error: syntax error');
				expect(result.compileError.output).toContain('jq: 1 compile error');
				expect(result.compileError.error).toContain('exited with code 3');
				expect(result.runtimeError.value).toBe(false);
				expect(result.runtimeError.output).toBe(
					'1\njq: error (at <stdin>:0): too big: 2\n'
				);
				expect(result.runtimeError.error).toContain('exited with code 5');
				expect(result.limited.code).toBe('output-limit');
				expect(result.afterLimit).toMatchObject({ value: true, output: '"after limit"\n' });
				expect(result.cancelled.error).not.toBe('');
				expect(result.recovered).toMatchObject({
					value: true,
					output: 'after cancellation\n'
				});
				expect(result.timeout.code).toBe('timeout');
				expect(result.afterTimeout).toMatchObject({
					value: true,
					output: 'after timeout\n'
				});
			} finally {
				await context.close();
			}
		}
	);

	it(
		'runs the unchanged default filter through the selector, Run and terminal input, then reports a failing filter',
		{ timeout: 180_000, meta: browserMeta },
		async () => {
			const context = await browser.newContext();
			await addBrowserTestCookies(context, server.browserUrl);
			await disableBrowserPrewarm(context);
			const page = await context.newPage();
			page.setDefaultTimeout(60_000);
			const requests: string[] = [];
			context.on('request', (request) => {
				if (new URL(request.url()).pathname.includes('/wasm-jq/'))
					requests.push(request.url());
			});
			try {
				await page.goto(server.browserUrl, { waitUntil: 'domcontentloaded' });
				await page.waitForFunction(isStdinEditorReady, '');
				expect(await page.evaluate(() => crossOriginIsolated)).toBe(false);
				expect(requests).toEqual([]);
				await page.locator('#language-select').selectOption('JQ');
				await page.waitForFunction(isStdinEditorReady, 'JQ');
				await page.waitForFunction(
					(source) => (window as any).__wasmIdleDebug.getEditorValue() === source,
					editorDefaults.jq
				);
				let previousId = await page.evaluate(
					() => (window as any).__wasmIdleDebug.getExecutionState().id
				);
				await page.locator('button.action-button--run').first().click();
				await waitForRun(page, previousId);
				await page.evaluate(async (input) => {
					await (window as any).__wasmIdleDebug.writeTerminalInput(input, false);
				}, sampleInput);
				await page.waitForFunction(
					() =>
						(
							document.querySelector('[data-testid="terminal-debug-output"]')
								?.textContent ?? ''
						).includes('"best": 90'),
					undefined
				);
				// The filter has answered the first value and is still running until EOF.
				expect(
					await page.evaluate(() => (window as any).__wasmIdleDebug.getExecutionState())
				).toMatchObject({ endedAt: null });
				await page.evaluate(async () => {
					await (window as any).__wasmIdleDebug.writeTerminalInput('', true);
				});
				expect(await waitForEnd(page, previousId)).toMatchObject({
					language: 'JQ',
					status: 'completed',
					exitCode: 0
				});
				expect(await terminalText(page)).toContain(sampleOutput);
				expect(requests.length).toBeGreaterThan(0);

				expect(
					await page.evaluate(
						(source) => (window as any).__wasmIdleDebug.setEditorValue(source),
						'.scores | map(. +)'
					)
				).toBe(true);
				previousId = await page.evaluate(
					() => (window as any).__wasmIdleDebug.getExecutionState().id
				);
				await page.locator('button.action-button--run').first().click();
				await waitForRun(page, previousId);
				const failed = await waitForEnd(page, previousId);
				expect(failed).toMatchObject({ language: 'JQ', status: 'failed' });
				const text = await terminalText(page);
				expect(text).toContain('jq: error: syntax error');
				expect(text).toContain('jq: 1 compile error');
			} finally {
				await context.close();
			}
		}
	);
});
