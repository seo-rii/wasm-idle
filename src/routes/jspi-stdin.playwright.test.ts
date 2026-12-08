// @vitest-environment node
import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';
import { addBrowserTestCookies } from '../../scripts/browser-test-cookies.mjs';
import { disableBrowserPrewarm } from '../../scripts/browser-test-prewarm.mjs';
import { startBrowserPreviewServer } from '../../scripts/browser-preview-server.mjs';
import { resolveChromiumExecutable } from '../../scripts/rust-browser-probe-lib.mjs';
import { isStdinEditorReady } from '../../scripts/stdin-browser-probe-lib.mjs';

const enabled = process.env.WASM_IDLE_RUN_JSPI_BROWSER === '1';

it(
	'runs interactive C++ without isolation and opens the isolated demo on request',
	{
		skip: !enabled,
		timeout: 240_000,
		meta: { browser: true, requiredBrowser: enabled }
	},
	async () => {
		const server = process.env.WASM_IDLE_BROWSER_URL
			? { browserUrl: process.env.WASM_IDLE_BROWSER_URL, close: async () => {} }
			: await startBrowserPreviewServer({ origin: 'http://127.0.0.1:48673', isolated: false });
		const browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable(
				process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
			)
		});
		try {
			const context = await browser.newContext();
			await addBrowserTestCookies(context, server.browserUrl);
			await disableBrowserPrewarm(context);
			const code = `#include <iostream>
int main() {
    std::cout << "Key?" << std::endl;
    const int key = std::cin.get();
    std::cout << "KeyCode=" << key << std::endl;
    std::cout << "Number?" << std::endl;
    int value;
    if (!(std::cin >> value)) return 1;
    int extra;
    if (std::cin >> extra || !std::cin.eof()) return 2;
    std::cout << "Answer=" << value + 1 << std::endl;
}`;
			await context.addInitScript((content) => {
				localStorage.setItem(
					'wasm-idle:example-workspace:v3',
					JSON.stringify({
						version: 6,
						language: 'CPP',
						activePath: 'main.cpp',
						files: [{ path: 'main.cpp', content }],
						lspEnabled: false
					})
				);
			}, code);
			const page = await context.newPage();
			const response = await page.goto(server.browserUrl, { waitUntil: 'domcontentloaded' });
			expect(await response!.headerValue('cross-origin-embedder-policy')).toBeNull();
			await page.waitForFunction(isStdinEditorReady, 'CPP', { timeout: 120_000 });
			expect(
				await page.evaluate(() => [crossOriginIsolated, typeof SharedArrayBuffer])
			).toEqual([false, 'undefined']);
			expect(await page.getByLabel('Preloaded stdin').count()).toBe(0);
			await page.locator('button.action-button--run').click();
			const transcript = page.getByTestId('terminal-debug-output');
			await expect.poll(() => transcript.textContent(), { timeout: 90_000 }).toContain('Key?');
			await page.locator('.terminal-shell .xterm-helper-textarea').focus();
			await page.keyboard.press('q');
			await expect
				.poll(() => transcript.textContent(), { timeout: 10_000 })
				.toContain('KeyCode=113');
			await page.keyboard.type('72');
			await page.keyboard.press('Enter');
			await page.keyboard.press('Control+d');
			await page.waitForFunction(
				() =>
					document
						.querySelector('[data-testid="terminal-debug-output"]')
						?.textContent?.includes('Answer=73'),
				null,
				{ timeout: 15_000 }
			);
			expect(await transcript.textContent()).toContain('Answer=73');
			await page.getByRole('link', { name: 'Open isolated mode' }).click();
			await page.waitForFunction(
				() => crossOriginIsolated && typeof SharedArrayBuffer === 'function'
			);
		} finally {
			await browser.close();
			await server.close();
		}
	}
);
