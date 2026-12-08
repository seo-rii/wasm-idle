import { addBrowserTestCookies } from './browser-test-cookies.mjs';
import { chromium } from 'playwright-core';
import { initializeGoBrowserWorkspace } from './go-browser-probe-lib.mjs';

import {
	assertLoadingProgressTrace,
	installLoadingProgressProbe,
	markLoadingProgressReady,
	readLoadingProgressTrace,
	stopLoadingProgressProbe
} from './browser-progress-probe.mjs';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';
import { classifyTerminalRun, isProbeReady } from './stdin-browser-probe-lib.mjs';

/**
 * @typedef {{ type: string; text: string }} BrowserConsoleMessage
 */

/**
 * @param {BrowserConsoleMessage[]} messages
 */
function summarizeConsole(messages) {
	return messages.slice(-160).map((message) => `[${message.type}] ${message.text}`);
}

/**
 * @param {import('playwright-core').Page} page
 */
async function readActiveState(page) {
	return await page.evaluate(() => ({
		crossOriginIsolated,
		sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
		serviceWorkerControlled: !!navigator.serviceWorker?.controller
	}));
}

/** @param {unknown} error */
function isInitialNavigationError(error) {
	const message = error instanceof Error ? error.message : String(error);
	return (
		message.includes('Execution context was destroyed') ||
		message.includes('Cannot find context with specified id')
	);
}

/**
 * @internal
 * @param {import('playwright-core').Page} page
 * @param {string} browserUrl
 * @param {number} timeoutMs
 */
export async function waitForInitialTinyGoBrowserReadiness(page, browserUrl, timeoutMs) {
	const requireIsolation = new URL(browserUrl).searchParams.get('isolated') === '1';
	const deadline = Date.now() + timeoutMs;
	/** @type {Awaited<ReturnType<typeof readActiveState>> | undefined} */
	let activeState;
	let reloads = 0;
	/** @type {unknown} */
	let lastNavigationError;
	const notReadyError = () =>
		new Error(
			`page is not ready for wasm-idle TinyGo within the initial readiness limit\n${JSON.stringify({ browserUrl, activeState, reloads })}`,
			{ cause: lastNavigationError }
		);
	const remainingTimeout = () => {
		const remaining = deadline - Date.now();
		if (remaining <= 0) throw notReadyError();
		return remaining;
	};
	/** @param {number} delay */
	const wait = async (delay) => {
		await page.waitForTimeout(Math.min(delay, remainingTimeout()));
	};
	await page.goto(browserUrl, { waitUntil: 'domcontentloaded', timeout: remainingTimeout() });
	await wait(2_000);
	while (true) {
		try {
			remainingTimeout();
			activeState = await readActiveState(page);
			if (isProbeReady(activeState, requireIsolation)) {
				return activeState;
			}
			if (reloads === 4) throw notReadyError();
			await page.evaluate(
				async (waitMs) => {
					if (!navigator.serviceWorker) return;
					await Promise.race([
						navigator.serviceWorker.ready,
						new Promise((resolve) => setTimeout(resolve, waitMs))
					]);
				},
				Math.min(1_500, remainingTimeout())
			);
			reloads += 1;
			await page.goto(browserUrl, {
				waitUntil: 'domcontentloaded',
				timeout: remainingTimeout()
			});
			await wait(2_000 + reloads * 500);
		} catch (error) {
			if (!isInitialNavigationError(error)) throw error;
			lastNavigationError = error;
			try {
				await page.waitForLoadState('domcontentloaded', { timeout: remainingTimeout() });
			} catch (loadError) {
				if (!isInitialNavigationError(loadError)) throw loadError;
				lastNavigationError = loadError;
			}
			await wait(250);
		}
	}
}

/**
 * @param {import('playwright-core').Page} page
 * @param {{ crossOriginIsolated: boolean; sharedArrayBuffer: boolean; serviceWorkerControlled: boolean }} activeState
 * @param {string[]} pageErrors
 * @param {BrowserConsoleMessage[]} consoleMessages
 * @param {string} browserUrl
 */
async function readProbeSummary(page, activeState, pageErrors, consoleMessages, browserUrl) {
	const transcript =
		(await page
			.locator('[data-testid="terminal-debug-output"]')
			.textContent()
			.catch(() => '')) || '';
	const progressTrace = await readLoadingProgressTrace(page);
	const executionState = await page.evaluate(
		() => /** @type {any} */ (window).__wasmIdleDebug?.getExecutionState?.() ?? null
	);
	return {
		activeState,
		browserUrl,
		consoleTail: summarizeConsole(consoleMessages),
		finalUrl: page.url(),
		pageErrors,
		progressTrace,
		executionState,
		title: await page.title().catch(() => ''),
		transcript
	};
}

/**
 * @param {{ browserUrl: string; chromiumExecutable?: string; expectedOutput?: string; runTimeoutMs?: number; stdinText?: string }} options
 */
export async function runTinyGoBrowserProbe({
	browserUrl,
	chromiumExecutable = '',
	expectedOutput = 'fibonacci=11',
	runTimeoutMs = 300_000,
	stdinText = '5\n'
}) {
	if (!browserUrl) {
		throw new Error('runTinyGoBrowserProbe requires a browserUrl');
	}

	const executablePath = await resolveChromiumExecutable(chromiumExecutable);
	const browser = await chromium.launch({
		headless: true,
		executablePath
	});
	const context = await browser.newContext();
	const resolvedBrowserUrl = new URL(browserUrl);
	await addBrowserTestCookies(context, browserUrl);
	await initializeGoBrowserWorkspace(context, 'TINYGO');
	const page = await context.newPage();
	page.setDefaultTimeout(runTimeoutMs);

	/** @type {BrowserConsoleMessage[]} */
	const consoleMessages = [];
	/** @type {string[]} */
	const pageErrors = [];
	page.on('console', (message) => {
		consoleMessages.push({
			type: message.type(),
			text: message.text()
		});
	});
	page.on('pageerror', (error) => {
		pageErrors.push(String(error.stack || error.message || error));
	});

	try {
		const activeState = await waitForInitialTinyGoBrowserReadiness(
			page,
			resolvedBrowserUrl.toString(),
			runTimeoutMs
		);
		await page.waitForSelector('#language-select', {
			state: 'attached',
			timeout: runTimeoutMs
		});
		await page.waitForFunction(() => {
			const debug = /** @type {any} */ (window).__wasmIdleDebug;
			const source = debug?.getEditorValue?.() ?? '';
			return (
				source.includes('package main') &&
				source.includes('fibonacci=') &&
				typeof debug?.getExecutionState === 'function'
			);
		});

		const logToggle = page.locator('#log-toggle');
		if (!(await logToggle.isChecked())) {
			await logToggle.check();
		}
		await page.waitForSelector('[data-testid="terminal-debug-output"]', { state: 'attached' });
		const initialTranscript =
			(await page
				.locator('[data-testid="terminal-debug-output"]')
				.textContent()
				.catch(() => '')) || '';
		const previousRunId = await page.evaluate(
			() => /** @type {any} */ (window).__wasmIdleDebug.getExecutionState().id
		);
		await installLoadingProgressProbe(page);
		await page.locator('button.action-button--run').first().click();
		try {
			await page.waitForFunction(
				({ previousTranscript, previousId }) => {
					const state = /** @type {any} */ (
						window
					).__wasmIdleDebug?.getExecutionState?.();
					if (!state || state.id <= previousId) return false;
					if (state.endedAt !== null) return true;
					const text =
						document.querySelector('[data-testid="terminal-debug-output"]')
							?.textContent || '';
					const delta = text.startsWith(previousTranscript)
						? text.slice(previousTranscript.length)
						: text;
					return (
						delta.includes('upstream TinyGo artifact ready:') &&
						!['idle', 'preparing'].includes(state.status)
					);
				},
				{ previousTranscript: initialTranscript, previousId: previousRunId },
				{ polling: 50, timeout: runTimeoutMs }
			);
		} catch (error) {
			throw new Error(
				`TinyGo browser probe timed out waiting for the prepare phase\n${JSON.stringify(await readProbeSummary(page, activeState, pageErrors, consoleMessages, resolvedBrowserUrl.toString()), null, 2)}`,
				{ cause: error }
			);
		}
		const prepareTranscript =
			(await page
				.locator('[data-testid="terminal-debug-output"]')
				.textContent()
				.catch(() => '')) || '';
		const prepareState = await page.evaluate(() =>
			/** @type {any} */ (window).__wasmIdleDebug.getExecutionState()
		);
		if (prepareState.endedAt !== null) {
			throw new Error(
				`TinyGo execution ended before accepting input\n${JSON.stringify(await readProbeSummary(page, activeState, pageErrors, consoleMessages, resolvedBrowserUrl.toString()), null, 2)}`
			);
		}
		await page.evaluate(async (text) => {
			await /** @type {any} */ (window).__wasmIdleDebug.writeTerminalInput(text, false);
		}, stdinText);

		let progressReadiness;
		try {
			const readinessHandle = await page.waitForFunction(
				({ previousTranscript, requiredOutput, previousId }) => {
					const state = /** @type {any} */ (
						window
					).__wasmIdleDebug?.getExecutionState?.();
					if (!state || state.id <= previousId) return false;
					if (state.endedAt !== null) return 'TinyGo execution settled';
					const text =
						document.querySelector('[data-testid="terminal-debug-output"]')
							?.textContent || '';
					const delta = text.startsWith(previousTranscript)
						? text.slice(previousTranscript.length)
						: text;
					return requiredOutput && delta.includes(requiredOutput)
						? 'expected terminal output'
						: false;
				},
				{
					previousTranscript: prepareTranscript,
					requiredOutput: expectedOutput,
					previousId: previousRunId
				},
				{ polling: 50, timeout: runTimeoutMs }
			);
			const readinessReason = String(await readinessHandle.jsonValue());
			await readinessHandle.dispose();
			progressReadiness = await markLoadingProgressReady(page, readinessReason);
			await page.waitForFunction(
				(previousId) => {
					const state = /** @type {any} */ (
						window
					).__wasmIdleDebug?.getExecutionState?.();
					return state && state.id > previousId && state.endedAt !== null;
				},
				previousRunId,
				{ polling: 50, timeout: runTimeoutMs }
			);
		} catch (error) {
			throw new Error(
				`TinyGo browser probe timed out waiting for the execution phase\n${JSON.stringify(await readProbeSummary(page, activeState, pageErrors, consoleMessages, resolvedBrowserUrl.toString()), null, 2)}`,
				{ cause: error }
			);
		}

		await stopLoadingProgressProbe(page);
		const summary = {
			...(await readProbeSummary(
				page,
				activeState,
				pageErrors,
				consoleMessages,
				resolvedBrowserUrl.toString()
			)),
			progressReadiness
		};
		if (summary.pageErrors.length > 0) {
			throw new Error(`page errors detected\n${JSON.stringify(summary, null, 2)}`);
		}
		assertLoadingProgressTrace(summary.progressTrace, 'TinyGo', progressReadiness);
		if (
			classifyTerminalRun(
				initialTranscript,
				summary.transcript,
				expectedOutput,
				summary.executionState,
				previousRunId
			) !== 'success'
		) {
			throw new Error(
				`TinyGo execution did not complete successfully with the expected output\n${JSON.stringify(summary, null, 2)}`
			);
		}
		if (
			!summary.consoleTail.some((entry) =>
				entry.includes('[wasm-idle:tinygo-worker] wasi run complete exitCode=0')
			)
		) {
			throw new Error(
				`browser probe did not observe a successful TinyGo worker completion log\n${JSON.stringify(summary, null, 2)}`
			);
		}

		return summary;
	} finally {
		await browser.close();
	}
}
