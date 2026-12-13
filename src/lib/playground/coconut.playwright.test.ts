// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest';
import { chromium, type Page } from 'playwright-core';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { disableBrowserPrewarm } from '../../../scripts/browser-test-prewarm.mjs';
import {
	runWithBrowserProbeSessionLock,
	shouldReuseProvidedBrowserUrl,
	startBrowserPreviewServer
} from '../../../scripts/browser-preview-server.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';
import {
	isStdinEditorReady,
	runStdinBrowserProbe
} from '../../../scripts/stdin-browser-probe-lib.mjs';
import { editorDefaults } from '../../routes/editor-defaults';
import { WASM_COCONUT_WHEELS } from './wasmCoconutVersion';

const enabled = process.env.WASM_IDLE_RUN_REAL_BROWSER_COCONUT === '1';
const browserMeta = { browser: true, requiredBrowser: enabled };
const runTimeoutMs = Number(process.env.WASM_IDLE_STDIN_RUN_TIMEOUT_MS || 300_000);
let preview: ReturnType<typeof startBrowserPreviewServer> | undefined;

afterAll(async () => {
	await (await preview)?.close();
});

async function withBrowserPreview(action: (url: string) => Promise<void>) {
	await runWithBrowserProbeSessionLock(async () => {
		const configured = process.env.WASM_IDLE_BROWSER_URL || '';
		if (shouldReuseProvidedBrowserUrl(configured)) return await action(configured);
		preview ??= startBrowserPreviewServer({
			origin: 'http://localhost:4697',
			serverMode: process.env.WASM_IDLE_BROWSER_SERVER_MODE === 'preview' ? 'preview' : 'dev'
		});
		await action((await preview).browserUrl);
	});
}

const transcript = (page: Page) =>
	page
		.locator('[data-testid="terminal-debug-output"]')
		.textContent()
		.then((text) => text || '');
const executionState = (page: Page) =>
	page.evaluate(() => (window as any).__wasmIdleDebug.getExecutionState());

async function beginRun(page: Page, source: string) {
	const previousId = await page.evaluate(
		() => (window as any).__wasmIdleDebug.getExecutionState().id
	);
	await page.evaluate(async (code) => {
		if (!(await (window as any).__wasmIdleDebug.setEditorValue(code)))
			throw new Error('Editor rejected Coconut source');
	}, source);
	await page.locator('button.action-button--run').click();
	await page.waitForFunction(
		(id) => (window as any).__wasmIdleDebug.getExecutionState().id > id,
		previousId
	);
}

async function waitForTranscript(page: Page, marker: string) {
	try {
		await page.waitForFunction(
			(text) =>
				document
					.querySelector('[data-testid="terminal-debug-output"]')
					?.textContent?.includes(text),
			marker
		);
	} catch (error) {
		throw new Error(
			`${String(error)}\ntranscript: ${await transcript(page)}\nstate: ${JSON.stringify(
				await executionState(page)
			)}`
		);
	}
}

async function waitForEnd(page: Page) {
	await page.waitForFunction(
		() => (window as any).__wasmIdleDebug.getExecutionState().endedAt !== null
	);
	return await executionState(page);
}

async function withCoconutPage(action: (page: Page, runtimeRequests: string[]) => Promise<void>) {
	await withBrowserPreview(async (browserUrl) => {
		const browser = await chromium.launch({
			headless: true,
			executablePath: await resolveChromiumExecutable(
				process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
			)
		});
		try {
			const context = await browser.newContext();
			await addBrowserTestCookies(context, browserUrl);
			await disableBrowserPrewarm(context);
			await context.addInitScript(() =>
				localStorage.setItem(
					'wasm-idle:example-workspace:v3',
					JSON.stringify({
						version: 6,
						files: [],
						lspEnabled: false,
						language: 'COCONUT'
					})
				)
			);
			const runtimeRequests: string[] = [];
			context.on('request', (request) => runtimeRequests.push(request.url()));
			const page = await context.newPage();
			page.setDefaultTimeout(runTimeoutMs);
			const url = new URL(browserUrl);
			url.searchParams.set('isolated', '1');
			url.searchParams.set('lsp-test', '1');
			await page.goto(url.href, { waitUntil: 'domcontentloaded' });
			await page.waitForFunction(isStdinEditorReady, 'COCONUT');
			await action(page, runtimeRequests);
		} finally {
			await browser.close();
		}
	});
}

function expectLocalCoconutWheelsOnly(runtimeRequests: string[]) {
	const paths = runtimeRequests.map((request) => new URL(request).pathname);
	for (const wheel of WASM_COCONUT_WHEELS) {
		expect(paths.some((path) => path.endsWith(`/wasm-coconut/${wheel.fileName}`))).toBe(true);
	}
	expect(runtimeRequests.some((request) => /pypi|pythonhosted|jsdelivr/u.test(request))).toBe(
		false
	);
}

const delayedStdinSource = `import sys

data Score(name, points)

print("ready-for-coconut", flush=True)
scores = (
    sys.stdin
    |> map$(.split())
    |> filter$(len ..> (==)$(2))
    |> map$(parts -> Score(parts[0], int(parts[1])))
    |> list
)
match [Score(first, _), *_] in scores:
    print(f"first={first}")
scores |> map$(.points) |> sum |> "total={}".format |> print
print("after-eof")`;

describe.skipIf(!enabled)('real Coconut browser runtime on Pyodide', () => {
	it(
		'compiles Coconut and streams delayed UTF-8 stdin until EOF through the page',
		{ timeout: runTimeoutMs + 600_000, meta: browserMeta },
		async () => {
			expect.hasAssertions();
			await withCoconutPage(async (page, runtimeRequests) => {
				const firstRunStarted = Date.now();
				await beginRun(page, delayedStdinSource);
				await waitForTranscript(page, 'ready-for-coconut');
				const firstOutputMs = Date.now() - firstRunStarted;
				// The program is already blocked on stdin when the input arrives.
				await page.waitForTimeout(500);
				expect((await executionState(page)).endedAt).toBeNull();
				await page.evaluate(async () => {
					await (window as any).__wasmIdleDebug.writeTerminalInput('한글 4\n', false);
				});
				await page.waitForTimeout(300);
				await page.evaluate(async () => {
					await (window as any).__wasmIdleDebug.writeTerminalInput('coco 38\n', true);
				});
				expect(await waitForEnd(page)).toMatchObject({
					status: 'completed',
					exitCode: 0,
					language: 'COCONUT'
				});
				const output = await transcript(page);
				expect(output).toContain('first=한글');
				expect(output).toContain('total=42');
				expect(output).toContain('after-eof');
				expectLocalCoconutWheelsOnly(runtimeRequests);

				// A warm runtime only pays for Coconut's compilation of the new source.
				const secondRunStarted = Date.now();
				await beginRun(
					page,
					'(range(1, 5) |> map$(x -> x ** 2) |> sum |> "warm={}".format |> print)\n'
				);
				expect(await waitForEnd(page)).toMatchObject({ status: 'completed', exitCode: 0 });
				const warmRunMs = Date.now() - secondRunStarted;
				expect(await transcript(page)).toContain('warm=30');
				console.info(
					`[coconut-browser-timing] first run to first output ${firstOutputMs} ms (Pyodide boot, wheel install, compile); warm compile+run ${warmRunMs} ms`
				);
			});
		}
	);

	it(
		'runs the default Coconut editor program with terminal stdin',
		{ timeout: runTimeoutMs + 600_000, meta: browserMeta },
		async () => {
			expect.hasAssertions();
			await withBrowserPreview(async (browserUrl) => {
				const summary = await runStdinBrowserProbe({
					browserUrl,
					expectedOutput: 'fibonacci=92',
					language: 'COCONUT',
					runTimeoutMs,
					chromiumExecutable: process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || '',
					source: editorDefaults.coconut,
					stdinText: '10\n'
				});
				expect(summary.transcript).toContain('fibonacci=92');
			});
		}
	);

	it(
		'reports compile errors as editor diagnostics and exit status 1, then exceptions and sys.exit statuses',
		{ timeout: runTimeoutMs + 600_000, meta: browserMeta },
		async () => {
			expect.hasAssertions();
			await withCoconutPage(async (page) => {
				await beginRun(page, 'value = 1\nbroken = (value +\nprint(broken)\n');
				expect(await waitForEnd(page)).toMatchObject({ status: 'failed', exitCode: 1 });
				expect(await transcript(page)).toContain(
					"CoconutSyntaxError: unclosed open '(' (line 2)"
				);
				await page.waitForFunction(() => {
					const hooks = window as any;
					return hooks.__wasmIdleMonacoApi?.editor
						.getModelMarkers({ owner: 'wasm-idle-compiler' })
						.some(
							(marker: any) =>
								marker.startLineNumber === 2 &&
								marker.message.includes("unclosed open '('")
						);
				});

				await beginRun(
					page,
					'def explode(x):\n    raise ValueError(f"bad {x}")\n"coconut" |> explode\n'
				);
				expect(await waitForEnd(page)).toMatchObject({ status: 'failed' });
				expect(await transcript(page)).toContain('ValueError: bad coconut');

				await beginRun(page, 'import sys\nprint("leaving")\nsys.exit(3)\n');
				expect(await waitForEnd(page)).toMatchObject({ status: 'failed', exitCode: 3 });
				expect(await transcript(page)).toContain('leaving');

				await beginRun(page, '"recovered" |> print\n');
				expect(await waitForEnd(page)).toMatchObject({ status: 'completed', exitCode: 0 });
				expect(await transcript(page)).toContain('recovered');
			});
		}
	);
});
