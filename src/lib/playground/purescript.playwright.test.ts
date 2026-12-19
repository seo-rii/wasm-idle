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

const enabled = process.env.WASM_IDLE_RUN_REAL_BROWSER_PURESCRIPT === '1';
const browserMeta = { browser: true, requiredBrowser: enabled };
const sample = `module Main where

import Prelude
import Effect (Effect)
import Effect.Console (log, logShow)
import Helper (defer, increment, hostApis)
import Judge (readAll, readInt, readLine)

main :: Effect Unit
main = do
  n <- readInt
  label <- readLine
  log (label <> " " <> show (increment n))
  defer do
    rest <- readAll
    logShow rest
    log hostApis
`;
const helper = `module Helper where

import Prelude
import Effect (Effect)

foreign import defer :: Effect Unit -> Effect Unit
foreign import increment :: Int -> Int
foreign import hostApis :: String
`;
const ffi = `export const defer = action => () => { Promise.resolve().then(action); };
export const increment = n => (n + 1) | 0;
export const hostApis = typeof globalThis.fetch + " " + typeof globalThis.postMessage;`;
const override = `module Judge where

import Prelude
import Effect (Effect)

readInt :: Effect Int
readInt = pure 21
`;

describe.skipIf(!enabled)('real PURESCRIPT browser compiler', () => {
	let server: Awaited<ReturnType<typeof startBrowserPreviewServer>>, browser: Browser;
	beforeAll(async () => {
		const browserUrl = process.env.WASM_IDLE_BROWSER_URL || '';
		server = shouldReuseProvidedBrowserUrl(browserUrl)
			? { browserUrl, origin: new URL(browserUrl).origin, close: async () => {} }
			: await startBrowserPreviewServer({
					origin: 'http://127.0.0.1:4988',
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
				const harness = base + 'purescript-consumer-harness';
				await context.route(harness, (route) =>
					route.fulfill({
						contentType: 'text/html',
						body: '<!doctype html><title>PureScript consumer</title>'
					})
				);
				await page.goto(harness);
				// Keep the native module import out of Vite's server-side transform.
				await page.addScriptTag({
					type: 'module',
					content: 'globalThis.__importPureScript = (url) => import(url);'
				});
				const result = await page.evaluate(
					async ({ base, code, helper, ffi, override, starter }) => {
						// Same self-contained, blob-loaded adapter used by pinned consumers.
						const response = await fetch(base + 'wasm-purescript/sandbox.mjs', {
							credentials: 'omit'
						});
						const url = URL.createObjectURL(
							new Blob([await response.arrayBuffer()], { type: 'text/javascript' })
						);
						const { default: PureScript } = await (window as any).__importPureScript(
							url
						);
						URL.revokeObjectURL(url);
						const sandbox = new PureScript();
						const assets = { rootUrl: base };
						const workspace = {
							activePath: 'src/Main.purs',
							workspaceFiles: [
								{ path: 'src/Helper.purs', content: helper },
								{ path: 'src/Helper.js', content: new TextEncoder().encode(ffi) }
							]
						};
						let output = '';
						let compilations = 0;
						const progress = {
							report(event: { kind: string; label?: string }) {
								if (
									event.kind === 'activity' &&
									event.label === 'Compiling with PureScript'
								)
									compilations++;
							}
						};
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
								progress,
								[],
								workspace
							);
							if (!compiled) throw new Error(output);
							await sandbox.clear();
							await sandbox.load(assets, code, true, [], workspace);
							const cached = await sandbox.run(
								code,
								true,
								false,
								progress,
								[],
								workspace
							);
							const events: string[] = [];
							const running = sandbox.run(
								code,
								false,
								false,
								{
									report(event: {
										kind: string;
										reason?: string;
										label?: string;
									}) {
										progress.report(event);
										if (event.kind === 'ready') events.push(event.reason ?? '');
									}
								},
								[],
								workspace
							);
							sandbox.write('4');
							sandbox.write('1\r');
							sandbox.write('\n결\0과\r\n');
							sandbox.write('line\n');
							sandbox.eof();
							const first = { ok: await running, output };
							output = '';
							const second = {
								ok: await sandbox.run(code, false, false, progress, [], {
									...workspace,
									// Split the signed token across a 64 KiB preload boundary.
									stdin: ' '.repeat(64 * 1024 - 1) + '-19 label\nrest'
								}),
								output
							};
							const preparedCompilations = compilations;
							const outputLimit = await attempt(
								sandbox.run(code, false, false, undefined, [], {
									...workspace,
									stdin: '41\nlabel\n',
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
							const timeout = await attempt(
								sandbox.run(code, false, false, undefined, [], {
									...workspace,
									limits: { runTimeoutMs: 50 }
								})
							);
							const compileTimeout = await attempt(
								sandbox.run(code, true, false, undefined, [], {
									...workspace,
									activePath: 'src/Other.purs',
									limits: { compileTimeoutMs: 1 }
								})
							);
							output = '';
							const invalid = await sandbox.run(
								'module Main where\nmain :: Int\nmain = "oops"\n',
								true,
								false,
								progress,
								[],
								workspace
							);
							const diagnostics = output;
							output = '';
							const malformed = await sandbox.run(code, false, false, undefined, [], {
								...workspace,
								stdin: '0xFF'
							});
							const runtimeError = output;
							output = '';
							const changed = {
								ok: await sandbox.run(code, false, false, progress, [], {
									...workspace,
									workspaceFiles: [
										workspace.workspaceFiles[0],
										{
											path: 'src/Helper.js',
											content: ffi.replace('+ 1', '+ 2')
										}
									],
									stdin: '10 changed\n'
								}),
								output
							};
							output = '';
							// A user-supplied Judge module (regardless of filename) wins.
							// No input or EOF should be needed for this program.
							const recovered = await sandbox.run(
								starter,
								false,
								false,
								undefined,
								[],
								{
									workspaceFiles: [{ path: 'MyInput.purs', content: override }]
								}
							);
							return {
								compiled,
								preparedCompilations,
								timeout,
								malformed,
								runtimeError,
								cached,
								first,
								second,
								events,
								outputLimit,
								cancel,
								compileTimeout,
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
					{
						base,
						code: sample,
						helper,
						ffi,
						override,
						starter: editorDefaults.purescript
					}
				);
				expect(result).toMatchObject({
					compiled: true,
					preparedCompilations: 1,
					timeout: 'timeout',
					malformed: false,
					cached: true,
					first: { ok: true, output: '결\0과 42\n"line\\n"\nundefined undefined\n' },
					second: { ok: true, output: 'label -18\n"rest"\nundefined undefined\n' },
					outputLimit: 'output-limit',
					cancel: 'cancelled',
					compileTimeout: 'timeout',
					changed: { ok: true, output: 'changed 12\n""\nundefined undefined\n' },
					invalid: false,
					recovered: true,
					output: '42\n'
				});
				expect(result.events[0]).toBe('started');
				expect(result.diagnostics).toMatch(/Int/);
				expect(result.diagnostics).toMatch(/String/);
				expect(result.runtimeError).toMatch(/Judge\.readInt/);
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
				await page.locator('#language-select').selectOption('PURESCRIPT');
				await page.waitForFunction(
					(code) => (window as any).__wasmIdleDebug.getEditorValue() === code,
					editorDefaults.purescript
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
