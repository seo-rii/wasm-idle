// @vitest-environment node
import path from 'node:path';
import { expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';

const writeC3 = (text: string) =>
	Array.from(text, (character) => `write_byte(${character.codePointAt(0)});`).join('\n');
const sources = {
	c3: `module main;
extern fn int read_byte() @wasm("env", "readByte");
extern fn void write_byte(int value) @wasm("env", "writeByte");
fn void main() @wasm("main") {
	${writeC3('Waiting for input\nreceived: ')}
	while (true) { int b = read_byte(); if (b < 0) break; write_byte(b); }
	${writeC3('EOF\n')}
}`,
	moonbit: `extern "wasm" fn read_byte() -> Int = "wasm_idle" "read_byte"
extern "wasm" fn read_char() -> Int = "wasm_idle" "read_char"
extern "wasm" fn write_char(code : Int) -> Unit = "wasm_idle" "write_char"
fn main {
	println("Waiting for input")
	println("received:")
	write_char(read_byte())
	while true { let code = read_char(); if code < 0 { break }; write_char(code) }
	println("EOF")
}`,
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

it.for(
	Object.entries(sources).filter(
		([id]) => id !== 'moonbit' || process.env.WASM_IDLE_MOONBIT_LOCAL_RESEARCH === '1'
	)
)(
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
			const localAssets = process.env.WASM_IDLE_MOONBIT_RESEARCH_ASSETS;
			if (runtime === 'moonbit' && localAssets) {
				const researchUrl = new URL('wasm-moonbit/', browserUrl);
				if (!['localhost', '127.0.0.1', '[::1]'].includes(researchUrl.hostname))
					throw new Error('MoonBit research assets require a loopback test origin');
				const assets = [
					'moonc.js',
					'moonc.assets/code-172607e03e4760bd9001.wasm',
					'stdlib.tar'
				];
				for (const name of assets)
					await context.route(new URL(name, researchUrl).href, (route) =>
						route.fulfill({ path: path.join(localAssets, name) })
					);
			}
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
					const sandbox =
						runtime === 'moonbit'
							? new Sandbox({ localResearchOnly: true })
							: new Sandbox();
					let output = '';
					let timer: ReturnType<typeof setTimeout> | undefined;
					sandbox.output = (text: string) => {
						output += text;
						if (!timer && output.includes('Waiting for input'))
							timer = setTimeout(() => {
								sandbox.write((runtime === 'moonbit' ? '!' : '') + '가💻Ω\n');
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
			expect(result.output).toContain('가💻Ω');
			expect(result.output).toContain('EOF');
		} finally {
			await browser.close();
		}
	}
);
