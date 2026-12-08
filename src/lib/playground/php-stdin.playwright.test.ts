// @vitest-environment node
import { chromium } from 'playwright-core';
import { stripVTControlCharacters } from 'node:util';
import { expect, it } from 'vitest';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { disableBrowserPrewarm } from '../../../scripts/browser-test-prewarm.mjs';
import { isStdinEditorReady } from '../../../scripts/stdin-browser-probe-lib.mjs';
import { startBrowserPreviewServer } from '../../../scripts/browser-preview-server.mjs';

it.skipIf(process.env.WASM_IDLE_RUN_PRIVATE_PHP !== '1').each(['jspi', 'asyncify'] as const)(
	'reads delayed terminal input and EOF in the real PHP %s image without a service worker',
	async (mode) => {
		const provided = process.env.WASM_IDLE_BROWSER_URL;
		const server = provided
			? undefined
			: await startBrowserPreviewServer({ origin: 'http://127.0.0.1:4765', isolated: false });
		const url = new URL(provided ?? server!.browserUrl);
		url.searchParams.set('lsp-test', '1');
		const browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable(),
			headless: true
		});
		try {
			const context = await browser.newContext({ serviceWorkers: 'block' });
			await addBrowserTestCookies(context, url.href);
			await disableBrowserPrewarm(context);
			if (mode === 'asyncify') {
				// Chromium ships JSPI unconditionally. Remove the two feature-detection APIs
				// in both realms, then assert that the actual Asyncify wasm was requested.
				const mask = 'delete WebAssembly.Suspending; delete WebAssembly.promising;';
				await context.addInitScript(mask);
				await context.route(
					(url) => /\/wasm-php\/(startup|runtime)\.mjs$/.test(url.pathname),
					async (route) => {
						const response = await route.fetch();
						await route.fulfill({
							response,
							body: mask + '\n' + (await response.text())
						});
					}
				);
			}
			const requested: string[] = [];
			context.on('request', (r) => requested.push(new URL(r.url()).pathname));
			const source = `<?php namespace ConsoleProbe;
if (__LINE__ !== 2 || basename(__FILE__) !== 'main.php') throw new \\Exception('changed source');
$stream = ${mode === 'jspi' ? 'STDIN' : "fopen('php://stdin', 'rb')"};
fwrite(STDOUT, 'PHP-' . PHP_MAJOR_VERSION . '.' . PHP_MINOR_VERSION . "-ready\\n"); fflush(STDOUT);
$value = fgets($stream);
fwrite(STDOUT, 'received:' . trim($value) . "\\n"); fflush(STDOUT);
fwrite(STDOUT, fgets($stream) === false && feof($stream) ? "PHP-finished-at-EOF\\n" : "unexpected-input\\n");
`;
			await context.addInitScript(
				(source) =>
					localStorage.setItem(
						'wasm-idle:example-workspace:v3',
						JSON.stringify({
							version: 6,
							language: 'PHP',
							activePath: 'main.php',
							files: [{ path: 'main.php', content: source }],
							lspEnabled: false
						})
					),
				source
			);
			const page = await context.newPage(),
				errors: string[] = [];
			page.on('pageerror', (e) => errors.push(e.message));
			await page.goto(url.href, { waitUntil: 'domcontentloaded' });
			const available = await page.evaluate(() => [
				crossOriginIsolated,
				typeof SharedArrayBuffer,
				typeof (WebAssembly as { Suspending?: unknown }).Suspending,
				!!navigator.serviceWorker.controller
			]);
			expect(available).toEqual([
				false,
				'undefined',
				mode === 'jspi' ? 'function' : 'undefined',
				false
			]);
			const transcript = () =>
				page
					.getByTestId('terminal-debug-output')
					.textContent()
					.then((s) => stripVTControlCharacters(s ?? '').replaceAll('\r', ''));
			const run = page.locator('button.action-button--run').first();
			await run.waitFor({ state: 'visible', timeout: 60_000 });
			await page.waitForFunction(isStdinEditorReady, 'PHP', { timeout: 60_000 });
			await page.evaluate(async (source) => {
				const w = window as unknown as {
					__wasmIdleDebug: { setEditorValue(s: string): Promise<unknown> };
				};
				await w.__wasmIdleDebug.setEditorValue(source);
			}, source);
			await run.click();
			try {
				await expect.poll(transcript, { timeout: 55_000 }).toContain('PHP-8.4-ready');
			} catch (e) {
				const state = await page.evaluate(() => {
					const w = window as unknown as {
						__wasmIdleDebug: { getExecutionState(): unknown };
					};
					return w.__wasmIdleDebug.getExecutionState();
				});
				throw new Error(
					String(e) +
						' state=' +
						JSON.stringify(state) +
						' php requests=' +
						requested.filter((p) => p.includes('wasm-php')).join(',') +
						' errors=' +
						errors.join(',') +
						' page=' +
						(await page.locator('body').innerText({ timeout: 2000 })).slice(-700)
				);
			}
			await page.locator('.terminal-shell .xterm-helper-textarea').focus();
			await page.keyboard.type('keyboard');
			await page.keyboard.insertText('-한글');
			await page.keyboard.press('Enter');
			await expect.poll(transcript, { timeout: 40_000 }).toContain('received:keyboard-한글');
			await page.keyboard.press('Control+d');
			await expect.poll(transcript, { timeout: 40_000 }).toContain('PHP-finished-at-EOF');
			const engines = requested.filter((path) =>
				/\/wasm-php\/assets\/.*\.wasm\.gz$/.test(path)
			);
			expect(
				engines.some((path) =>
					path.endsWith(
						mode === 'jspi' ? 'php_8_4-B9pF5N64.wasm.gz' : 'php_8_4-B-lpXlcN.wasm.gz'
					)
				)
			).toBe(true);
			expect(errors).toEqual([]);
		} finally {
			await browser.close();
			await server?.close();
		}
	},
	180_000
);
