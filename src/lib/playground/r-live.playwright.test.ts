// @vitest-environment node
import { it, expect } from 'vitest';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';
import { WASM_R_ASSET_VERSION } from './wasmRVersion';

it.each([false, true])(
	'streams native R console I/O without a service worker or shared memory (plain gzip=%s)',
	{
		skip: process.env.WASM_IDLE_RUN_R_LIVE !== '1',
		timeout: 180_000
	},
	async (plainGzip) => {
		const base = process.env.WASM_IDLE_BROWSER_URL;
		if (!base) throw new Error('Set WASM_IDLE_BROWSER_URL to the application root.');
		const browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable(),
			headless: true
		});
		try {
			const context = await browser.newContext({ serviceWorkers: 'block' });
			await addBrowserTestCookies(context, base);
			if (plainGzip) {
				const dir = 'webr/' + WASM_R_ASSET_VERSION + '/';
				const prefix = new URL(dir, base);
				for (const filename of ['R.js.gz', 'R.wasm.gz', 'libRlapack.so.gz']) {
					await context.route(
						(url) => url.pathname === prefix.pathname + filename,
						(route) =>
							route.fulfill({
								contentType: 'application/gzip',
								path: fileURLToPath(
									new URL('../../../static/' + dir + filename, import.meta.url)
								)
							})
					);
				}
				await context.route(new URL('webr-worker.js', prefix).href, async (route) => {
					const response = await route.fetch();
					await route.fulfill({
						response,
						headers: {
							...response.headers(),
							'Content-Security-Policy':
								"script-src 'self' blob: 'wasm-unsafe-eval'; connect-src 'self' blob:; worker-src 'self' blob:"
						}
					});
				});
			}
			const page = await context.newPage();
			const probe = new URL('__r_native_console__', base).href;
			await page.route(probe, (route) =>
				route.fulfill({ contentType: 'text/html', body: '<title>R native console</title>' })
			);
			await page.goto(probe);
			expect(
				await page.evaluate(() => [
					crossOriginIsolated,
					typeof SharedArrayBuffer,
					!!navigator.serviceWorker.controller
				])
			).toEqual([false, 'undefined', false]);
			const transcript = await page.evaluate(
				async ({ base, version }) => {
					const { default: R } = await new Function('url', 'return import(url)')(
						new URL('src/lib/playground/r.ts', base).href
					);
					const runtime = new R();
					const source = [
						'cat("first?"); flush.console()',
						'a <- base::readLines(base::stdin(), n=1)',
						'cat("first=",a,"\\nsecond?",sep=""); flush.console()',
						'b <- readline()',
						'cat("second=",b,"\\n",sep="")',
						'cat("eof=",length(scan(file=stdin(),what="",quiet=TRUE)),"\\n",sep="")',
						'message("message-ok")',
						'cat("workspace=", readLines("fixture.txt"), "\\n", sep="")'
					].join('\n');
					let output = '',
						stage = 0;
					runtime.output = (chunk: string) => {
						output += chunk;
						if (stage === 0 && output.endsWith('first?')) {
							stage++;
							setTimeout(() => {
								runtime.write('한');
								runtime.write('글🌿\n');
							}, 25);
						} else if (stage === 1 && output.endsWith('second?')) {
							stage++;
							setTimeout(() => {
								runtime.write('next\n');
								runtime.eof();
							}, 25);
						}
					};
					try {
						const assets = {
							rootUrl: base,
							r: { baseUrl: new URL('webr/' + version + '/', base).href }
						};
						await runtime.load(assets);
						const options = {
							activePath: 'nested/main.R',
							workspaceFiles: [{ path: 'fixture.txt', content: 'mounted\n' }]
						};
						await runtime.run(source, true, false, undefined, [], options);
						await runtime.run(source, false, false, undefined, [], options);
						let error = '';
						try {
							await runtime.run('stop("expected-failure")', false, false);
						} catch (e) {
							error = String(e);
						}
						await runtime.run('cat("restart", sum(1:3), "\\n")', false, false);
						await runtime.run(
							'cat("solve=", paste(base::solve(diag(c(2, 2)), c(2,4)), collapse=","), "\\n", sep="")',
							false,
							false
						);
						let cancelled = false;
						runtime.output = (chunk: string) => {
							output += chunk;
							if (chunk.includes('block?')) setTimeout(() => runtime.terminate(), 30);
						};
						try {
							await runtime.run('cat("block?"); readLines(stdin(), 1)', false, false);
						} catch {
							cancelled = true;
						}
						await runtime.load(assets);
						await runtime.run('cat("after-terminate")', false, false);
						return { output, stage, error, cancelled };
					} finally {
						await runtime.dispose();
					}
				},
				{ base, version: WASM_R_ASSET_VERSION }
			);
			expect(transcript.stage).toBe(2);
			expect(transcript.output).toContain(
				'first?first=한글🌿\nsecond?second=next\n1: eof=0\nmessage-ok\nworkspace=mounted\n'
			);
			expect(transcript.error).toContain('expected-failure');
			expect(transcript.output).toContain('restart 6');
			expect(transcript.output).toContain('solve=1,2');
			expect(transcript.cancelled).toBe(true);
			expect(transcript.output).toContain('after-terminate');
		} finally {
			await browser.close();
		}
	}
);
