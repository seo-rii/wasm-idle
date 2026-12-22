import {
	createLockedRuntimeWorker,
	withLockedRuntimeWorker,
	type RuntimeAssetCacheOptions
} from '@wasm-idle/core';
import type { WebR } from 'webr';
import { importRuntimeModule } from '$lib/playground/runtimeModule';
import { WorkerProgramInput } from './programInput';
import type { SandboxWorkspaceFile } from '$lib/playground/options';

declare var self: any;

const encoder = new TextEncoder();
const stdinPath = '/tmp/wasm-idle-stdin';

const programInput = new WorkerProgramInput();
let baseUrl = '';
let persistentCache: RuntimeAssetCacheOptions | undefined;
let loadedBaseUrl = '';
let loadedArgs = '[]';
let webRPromise: Promise<WebR> | null = null;

function postProgress(percent: number) {
	postMessage({ progress: { percent: Math.max(0, Math.min(100, percent)) } });
}

function rString(value: string) {
	return JSON.stringify(value);
}

function normalizeWorkspacePath(path: string) {
	const parts: string[] = [];
	for (const part of path.replace(/^\/+/, '').split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') {
			parts.pop();
			continue;
		}
		if (part.includes('\0')) continue;
		parts.push(part);
	}
	return parts.join('/');
}

function dirname(path: string) {
	const slashIndex = path.lastIndexOf('/');
	return slashIndex === -1 ? '' : path.slice(0, slashIndex);
}

async function mkdirp(webR: WebR, path: string) {
	const normalized = normalizeWorkspacePath(path);
	if (!normalized) return;
	let current = '';
	for (const part of normalized.split('/')) {
		current += `/${part}`;
		const info = await webR.FS.analyzePath(current).catch(() => null);
		if (!info?.exists) await webR.FS.mkdir(current);
	}
}

async function writeWorkspaceFile(webR: WebR, path: string, content: string) {
	const normalized = normalizeWorkspacePath(path);
	if (!normalized) return;
	const fullPath = `/workspace/${normalized}`;
	await mkdirp(webR, dirname(`workspace/${normalized}`));
	await webR.FS.writeFile(fullPath, encoder.encode(content));
}

async function loadWebR(url: string, log = true, args?: string[]) {
	if (!url) {
		throw new Error('R runtime is not configured. Set runtimeAssets.r.baseUrl.');
	}
	const argsKey = JSON.stringify(args ?? []);
	if (loadedBaseUrl === url && webRPromise && (!args || argsKey === loadedArgs)) {
		return await webRPromise;
	}
	loadedBaseUrl = url;
	loadedArgs = argsKey;
	webRPromise?.then((runtime) => runtime.close()).catch(() => {});
	webRPromise = (async () => {
		postProgress(5);
		const directory = url.endsWith('/') ? url : `${url}/`;
		// webR downloads its interpreter in a nested Worker, which cannot reach the cache.
		const workerUrl = `${directory}webr-worker.js`;
		const [{ ChannelType, WebR: WebRConstructor }, worker] = await Promise.all([
			importRuntimeModule<typeof import('webr')>(`${directory}webr.js`, {
				assetPrefix: 'webr',
				persistentCache
			}),
			createLockedRuntimeWorker(
				workerUrl,
				['R.js', 'R.wasm', 'libRblas.so', 'libRlapack.so'].map((name) => directory + name),
				{
					assetRoot: `${directory}../`,
					assetPrefix: 'webr',
					persistentCache
				}
			).catch(() => undefined)
		]);
		const webR = await withLockedRuntimeWorker(workerUrl, worker, async () => {
			const webR = new WebRConstructor({
				baseUrl: url,
				serviceWorkerUrl: url,
				channelType: ChannelType.PostMessage,
				interactive: false,
				RArgs: args?.length ? ['--args', ...args] : [],
				REnv: {
					R_HOME: '/usr/lib/R',
					R_ENABLE_JIT: '0'
				}
			});
			await webR.init();
			return webR;
		}).finally(() => worker?.dispose());
		postProgress(90);
		await mkdirp(webR, 'workspace');
		await webR.evalRVoid('options(device = webr::canvas)');
		if (log) {
			console.log(`[wasm-idle:r-worker] webR ready baseUrl=${url}`);
		}
		postProgress(100);
		return webR;
	})();
	return await webRPromise;
}

function codeMightReadStdin(code: string) {
	return /\b(stdin|readLines|readline|scan)\s*\(/.test(code);
}

async function readInitialStdin(
	code: string,
	initialStdin: string | undefined,
	buffer?: ArrayBufferLike,
	runId?: number
) {
	if (typeof initialStdin === 'string') return initialStdin;
	if (!codeMightReadStdin(code)) return '';
	// R reads stdin from a file written before the program starts, so collect
	// terminal input until EOF instead of dropping chunks typed after the first.
	const read = programInput.forRun(undefined, buffer, runId);
	const chunks: string[] = [];
	while (true) {
		const chunk = await read();
		if (chunk === null) return chunks.join('');
		chunks.push(chunk);
	}
}

async function runNativeConsole(
	webR: WebR,
	activePath: string,
	read: () => string | null | Promise<string | null>
) {
	const runtime = webR as WebR & { openWasmIdleConsole?: (port: MessagePort) => void };
	if (!runtime.openWasmIdleConsole) return false;
	const channel = new MessageChannel();
	try {
		return await new Promise<boolean>((resolve, reject) => {
			channel.port1.onmessageerror = () => reject(new Error('Invalid WebR console message.'));
			channel.port1.onmessage = async ({ data }) => {
				try {
					switch (data.type) {
						case 'unavailable':
							resolve(false);
							break;
						case 'ready':
							channel.port1.postMessage({
								type: 'run',
								source: `(function() {
								on.exit(.Internal(printDeferredWarnings()))
								base::source(${rString('/workspace/' + normalizeWorkspacePath(activePath))}, local = base::new.env(parent = base::globalenv()), echo = FALSE, print.eval = FALSE)
							})()`
							});
							break;
						case 'read':
							channel.port1.postMessage({ type: 'stdin', chunk: await read() });
							break;
						case 'output':
							postMessage({ output: data.output });
							break;
						case 'done':
							resolve(true);
							break;
						case 'error':
							reject(new Error(data.message));
							break;
					}
				} catch (error) {
					reject(error);
				}
			};
			runtime.openWasmIdleConsole!(channel.port2);
		});
	} finally {
		channel.port1.close();
	}
}

function buildRunnerSource(activePath: string, outputPath: string) {
	return `
base::tryCatch((function() {
  input <- base::file(${rString(stdinPath)}, open = "r")
  on.exit(try(base::close(input), silent = TRUE), add = TRUE)
  guest <- base::new.env(parent = base::globalenv())
  guest$stdin <- function() input
  output <- base::file(${rString(outputPath)}, open = "wt")
  originalDepth <- base::sink.number()
  originalMessage <- base::getConnection(base::sink.number(type = "message"))
  on.exit({
    # Flush deferred R warnings while the native sinks still point to the output file.
    .Internal(printDeferredWarnings())
    while (base::sink.number() > originalDepth) base::sink()
    base::sink(originalMessage, type = "message")
    base::close(output)
  }, add = TRUE)
  base::sink(output)
  base::sink(output, type = "message")
  source(${rString(`/workspace/${normalizeWorkspacePath(activePath)}`)}, local = guest, echo = FALSE, print.eval = FALSE)
  NULL
})(), error = base::identity)
`;
}

function emitCapturedOutput(output: { type: string; data: any }[]) {
	for (const entry of output) {
		if (entry.type === 'stdout' || entry.type === 'stderr') {
			if (entry.data) postMessage({ output: String(entry.data) });
			continue;
		}
		const message =
			typeof entry.data === 'string'
				? entry.data
				: typeof entry.data?.message === 'string'
					? entry.data.message
					: '';
		if (message) postMessage({ output: `${message}\n` });
	}
}

self.onmessage = async (event: { data: any }) => {
	if (programInput.handleMessage(event.data)) return;
	const {
		load,
		baseUrl: nextBaseUrl,
		buffer,
		runId,
		code,
		prepare,
		args = [],
		stdin,
		activePath = 'main.R',
		workspaceFiles = [],
		log,
		persistentCache: nextPersistentCache
	} = event.data;
	try {
		if (load) {
			baseUrl = nextBaseUrl || '';
			persistentCache = nextPersistentCache;
			if (log) {
				console.log(`[wasm-idle:r-worker] load baseUrl=${baseUrl}`);
			}
			await loadWebR(baseUrl, log);
			postMessage({ load: true, messageStdin: true });
			return;
		}

		const webR = await loadWebR(baseUrl, log, prepare ? undefined : args);

		if (prepare) {
			await webR.evalRVoid(`parse(text = ${rString(code)})`, {
				captureStreams: true,
				captureConditions: true,
				captureGraphics: false
			});
			postMessage({ results: true });
			return;
		}

		await mkdirp(webR, 'workspace');
		await webR.evalRVoid('setwd("/workspace")');
		await webR.evalRVoid(
			'unlink(list.files("/workspace", all.files = TRUE, full.names = TRUE, no.. = TRUE), recursive = TRUE, force = TRUE)'
		);
		for (const file of workspaceFiles as SandboxWorkspaceFile[]) {
			await writeWorkspaceFile(webR, file.path, file.content);
		}
		await writeWorkspaceFile(webR, activePath, code);

		if (log) {
			console.log(
				`[wasm-idle:r-worker] eval start bytes=${code.length} activePath=${activePath}`
			);
		}
		postMessage({
			progress: {
				kind: 'ready',
				state: 'running',
				reason: 'started',
				label: 'R program started'
			}
		});
		if (await runNativeConsole(webR, activePath, programInput.forRun(stdin, buffer, runId))) {
			postMessage({ results: true });
			return;
		}
		await webR.FS.writeFile(
			stdinPath,
			encoder.encode(await readInitialStdin(code, stdin, buffer, runId))
		);

		const outputPath = `/tmp/wasm-idle-output-${crypto.randomUUID()}`;
		try {
			const captured = await webR.globalShelter.captureR(
				buildRunnerSource(activePath, outputPath),
				{
					captureStreams: true,
					captureConditions: false,
					captureGraphics: false,
					withAutoprint: false,
					throwJsException: false
				}
			);
			const bytes = await webR.FS.readFile(outputPath);
			if (bytes.length)
				postMessage({
					output: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
				});
			const output = captured.output || [];
			const failure = output.findIndex((entry) => entry.type === 'error');
			emitCapturedOutput(failure < 0 ? output : output.slice(0, failure));
			const condition = failure >= 0 ? output[failure].data : captured.result;
			if (failure >= 0 || !(await condition.isNull())) {
				throw new Error(
					await webR.evalRString('conditionMessage(condition)', { env: { condition } })
				);
			}
		} finally {
			await webR.FS.unlink(outputPath).catch(() => undefined);
			await webR.globalShelter.purge();
		}
		if (log) {
			console.log('[wasm-idle:r-worker] eval settled');
		}
		postMessage({ results: true });
	} catch (error: any) {
		if (log) {
			console.error('[wasm-idle:r-worker] failed', error);
		}
		postMessage({ error: error?.message || String(error) });
	}
};
