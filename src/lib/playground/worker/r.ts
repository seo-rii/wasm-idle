import type { WebR } from 'webr';
import { waitForBufferedStdin } from '$lib/playground/stdinBuffer';
import type { SandboxWorkspaceFile } from '$lib/playground/options';

declare var self: any;

const encoder = new TextEncoder();
const stdinPath = '/tmp/wasm-idle-stdin';

let stdinBufferR: Int32Array | null = null;
let baseUrl = '';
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
		const moduleUrl = `${url.endsWith('/') ? url : `${url}/`}webr.js`;
		const { ChannelType, WebR: WebRConstructor } = (await import(
			/* @vite-ignore */ moduleUrl
		)) as typeof import('webr');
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

function readInitialStdin(code: string, initialStdin: unknown, log = true) {
	if (typeof initialStdin === 'string') return initialStdin;
	if (!codeMightReadStdin(code)) return '';
	// R reads stdin from a file written before the program starts, so collect
	// terminal input until EOF instead of dropping chunks typed after the first.
	let input = '';
	while (true) {
		const chunk = waitForBufferedStdin(stdinBufferR!, () => postMessage({ buffer: true }));
		if (log) {
			console.log(
				chunk == null
					? '[wasm-idle:r-stdin] read(bytes=0, eof=true)'
					: `[wasm-idle:r-stdin] read(bytes=${encoder.encode(chunk).byteLength}, text=${JSON.stringify(chunk)})`
			);
		}
		if (chunk == null) return input;
		input += chunk;
	}
}

function buildRunnerSource(activePath: string, outputPath: string) {
	return `
(function() {
  input <- base::file(${rString(stdinPath)}, open = "r")
  on.exit(try(base::close(input), silent = TRUE), add = TRUE)
  guest <- base::new.env(parent = base::globalenv())
  guest$stdin <- function() input
  output <- base::file(${rString(outputPath)}, open = "wt")
  originalDepth <- base::sink.number()
  originalMessage <- base::getConnection(base::sink.number(type = "message"))
  on.exit({
    while (base::sink.number() > originalDepth) base::sink()
    base::sink(originalMessage, type = "message")
    base::close(output)
  }, add = TRUE)
  base::sink(output)
  base::sink(output, type = "message")
  base::withCallingHandlers(
    source(${rString(`/workspace/${normalizeWorkspacePath(activePath)}`)}, local = guest, echo = FALSE, print.eval = FALSE),
    message = function(condition) {
      base::cat(base::conditionMessage(condition), file = output)
      base::tryInvokeRestart("muffleMessage")
    },
    warning = function(condition) {
      # warn=2 promotes the warning to an error and warn=-1 suppresses it.
      policy <- base::getOption("warn", 0L)
      if (policy >= 2L) base::stop(base::conditionMessage(condition), call. = FALSE)
      if (policy >= 0L) base::cat("Warning: ", base::conditionMessage(condition), "\n", sep = "", file = output)
      base::tryInvokeRestart("muffleWarning")
    }
  )
})()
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
	const {
		load,
		baseUrl: nextBaseUrl,
		buffer,
		code,
		prepare,
		args = [],
		stdin,
		activePath = 'main.R',
		workspaceFiles = [],
		log
	} = event.data;
	try {
		if (load) {
			baseUrl = nextBaseUrl || '';
			if (log) {
				console.log(`[wasm-idle:r-worker] load baseUrl=${baseUrl}`);
			}
			await loadWebR(baseUrl, log);
			postMessage({ load: true });
			return;
		}

		stdinBufferR = new Int32Array(buffer);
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
		await webR.evalRVoid('unlink(list.files("/workspace", all.files = TRUE, full.names = TRUE, no.. = TRUE), recursive = TRUE, force = TRUE)');
		for (const file of workspaceFiles as SandboxWorkspaceFile[]) {
			await writeWorkspaceFile(webR, file.path, file.content);
		}
		await writeWorkspaceFile(webR, activePath, code);
		await webR.FS.writeFile(
			stdinPath,
			encoder.encode(readInitialStdin(code, stdin, log))
		);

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
		const outputPath = `/tmp/wasm-idle-output-${crypto.randomUUID()}`;
		try {
			const captured = await webR.globalShelter.captureR(buildRunnerSource(activePath, outputPath), {
				captureStreams: true,
				captureConditions: true,
				captureGraphics: false,
				withAutoprint: false,
				throwJsException: false
			});
			const bytes = await webR.FS.readFile(outputPath);
			if (bytes.length) postMessage({ output: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) });
			const output = captured.output || [];
			const failure = output.findIndex((entry) => entry.type === 'error');
			emitCapturedOutput(failure < 0 ? output : output.slice(0, failure));
			if (failure >= 0) {
				const condition = output[failure].data;
				throw new Error(await webR.evalRString('conditionMessage(condition)', { env: { condition } }));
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
