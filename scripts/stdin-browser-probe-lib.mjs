import { bashPrivateProfile } from '../src/lib/playground/bashPrivateProfile.ts';
import { addBrowserTestCookies } from './browser-test-cookies.mjs';
import { disableBrowserPrewarm } from './browser-test-prewarm.mjs';

import { chromium } from 'playwright-core';

import {
	assertLoadingProgressTrace,
	installLoadingProgressProbe,
	markLoadingProgressReady,
	readLoadingProgressTrace,
	stopLoadingProgressProbe
} from './browser-progress-probe.mjs';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';

/**
 * @typedef {{ type: string; text: string }} BrowserConsoleMessage
 */

/**
 * @param {BrowserConsoleMessage[]} messages
 */
function summarizeConsole(messages) {
	return messages.slice(-120).map((message) => `[${message.type}] ${message.text}`);
}

/**
 * Debug functions exist before Monaco creates its model and restores the workspace.
 * This predicate also runs directly in the browser through waitForFunction.
 * @param {string} [expectedLanguage]
 */
export function isStdinEditorReady(expectedLanguage = '') {
	const api = /** @type {any} */ (window).__wasmIdleDebug;
	if (
		typeof api?.getEditorValue !== 'function' ||
		typeof api?.setEditorValue !== 'function' ||
		typeof api?.writeTerminalInput !== 'function' ||
		typeof api?.getExecutionState !== 'function'
	) {
		return false;
	}
	const value = api.getEditorValue();
	return (
		typeof value === 'string' &&
		value.length > 0 &&
		(!expectedLanguage ||
			/** @type {HTMLSelectElement | null} */ (document.querySelector('#language-select'))
				?.value === expectedLanguage)
	);
}

/**
 * Output is evidence only after the current execution has completed successfully.
 * @param {string} previousTranscript
 * @param {string} transcript
 * @param {string} expectedOutput
 * @param {{ id: number; status: string; exitCode: number | null; language?: string } | null} state
 * @param {number} previousRunId
 * @param {string} [expectedLanguage]
 * @param {boolean} [outputObserved] A current-run match from the program output stream.
 * @returns {'running' | 'success' | 'failure'}
 */
export function classifyTerminalRun(
	previousTranscript,
	transcript,
	expectedOutput,
	state,
	previousRunId = 0,
	expectedLanguage = '',
	outputObserved
) {
	if (!state || state.id <= previousRunId) return 'running';
	if (expectedLanguage && state.language !== expectedLanguage) return 'failure';
	if (['failed', 'cancelled', 'timed-out'].includes(state.status)) return 'failure';
	if (state.status !== 'completed') return 'running';
	const delta = transcript.startsWith(previousTranscript)
		? transcript.slice(previousTranscript.length)
		: transcript;
	return state.exitCode === 0 && (outputObserved ?? delta.includes(expectedOutput))
		? 'success'
		: 'failure';
}

/**
 * Installed before page scripts, across reloads. A container owner announces its channel
 * during initialization. Older sites without that protocol keep the terminal fallback.
 */
export function installProgramOutputTransport() {
	const target = /** @type {any} */ (window);
	const channels = new WeakMap();
	const transport = (target.__wasmIdleOutputTransport = {
		available: false,
		onRun: /** @type {((worker: Worker, request: any) => void) | undefined} */ (undefined)
	});
	const original = Worker.prototype.postMessage;
	/**
	 * @param {any} message
	 * @param {...any} args
	 */
	Worker.prototype.postMessage = function (message, ...args) {
		const result = Reflect.apply(original, this, [message, ...args]);
		if (message?.version === 1 && typeof message.channel === 'string') {
			if (
				message.type === 'init' &&
				message.id === 0 &&
				typeof message.settings?.workspaceId === 'string'
			) {
				channels.set(this, message.channel);
				transport.available = true;
			} else if (
				message.type === 'call' &&
				message.method === 'run' &&
				channels.get(this) === message.channel
			) {
				transport.onRun?.(this, message);
			}
		}
		return result;
	};
}

/**
 * Start observing before clicking Run, including runs that finish between browser polls.
 * Retain only marker matches and enough text to recognize a marker split between writes.
 * @param {string[]} markers
 */
export function observeProgramOutput(markers) {
	const target = /** @type {any} */ (window);
	target.__wasmIdleOutputProbe?.stop();
	const debug = target.__wasmIdleDebug;
	const before = debug.getExecutionState().id;
	const transport = target.__wasmIdleOutputTransport;
	if (!transport) return before;
	const wanted = [...new Set(markers.filter(Boolean))];
	const overlap = Math.max(0, ...wanted.map((marker) => marker.length - 1));
	const found = new Set();
	let id = before;
	let detach = () => {};
	transport.onRun = (/** @type {Worker} */ worker, /** @type {any} */ request) => {
		const { channel, id: requestId, version } = request;
		const state = debug.getExecutionState();
		if (state.id <= id || state.language !== request.args?.[0]) return;
		detach();
		id = state.id;
		found.clear();
		let suffix = '';
		const decoder = new TextDecoder();
		/** @param {MessageEvent} message */
		function onMessage({ data }) {
			if (data?.version !== version || data.channel !== channel || data.id !== requestId)
				return;
			if (data.type === 'result' || data.type === 'error') {
				detach();
				return;
			}
			const event = data.event;
			if (
				data.type !== 'event' ||
				event?.name !== 'output' ||
				event.language !== state.language ||
				event.requestId !== requestId ||
				found.size === wanted.length
			)
				return;
			if (typeof event.data !== 'string' && !ArrayBuffer.isView(event.data)) return;
			const chunk =
				typeof event.data === 'string'
					? event.data
					: decoder.decode(event.data, { stream: true });
			const text = suffix + chunk.replaceAll('\n', '\r\n');
			for (const marker of wanted) {
				if (!found.has(marker) && text.includes(marker)) found.add(marker);
			}
			suffix = overlap && found.size < wanted.length ? text.slice(-overlap) : '';
		}
		worker.addEventListener('message', onMessage);
		detach = () => worker.removeEventListener('message', onMessage);
	};
	target.__wasmIdleOutputProbe = {
		matched: (/** @type {number} */ runId, /** @type {string} */ marker) =>
			transport.available
				? runId > before && id === runId && (!marker || found.has(marker))
				: undefined,
		stop() {
			detach();
			transport.onRun = undefined;
			delete target.__wasmIdleOutputProbe;
		}
	};
	return before;
}

/** @param {string} marker */
function readRunOutput(marker) {
	const target = /** @type {any} */ (window);
	const state = target.__wasmIdleDebug?.getExecutionState?.() ?? null;
	return {
		state,
		transcript:
			document.querySelector('[data-testid="terminal-debug-output"]')?.textContent || '',
		outputObserved: target.__wasmIdleOutputProbe?.matched(state?.id, marker)
	};
}

/**
 * @template T
 * @param {PromiseLike<T> | T} promise
 * @param {number} timeoutMs
 * @param {string} [label]
 * @returns {Promise<T>}
 */
export async function withWallClockTimeout(promise, timeoutMs, label = 'browser operation') {
	let timeoutId;
	try {
		return await Promise.race([
			Promise.resolve(promise),
			new Promise((_, reject) => {
				timeoutId = setTimeout(
					() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
					timeoutMs
				);
			})
		]);
	} finally {
		clearTimeout(timeoutId);
	}
}

/**
 * @param {{ crossOriginIsolated: boolean; sharedArrayBuffer: boolean; serviceWorkerControlled: boolean }} state
 * @param {boolean} requireSharedArrayBuffer
 */
export function isProbeReady(state, requireSharedArrayBuffer) {
	return (
		state.serviceWorkerControlled &&
		(!requireSharedArrayBuffer || (state.crossOriginIsolated && state.sharedArrayBuffer))
	);
}

/**
 * @param {import('playwright-core').Page} page
 */
async function readActiveState(page) {
	let lastError;
	for (let attempt = 0; attempt < 12; attempt += 1) {
		try {
			return await page.evaluate(() => ({
				crossOriginIsolated,
				sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
				serviceWorkerControlled: !!navigator.serviceWorker?.controller
			}));
		} catch (error) {
			lastError = error;
			if (!String(error).includes('Execution context was destroyed')) throw error;
			await page.waitForTimeout(250);
		}
	}
	throw lastError;
}

/**
 * @param {import('playwright-core').Page} page
 * @param {{ crossOriginIsolated: boolean; sharedArrayBuffer: boolean; serviceWorkerControlled: boolean }} activeState
 * @param {string[]} pageErrors
 * @param {BrowserConsoleMessage[]} consoleMessages
 */
async function readProbeSummary(page, activeState, pageErrors, consoleMessages) {
	const readTimeoutMs = 2_000;
	const transcript =
		(await withWallClockTimeout(
			page
				.locator('[data-testid="terminal-debug-output"]')
				.textContent({ timeout: readTimeoutMs }),
			readTimeoutMs + 250,
			'terminal summary read'
		).catch(() => '')) || '';
	const progressTrace = await withWallClockTimeout(
		readLoadingProgressTrace(page),
		readTimeoutMs,
		'progress summary read'
	).catch(() => []);
	const execution = await withWallClockTimeout(
		page.evaluate(() => ({
			state: /** @type {any} */ (window).__wasmIdleDebug?.getExecutionState?.() ?? null,
			build: /** @type {any} */ (window).__wasmIdleDebug?.getBuildIdentity?.() ?? null
		})),
		readTimeoutMs,
		'execution summary read'
	).catch(() => null);
	return {
		execution,
		activeState,
		consoleTail: summarizeConsole(consoleMessages),
		finalUrl: page.url(),
		language:
			(await withWallClockTimeout(
				page.locator('#language-select').inputValue({ timeout: readTimeoutMs }),
				readTimeoutMs + 250,
				'language summary read'
			).catch(() => '')) || '',
		pageErrors,
		progressTrace,
		title: await withWallClockTimeout(page.title(), readTimeoutMs, 'title summary read').catch(
			() => ''
		),
		transcript
	};
}

/**
 * @typedef {object} StdinBrowserProbeOptions
 * @property {string} [activePath]
 * @property {string} [argsInput]
 * @property {string} browserUrl
 * @property {boolean} [checkLoadingProgress]
 * @property {string} [chromiumExecutable]
 * @property {string} [cppVersion]
 * @property {string} expectedOutput
 * @property {string} language
 * @property {boolean} [preloadStdin]
 * @property {boolean} [requireSharedArrayBuffer]
 * @property {number} [runTimeoutMs]
 * @property {boolean} [sendEof]
 * @property {string} source
 * @property {string} stdinText
 * @property {string} [waitForOutputBeforeStdin]
 * @property {{ path: string; content: string }[]} [workspaceFiles]
 * @property {FollowUpRun[]} [followUpRuns] Runs edited sources in the same page afterwards.
 */

/**
 * @typedef {{ source: string; stdinText: string; expectedOutput: string }} FollowUpRun
 */

/**
 * Edit the source and run again in the same page, reusing the runtime session. Requires
 * SharedArrayBuffer stdin.
 * @param {import('playwright-core').Page} page
 * @param {FollowUpRun} run
 * @param {number} runTimeoutMs
 * @param {string} language
 */
async function runFollowUp(page, run, runTimeoutMs, language) {
	const editorValueSet = await page.evaluate(
		async (text) => await /** @type {any} */ (window).__wasmIdleDebug.setEditorValue(text),
		run.source
	);
	if (!editorValueSet) throw new Error('follow-up run could not set the editor contents');
	await page.waitForFunction(
		(expectedSource) =>
			/** @type {any} */ (window).__wasmIdleDebug?.getEditorValue?.() === expectedSource,
		run.source,
		{ polling: 100, timeout: runTimeoutMs }
	);
	const initialTranscript =
		(await page.locator('[data-testid="terminal-debug-output"]').textContent()) || '';
	const previousRunId = await page.evaluate(observeProgramOutput, [run.expectedOutput]);
	await installLoadingProgressProbe(page);
	await page.locator('button.action-button--run').first().click();
	await page.waitForFunction(
		(previousId) => {
			const state = /** @type {any} */ (window).__wasmIdleDebug?.getExecutionState?.();
			return state && state.id > previousId && !['idle', 'preparing'].includes(state.status);
		},
		previousRunId,
		{ polling: 50, timeout: runTimeoutMs }
	);
	const ended = await page.evaluate(
		() => /** @type {any} */ (window).__wasmIdleDebug.getExecutionState().endedAt !== null
	);
	if (!ended && run.stdinText) {
		await page.evaluate(async (text) => {
			await /** @type {any} */ (window).__wasmIdleDebug.writeTerminalInput(text, false);
		}, run.stdinText);
	}
	const deadline = Date.now() + runTimeoutMs;
	let status = 'running';
	let transcript = initialTranscript;
	let outputObserved;
	while (status === 'running' && Date.now() < deadline) {
		const snapshot = await page.evaluate(readRunOutput, run.expectedOutput);
		outputObserved = snapshot.outputObserved;
		transcript = snapshot.transcript;
		status = classifyTerminalRun(
			initialTranscript,
			transcript,
			run.expectedOutput,
			snapshot.state,
			previousRunId,
			language,
			outputObserved
		);
		if (status === 'running') await page.waitForTimeout(250);
	}
	const progressTrace = await readLoadingProgressTrace(page);
	await stopLoadingProgressProbe(page);
	const output =
		outputObserved || !transcript.startsWith(initialTranscript)
			? transcript
			: transcript.slice(initialTranscript.length);
	if (status !== 'success') {
		throw new Error(
			`follow-up run ${status === 'running' ? 'timed out' : 'failed'} waiting for ${JSON.stringify(run.expectedOutput)}\n${output}`
		);
	}
	return {
		output,
		expectedOutputObserved: true,
		progressTrace,
		progressLabels: [
			...new Set(progressTrace.map((/** @type {any} */ entry) => entry.label).filter(Boolean))
		]
	};
}

/** The ordinary page starts its persistent Bash terminal before selecting a program.
 * @param {URL | string} browserUrl
 */
export function privateShellStartupAssetUrls(browserUrl) {
	const base = new URL('wasm-bash-private/', browserUrl);
	return new Set(
		[bashPrivateProfile.glue, bashPrivateProfile.wasm].map((asset) => {
			const url = new URL(asset.filename, base);
			url.searchParams.set('v', asset.sha256);
			return url.href;
		})
	);
}

/** Execution probes track compiler/runtime assets separately from editor-only tools.
 * @param {string} pathname
 */
export function isExecutionRuntimeAssetPath(pathname) {
	const containerCompiler =
		/\/container-app\/objects\/[a-f0-9]{64}\/(?:(?:clang|lld)\.wasm\.gz\.bin|sysroot\.tar(?:\.bin)?|sysroot-(?:c|cxx)\.tar\.gz\.bin)$/u.test(
			pathname
		);
	return (
		!pathname.includes('/@fs/') &&
		!pathname.endsWith('/runtimes/wasm-busybox/commands.mjs') &&
		!/\/wasm-[^/]+-lsp\//u.test(pathname) &&
		(containerCompiler ||
			/\/(?:clang\/bin|clangd|pyodide|teavm|webr|wasm-(?!idle(?:\/|$))[^/]+)\//u.test(
				pathname
			))
	);
}

/**
 * @param {StdinBrowserProbeOptions & { preloadStdin?: boolean }} options
 */
export async function runStdinBrowserProbe(options) {
	const {
		activePath = '',
		argsInput = '',
		browserUrl = '',
		checkLoadingProgress = true,
		chromiumExecutable = '',
		cppVersion = '',
		expectedOutput = '',
		followUpRuns = [],
		language = '',
		preloadStdin = false,
		requireSharedArrayBuffer = true,
		runTimeoutMs = 120_000,
		sendEof = false,
		source = '',
		stdinText = '',
		waitForOutputBeforeStdin = '',
		workspaceFiles = []
	} = options;
	if (!browserUrl) {
		throw new Error('runStdinBrowserProbe requires a browserUrl');
	}
	const requestedBrowserUrl = new URL(browserUrl);
	const shellStartupAssets = privateShellStartupAssetUrls(requestedBrowserUrl);
	if (requireSharedArrayBuffer) requestedBrowserUrl.searchParams.set('isolated', '1');
	const executablePath = await resolveChromiumExecutable(chromiumExecutable);
	const browser = await chromium.launch({
		headless: true,
		executablePath
	});
	const context = await browser.newContext();
	await addBrowserTestCookies(context, browserUrl);
	await disableBrowserPrewarm(context);
	await context.addInitScript(installProgramOutputTransport);
	// These probes measure execution assets, independently of the default editor LSP.
	await context.addInitScript(
		({ argsInput, language }) => {
			localStorage.setItem(
				'wasm-idle:example-workspace:v3',
				JSON.stringify({ version: 6, files: [], lspEnabled: false, argsInput, language })
			);
		},
		{ argsInput, language }
	);
	const page = await context.newPage();
	page.setDefaultTimeout(runTimeoutMs);

	/** @type {BrowserConsoleMessage[]} */
	const consoleMessages = [];
	/** @type {string[]} */
	const pageErrors = [];
	/** @type {string[]} */
	const preselectionRuntimeRequests = [];
	/** @type {string[]} */
	const selectedRuntimeRequests = [];
	let languageSelected = false;
	// Container guests run in nested Workers; their requests belong to the context.
	context.on('request', (request) => {
		if (!languageSelected && !requireSharedArrayBuffer && shellStartupAssets.has(request.url()))
			return;
		const pathname = new URL(request.url()).pathname;
		if (isExecutionRuntimeAssetPath(pathname)) {
			(languageSelected ? selectedRuntimeRequests : preselectionRuntimeRequests).push(
				request.url()
			);
		}
	});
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
		await page.goto(requestedBrowserUrl.href, { waitUntil: 'domcontentloaded' });
		await page.waitForFunction(() => !!navigator.serviceWorker?.controller, undefined, {
			timeout: runTimeoutMs
		});

		let activeState = await readActiveState(page);
		for (let attempt = 0; attempt < 4; attempt += 1) {
			if (isProbeReady(activeState, requireSharedArrayBuffer)) {
				break;
			}
			try {
				await page.evaluate(async () => {
					if (!navigator.serviceWorker) return;
					await Promise.race([
						navigator.serviceWorker.ready,
						new Promise((resolve) => setTimeout(resolve, 1_500))
					]);
				});
				await page.goto(requestedBrowserUrl.href, { waitUntil: 'domcontentloaded' });
			} catch (error) {
				// The isolation service worker can replace the first uncontrolled document.
				if (
					!String(error).includes('Execution context was destroyed') &&
					!String(error).includes('net::ERR_ABORTED')
				)
					throw error;
			}
			await page.waitForTimeout(2_500 + attempt * 500);
			activeState = await readActiveState(page);
		}
		if (!isProbeReady(activeState, requireSharedArrayBuffer)) {
			throw new Error(
				`page is not ready for stdin browser probe\n${JSON.stringify(
					await readProbeSummary(page, activeState, pageErrors, consoleMessages),
					null,
					2
				)}`
			);
		}

		await page.evaluate(() => localStorage.clear());
		await page.goto(requestedBrowserUrl.href, { waitUntil: 'domcontentloaded' });
		await page.waitForSelector('#language-select', {
			state: 'attached',
			timeout: runTimeoutMs
		});
		activeState = await readActiveState(page);
		await page.waitForFunction(isStdinEditorReady, undefined, { timeout: runTimeoutMs });
		if (preselectionRuntimeRequests.length > 0) {
			throw new Error(
				`runtime assets loaded before selecting ${language}\n${JSON.stringify(
					preselectionRuntimeRequests,
					null,
					2
				)}`
			);
		}
		languageSelected = true;
		await page.locator('#language-select').selectOption(language);
		if (cppVersion) {
			if (language !== 'CPP') throw new Error('cppVersion requires the CPP language');
			await page.locator('#cpp-version').selectOption(cppVersion);
		}
		await page.waitForFunction(isStdinEditorReady, language, { timeout: runTimeoutMs });
		let previousEditorValue = await page.evaluate(
			() => /** @type {any} */ (window).__wasmIdleDebug?.getEditorValue?.() ?? ''
		);
		if (!previousEditorValue) {
			await page
				.waitForFunction(
					() => {
						const value =
							/** @type {any} */ (window).__wasmIdleDebug?.getEditorValue?.() ?? '';
						return value.length > 0;
					},
					undefined,
					{ polling: 100, timeout: Math.min(runTimeoutMs, 10_000) }
				)
				.catch(() => {});
			previousEditorValue = await page.evaluate(
				() => /** @type {any} */ (window).__wasmIdleDebug?.getEditorValue?.() ?? ''
			);
		}
		let stableEditorReads = 0;
		for (let attempt = 0; attempt < 20; attempt += 1) {
			await page.waitForTimeout(250);
			const nextEditorValue = await page.evaluate(
				() => /** @type {any} */ (window).__wasmIdleDebug?.getEditorValue?.() ?? ''
			);
			if (nextEditorValue === previousEditorValue) {
				stableEditorReads += 1;
				if (stableEditorReads >= 2) break;
				continue;
			}
			previousEditorValue = nextEditorValue;
			stableEditorReads = 0;
		}
		let editorValueStable = false;
		for (let attempt = 0; attempt < 20; attempt += 1) {
			const editorValueSet = await page.evaluate(async (text) => {
				return await /** @type {any} */ (window).__wasmIdleDebug.setEditorValue(text);
			}, source);
			if (!editorValueSet) {
				await page.waitForTimeout(500);
				continue;
			}
			await page.waitForFunction(
				(expectedSource) =>
					/** @type {any} */ (window).__wasmIdleDebug?.getEditorValue?.() ===
					expectedSource,
				source,
				{
					polling: 100,
					timeout: runTimeoutMs
				}
			);
			await page.waitForTimeout(500);
			editorValueStable = await page.evaluate(
				(expectedSource) =>
					/** @type {any} */ (window).__wasmIdleDebug?.getEditorValue?.() ===
					expectedSource,
				source
			);
			if (editorValueStable) {
				break;
			}
		}
		if (!editorValueStable) {
			throw new Error(
				`stdin browser probe editor contents were overwritten\n${JSON.stringify(
					await readProbeSummary(page, activeState, pageErrors, consoleMessages),
					null,
					2
				)}`
			);
		}
		if (workspaceFiles.length > 0 || activePath) {
			const workspaceConfigured = await page.evaluate(
				async ({ nextActivePath, nextFiles }) => {
					const api = /** @type {any} */ (window).__wasmIdleDebug;
					if (typeof api?.setWorkspaceFiles !== 'function') return false;
					return await api.setWorkspaceFiles(nextFiles, nextActivePath);
				},
				{ nextActivePath: activePath, nextFiles: workspaceFiles }
			);
			if (!workspaceConfigured) {
				throw new Error(
					`stdin browser probe could not configure workspace files\n${JSON.stringify(
						await readProbeSummary(page, activeState, pageErrors, consoleMessages),
						null,
						2
					)}`
				);
			}
			await page.waitForFunction(
				(expectedSource) =>
					/** @type {any} */ (window).__wasmIdleDebug?.getEditorValue?.() ===
					expectedSource,
				source,
				{
					polling: 100,
					timeout: runTimeoutMs
				}
			);
		}
		await page.waitForSelector('[data-testid="terminal-debug-output"]', { state: 'attached' });
		const initialTranscript =
			(await page
				.locator('[data-testid="terminal-debug-output"]')
				.textContent()
				.catch(() => '')) || '';
		const editorValueBeforeRun = await page.evaluate(
			(expectedSource) =>
				/** @type {any} */ (window).__wasmIdleDebug?.getEditorValue?.() === expectedSource,
			source
		);
		if (!editorValueBeforeRun) {
			throw new Error(
				`stdin browser probe editor contents changed before run\n${JSON.stringify(
					await readProbeSummary(page, activeState, pageErrors, consoleMessages),
					null,
					2
				)}`
			);
		}
		if (checkLoadingProgress) await installLoadingProgressProbe(page);
		activeState = await readActiveState(page);
		const usePreloadedStdin =
			preloadStdin || (await page.getByLabel('Preloaded stdin', { exact: true }).count()) > 0;
		if (usePreloadedStdin && waitForOutputBeforeStdin) {
			throw new Error('Testing input after guest output requires a live terminal');
		}
		if (usePreloadedStdin) {
			const stdinPrepared = await page.evaluate((text) => {
				const api = /** @type {any} */ (window).__wasmIdleDebug;
				if (typeof api?.setPreloadedStdin !== 'function') return false;
				api.setPreloadedStdin(text);
				return true;
			}, stdinText);
			if (!stdinPrepared) {
				throw new Error(
					`stdin browser probe could not prepare preloaded stdin\n${JSON.stringify(
						await readProbeSummary(page, activeState, pageErrors, consoleMessages),
						null,
						2
					)}`
				);
			}
		}
		const previousRunId = await page.evaluate(observeProgramOutput, [
			expectedOutput,
			waitForOutputBeforeStdin
		]);
		await page.locator('button.action-button--run').first().click();
		/** @type {unknown} */
		let stdinDeliveryError = null;
		let stdinDelivery = Promise.resolve();
		// Output-only runs need no input handoff, which may be disposed as soon as they exit.
		if (!usePreloadedStdin && (stdinText || sendEof)) {
			stdinDelivery = (async () => {
				// Run first clears the terminal and prepares the compiler. Input sent during
				// that reset is discarded; wait for this execution's runtime readiness.
				await page.waitForFunction(
					(previousId) => {
						const state = /** @type {any} */ (
							window
						).__wasmIdleDebug?.getExecutionState?.();
						return (
							state &&
							state.id > previousId &&
							!['idle', 'preparing'].includes(state.status)
						);
					},
					previousRunId,
					{ polling: 50, timeout: runTimeoutMs }
				);
				const run = await page.evaluate(() =>
					/** @type {any} */ (window).__wasmIdleDebug.getExecutionState()
				);
				if (run.endedAt !== null) return;
				if (waitForOutputBeforeStdin) {
					await page.waitForFunction(
						({ initial, marker }) => {
							const target = /** @type {any} */ (window);
							const observed = target.__wasmIdleOutputProbe?.matched(
								target.__wasmIdleDebug.getExecutionState().id,
								marker
							);
							if (observed !== undefined) return observed;
							const transcript =
								document.querySelector('[data-testid="terminal-debug-output"]')
									?.textContent || '';
							const delta = transcript.startsWith(initial)
								? transcript.slice(initial.length)
								: transcript;
							return delta.includes(marker);
						},
						{ initial: initialTranscript, marker: waitForOutputBeforeStdin },
						{ polling: 50, timeout: runTimeoutMs }
					);
				}
				if (stdinText) {
					await page.evaluate(async (text) => {
						await /** @type {any} */ (window).__wasmIdleDebug.writeTerminalInput(
							text,
							false
						);
					}, stdinText);
				}
				if (sendEof) {
					await page.waitForTimeout(500);
					await page.evaluate(async (id) => {
						const debug = /** @type {any} */ (window).__wasmIdleDebug;
						const state = debug.getExecutionState();
						// A program can finish on its last line of input before the delayed EOF.
						if (state.id === id && state.endedAt === null)
							await debug.writeTerminalInput('', true);
					}, run.id);
				}
			})().catch((error) => {
				stdinDeliveryError = error;
			});
		}

		const runDeadline = Date.now() + runTimeoutMs;
		let terminalRunStatus = 'running';
		let outputObserved;
		while (terminalRunStatus === 'running' && !stdinDeliveryError && Date.now() < runDeadline) {
			const pollTimeoutMs = Math.max(1, Math.min(1_000, runDeadline - Date.now()));
			// A run can finish between two browser calls. Read the output and state
			// together so a completed state is never paired with an earlier transcript.
			const snapshot = await withWallClockTimeout(
				page.evaluate(readRunOutput, expectedOutput),
				pollTimeoutMs + 250,
				'terminal execution poll'
			).catch(() => null);
			outputObserved = snapshot?.outputObserved;
			terminalRunStatus = classifyTerminalRun(
				initialTranscript,
				snapshot?.transcript ?? '',
				expectedOutput,
				snapshot?.state ?? null,
				previousRunId,
				language,
				outputObserved
			);
			if (terminalRunStatus === 'running') {
				await withWallClockTimeout(
					page.waitForTimeout(250),
					500,
					'terminal poll delay'
				).catch(() => {});
			}
		}
		if (stdinDeliveryError) {
			throw new Error(
				`stdin browser probe could not deliver ${language} input: ${String(stdinDeliveryError)}\n${JSON.stringify(
					await readProbeSummary(page, activeState, pageErrors, consoleMessages),
					null,
					2
				)}`
			);
		}
		if (terminalRunStatus === 'running') {
			throw new Error(
				`stdin browser probe timed out waiting for ${language} output\n${JSON.stringify(
					await readProbeSummary(page, activeState, pageErrors, consoleMessages),
					null,
					2
				)}`
			);
		}
		if (terminalRunStatus === 'failure') {
			throw new Error(
				`stdin browser probe observed ${language} failure before expected output\n${JSON.stringify(
					await readProbeSummary(page, activeState, pageErrors, consoleMessages),
					null,
					2
				)}`
			);
		}
		const progressReadiness = checkLoadingProgress
			? await markLoadingProgressReady(page, 'expected terminal output')
			: undefined;
		await stdinDelivery;
		if (stdinDeliveryError) {
			throw new Error(
				`stdin browser probe could not finish delivering ${language} input: ${String(stdinDeliveryError)}\n${JSON.stringify(
					await readProbeSummary(page, activeState, pageErrors, consoleMessages),
					null,
					2
				)}`
			);
		}

		if (checkLoadingProgress) await stopLoadingProgressProbe(page);
		const summary = {
			...(await readProbeSummary(page, activeState, pageErrors, consoleMessages)),
			progressReadiness,
			expectedOutputObserved: true,
			runtimeRequests: [...new Set(selectedRuntimeRequests)]
		};
		const relevantPageErrors = summary.pageErrors;
		if (relevantPageErrors.length > 0) {
			throw new Error(`page errors detected\n${JSON.stringify(summary, null, 2)}`);
		}
		if (summary.language !== language) {
			throw new Error(
				`language selector did not retain ${language}\n${JSON.stringify(summary, null, 2)}`
			);
		}
		if (!outputObserved && !summary.transcript.includes(expectedOutput)) {
			throw new Error(
				`terminal transcript did not contain ${JSON.stringify(expectedOutput)}\n${JSON.stringify(
					summary,
					null,
					2
				)}`
			);
		}

		try {
			if (checkLoadingProgress)
				assertLoadingProgressTrace(summary.progressTrace, language, progressReadiness);
		} catch (error) {
			throw new Error(
				`${error instanceof Error ? error.message : String(error)}\n${JSON.stringify(summary, null, 2)}`,
				{ cause: error }
			);
		}
		const followUps = [];
		for (const [index, run] of followUpRuns.entries()) {
			try {
				const result = await runFollowUp(page, run, runTimeoutMs, language);
				if (pageErrors.length > 0) throw new Error('page errors detected');
				followUps.push(result);
			} catch (cause) {
				const details = await readProbeSummary(
					page,
					activeState,
					pageErrors,
					consoleMessages
				);
				const message = cause instanceof Error ? cause.message : String(cause);
				throw new Error(
					`${language} follow-up ${index + 1}: ${message}\n${JSON.stringify(
						{ expectedOutput: run.expectedOutput, ...details },
						null,
						2
					)}`,
					{ cause }
				);
			}
		}
		return { ...summary, followUpRuns: followUps };
	} finally {
		await withWallClockTimeout(
			page.evaluate(() => /** @type {any} */ (window).__wasmIdleOutputProbe?.stop()),
			1_000,
			'program output observer cleanup'
		).catch(() => {});
		await withWallClockTimeout(page.close(), 2_000, 'page close').catch(() => {});
		await withWallClockTimeout(context.close(), 2_000, 'browser context close').catch(() => {});
		await withWallClockTimeout(browser.close(), 5_000, 'browser close').catch(() => {});
	}
}
