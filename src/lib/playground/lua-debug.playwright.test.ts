// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { openWorkerBrowserPage } from '../../../scripts/worker-browser-page';
import { chromium } from 'playwright-core';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';

describe('Lua MobDebug in Chromium', () => {
	it.each([false, true])(
		'uses the Lua VM for breakpoints, evaluation, stepping, stdin/stdout and restart (isolated=%s)',
		{
			skip: process.env.WASM_IDLE_RUN_LUA_DEBUG !== '1',
			timeout: 120_000
		},
		async (isolated) => {
			const browserUrl = process.env.WASM_IDLE_BROWSER_URL;
			if (!browserUrl) throw new Error('Set WASM_IDLE_BROWSER_URL to the Vite server.');
			const browser = await chromium.launch({
				executablePath: await resolveChromiumExecutable(),
				headless: true
			});
			try {
				const context = await browser.newContext({
					serviceWorkers: isolated ? 'allow' : 'block'
				});
				await addBrowserTestCookies(context, browserUrl);
				const page = await context.newPage();
				if (isolated) await openWorkerBrowserPage(page, browserUrl, true);
				else {
					// Plain static hosting can serve the actual gzip file without Content-Encoding.
					await context.route('**/wasm-lua/glue.wasm.gz*', (route) =>
						route.fulfill({
							contentType: 'application/gzip',
							path: fileURLToPath(
								new URL('../../../static/wasm-lua/glue.wasm.gz', import.meta.url)
							)
						})
					);
					const probe = new URL('__lua_direct_debug__', browserUrl).href;
					await page.route(probe, (route) =>
						route.fulfill({ contentType: 'text/html', body: '<title>Lua</title>' })
					);
					await page.goto(probe);
					expect(
						await page.evaluate(() => [
							crossOriginIsolated,
							typeof SharedArrayBuffer,
							!!navigator.serviceWorker.controller
						])
					).toEqual([false, 'undefined', false]);
				}
				const result = await page.evaluate(
					async ({ browserUrl }) => {
						const { default: Lua } = await new Function('url', 'return import(url)')(
							new URL('src/lib/playground/lua.ts', browserUrl).href
						);
						const sandbox = new Lua();
						const source =
							'local value = tonumber(io.read())\nlocal result = value * 2\nresult = result + 1\nprint(result)';
						const pauses: any[] = [];
						let output = '',
							evaluation = '',
							failure = '';
						sandbox.output = (chunk: string) => {
							output += chunk;
						};
						sandbox.ondebug = (event: any) => {
							if (event.type !== 'pause') return;
							pauses.push(event);
							void (async () => {
								if (pauses.length === 1) {
									evaluation = await sandbox.debugEvaluate('result + 4');
									// Dynamic breakpoint changes use the real MobDebug protocol while paused.
									sandbox.setBreakpoints([4]);
									await sandbox.debugCommand('nextLine');
								} else await sandbox.debugCommand('continue');
							})().catch((error) => {
								failure = String(error);
								sandbox.terminate();
							});
						};
						try {
							await sandbox.load({
								rootUrl: browserUrl,
								lua: { moduleUrl: new URL('wasm-lua/index.js', browserUrl).href }
							});
							const options = {
								debugMode: 'mobdebug',
								pauseOnEntry: false,
								breakpoints: [3],
								stdin: '6\n',
								activePath: 'main.lua'
							};
							await sandbox.run(source, true, false, undefined, [], options);
							await sandbox.run(source, false, false, undefined, [], options);
							await sandbox.run('print("restart-ok")', false, false);
							const loop =
								'local counter = 0\nprint("busy")\nwhile true do\n  counter = counter + 1\n  if counter < 0 then break end\nend';
							let busyPause = false;
							sandbox.output = (chunk: string) => {
								if (chunk.includes('busy'))
									setTimeout(() => sandbox.debugPause(), 60);
							};
							sandbox.ondebug = (event: any) => {
								if (event.type !== 'pause') return;
								void (async () => {
									busyPause =
										event.reason === 'pause' &&
										(await sandbox.debugEvaluate('counter >= 0')) === 'true';
									sandbox.terminate();
								})().catch((error) => {
									failure = String(error);
									sandbox.terminate();
								});
							};
							try {
								await sandbox.run(loop, false, false, undefined, [], {
									debugMode: 'mobdebug',
									pauseOnEntry: false,
									limits: { runTimeoutMs: 5000, compileTimeoutMs: 5000 }
								});
							} catch (error) {
								if (!busyPause) throw error;
							}
							const terminal: string[] = [];
							const { default: Fennel } = await new Function(
								'url',
								'return import(url)'
							)(new URL('src/lib/playground/fennel.ts', browserUrl).href);
							for (const [language, code] of [
								[
									Lua,
									'assert(not pcall(function() error("caught") end))\nlocal f = assert(io.open("hello.txt", "r")); assert(f:read("*a") == "fixture"); f:close()\nprint("prompt")\nlocal first = io.read(1)\nprint(first .. io.read("*l"))\nprint(io.read("*l") == nil)'
								],
								[
									Fennel,
									'(print "prompt") (local first (io.read 1)) (print (.. first (io.read "*l"))) (print (= nil (io.read "*l")))'
								]
							] as const) {
								const runtime = new language();
								let transcript = '';
								try {
									await runtime.load({ rootUrl: browserUrl });
									runtime.output = (chunk: string) => {
										transcript += chunk;
										if (chunk.includes('prompt'))
											setTimeout(() => {
												runtime.write('입력🐈\n');
												runtime.eof();
											}, 30);
									};
									await runtime.run(code, false, false, undefined, [], {
										workspaceFiles: [{ path: 'hello.txt', content: 'fixture' }]
									});
									terminal.push(transcript);
								} finally {
									await runtime.dispose();
								}
							}
							return { output, evaluation, failure, pauses, busyPause, terminal };
						} catch (error) {
							throw new Error(`${String(error)}\n${output}\n${failure}`);
						} finally {
							await sandbox.dispose();
						}
					},
					{ browserUrl }
				);
				expect(result.failure).toBe('');
				expect(result.busyPause).toBe(true);
				expect(result.terminal).toEqual([
					'prompt\n입력🐈\ntrue\n',
					'prompt\n입력🐈\ntrue\n'
				]);
				expect(result.evaluation).toBe('16');
				expect(result.pauses.map((pause: any) => pause.line)).toEqual([3, 4]);
				expect(result.pauses[0].locals).toEqual(
					expect.arrayContaining([
						expect.objectContaining({ name: 'value', value: '6' }),
						expect.objectContaining({ name: 'result', value: '12' })
					])
				);
				expect(result.pauses[1].locals).toEqual(
					expect.arrayContaining([
						expect.objectContaining({ name: 'result', value: '13' })
					])
				);
				expect(result.output).toBe('13\nrestart-ok\n');
			} finally {
				await browser.close();
			}
		}
	);
});
