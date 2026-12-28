// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { chromium, type Browser } from 'playwright-core';
import {
	shouldReuseProvidedBrowserUrl,
	startBrowserPreviewServer
} from '../../../scripts/browser-preview-server.mjs';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';
import { prepareContainerRuntimePage } from '../../../scripts/container-runtime-browser-observer.mjs';
import { editorDefaults } from '../../routes/editor-defaults';

const enabled = process.env.WASM_IDLE_RUN_REAL_BROWSER_BLOOD === '1';
const browserMeta = { browser: true, requiredBrowser: enabled };
const words = `namespace app.words

fn count(input: str) -> str {
    let words: Map<str, i32> = Map.new()
    for word in input.split_whitespace() {
        words.insert(word.clone(), helper.next(words.get(word) ?? 0))
    }
    let keys = words.keys()
    keys.sort_by { a, b => a.cmp(b) }
    let out = ""
    for key in keys { out = "$out$key=\${words.get(key) ?? 0}\\n" }
    out
}

pub fn main() -> u8 needs { std.sys.Stdio } {
    try {
        std.sys.Stdio.write_out("이름? ")?
        let input = std.bytes.Bytes.new()
        while std.sys.Stdio.read_in(mut input)? > 0 {}
        std.sys.Stdio.write_out(count(input.to_str()?))?
        std.sys.Stdio.write_err_bytes("끝\\n")?
        0
    } catch {
        std.sys.IoError { .. } => 1,
        std.Malformed { .. } => 1,
    }
}
`;
const helper = `namespace helper

pub fn next(n: i32) -> i32 { n + 1 }
`;

describe.skipIf(!enabled)('real BLOOD browser compiler', () => {
	let server: Awaited<ReturnType<typeof startBrowserPreviewServer>>, browser: Browser;
	beforeAll(async () => {
		const browserUrl = process.env.WASM_IDLE_BROWSER_URL || '';
		server = shouldReuseProvidedBrowserUrl(browserUrl)
			? { browserUrl, origin: new URL(browserUrl).origin, close: async () => {} }
			: await startBrowserPreviewServer({
					origin: 'http://127.0.0.1:4988',
					serverMode: 'dev'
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
		'compiles a workspace, streams input, and reports diagnostics, traps, limits and cancellation',
		{ timeout: 300_000, meta: browserMeta },
		async () => {
			const context = await browser.newContext();
			try {
				await addBrowserTestCookies(context, server.browserUrl);
				const page = await context.newPage();
				const base = server.browserUrl.replace(/\/$/, '') + '/';
				const harness = base + 'blood-consumer-harness';
				await context.route(harness, (route) =>
					route.fulfill({
						contentType: 'text/html',
						body: '<!doctype html><title>Blood consumer</title>',
						headers: {
							'Cross-Origin-Opener-Policy': 'same-origin',
							'Cross-Origin-Embedder-Policy': 'require-corp'
						}
					})
				);
				// A release build does not serve source modules, so bundle the adapter for the page.
				const { outputFiles } = await build({
					entryPoints: ['src/lib/playground/blood.ts'],
					alias: { '@wasm-idle/core': './packages/core/src', $lib: './src/lib' },
					// The adapter imports the source of its service channel Worker with ?raw.
					loader: { '.worker.js': 'text' },
					bundle: true,
					format: 'esm',
					target: 'es2022',
					write: false,
					tsconfigRaw: {}
				});
				await context.route(harness + '/blood.mjs', (route) =>
					route.fulfill({ contentType: 'text/javascript', body: outputFiles[0].text })
				);
				await page.goto(harness);
				await page.addScriptTag({
					type: 'module',
					content: `import Blood from ${JSON.stringify(harness + '/blood.mjs')};globalThis.__Blood=Blood;`
				});
				await page.waitForFunction(() => Boolean((globalThis as any).__Blood));
				const result = await page.evaluate(
					async ({ base, words, helper }) => {
						const assets = { rootUrl: new URL(base).pathname.replace(/\/$/, '') };
						const results: Record<string, any> = {};
						const workspace = {
							activePath: 'src/words.blood',
							workspaceFiles: [
								{ path: 'src/helper.blood', content: helper },
								{ path: 'notes.txt', content: 'not a source file' }
							]
						};
						let sandbox: any;
						async function run(
							code: string,
							options: Record<string, unknown> = {},
							{ prepare = false, onOutput = (_output: string) => {} } = {}
						) {
							let output = '';
							sandbox.output = (text: string) => {
								output += text;
								onOutput(output);
							};
							const started = performance.now();
							const outcome = await sandbox
								.run(code, prepare, false, undefined, [], options)
								.then(
									(value: unknown) => ({ value }),
									(error: any) => ({ error: error.code, message: String(error) })
								);
							const ms = Math.round(performance.now() - started);
							return { ...outcome, output, ms };
						}
						const main = (body: string) => `pub fn main() -> u8 {\n    ${body}\n}\n`;
						// Text arrives in pieces that split a word, after the prompt is visible.
						const type = () => {
							let typed = false;
							return (output: string) => {
								if (typed || !output.includes('이름? ')) return;
								typed = true;
								sandbox.write('나 blo');
								setTimeout(() => {
									sandbox.write('od 나\n');
									sandbox.eof();
								}, 100);
							};
						};

						sandbox = new (globalThis as any).__Blood();
						try {
							const started = performance.now();
							await sandbox.load(assets, words, true, [], workspace);
							results.loadMs = Math.round(performance.now() - started);
							results.prepared = await run(words, workspace, { prepare: true });
							results.streamed = await run(words, workspace, { onOutput: type() });
							results.fixed = await run(words, { ...workspace, stdin: 'b a b' });
							results.missingModule = await run(words, { activePath: 'words.blood' });
							results.diagnostics = await run(main('missing(1)'));
							results.trap = await run(
								main('let values: Vec<u8> = []\n    values[3]')
							);
							results.status = await run(main('7'));
							results.outputLimit = await run(words, {
								...workspace,
								stdin: 'x',
								limits: { maxOutputBytes: 4 }
							});
							const forever = 'let n: u64 = 1\n    while n > 0 { n = 3 - n }\n    0';
							results.timeout = await run(main(forever), {
								limits: { runTimeoutMs: 1000 }
							});
							const cancellation = new AbortController();
							results.cancelled = await run(
								words,
								{ ...workspace, signal: cancellation.signal },
								{ onOutput: () => cancellation.abort() }
							);
							results.lowMemory = await run(main('0'), {
								limits: { maxWasmMemoryBytes: 64 * 1024 ** 2 }
							});
							results.recovered = await run(words, { ...workspace, stdin: 'z' });
						} finally {
							await sandbox.dispose();
						}

						// Browsers without JSPI read from the shared memory ring.
						Object.assign(WebAssembly, { promising: undefined, Suspending: undefined });
						sandbox = new (globalThis as any).__Blood();
						try {
							results.stdinModeWithoutJspi = sandbox.stdinMode;
							await sandbox.load(assets, words, true, [], workspace);
							results.withoutJspi = await run(words, workspace, { onOutput: type() });
						} finally {
							await sandbox.dispose();
						}
						return results;
					},
					{ base, words, helper }
				);
				process.stdout.write(`Blood browser acceptance: ${JSON.stringify(result)}\n`);
				expect(result).toMatchObject({
					prepared: { value: true, output: '' },
					streamed: { value: true, output: '이름? blood=1\n나=2\n끝\n' },
					fixed: { value: true, output: '이름? a=1\nb=2\n끝\n' },
					missingModule: { value: false },
					diagnostics: { value: false },
					trap: { value: false, output: 'Blood program exited with status 101\n' },
					status: { value: false, output: 'Blood program exited with status 7\n' },
					outputLimit: { error: 'output-limit' },
					timeout: { error: 'timeout' },
					cancelled: { error: 'cancelled' },
					lowMemory: { error: 'resource-limit' },
					recovered: { value: true, output: '이름? z=1\n끝\n' },
					stdinModeWithoutJspi: 'streaming',
					withoutJspi: { value: true, output: '이름? blood=1\n나=2\n끝\n' }
				});
				expect(result.diagnostics.output).toMatch(
					/unbound_name: missing .*main\.blood:2:5/u
				);
				// A repeated run only starts the cached program.
				expect(result.fixed.ms).toBeLessThan(result.prepared.ms / 2);
			} finally {
				await context.close();
			}
		}
	);

	it(
		'runs the registered sample in the editor with delayed terminal input and EOF',
		{ timeout: 240_000, meta: browserMeta },
		async () => {
			const context = await browser.newContext();
			try {
				await addBrowserTestCookies(context, server.browserUrl);
				const page = await context.newPage();
				page.setDefaultTimeout(120_000);
				await prepareContainerRuntimePage(page, server.browserUrl);
				await page.locator('#language-select').selectOption('BLOOD');
				await page.waitForFunction(
					(code) => (window as any).__wasmIdleDebug.getEditorValue() === code,
					editorDefaults.blood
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
					{ timeout: 180_000 }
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
