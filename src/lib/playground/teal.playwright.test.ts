// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { startBrowserPreviewServer } from '../../../scripts/browser-preview-server.mjs';
import { addBrowserTestCookies } from '../../../scripts/browser-test-cookies.mjs';
import { disableBrowserPrewarm } from '../../../scripts/browser-test-prewarm.mjs';
import { resolveChromiumExecutable } from '../../../scripts/rust-browser-probe-lib.mjs';
import { isStdinEditorReady } from '../../../scripts/stdin-browser-probe-lib.mjs';
import { editorDefaults } from '../../routes/editor-defaults';
import { WASM_TEAL_COMPILER_RECEIPT } from './wasmTealVersion';

const enabled = process.env.WASM_IDLE_RUN_REAL_BROWSER_TEAL === '1';
const browserMeta = { browser: true, requiredBrowser: enabled };

const delayedInputSource = `local record Tally
  lines: integer
  chars: integer
end

io.write("ready>\\n")
local tally: Tally = { lines = 0, chars = 0 }
for line in io.lines() do
  tally.lines = tally.lines + 1
  tally.chars = tally.chars + #line
  print("got=" .. line)
end
print("eof lines=" .. tally.lines .. " chars=" .. tally.chars .. " next=" .. tostring(io.read("l")))`;

const typeErrorSource = `print("must not run")
local n: integer = "five"
print(n)`;

const runtimeErrorSource = `local t: {string:integer} = { a = 1 }
print("before=" .. t.a)
error("boom " .. tostring(t.b))`;

type ExecutionState = {
	id: number;
	language: string;
	status: string;
	exitCode: number | null;
	endedAt: number | null;
	error?: string;
};

const executionState = (page: Page) =>
	page.evaluate(() => (window as any).__wasmIdleDebug.getExecutionState() as ExecutionState);

const transcript = async (page: Page) =>
	((await page.locator('[data-testid="terminal-debug-output"]').textContent()) || '').replaceAll(
		'\r',
		''
	);

async function setSource(page: Page, source: string) {
	expect(
		await page.evaluate(
			async (text) => await (window as any).__wasmIdleDebug.setEditorValue(text),
			source
		)
	).toBe(true);
}

/** Clicks Run and waits until this execution has left the preparing phase. */
async function startRun(page: Page) {
	const previousId = (await executionState(page)).id;
	await page.locator('button.action-button--run').first().click();
	await page.waitForFunction((id) => {
		const state = (window as any).__wasmIdleDebug.getExecutionState();
		return state.id > id && !['idle', 'preparing'].includes(state.status);
	}, previousId);
	return (await executionState(page)).id;
}

async function waitForEnd(page: Page, runId: number) {
	await page.waitForFunction((id) => {
		const state = (window as any).__wasmIdleDebug.getExecutionState();
		return state.id === id && state.endedAt !== null;
	}, runId);
	return await executionState(page);
}

async function waitForTranscript(page: Page, text: string) {
	await page.waitForFunction(
		(expected) =>
			(
				document.querySelector('[data-testid="terminal-debug-output"]')?.textContent || ''
			).includes(expected),
		text
	);
}

async function writeInput(page: Page, text: string, eof = false) {
	await page.evaluate(
		async ({ text, eof }) =>
			await (window as any).__wasmIdleDebug.writeTerminalInput(text, eof),
		{ text, eof }
	);
}

describe.skipIf(!enabled)('real Teal compiler on the wasm-lua runtime in Chromium', () => {
	let server: Awaited<ReturnType<typeof startBrowserPreviewServer>>;
	let browser: Browser;
	let context: BrowserContext;
	let page: Page;
	const tealRequests: string[] = [];

	beforeAll(async () => {
		server = await startBrowserPreviewServer({
			origin: 'http://127.0.0.1:4968',
			serverMode: 'dev',
			isolated: false
		});
		browser = await chromium.launch({
			headless: true,
			executablePath: await resolveChromiumExecutable(
				process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || ''
			)
		});
		context = await browser.newContext();
		await addBrowserTestCookies(context, server.browserUrl);
		await disableBrowserPrewarm(context);
		context.on('request', (request) => {
			if (new URL(request.url()).pathname.includes('/wasm-teal/'))
				tealRequests.push(request.url());
		});
		page = await context.newPage();
		page.setDefaultTimeout(120_000);
		await page.goto(server.browserUrl, { waitUntil: 'domcontentloaded' });
		await page.waitForFunction(isStdinEditorReady, '');
		await page.locator('#language-select').selectOption('TEAL');
		await page.waitForFunction(isStdinEditorReady, 'TEAL');
	}, 300_000);

	afterAll(async () => {
		await context?.close();
		await browser?.close();
		await server?.close();
	});

	it(
		'runs the unchanged default example through the selector, Run and terminal input',
		{ timeout: 300_000, meta: browserMeta },
		async () => {
			expect(await page.evaluate(() => crossOriginIsolated)).toBe(false);
			await page.waitForFunction(
				(source) => (window as any).__wasmIdleDebug.getEditorValue() === source,
				editorDefaults.teal
			);
			const runId = await startRun(page);
			await writeInput(page, '10\n');
			await writeInput(page, '', true);
			expect(await waitForEnd(page, runId)).toMatchObject({
				language: 'TEAL',
				status: 'completed',
				exitCode: 0
			});
			expect(await transcript(page)).toContain('fibonacci=92\n');
			expect(
				tealRequests.some((url) =>
					new URL(url).pathname.endsWith(`/${WASM_TEAL_COMPILER_RECEIPT.path}`)
				)
			).toBe(true);
		}
	);

	it(
		'delivers delayed terminal input line by line and then EOF',
		{ timeout: 300_000, meta: browserMeta },
		async () => {
			await setSource(page, delayedInputSource);
			const runId = await startRun(page);
			await waitForTranscript(page, 'ready>');
			// The program is now blocked in io.lines(); nothing arrives until the user types.
			await page.waitForTimeout(750);
			expect(await executionState(page)).toMatchObject({ id: runId, endedAt: null });
			await writeInput(page, '첫째 🦀\n');
			await waitForTranscript(page, 'got=첫째 🦀');
			await page.waitForTimeout(500);
			expect(await executionState(page)).toMatchObject({ id: runId, endedAt: null });
			await writeInput(page, 'second\n');
			await waitForTranscript(page, 'got=second');
			await writeInput(page, '', true);
			expect(await waitForEnd(page, runId)).toMatchObject({
				status: 'completed',
				exitCode: 0
			});
			const output = await transcript(page);
			expect(output).toContain('eof lines=2 chars=');
			expect(output).toContain('next=nil');
		}
	);

	it(
		'reports type errors as compiler diagnostics and fails without running the program',
		{ timeout: 300_000, meta: browserMeta },
		async () => {
			await setSource(page, typeErrorSource);
			const previousId = (await executionState(page)).id;
			await page.locator('button.action-button--run').first().click();
			await page.waitForFunction((id) => {
				const state = (window as any).__wasmIdleDebug.getExecutionState();
				return state.id > id && state.endedAt !== null;
			}, previousId);
			const state = await executionState(page);
			expect(state).toMatchObject({ language: 'TEAL', status: 'failed' });
			expect(state.exitCode).not.toBe(0);
			const output = await transcript(page);
			expect(output).toContain(
				'main.tl:2:20: in local declaration: n: got string "five", expected integer'
			);
			expect(output).not.toContain('must not run');
			await page.waitForSelector('.monaco-editor .squiggly-error');
		}
	);

	it(
		'surfaces runtime errors with the Teal source line and a failed exit',
		{ timeout: 300_000, meta: browserMeta },
		async () => {
			await setSource(page, runtimeErrorSource);
			const runId = await startRun(page);
			const state = await waitForEnd(page, runId);
			expect(state).toMatchObject({ language: 'TEAL', status: 'failed' });
			expect(state.exitCode).not.toBe(0);
			const output = await transcript(page);
			expect(output).toContain('before=1');
			expect(output).toContain('main.tl:3: boom nil');
			expect(output).not.toContain('stack traceback');
		}
	);
});
