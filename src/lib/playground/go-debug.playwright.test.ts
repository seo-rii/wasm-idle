// @vitest-environment node
import { expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { openWorkerBrowserPage } from '../../../scripts/worker-browser-page';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';

it(
	'steps a Go program at a breakpoint without shared memory',
	{
		skip: process.env.WASM_IDLE_RUN_GO_DEBUG !== '1',
		timeout: 160_000
	},
	async () => {
		const base = process.env.WASM_IDLE_BROWSER_URL!;
		const browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable()
		});
		try {
			const context = await browser.newContext();
			await addBrowserTestCookies(context, base);
			const page = await context.newPage();
			await openWorkerBrowserPage(page, base, false);
			const result = await page.evaluate(async (base) => {
				const { default: Go } = await new Function('url', 'return import(url)')(
					new URL('src/lib/playground/go.ts', base).href
				);
				const sandbox = new Go();
				let output = '';
				const pauses: number[] = [];
				sandbox.output = (value: string) => {
					output += value;
				};
				sandbox.ondebug = (event: { type: string; line: number }) => {
					if (event.type !== 'pause') return;
					pauses.push(event.line);
					sandbox.debugCommand(pauses.length === 1 ? 'nextLine' : 'continue');
				};
				const source =
					'package main\nimport "fmt"\nfunc main() {\n  value := 41\n  value++\n  fmt.Println(value)\n}';
				try {
					await sandbox.load({
						go: { compilerUrl: new URL('wasm-go/index.js', base).href }
					});
					await sandbox.run(source, false, false, undefined, [], {
						debugMode: 'trace',
						breakpoints: [5],
						limits: { compileTimeoutMs: 110_000, runTimeoutMs: 30_000 }
					});
					return { output, pauses };
				} finally {
					sandbox.terminate();
				}
			}, base);
			expect(result.pauses).toEqual([5, 6]);
			expect(result.output).toContain('42');
		} finally {
			await browser.close();
		}
	}
);
