// @vitest-environment node
import { it, expect } from 'vitest';
import { chromium } from 'playwright-core';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';

import { startBrowserPreviewServer } from '../../../scripts/browser-preview-server.mjs';
import { disableBrowserPrewarm } from '../../../scripts/browser-test-prewarm.mjs';
import { isStdinEditorReady } from '../../../scripts/stdin-browser-probe-lib.mjs';

const enabled = process.env.WASM_IDLE_RUN_JSPI_BROWSER === '1';
it.each([
	{ language: 'C', fileName: 'main.c', initializer: '4', backend: 'LLDB' },
	{ language: 'RUST', fileName: 'main.rs', initializer: '', backend: 'trace' },
	{ language: 'C', fileName: 'main.c', initializer: '4', backend: 'trace' },
	{
		language: 'OBJC',
		fileName: 'main.m',
		initializer: "(@encode(int)[0] == 'i' ? 4 : 0)",
		backend: 'trace'
	},
	{
		language: 'OBJECTIVECXX',
		fileName: 'main.mm',
		initializer: "static_cast<int>(@encode(int)[0] == 'i' ? 4 : 0)",
		backend: 'trace'
	}
])(
	'debugs $language with $backend at a breakpoint, steps, and reads stdin without isolation',
	{
		skip: !enabled,
		timeout: 240_000,
		meta: { browser: true, requiredBrowser: enabled }
	},
	async ({ language, fileName, initializer, backend }) => {
		const server = process.env.WASM_IDLE_BROWSER_URL
			? { browserUrl: process.env.WASM_IDLE_BROWSER_URL, close: async () => {} }
			: await startBrowserPreviewServer({
					origin: 'http://127.0.0.1:48673',
					isolated: false
				});
		const browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable(
				process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
			)
		});
		try {
			const context = await browser.newContext({ serviceWorkers: 'block' });
			await addBrowserTestCookies(context, server.browserUrl);
			await disableBrowserPrewarm(context);
			// Exercise the trace fallback when the optional native debugger is unavailable.
			if (backend === 'trace')
				await context.route('**/wasm-debug-private/runtime-manifest.v2.json', (route) =>
					route.fulfill({ status: 404, body: '' })
				);
			const code = (
				language === 'RUST'
					? [
							'use std::io;',
							'fn main() {',
							'    let mut line = String::new();',
							'    println!("ready");',
							'    io::stdin().read_line(&mut line).unwrap();',
							'    println!("result={}", line.trim());',
							'}'
						]
					: [
							'#include <stdio.h>',
							'int main(void) {',
							`    int value = ${initializer};`,
							'    value += 2;',
							'    scanf("%d", &value);',
							'    printf("result=%d\\n", value);',
							'    return 0;',
							'}'
						]
			).join('\n');
			await context.addInitScript(
				({ content, language, fileName }) => {
					localStorage.setItem(
						'wasm-idle:example-workspace:v3',
						JSON.stringify({
							version: 6,
							language,
							activePath: fileName,
							files: [{ path: fileName, content }],
							lspEnabled: false
						})
					);
				},
				{ content: code, language, fileName }
			);
			const page = await context.newPage();
			expect(
				(await page.goto(server.browserUrl, { waitUntil: 'domcontentloaded' }))?.ok()
			).toBe(true);
			await page.waitForFunction(isStdinEditorReady, language, { timeout: 120_000 });
			expect(
				await page.evaluate(() => [crossOriginIsolated, typeof SharedArrayBuffer])
			).toEqual([false, 'undefined']);
			await page.evaluate(() => (window as any).__wasmIdleDebug.setBreakpoints([4]));
			await page.getByRole('button', { name: 'Debug', exact: true }).click();
			const stopped = async (line?: number) => {
				try {
					await page.waitForFunction(
						(expected) => {
							const state = (window as any).__wasmIdleDebug?.getDebugState();
							return (
								(window as any).__wasmIdleDebug?.getExecutionState()?.status ===
									'failed' ||
								(state?.paused &&
									(expected === undefined || state.pausedLine === expected))
							);
						},
						line,
						{ timeout: 90_000 }
					);
					expect(
						await page.evaluate(
							() => (window as any).__wasmIdleDebug?.getDebugState()?.paused
						)
					).toBe(true);
				} catch (cause) {
					const status = await page.evaluate(() => ({
						execution: (window as any).__wasmIdleDebug?.getExecutionState()?.status,
						debug: (window as any).__wasmIdleDebug?.getDebugState(),
						output: document
							.querySelector('[data-testid="terminal-debug-output"]')
							?.textContent?.slice(-600)
					}));
					throw new Error(
						'Expected stop at ' + (line ?? 'entry') + ': ' + JSON.stringify(status),
						{ cause }
					);
				}
			};
			await stopped();
			await page.getByRole('button', { name: 'Continue', exact: true }).click();
			await stopped(4);
			if (language === 'RUST') {
				const stack = await page.evaluate(
					() => (window as any).__wasmIdleDebug.getDebugState().callStack
				);
				expect(stack).toContainEqual(
					expect.objectContaining({ functionName: 'main', line: 4 })
				);
			} else {
				const watch = page.locator('.watch-row input');
				await watch.fill(backend === 'LLDB' ? 'value' : 'value + 1');
				await watch.press('Enter');
				await page.waitForFunction(
					(expected) =>
						document.querySelector('.debug-entry--watch .debug-value')?.textContent ===
						expected,
					backend === 'LLDB' ? '4' : '5'
				);
			}
			await page.getByRole('button', { name: 'Next Line', exact: true }).click();
			await stopped(5);
			await page.getByRole('button', { name: 'Continue', exact: true }).click();
			await page.evaluate(() => (window as any).__wasmIdleDebug.writeTerminalInput('73\n'));
			await page.waitForFunction(() =>
				document
					.querySelector('[data-testid="terminal-debug-output"]')
					?.textContent?.includes('result=73')
			);
		} finally {
			await browser.close();
			await server.close();
		}
	}
);
