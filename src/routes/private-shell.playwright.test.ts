// @vitest-environment node
import { stripVTControlCharacters } from 'node:util';
import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';
import { addBrowserTestCookies } from '../../scripts/browser-test-cookies.mjs';
import { disableBrowserPrewarm } from '../../scripts/browser-test-prewarm.mjs';
import { resolveChromiumExecutable } from '../../scripts/rust-browser-probe-lib.mjs';
import { startBrowserPreviewServer } from '../../scripts/browser-preview-server.mjs';

it.skipIf(process.env.WASM_IDLE_RUN_PRIVATE_TERMINAL !== '1')(
	'opens the application terminal and executes GNU Bash and BusyBox on an ordinary origin',
	async () => {
		const provided = process.env.WASM_IDLE_BROWSER_URL;
		const server = provided
			? undefined
			: await startBrowserPreviewServer({ origin: 'http://127.0.0.1:4759', isolated: false });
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
			await context.addInitScript(() =>
				localStorage.setItem(
					'wasm-idle:example-workspace:v3',
					JSON.stringify({
						version: 6,
						language: 'BASH',
						activePath: 'main.sh',
						files: [{ path: 'main.sh', content: 'echo editor\n' }],
						lspEnabled: false
					})
				)
			);
			const page = await context.newPage();
			const failures: string[] = [];
			page.on('pageerror', (e) => failures.push(e.message));
			await page.goto(url.href, { waitUntil: 'domcontentloaded' });
			expect(
				await page.evaluate(() => [
					crossOriginIsolated,
					typeof SharedArrayBuffer,
					!!navigator.serviceWorker.controller
				])
			).toEqual([false, 'undefined', false]);
			const terminal = page.locator('.terminal-shell .xterm-helper-textarea');
			const transcript = () =>
				page
					.getByTestId('terminal-debug-output')
					.textContent()
					.then((s) => stripVTControlCharacters(s ?? '').replaceAll('\r', ''));
			await expect.poll(transcript, { timeout: 60_000 }).toContain('/workspace/BASH');
			await terminal.focus();
			await page.keyboard.press('v');
			await expect.poll(transcript, { timeout: 5_000 }).toMatch(/\$ v$/);
			await page.keyboard.type(
				'alue=terminal; printf \'bash=%s:%s\\n\' "$BASH_VERSION" "$value"; cat main.sh | tr a-z A-Z'
			);
			await page.keyboard.press('Enter');
			await expect
				.poll(transcript, { timeout: 45_000 })
				.toMatch(/bash=5\.3[^:\n]*:terminal\n[\s\S]*ECHO EDITOR\n/);
			expect(failures).toEqual([]);
		} finally {
			await browser.close();
			await server?.close();
		}
	},
	150_000
);
