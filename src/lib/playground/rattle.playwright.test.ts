// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright-core';
import {
	shouldReuseProvidedBrowserUrl,
	startBrowserPreviewServer
} from '../../../scripts/browser-preview-server.mjs';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';
import { prepareContainerRuntimePage } from '../../../scripts/container-runtime-browser-observer.mjs';
import { editorDefaults } from '../../routes/editor-defaults';

const enabled = process.env.WASM_IDLE_RUN_REAL_BROWSER_RATTLE === '1';
const browserMeta = { browser: true, requiredBrowser: enabled };
const sample = `mod helper;
use std::io::{self, Read};
#[unconfined]
fn main() {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    let n = input.trim().parse::<u32>().unwrap();
    println!("결과 {}", helper::increment(n));
}`;
const helper = `#[total]
pub fn increment(n: u32) -> u32
    requires { n < 90 }
    ensures { result ≡ n + 1 }
{ n + 1 }`;

describe.skipIf(!enabled)('real RATTLE browser compiler', () => {
	let server: Awaited<ReturnType<typeof startBrowserPreviewServer>>, browser: Browser;
	beforeAll(async () => {
		const browserUrl = process.env.WASM_IDLE_BROWSER_URL || '';
		server = shouldReuseProvidedBrowserUrl(browserUrl)
			? { browserUrl, origin: new URL(browserUrl).origin, close: async () => {} }
			: await startBrowserPreviewServer({
					origin: 'http://127.0.0.1:4987',
					serverMode:
						process.env.WASM_IDLE_BROWSER_SERVER_MODE === 'preview' ? 'preview' : 'dev'
				});
		browser = await chromium.launch({
			headless: true,
			executablePath: await resolveChromiumExecutable(
				process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
			)
		});
	}, 180_000);
	afterAll(async () => {
		await browser?.close();
		await server?.close();
	});

	it(
		'compiles a workspace, reuses only matching executables, streams input and reports errors',
		{ timeout: 660_000, meta: browserMeta },
		async () => {
			const context = await browser.newContext();
			try {
				await addBrowserTestCookies(context, server.browserUrl);
				const page = await context.newPage();
				const base = server.browserUrl.replace(/\/$/, '') + '/';
				const harness = base + 'rattle-consumer-harness';
				await context.route(harness, (route) =>
					route.fulfill({
						contentType: 'text/html',
						body: '<!doctype html><title>Rattle consumer</title>'
					})
				);
				await page.goto(harness);
				// Keep the native module import out of Vite's server-side transform.
				await page.addScriptTag({
					type: 'module',
					content: 'globalThis.__importRattle = (url) => import(url);'
				});
				const result = await page.evaluate(
					async ({ base, code, helper }) => {
						// Same self-contained, blob-loaded adapter used by pinned consumers.
						const response = await fetch(base + 'wasm-rattle/sandbox.mjs', {
							credentials: 'omit'
						});
						const url = URL.createObjectURL(
							new Blob([await response.arrayBuffer()], { type: 'text/javascript' })
						);
						const { default: Rattle } = await (window as any).__importRattle(url);
						URL.revokeObjectURL(url);
						const sandbox = new Rattle();
						const assets = { rootUrl: base };
						const workspace = {
							activePath: 'src/main.rt',
							workspaceFiles: [{ path: 'src/helper.rt', content: helper }]
						};
						let output = '';
						sandbox.output = (text: string) => {
							output += text;
						};
						async function attempt(promise: Promise<unknown>) {
							try {
								return await promise;
							} catch (error) {
								return (error as { code?: string }).code ?? String(error);
							}
						}
						try {
							await sandbox.load(assets, code, true, [], workspace);
							const compiled = await sandbox.run(
								code,
								true,
								false,
								undefined,
								[],
								workspace
							);
							if (!compiled) throw new Error(output);
							await sandbox.clear();
							await sandbox.load(assets, code, true, [], workspace);
							sandbox.write('4');
							const preparing = sandbox.run(code, true, false, undefined, [], {
								...workspace,
								limits: { compileTimeoutMs: 1500 }
							});
							sandbox.write('1\n');
							sandbox.eof();
							const cached = await preparing;
							const events: string[] = [];
							const running = sandbox.run(
								code,
								false,
								false,
								{
									report(event: { kind: string; reason?: string }) {
										if (event.kind === 'ready') events.push(event.reason ?? '');
									}
								},
								["it's data", '-a'],
								workspace
							);
							const first = { ok: await running, output };
							output = '';
							sandbox.write('19\n');
							sandbox.eof();
							await sandbox.run(code, true, false, undefined, [], workspace);
							const second = {
								ok: await sandbox.run(code, false, false, undefined, [], workspace),
								output
							};
							const outputLimit = await attempt(
								sandbox.run(code, false, false, undefined, [], {
									...workspace,
									stdin: '41',
									limits: { maxOutputBytes: 1 }
								})
							);
							const cancelled = new AbortController();
							const waiting = sandbox.run(
								code,
								false,
								false,
								{
									report(event: { reason?: string }) {
										if (event.reason === 'started') cancelled.abort();
									}
								},
								[],
								{ ...workspace, signal: cancelled.signal }
							);
							const cancel = await attempt(waiting);
							const changed = await attempt(
								sandbox.run(code, true, false, undefined, [], {
									...workspace,
									workspaceFiles: [
										{ path: 'src/helper.rt', content: 'different' }
									],
									limits: { compileTimeoutMs: 500 }
								})
							);
							output = '';
							const invalid = await sandbox.run(
								'fn main() { let n: i32 = "oops"; }',
								true,
								false,
								undefined,
								[],
								workspace
							);
							const diagnostics = output;
							output = '';
							const recovered = await sandbox.run(code, false, false, undefined, [], {
								...workspace,
								stdin: '16'
							});
							return {
								compiled,
								cached,
								first,
								second,
								events,
								outputLimit,
								cancel,
								changed,
								invalid,
								diagnostics,
								recovered,
								output
							};
						} finally {
							await sandbox.dispose();
						}
					},
					{ base, code: sample, helper }
				);
				expect(result).toMatchObject({
					compiled: true,
					cached: true,
					first: { ok: true, output: '결과 42\n' },
					second: { ok: true, output: '결과 20\n' },
					outputLimit: 'output-limit',
					cancel: 'cancelled',
					changed: 'timeout',
					invalid: false,
					recovered: true,
					output: '결과 17\n'
				});
				expect(result.events[0]).toBe('started');
				expect(result.diagnostics).toMatch(/error|expected|mismatch/iu);
			} finally {
				await context.close();
			}
		}
	);

	it(
		'runs the registered sample in the editor with delayed terminal input and EOF',
		{ timeout: 480_000, meta: browserMeta },
		async () => {
			const context = await browser.newContext();
			try {
				await addBrowserTestCookies(context, server.browserUrl);
				const page = await context.newPage();
				page.setDefaultTimeout(120_000);
				await prepareContainerRuntimePage(page, server.browserUrl);
				await page.locator('#language-select').selectOption('RATTLE');
				await page.waitForFunction(
					(code) => (window as any).__wasmIdleDebug.getEditorValue() === code,
					editorDefaults.rattle
				);
				const previous = await page.evaluate(
					() => (window as any).__wasmIdleDebug.getExecutionState().id
				);
				await page.locator('button.action-button--run').first().click();
				await page.evaluate(() =>
					(window as any).__wasmIdleDebug.writeTerminalInput('19\n', false)
				);
				await page.waitForTimeout(100);
				await page.evaluate(() =>
					(window as any).__wasmIdleDebug.writeTerminalInput('23\n', true)
				);
				await page.waitForFunction(
					(id) => {
						const state = (window as any).__wasmIdleDebug.getExecutionState();
						return state.id > id && state.endedAt !== null;
					},
					previous,
					{ timeout: 390_000 }
				);
				const state = await page.evaluate(() =>
					(window as any).__wasmIdleDebug.getExecutionState()
				);
				const transcript = await page
					.locator('[data-testid="terminal-debug-output"]')
					.textContent();
				expect(state, transcript || 'empty terminal').toMatchObject({
					status: 'completed',
					exitCode: 0
				});
				expect(transcript).toContain('42');
			} finally {
				await context.close();
			}
		}
	);
});
