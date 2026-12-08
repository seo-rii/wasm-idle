// @vitest-environment node
import { expect, it } from 'vitest';
import { openWorkerBrowserPage } from '../../../scripts/worker-browser-page';
import { chromium } from 'playwright-core';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';

it.each([false, true])(
	'controls real Ruby TracePoint through the container owner, including I/O, stepping, stop and restart (isolated=%s)',
	{
		skip: process.env.WASM_IDLE_RUN_RUBY_DEBUG !== '1',
		timeout: 120_000
	},
	async (isolated) => {
		const base = process.env.WASM_IDLE_BROWSER_URL;
		if (!base) throw new Error('Set WASM_IDLE_BROWSER_URL to the local Vite application root.');
		const browser = await chromium.launch({
			executablePath: await resolveChromiumExecutable(),
			headless: true
		});
		try {
			const context = await browser.newContext({
				serviceWorkers: isolated ? 'allow' : 'block'
			});
			await addBrowserTestCookies(context, base);
			const page = await context.newPage();
			if (isolated) await openWorkerBrowserPage(page, base, true);
			else {
				const probe = new URL('__ruby_direct_debug__', base).href;
				await page.route(probe, (route) =>
					route.fulfill({ contentType: 'text/html', body: '<title>Ruby trace</title>' })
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
			const result = await page.evaluate(async (base) => {
				const { createContainerPlaygroundBinding } = await new Function(
					'url',
					'return import(url)'
				)(new URL('src/lib/playground/container/binding.ts', base).href);
				const binding = createContainerPlaygroundBinding(
					{ rootUrl: base },
					{ applicationRootURL: base, workspaceId: `ruby-debug-${crypto.randomUUID()}` }
				);
				const sandbox = await binding.load('RUBY');
				const source =
					'def double(value)\n  result = value * 2\n  result + 1\nend\nvalue = STDIN.gets.to_i\nanswer = double(value)\nanswer += 2\nputs answer';
				await binding.syncWorkspace('RUBY', [{ path: 'nested/main.rb', content: source }]);
				const pauses: any[] = [];
				let output = '',
					evaluation = '',
					failure = '',
					entry = 0,
					streamInput = false;
				sandbox.output = (chunk: string) => {
					output += chunk;
					if (streamInput && output.includes('ruby-value?')) {
						streamInput = false;
						sandbox.write('35\n');
					}
				};
				sandbox.ondebug = (event: any) => {
					if (event.type !== 'pause') return;
					pauses.push(event);
					void (async () => {
						if (pauses.length === 1) {
							evaluation = await sandbox.debugEvaluate('value + 4');
							await sandbox.debugCommand('stepInto');
						} else if (pauses.length === 2) {
							await sandbox.setBreakpoints([8], '/workspace/nested/main.rb');
							await sandbox.debugCommand('stepOut');
						} else await sandbox.debugCommand('continue');
					})().catch((error) => {
						failure = String(error);
						void sandbox.terminate();
					});
				};
				try {
					await sandbox.load(source, false, [], { activePath: 'nested/main.rb' });
					await sandbox.run(source, false, false, undefined, [], {
						debugMode: 'tracepoint',
						pauseOnEntry: false,
						breakpoints: [6],
						activePath: 'nested/main.rb',
						stdin: '7\n'
					});
					const stoppedSource = 'value = 1\nvalue += 1\nputs value';
					await binding.syncWorkspace('RUBY', [
						{ path: 'main.rb', content: stoppedSource }
					]);
					sandbox.ondebug = (event: any) => {
						if (event.type === 'pause') {
							entry = event.line;
							void sandbox.terminate();
						}
					};
					let stopped = false;
					try {
						await sandbox.run(stoppedSource, false, false, undefined, [], {
							debugMode: 'tracepoint',
							pauseOnEntry: true,
							activePath: 'main.rb'
						});
					} catch {
						stopped = true;
					}
					await binding.syncWorkspace('RUBY', [
						{ path: 'main.rb', content: 'puts "restart-ok"' }
					]);
					await sandbox.load('puts "restart-ok"', false, [], { activePath: 'main.rb' });
					await sandbox.run('puts "restart-ok"', false, false, undefined, [], {
						activePath: 'main.rb'
					});
					// Exercise the existing ordinary Ruby browser I/O program after debugger cancellation.
					const plainSource =
						'$stdout.sync = true\nprint "ruby-value?"\nvalue = STDIN.gets\nputs "ruby-result=#{value.to_i + 7}"';
					await binding.syncWorkspace('RUBY', [
						{ path: 'main.rb', content: plainSource }
					]);
					streamInput = true;
					await sandbox.run(plainSource, false, false, undefined, [], {
						activePath: 'main.rb'
					});
					const loop =
						'done = false\ncounter = 0\nputs "start loop"\nuntil done\n  counter += 1\nend\nputs "left loop"';
					await binding.syncWorkspace('RUBY', [{ path: 'main.rb', content: loop }]);
					let pausedRunningLoop = false;
					sandbox.output = (chunk: string) => {
						if (chunk.includes('start loop'))
							setTimeout(() => void sandbox.debugPause(), 50);
					};
					sandbox.ondebug = (event: any) => {
						if (event.type !== 'pause') return;
						void (async () => {
							pausedRunningLoop =
								event.reason === 'pause' &&
								(await sandbox.debugEvaluate('counter >= 0')) === 'true';
							await sandbox.debugEvaluate('done = true');
							await sandbox.debugCommand('continue');
						})().catch((error) => {
							failure = String(error);
							void sandbox.terminate();
						});
					};
					await sandbox.run(loop, false, false, undefined, [], {
						debugMode: 'tracepoint',
						activePath: 'main.rb',
						limits: { runTimeoutMs: 10_000 }
					});
					return {
						output,
						evaluation,
						failure,
						pauses,
						entry,
						stopped,
						pausedRunningLoop
					};
				} finally {
					await binding.dispose();
				}
			}, base);
			expect(result.failure).toBe('');
			expect(result.evaluation).toBe('11');
			expect(result.pausedRunningLoop).toBe(true);
			expect(result.pauses.map((pause: any) => pause.line)).toEqual([6, 2, 7, 8]);
			expect(result.pauses.map((pause: any) => pause.sourcePath)).toEqual([
				'/workspace/nested/main.rb',
				'/workspace/nested/main.rb',
				'/workspace/nested/main.rb',
				'/workspace/nested/main.rb'
			]);
			expect(result.pauses[3].reason).toBe('breakpoint');
			expect(result.pauses[1].callStack.map((frame: any) => frame.functionName)).toEqual([
				'double',
				'<main>'
			]);
			expect(result.pauses[1].locals).toEqual(
				expect.arrayContaining([expect.objectContaining({ name: 'value', value: '7' })])
			);
			expect(result.pauses[2].locals).toEqual(
				expect.arrayContaining([expect.objectContaining({ name: 'answer', value: '15' })])
			);
			expect(result.pauses[3].locals).toEqual(
				expect.arrayContaining([expect.objectContaining({ name: 'answer', value: '17' })])
			);
			expect(result.entry).toBe(1);
			expect(result.stopped).toBe(true);
			expect(result.output).toBe('17\nrestart-ok\nruby-value?ruby-result=42\n');
		} finally {
			await browser.close();
		}
	}
);
