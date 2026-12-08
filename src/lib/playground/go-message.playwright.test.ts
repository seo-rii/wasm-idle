// @vitest-environment node
import { expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';

const program = `package main

import (
	"fmt"
	"io"
	"os"
)

func add(n int) int {
	return n + 1
}
func main() {
	value := add(41)
	fmt.Println(value)
	fmt.Println("Waiting for input")
	data, _ := io.ReadAll(os.Stdin)
	fmt.Printf("read:%s", data)
}
`;

it.for(['trace', 'wasip1/wasm', 'wasip2/wasm', 'wasip3/wasm', 'js/wasm'])(
	'Go %s uses delayed message input and EOF on an ordinary page',
	{
		skip: process.env.WASM_IDLE_RUN_GO_MESSAGE !== '1',
		timeout: 240_000
	},
	async (target) => {
		const base = process.env.WASM_IDLE_BROWSER_URL;
		if (!base) throw new Error('Set WASM_IDLE_BROWSER_URL to the running Vite dev server.');
		const browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable(
				process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
			)
		});
		try {
			const context = await browser.newContext({ serviceWorkers: 'block' });
			await addBrowserTestCookies(context, base);
			const page = await context.newPage();
			const probe = new URL('__go_message_probe__', base).href;
			await page.route(probe, (route) =>
				route.fulfill({ contentType: 'text/html', body: '<title>Go message input</title>' })
			);
			await page.goto(probe);
			const result = await page.evaluate(
				async ({ base, target, program }) => {
					if (
						crossOriginIsolated ||
						typeof SharedArrayBuffer !== 'undefined' ||
						navigator.serviceWorker.controller
					)
						throw new Error(
							'Expected a document without shared memory or a service worker.'
						);
					const { default: Go } = await new Function('url', 'return import(url)')(
						new URL('src/lib/playground/go.ts', base).href
					);
					const sandbox = new Go();
					let output = '',
						timer: ReturnType<typeof setTimeout> | undefined;
					const pauses: { reason: string; line: number; stack: string[] }[] = [];
					const trace = target === 'trace';
					const bp =
						program
							.split('\n')
							.findIndex((line) => line.includes('fmt.Println(value)')) + 1;
					sandbox.output = (text: string) => {
						output += text;
						if (!timer && output.includes('Waiting for input'))
							timer = setTimeout(() => {
								sandbox.write('안녕💻\n');
								sandbox.eof();
							}, 100);
					};
					sandbox.ondebug = (event: any) => {
						if (event.type !== 'pause') return;
						pauses.push({
							reason: event.reason,
							line: event.line,
							stack: event.callStack.map((frame: any) => frame.functionName)
						});
						if (event.reason === 'entry') sandbox.setBreakpoints([bp]);
						sandbox.debugCommand(
							event.reason === 'breakpoint' ? 'nextLine' : 'continue'
						);
					};
					const limits = { compileTimeoutMs: 120_000, runTimeoutMs: 40_000 };
					try {
						await sandbox.load(
							{ go: { compilerUrl: new URL('wasm-go/index.js', base).href } },
							'',
							false,
							[],
							{ limits }
						);
						const value = await sandbox.run(program, false, false, undefined, [], {
							goTarget: trace ? 'js/wasm' : target,
							debugMode: trace ? 'trace' : 'none',
							pauseOnEntry: trace,
							limits
						});
						return { value, output, pauses, bp };
					} finally {
						clearTimeout(timer);
						sandbox.terminate();
					}
				},
				{ base, target, program }
			);
			expect(result.value, result.output).toBe(true);
			expect(result.output).toContain('42');
			expect(result.output).toContain('read:안녕💻\n');
			if (target === 'trace') {
				expect(result.pauses.map((item) => item.reason)).toEqual([
					'entry',
					'breakpoint',
					'nextLine'
				]);
				expect(result.pauses[1]).toMatchObject({ line: result.bp, stack: ['main'] });
			}
		} finally {
			await browser.close();
		}
	}
);
