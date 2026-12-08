// @vitest-environment node
import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { disableBrowserPrewarm } from '../../../scripts/browser-test-prewarm.mjs';
import { startBrowserPreviewServer } from '../../../scripts/browser-preview-server.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';
import { isStdinEditorReady } from '../../../scripts/stdin-browser-probe-lib.mjs';

const enabled = process.env.WASM_IDLE_RUN_JSPI_BROWSER === '1';
describe.skipIf(!enabled)('live service-worker stdin without shared memory', () => {
	let server: { browserUrl: string; close: () => Promise<void> };
	let browser: Browser;
	beforeAll(async () => {
		server = process.env.WASM_IDLE_BROWSER_URL
			? { browserUrl: process.env.WASM_IDLE_BROWSER_URL, close: async () => {} }
			: await startBrowserPreviewServer({
					origin: 'http://127.0.0.1:48694',
					isolated: false
				});
		browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable(
				process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
			)
		});
	}, 180_000);
	afterAll(async () => {
		await browser?.close();
		await server?.close();
	});

	it.each([
		{
			language: 'DART',
			filename: 'main.dart',
			content:
				"import 'dart:io'; void main() { print('ready'); print('echo[${stdin.readLineSync()}]'); if (stdin.readLineSync() == null) print('done'); }"
		},
		{
			language: 'AWK',
			filename: 'main.awk',
			content:
				'BEGIN { print "ready"; fflush() } { print "echo[" $0 "]"; fflush() } END { print "done" }'
		},
		{
			language: 'JAVASCRIPT',
			filename: 'main.js',
			content:
				"console.log('ready'); const input = require('fs').readFileSync(0, 'utf8'); console.log('echo[' + input.trim() + ']'); console.log('done');"
		}
	])(
		'runs real $language, reads delayed UTF-8 and exits on EOF',
		async ({ language, filename, content }) => {
			const context = await browser.newContext();
			try {
				await addBrowserTestCookies(context, server.browserUrl);
				await disableBrowserPrewarm(context);
				await context.addInitScript(
					({ language, filename, content }) => {
						localStorage.setItem(
							'wasm-idle:example-workspace:v3',
							JSON.stringify({
								version: 6,
								language,
								activePath: filename,
								files: [{ path: filename, content }],
								lspEnabled: false
							})
						);
					},
					{ language, filename, content }
				);
				const page = await context.newPage();
				await page.goto(server.browserUrl, { waitUntil: 'domcontentloaded' });
				await page.waitForFunction(isStdinEditorReady, language, { timeout: 90_000 });
				await page.waitForFunction(
					() =>
						navigator.serviceWorker.controller !== null &&
						!document.querySelector('[aria-label="Preloaded stdin"]')
				);
				expect(
					await page.evaluate(() => [crossOriginIsolated, typeof SharedArrayBuffer])
				).toEqual([false, 'undefined']);
				await page.locator('button.action-button--run').click();
				const transcript = page.getByTestId('terminal-debug-output');
				const waitOutput = async (text: string) => {
					await page.waitForFunction(
						(expected) => {
							const state = (window as any).__wasmIdleDebug.getExecutionState();
							return (
								document
									.querySelector('[data-testid="terminal-debug-output"]')
									?.textContent?.includes(expected) || state.endedAt !== null
							);
						},
						text,
						{ timeout: 90_000 }
					);
					expect(await transcript.textContent()).toContain(text);
				};
				await waitOutput('ready');
				await page.evaluate(async () => {
					const api = (window as any).__wasmIdleDebug;
					await api.writeTerminalInput('한글🙂\n', false);
				});
				if (language !== 'JAVASCRIPT') await waitOutput('echo[한글🙂]');
				await page.evaluate(() =>
					(window as any).__wasmIdleDebug.writeTerminalInput('', true)
				);
				await waitOutput('done');
				expect(await transcript.textContent()).toContain('echo[한글🙂]');
				await page.waitForFunction(
					() => (window as any).__wasmIdleDebug.getExecutionState().status === 'completed'
				);
			} finally {
				await context.close();
			}
		},
		240_000
	);
});
