// @vitest-environment node
import { expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';

const sources = {
	nim: `echo "Waiting for input"
var line: string
while stdin.readLine(line):
  echo "received: " & line
echo "EOF"`,
	grain: `module Main
from "buffer" include Buffer
from "wasi/file" include File
print("Waiting for input")
let collected = Buffer.make(16)
let mut reading = true
while (reading) {
  match (File.fdRead(File.stdin, 2)) {
    Ok((bytes, size)) => {
      if (size == 0) { reading = false } else { Buffer.addBytes(bytes, collected) }
    },
    _ => reading = false,
  }
}
print("received: " ++ Buffer.toString(collected))
print("EOF")`
};

it.for(Object.entries(sources))(
	'%s suspends its compiled guest for delayed UTF-8 input and EOF without a service worker',
	{
		skip: process.env.WASM_IDLE_RUN_JSPI_STATIC_WASI !== '1',
		timeout: 240_000
	},
	async ([runtime, source]) => {
		const browserUrl = process.env.WASM_IDLE_BROWSER_URL;
		if (!browserUrl)
			throw new Error('Set WASM_IDLE_BROWSER_URL to the running Vite dev server.');
		const browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable(
				process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
			)
		});
		try {
			const context = await browser.newContext({ serviceWorkers: 'block' });
			await addBrowserTestCookies(context, browserUrl);
			const page = await context.newPage();
			const probe = new URL('__jspi_static_wasi__', browserUrl).href;
			await page.route(probe, (route) =>
				route.fulfill({
					contentType: 'text/html',
					body: '<title>Standalone WASI I/O</title>'
				})
			);
			await page.goto(probe);
			const result = await page.evaluate(
				async ({ browserUrl, runtime, source }) => {
					if (
						crossOriginIsolated ||
						typeof SharedArrayBuffer !== 'undefined' ||
						navigator.serviceWorker.controller
					)
						throw new Error('Expected an ordinary page without a service worker');
					const { default: Sandbox } = await new Function('url', 'return import(url)')(
						new URL('src/lib/playground/' + runtime + '.ts', browserUrl).href
					);
					const sandbox = new Sandbox();
					let output = '';
					let timer: ReturnType<typeof setTimeout> | undefined;
					sandbox.output = (text: string) => {
						output += text;
						if (!timer && output.includes('Waiting for input'))
							timer = setTimeout(() => {
								sandbox.write('가💻Ω\n');
								sandbox.eof();
							}, 150);
					};
					const limits = { compileTimeoutMs: 120_000, runTimeoutMs: 40_000 };
					try {
						await sandbox.load(
							{ rootUrl: new URL(browserUrl).pathname.replace(/\/$/, '') },
							'',
							false,
							[],
							{ limits }
						);
						if (sandbox.stdinMode !== 'streaming')
							throw new Error('Stdin is not interactive');
						const value = await sandbox.run(source, false, false, undefined, [], {
							limits
						});
						return { value, output };
					} finally {
						clearTimeout(timer);
						await sandbox.terminate();
					}
				},
				{ browserUrl, runtime, source }
			);
			expect(result.value, result.output).toBe(true);
			expect(result.output).toContain('received: 가💻Ω');
			expect(result.output).toContain('EOF');
		} finally {
			await browser.close();
		}
	}
);
