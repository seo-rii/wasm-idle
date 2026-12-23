import { WASM_ELIXIR_PTHREAD_RECEIPTS } from '$lib/playground/wasmElixirPthreadReceipts.js';
import { WASM_ELIXIR_ASSET_RECEIPTS } from '$lib/playground/wasmElixirVersion';
import { decompressGzip } from '@wasm-idle/core/runtime-asset-loader';
import { WorkerProgramInput } from './programInput';
import { waitForBufferedStdin } from '$lib/playground/stdinBuffer';
import {
	ELIXIR_RUNTIME_ASSET_NAMES,
	snapshotElixirRuntimeAssetReceipts,
	type ElixirRuntimeAssetName,
	type ElixirRuntimeAssetReceipts
} from '$lib/playground/elixirAssets';
import { fetchRuntimeAssetBytes } from '$lib/playground/worker/runtimeAssetFetch';
import { configureRuntimeAssetCache, verifyRuntimeAssetIntegrity } from '@wasm-idle/core';

declare var self: any;

const workerDocument = {
	querySelectorAll() {
		return [];
	}
};
const workerHost = {
	document: workerDocument,
	postMessage(message: unknown) {
		postMessage(message);
	}
};
const popcornBrowserGlobal = ['globalThis', 'window'].join('.');
const popcornParentGlobal = [popcornBrowserGlobal, 'parent'].join('.');
const workerHostGlobal = 'globalThis.__wasmIdleElixirWorkerHost';
const MAX_ELIXIR_ASSET_BYTES = 128 * 1024 * 1024;

self.document = workerDocument;
(globalThis as any).__wasmIdleElixirWorkerHost = workerHost;

class TrackedValue {
	key: number;
	value: unknown;

	constructor({ key, value }: { key: number; value: unknown }) {
		if (typeof key !== 'number') {
			throw new Error('key property in TrackedValue must be a number');
		}
		this.key = key;
		this.value = value;
	}
}

(globalThis as any).TrackedValue = TrackedValue;

type AtomVmModule = {
	FS: {
		mkdir(path: string): void;
		writeFile(path: string, data: Int8Array): void;
	};
	call(process: string, args: unknown): Promise<string>;
	cast(process: string, args: unknown): void;
	serialize: (value: unknown) => string;
	deserialize: (value: string) => unknown;
	cleanupFunctions: Map<number, (() => void) | undefined>;
	onAbort?: () => void;
	startScheduler?: () => Promise<number>;
	writeBeamOutput?: (chunk: string) => void;
	requestBeamInput?: () => void;
	onElixirReady?: ((process: string | null) => void) | null;
	onGetTrackedObjects?: (keys: number[]) => string[];
	onRunTrackedJs?: (scriptString: string, isDebug: boolean) => number[] | null;
	onTrackedObjectDelete?: (key: number) => void;
	sendEvent?: (eventName: string, payload: unknown) => void;
	trackedObjectsMap: Map<number, unknown>;
	nextTrackedObjectKey: () => number;
};

type AtomVmInitializer = (options?: Record<string, unknown>) => Promise<AtomVmModule>;

let bundleUrl = '';
let bundleReceipts: ElixirRuntimeAssetReceipts | null = null;
let bundleMaxAssetBytes = MAX_ELIXIR_ASSET_BYTES;
let loadedRuntimeIdentity = '';
let runtimePromise: Promise<{ module: AtomVmModule; process: string | null }> | null = null;
const programInput = new WorkerProgramInput();
let activeInput: object | undefined;
let stdinBufferElixir: Int32Array | null = null;
const elixirStdinCallNames = [
	'IO.gets',
	'IO.read',
	'IO.binread',
	'IO.getn',
	':io.get_line',
	':io.get_chars'
] as const;
const erlangStdinCallNames = ['io:get_line', 'io:get_chars'] as const;

function resolveElixirRuntimeAssetUrl(assetName: string, bundleAssetUrl: string) {
	const absoluteBundleUrl = new URL(
		bundleAssetUrl.startsWith('/') ? `http://localhost${bundleAssetUrl}` : bundleAssetUrl,
		globalThis.location?.href || 'http://localhost/'
	);
	const assetUrl = new URL(assetName, absoluteBundleUrl);
	assetUrl.search = absoluteBundleUrl.search;
	return assetUrl.toString();
}

function createAtomVmModuleBlob(moduleBytes: Uint8Array) {
	const copy = new Uint8Array(moduleBytes.byteLength);
	copy.set(moduleBytes);
	return new Blob([copy.buffer], { type: 'text/javascript' });
}

async function resolveAtomVmInitializer(moduleBytes: Uint8Array) {
	const injectedInitializer = (globalThis as any).__wasmIdleAtomVmInit;
	if (typeof injectedInitializer === 'function') {
		return injectedInitializer as AtomVmInitializer;
	}
	if (typeof URL.createObjectURL !== 'function' || typeof URL.revokeObjectURL !== 'function') {
		throw new Error('Elixir runtime requires Blob URL support');
	}
	const moduleUrl = URL.createObjectURL(createAtomVmModuleBlob(moduleBytes));
	try {
		const module = (await import(/* @vite-ignore */ moduleUrl)) as {
			default: AtomVmInitializer;
		};
		return module.default;
	} finally {
		try {
			URL.revokeObjectURL(moduleUrl);
		} catch {
			// Blob URL cleanup must not replace the verified module import outcome.
		}
	}
}

function skipQuotedLiteral(source: string, start: number) {
	const heredoc = source.slice(start, start + 3);
	if (heredoc === '"""' || heredoc === "'''") {
		const end = source.indexOf(heredoc, start + 3);
		return end === -1 ? source.length : end + 3;
	}
	const quote = source[start];
	let index = start + 1;
	while (index < source.length) {
		if (source[index] === '\\') {
			index += 2;
			continue;
		}
		if (source[index] === quote) {
			return index + 1;
		}
		index += 1;
	}
	return source.length;
}

function findClosingParen(source: string, openParenIndex: number) {
	let depth = 1;
	let index = openParenIndex + 1;
	while (index < source.length) {
		const current = source[index];
		if (current === '"' || current === "'") {
			index = skipQuotedLiteral(source, index);
			continue;
		}
		if (current === '#') {
			const newlineIndex = source.indexOf('\n', index);
			if (newlineIndex === -1) {
				return -1;
			}
			index = newlineIndex + 1;
			continue;
		}
		if (current === '(') {
			depth += 1;
		} else if (current === ')') {
			depth -= 1;
			if (depth === 0) {
				return index;
			}
		}
		index += 1;
	}
	return -1;
}

function splitTopLevelArgs(source: string) {
	const parts: string[] = [];
	let start = 0;
	let parenDepth = 0;
	let braceDepth = 0;
	let bracketDepth = 0;
	let index = 0;
	while (index < source.length) {
		const current = source[index];
		if (current === '"' || current === "'") {
			index = skipQuotedLiteral(source, index);
			continue;
		}
		if (current === '#') {
			const newlineIndex = source.indexOf('\n', index);
			if (newlineIndex === -1) break;
			index = newlineIndex + 1;
			continue;
		}
		if (current === '(') parenDepth += 1;
		if (current === ')') parenDepth -= 1;
		if (current === '{') braceDepth += 1;
		if (current === '}') braceDepth -= 1;
		if (current === '[') bracketDepth += 1;
		if (current === ']') bracketDepth -= 1;
		if (current === ',' && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
			parts.push(source.slice(start, index).trim());
			start = index + 1;
		}
		index += 1;
	}
	const trailing = source.slice(start).trim();
	if (trailing) {
		parts.push(trailing);
	}
	return parts;
}

function parseLiteralCount(source: string) {
	const normalized = source.trim().replaceAll('_', '');
	if (/^\d+$/.test(normalized)) {
		const parsed = Number.parseInt(normalized, 10);
		if (Number.isSafeInteger(parsed)) {
			return parsed;
		}
	}
	return null;
}

function deserialize(module: AtomVmModule, message: string) {
	return JSON.parse(message, (_key, value) => {
		const isRef =
			typeof value === 'object' &&
			value !== null &&
			Object.hasOwn(value, 'popcorn_ref') &&
			Object.getOwnPropertyNames(value).length === 1;
		if (!isRef) {
			return value;
		}
		return module.trackedObjectsMap.get((value as { popcorn_ref: number }).popcorn_ref);
	});
}

function ensureFunctionEval(maybeFunction: unknown) {
	if (typeof maybeFunction !== 'function') {
		throw new Error('Script passed to onRunTrackedJs() is not wrapped in a function');
	}
}

function ensureResultKeyList(result: unknown) {
	if (!Array.isArray(result) && result !== undefined) {
		throw new Error(
			'Script passed to onRunTrackedJs() returned invalid value, accepted values are arrays and undefined'
		);
	}
}

function configureTrackedObjectBridge(
	module: AtomVmModule,
	resolveReadyProcess: (process: string | null) => void
) {
	let appReadyProcess: string | null | undefined;
	let elixirReady = false;
	module.serialize = JSON.stringify;
	module.deserialize = (message: string) => deserialize(module, message);
	module.cleanupFunctions = new Map();
	module.sendEvent = (eventName, payload) => {
		if (eventName === 'popcorn_app_ready') {
			const readyPayload =
				typeof payload === 'object' && payload !== null && Object.hasOwn(payload, 'name')
					? (payload as { name: unknown }).name
					: payload;
			appReadyProcess =
				readyPayload === null || readyPayload === undefined ? null : String(readyPayload);
			if (elixirReady) {
				resolveReadyProcess(appReadyProcess);
			}
			return;
		}
		if (eventName === 'popcorn_elixir_ready') {
			elixirReady = true;
			if (appReadyProcess !== undefined) {
				resolveReadyProcess(appReadyProcess);
			}
		}
	};
	module.onElixirReady = (process) => {
		module.onElixirReady = null;
		resolveReadyProcess(process);
	};
	module.onTrackedObjectDelete = (key) => {
		const cleanup = module.cleanupFunctions.get(key);
		module.cleanupFunctions.delete(key);
		try {
			cleanup?.();
		} catch (error) {
			console.error(error);
		} finally {
			module.trackedObjectsMap.delete(key);
		}
	};
	module.onRunTrackedJs = (scriptString, isDebug) => {
		const trackValue = (tracked: unknown) => {
			if (tracked instanceof TrackedValue) {
				module.trackedObjectsMap.set(tracked.key, tracked.value);
				return tracked.key;
			}
			const key = module.nextTrackedObjectKey();
			module.trackedObjectsMap.set(key, tracked);
			return key;
		};
		let fn;
		try {
			const indirectEval = globalThis.eval;
			const workerScript = scriptString
				.replaceAll(`${popcornParentGlobal}.document`, `${workerHostGlobal}.document`)
				.replaceAll(popcornParentGlobal, workerHostGlobal)
				.replaceAll(popcornBrowserGlobal, workerHostGlobal);
			fn = indirectEval(workerScript);
		} catch (error) {
			console.error(error);
			return null;
		}
		if (isDebug) {
			ensureFunctionEval(fn);
		}
		let result;
		try {
			result = fn?.(module);
		} catch (error) {
			console.error(error);
			return null;
		}
		if (isDebug) {
			ensureResultKeyList(result);
		}
		return result?.map(trackValue) ?? [];
	};
	module.onGetTrackedObjects = (keys) =>
		keys.map((key) => module.serialize(module.trackedObjectsMap.get(key)));
}

function configureMessagingBridge(module: AtomVmModule) {
	const originalCast = module.cast.bind(module);
	const originalCall = module.call.bind(module);
	module.cast = (process, args) => {
		originalCast(process, module.serialize(args));
	};
	module.call = (process, args) => originalCall(process, module.serialize(args));
}

async function startVm(
	assets: Readonly<Record<ElixirRuntimeAssetName, Uint8Array>>,
	bundleAssetUrl: string,
	wasmAssetName: string,
	log: boolean
) {
	let resolveProcess: ((process: string | null) => void) | null = null;
	const processPromise = new Promise<string | null>((resolve, reject) => {
		const timeout = setTimeout(() => {
			resolveProcess = null;
			reject(new Error('Elixir runtime did not become ready'));
		}, 30_000);
		resolveProcess = (process) => {
			clearTimeout(timeout);
			resolveProcess = null;
			resolve(process);
		};
	});
	const atomVmWasmUrl = resolveElixirRuntimeAssetUrl(wasmAssetName, bundleAssetUrl);
	const initAtomVm = await resolveAtomVmInitializer(assets['AtomVM.mjs']);
	const module = (await initAtomVm({
		mainScriptUrlOrBlob: createAtomVmModuleBlob(assets['AtomVM.mjs']),
		wasmBinary: assets['AtomVM.wasm'],
		locateFile(path: string) {
			if (path === 'AtomVM.wasm') {
				return atomVmWasmUrl;
			}
			return path;
		},
		preRun: [
			({ FS }: AtomVmModule) => {
				FS.mkdir('/data');
				FS.writeFile('/data/bundle.avm', new Int8Array(assets['bundle.avm']));
			}
		],
		arguments: ['/data/bundle.avm'],
		print(text: string) {
			postMessage({ output: text });
		},
		printErr(text: string) {
			postMessage({ output: text });
		},
		onAbort() {
			if (log) {
				console.error('[wasm-idle:elixir-worker] AtomVM aborted');
			}
			setTimeout(() => postMessage({ error: 'Elixir runtime aborted' }), 100);
		}
	})) as AtomVmModule;
	configureTrackedObjectBridge(module, (process) => resolveProcess?.(process));
	configureMessagingBridge(module);
	if (module.startScheduler) {
		const failure = module.startScheduler().then((code) => {
			throw new Error(`AtomVM scheduler exited with status ${code}`);
		});
		const call = module.call.bind(module);
		module.call = (process, args) => Promise.race([call(process, args), failure]);
		return { module, process: await Promise.race([processPromise, failure]) };
	}
	return {
		module,
		process: await processPromise
	};
}

async function loadRuntime(
	nextBundleUrl: string,
	nextAssetReceipts: ElixirRuntimeAssetReceipts | undefined,
	nextMaxAssetBytes: number | undefined,
	log: boolean
) {
	if (typeof nextBundleUrl !== 'string' || !nextBundleUrl.trim()) {
		throw new Error('Elixir runtime is not configured. Set runtimeAssets.elixir.bundleUrl.');
	}
	let requestUrl: URL;
	try {
		const locationOrigin = globalThis.location?.origin;
		const locationHref = globalThis.location?.href;
		const baseUrl =
			locationOrigin && locationOrigin !== 'null'
				? `${locationOrigin}/`
				: locationHref?.startsWith('blob:')
					? locationHref.slice('blob:'.length)
					: locationHref || 'http://localhost/';
		requestUrl = new URL(nextBundleUrl.trim(), baseUrl);
	} catch {
		throw new Error(`Elixir bundle URL is invalid: ${nextBundleUrl}`);
	}
	if (requestUrl.protocol !== 'http:' && requestUrl.protocol !== 'https:') {
		throw new Error(`Elixir bundle URL must use HTTP(S): ${nextBundleUrl}`);
	}
	if (requestUrl.username || requestUrl.password) {
		throw new Error(`Elixir bundle URL must not include credentials: ${nextBundleUrl}`);
	}
	if (requestUrl.hash) {
		throw new Error(`Elixir bundle URL must not include a fragment: ${nextBundleUrl}`);
	}
	const configuredMaxAssetBytes = nextMaxAssetBytes ?? MAX_ELIXIR_ASSET_BYTES;
	if (!Number.isSafeInteger(configuredMaxAssetBytes) || configuredMaxAssetBytes <= 0) {
		throw new TypeError('Elixir runtime maxAssetBytes must be a positive safe integer');
	}
	const effectiveMaxAssetBytes = Math.min(MAX_ELIXIR_ASSET_BYTES, configuredMaxAssetBytes);
	let receipts = snapshotElixirRuntimeAssetReceipts(nextAssetReceipts);
	const api = WebAssembly as typeof WebAssembly & { Suspending?: unknown; promising?: unknown };
	const bundledVm = (['AtomVM.mjs', 'AtomVM.wasm'] as const).every(
		(name) => receipts[name].sha256 === WASM_ELIXIR_ASSET_RECEIPTS[name].sha256
	);
	const hasJspi = typeof api.Suspending === 'function' && typeof api.promising === 'function';
	const usePthreads = bundledVm && !hasJspi && globalThis.crossOriginIsolated === true;
	if (bundledVm && !hasJspi && globalThis.crossOriginIsolated === false) {
		throw new Error(
			'Elixir and Erlang require WebAssembly JSPI or an isolated page for the pthread runtime'
		);
	}
	if (usePthreads) receipts = { ...receipts, ...WASM_ELIXIR_PTHREAD_RECEIPTS };
	const assetPath = (name: ElixirRuntimeAssetName) =>
		usePthreads && name !== 'bundle.avm' ? `pthread/${name}` : name;
	for (const asset of ELIXIR_RUNTIME_ASSET_NAMES) {
		const actual = Math.max(receipts[asset].bytes, receipts[asset].uncompressedBytes);
		if (actual > effectiveMaxAssetBytes) {
			throw new Error(
				`Elixir runtime asset ${asset} exceeds the ${effectiveMaxAssetBytes} byte limit`
			);
		}
	}
	const identity = JSON.stringify([requestUrl.href, receipts, configuredMaxAssetBytes]);
	if (loadedRuntimeIdentity === identity && runtimePromise) {
		return await runtimePromise;
	}
	if (log) {
		console.log(`[wasm-idle:elixir-worker] load bundleUrl=${requestUrl.href}`);
	}
	const candidate = (async () => {
		const loadedAssets: Array<readonly [ElixirRuntimeAssetName, Uint8Array]> = [];
		for (const asset of ELIXIR_RUNTIME_ASSET_NAMES) {
			const assetUrl =
				asset === 'bundle.avm'
					? requestUrl.href
					: resolveElixirRuntimeAssetUrl(assetPath(asset), requestUrl.href);
			const receipt = receipts[asset];
			const url = new URL(assetUrl);
			const isPublished =
				bundledVm &&
				/\/wasm-elixir\/bundle\.avm(?:\.gz)?$/u.test(requestUrl.pathname) &&
				(asset !== 'bundle.avm' ||
					receipt.sha256 === WASM_ELIXIR_ASSET_RECEIPTS[asset].sha256);
			if (
				isPublished &&
				!url.pathname.endsWith('.gz') &&
				receipt.sha256 !== receipt.uncompressedSha256
			)
				url.pathname += '.gz';
			const gzipDelivery = url.pathname.endsWith('.gz');
			const verify = (bytes: Uint8Array, stage: 'compressed' | 'uncompressed') =>
				verifyRuntimeAssetIntegrity({
					asset,
					bytes,
					expected: receipt,
					stage,
					runtimeId: 'ELIXIR'
				});
			const isCompressed = (bytes: Uint8Array) =>
				gzipDelivery && bytes[0] === 0x1f && bytes[1] === 0x8b;
			const downloaded = await fetchRuntimeAssetBytes({
				url: url.href,
				label: `Elixir runtime asset ${asset}`,
				expected: gzipDelivery
					? receipt
					: { sha256: receipt.uncompressedSha256, bytes: receipt.uncompressedBytes },
				verify: (bytes) =>
					verify(bytes, isCompressed(bytes) ? 'compressed' : 'uncompressed'),
				maxAssetBytes: gzipDelivery
					? Math.max(receipt.bytes, receipt.uncompressedBytes)
					: receipt.uncompressedBytes
			});
			let logical: Uint8Array = downloaded;
			if (isCompressed(downloaded)) {
				logical = await decompressGzip(downloaded, url, receipt.uncompressedBytes);
				await verify(logical, 'uncompressed');
			}
			loadedAssets.push([asset, logical]);
		}
		const assets = Object.freeze(Object.fromEntries(loadedAssets)) as Readonly<
			Record<ElixirRuntimeAssetName, Uint8Array>
		>;
		return await startVm(assets, requestUrl.href, assetPath('AtomVM.wasm'), log);
	})();
	loadedRuntimeIdentity = identity;
	runtimePromise = candidate;
	try {
		return await candidate;
	} catch (error) {
		if (runtimePromise === candidate) {
			runtimePromise = null;
			loadedRuntimeIdentity = '';
		}
		throw error;
	}
}

function normalizeCallError(module: AtomVmModule, error: unknown) {
	if (error === 'noproc') {
		runtimePromise = null;
		loadedRuntimeIdentity = '';
		return 'Elixir runtime process is unavailable';
	}
	if (typeof error === 'string') {
		try {
			const value = module.deserialize(error);
			return typeof value === 'string' ? value : JSON.stringify(value);
		} catch {
			return error;
		}
	}
	if (error instanceof Error) {
		return error.message;
	}
	try {
		return JSON.stringify(error);
	} catch {
		return String(error);
	}
}

async function diagnoseBeamSource(
	module: AtomVmModule,
	process: string,
	code: string,
	language: 'ELIXIR' | 'ERLANG',
	erlangModule: boolean
) {
	// The Popcorn evaluator returns the inspected term. Raising a parser exception can
	// leave the evaluator waiting for its group leader while reporting the exception.
	let action: string;
	let expression: string;
	if (language === 'ELIXIR') {
		action = 'eval_elixir';
		const literal = JSON.stringify(code).replaceAll('#{', '\\#{');
		expression = `case Code.string_to_quoted(${literal}, columns: true) do
  {:ok, _} -> :ok
  {:error, {location, message, token}} ->
    line = Keyword.get(location, :line, 1)
    column = Keyword.get(location, :column, 1)
    description = case message do {left, right} -> "#{left}#{token}#{right}"; _ -> "#{message}#{token}" end
    "nofile:#{line}:#{column}: #{description}"
end`;
	} else {
		action = 'eval_erlang';
		// Use character values so the worker can pass Unicode, quotes and escape sequences
		// to erl_scan without interpreting a second layer of Erlang string literals.
		const characters = Array.from(code, (char) => char.codePointAt(0)).join(',');
		const parse = erlangModule
			? `Parse = fun Forms([]) -> ok; Forms(Tokens) ->
                {Body, Tail} = lists:splitwith(fun({dot,_}) -> false; (_) -> true end, Tokens),
                case Tail of
                    [Dot|Rest] -> case erl_parse:parse_form(Body ++ [Dot]) of
                        {ok,_} -> Forms(Rest); {error,E} -> Format(E) end;
                    [] -> <<"nofile: expected a period at the end of the form">>
                end
            end, Parse(Ts)`
			: 'case erl_parse:parse_exprs(Ts) of {ok,_} -> ok; {error,E} -> Format(E) end';
		expression = `Format = fun({Where, M, Reason}) ->
            unicode:characters_to_binary(io_lib:format("nofile:~p: ~ts", [Where,M:format_error(Reason)]))
        end, case erl_scan:string([${characters}]) of
            {ok,Ts,_} -> ${parse}; {error,E,_} -> Format(E)
        end.`;
	}
	const parsed = module.deserialize(await module.call(process, [action, expression]));
	if (parsed !== ':ok') {
		// Error messages are returned as inspected binaries, including surrounding quotes.
		let detail = String(parsed);
		if (detail.startsWith('"')) {
			try {
				detail = JSON.parse(detail);
			} catch {
				// Render the original diagnostic if it uses BEAM-specific escaping.
			}
		}
		throw new Error(detail);
	}
	if (erlangModule) {
		const compiled = module.deserialize(
			await module.call(process, ['eval_erlang_module', code])
		);
		if (typeof compiled === 'string' && compiled.startsWith('{:error,'))
			throw new Error(compiled);
	}
}

function postExecutionReady(label: string) {
	postMessage({
		progress: { kind: 'ready', state: 'running', reason: 'started', label }
	});
}

self.onmessage = async (event: { data: any }) => {
	if (programInput.handleMessage(event.data)) return;
	let inputOwner: object | undefined;
	const {
		load,
		bundleUrl: nextBundleUrl,
		assetReceipts: nextAssetReceipts,
		maxAssetBytes: nextMaxAssetBytes,
		buffer,
		code,
		diagnose = false,
		prepare,
		stdin,
		language = 'ELIXIR',
		log = true
	} = event.data;
	const evalLanguage = language === 'ERLANG' ? 'ERLANG' : 'ELIXIR';
	try {
		if (load) {
			configureRuntimeAssetCache(event.data.persistentCache ?? {});
			const runtime = await loadRuntime(
				nextBundleUrl,
				nextAssetReceipts,
				nextMaxAssetBytes,
				log
			);
			const configuredReceipts = snapshotElixirRuntimeAssetReceipts(nextAssetReceipts);
			bundleUrl = nextBundleUrl;
			bundleReceipts = configuredReceipts;
			bundleMaxAssetBytes = nextMaxAssetBytes ?? MAX_ELIXIR_ASSET_BYTES;
			postMessage(
				runtime.module.startScheduler ? { load: true, messageStdin: true } : { load: true }
			);
			return;
		}

		if (nextBundleUrl) {
			bundleUrl = nextBundleUrl;
			bundleReceipts = snapshotElixirRuntimeAssetReceipts(nextAssetReceipts);
			bundleMaxAssetBytes = nextMaxAssetBytes ?? MAX_ELIXIR_ASSET_BYTES;
		}
		if (!bundleUrl || !bundleReceipts) {
			throw new Error('Elixir runtime not loaded');
		}
		stdinBufferElixir = buffer ? new Int32Array(buffer) : null;
		if (prepare) {
			postMessage({ results: true });
			return;
		}

		const runtime = await loadRuntime(bundleUrl, bundleReceipts, bundleMaxAssetBytes, log);
		if (!runtime.process) {
			throw new Error('Popcorn runtime did not expose a default process');
		}
		if (log) {
			console.log(
				`[wasm-idle:elixir-worker] ${evalLanguage.toLowerCase()} eval bytes=${code.length}`
			);
		}
		if (runtime.module.startScheduler && !diagnose) {
			const { module, process } = runtime;
			const readInput = programInput.forRun(stdin, undefined, event.data.runId);
			inputOwner = {};
			activeInput = inputOwner;
			module.writeBeamOutput = (output) => {
				if (activeInput === inputOwner) postMessage({ output });
			};
			module.requestBeamInput = () => {
				if (activeInput !== inputOwner) return;
				void Promise.resolve(readInput()).then((chunk) => {
					if (activeInput === inputOwner) module.cast('wasm_idle_stdio', chunk);
				});
			};
			// The standard I/O server receives reads from evaluated code and its child processes.
			await module.call(process, [
				'eval_erlang',
				`wasm_idle_stdio:install(${evalLanguage === 'ELIXIR'}).`
			]);
		}
		let evalCode = code;
		const currentStdinBuffer = runtime.module.startScheduler ? null : stdinBufferElixir;
		if (evalLanguage === 'ELIXIR' && currentStdinBuffer && /(?:\bIO\.|\:io\.)/.test(code)) {
			let bufferedInput = typeof stdin === 'string' ? stdin : '';
			let reachedEof = typeof stdin === 'string';
			const pullStdinChunk = () => {
				if (reachedEof) return false;
				const nextChunk = waitForBufferedStdin(currentStdinBuffer, () =>
					postMessage({ buffer: true })
				);
				if (nextChunk === null) {
					reachedEof = true;
					return false;
				}
				bufferedInput += nextChunk;
				return true;
			};
			const readLineLiteral = (eofLiteral: 'nil' | ':eof') => {
				while (true) {
					const newlineIndex = bufferedInput.indexOf('\n');
					if (newlineIndex !== -1) {
						const line = bufferedInput.slice(0, newlineIndex + 1);
						bufferedInput = bufferedInput.slice(newlineIndex + 1);
						return JSON.stringify(line);
					}
					if (!pullStdinChunk()) {
						if (!bufferedInput) {
							return eofLiteral;
						}
						const remainder = bufferedInput;
						bufferedInput = '';
						return JSON.stringify(remainder);
					}
				}
			};
			const readCountLiteral = (count: number, eofLiteral: ':eof') => {
				if (count === 0) {
					return JSON.stringify('');
				}
				while (bufferedInput.length < count && pullStdinChunk()) {
					// Keep requesting chunks until the requested count or EOF is available.
				}
				if (!bufferedInput) {
					return eofLiteral;
				}
				const consumed = bufferedInput.slice(0, Math.min(count, bufferedInput.length));
				bufferedInput = bufferedInput.slice(consumed.length);
				return JSON.stringify(consumed);
			};
			const readAllLiteral = (eofLiteral: ':eof') => {
				while (pullStdinChunk()) {
					// Drain stdin until EOF for :all reads.
				}
				if (!bufferedInput) {
					return eofLiteral;
				}
				const consumed = bufferedInput;
				bufferedInput = '';
				return JSON.stringify(consumed);
			};
			const wrapWithDeviceEvaluation = (deviceArg: string | undefined, valueExpr: string) =>
				deviceArg
					? `((fn wasm_idle_device -> _ = wasm_idle_device; ${valueExpr} end).(${deviceArg}))`
					: valueExpr;
			const wrapWithPromptOutput = (
				promptArg: string,
				valueExpr: string,
				deviceArg?: string
			) =>
				deviceArg
					? `((fn wasm_idle_device, wasm_idle_prompt -> _ = wasm_idle_device; IO.write(wasm_idle_prompt); ${valueExpr} end).(${deviceArg}, ${promptArg}))`
					: `((fn wasm_idle_prompt -> IO.write(wasm_idle_prompt); ${valueExpr} end).(${promptArg}))`;
			let rewritten = '';
			let cursor = 0;
			while (cursor < code.length) {
				const current = code[cursor];
				if (current === '"' || current === "'") {
					const nextCursor = skipQuotedLiteral(code, cursor);
					rewritten += code.slice(cursor, nextCursor);
					cursor = nextCursor;
					continue;
				}
				if (current === '#') {
					const newlineIndex = code.indexOf('\n', cursor);
					if (newlineIndex === -1) {
						rewritten += code.slice(cursor);
						break;
					}
					rewritten += code.slice(cursor, newlineIndex + 1);
					cursor = newlineIndex + 1;
					continue;
				}
				const callName = elixirStdinCallNames.find((candidate) => {
					if (!code.startsWith(candidate, cursor)) {
						return false;
					}
					const previous = code[cursor - 1] || '';
					return !/[A-Za-z0-9_:.?!]/.test(previous);
				});
				if (!callName) {
					rewritten += current;
					cursor += 1;
					continue;
				}
				let openParenIndex = cursor + callName.length;
				while (/\s/.test(code[openParenIndex] || '')) {
					openParenIndex += 1;
				}
				if (code[openParenIndex] !== '(') {
					rewritten += current;
					cursor += 1;
					continue;
				}
				const closeParenIndex = findClosingParen(code, openParenIndex);
				if (closeParenIndex === -1) {
					rewritten += code.slice(cursor);
					break;
				}
				const originalCall = code.slice(cursor, closeParenIndex + 1);
				const args = splitTopLevelArgs(code.slice(openParenIndex + 1, closeParenIndex));
				let replacement = originalCall;
				if (callName === 'IO.gets' && (args.length === 1 || args.length === 2)) {
					replacement =
						args.length === 2
							? wrapWithPromptOutput(args[1], readLineLiteral('nil'), args[0])
							: wrapWithPromptOutput(args[0], readLineLiteral('nil'));
				} else if (
					(callName === 'IO.read' || callName === 'IO.binread') &&
					(args.length === 1 || args.length === 2)
				) {
					const deviceArg = args.length === 2 ? args[0] : undefined;
					const modeArg = args[args.length - 1];
					if (modeArg === ':line') {
						replacement = wrapWithDeviceEvaluation(deviceArg, readLineLiteral(':eof'));
					} else if (modeArg === ':all') {
						replacement = wrapWithDeviceEvaluation(deviceArg, readAllLiteral(':eof'));
					} else {
						const count = parseLiteralCount(modeArg);
						if (count === null) {
							throw new Error(
								`${callName} stdin bridge requires a literal non-negative count`
							);
						}
						replacement = wrapWithDeviceEvaluation(
							deviceArg,
							readCountLiteral(count, ':eof')
						);
					}
				} else if (callName === 'IO.getn' && (args.length === 2 || args.length === 3)) {
					const count = parseLiteralCount(args[args.length - 1]);
					if (count === null) {
						throw new Error(
							'IO.getn stdin bridge requires a literal non-negative count'
						);
					}
					replacement =
						args.length === 3
							? wrapWithPromptOutput(
									args[1],
									readCountLiteral(count, ':eof'),
									args[0]
								)
							: wrapWithPromptOutput(args[0], readCountLiteral(count, ':eof'));
				} else if (
					callName === ':io.get_line' &&
					(args.length === 1 || args.length === 2)
				) {
					replacement =
						args.length === 2
							? wrapWithPromptOutput(args[1], readLineLiteral(':eof'), args[0])
							: wrapWithPromptOutput(args[0], readLineLiteral(':eof'));
				} else if (
					callName === ':io.get_chars' &&
					(args.length === 2 || args.length === 3)
				) {
					const count = parseLiteralCount(args[args.length - 1]);
					if (count === null) {
						throw new Error(
							':io.get_chars stdin bridge requires a literal non-negative count'
						);
					}
					replacement =
						args.length === 3
							? wrapWithPromptOutput(
									args[1],
									readCountLiteral(count, ':eof'),
									args[0]
								)
							: wrapWithPromptOutput(args[0], readCountLiteral(count, ':eof'));
				}
				rewritten += replacement;
				cursor = closeParenIndex + 1;
			}
			evalCode = rewritten;
		}
		if (evalLanguage === 'ERLANG' && currentStdinBuffer && /\bio:/.test(code)) {
			let bufferedInput = typeof stdin === 'string' ? stdin : '';
			let reachedEof = typeof stdin === 'string';
			const pullStdinChunk = () => {
				if (reachedEof) return false;
				const nextChunk = waitForBufferedStdin(currentStdinBuffer, () =>
					postMessage({ buffer: true })
				);
				if (nextChunk === null) {
					reachedEof = true;
					return false;
				}
				bufferedInput += nextChunk;
				return true;
			};
			const readLineLiteral = () => {
				while (true) {
					const newlineIndex = bufferedInput.indexOf('\n');
					if (newlineIndex !== -1) {
						const line = bufferedInput.slice(0, newlineIndex + 1);
						bufferedInput = bufferedInput.slice(newlineIndex + 1);
						return JSON.stringify(line);
					}
					if (!pullStdinChunk()) {
						if (!bufferedInput) {
							return 'eof';
						}
						const remainder = bufferedInput;
						bufferedInput = '';
						return JSON.stringify(remainder);
					}
				}
			};
			const readCountLiteral = (count: number) => {
				if (count === 0) {
					return JSON.stringify('');
				}
				while (bufferedInput.length < count && pullStdinChunk()) {
					// Keep requesting chunks until the requested count or EOF is available.
				}
				if (!bufferedInput) {
					return 'eof';
				}
				const consumed = bufferedInput.slice(0, Math.min(count, bufferedInput.length));
				bufferedInput = bufferedInput.slice(consumed.length);
				return JSON.stringify(consumed);
			};
			const wrapWithPromptOutput = (
				promptArg: string,
				valueExpr: string,
				deviceArg?: string
			) =>
				deviceArg
					? `((fun(WasmIdleDevice, WasmIdlePrompt) -> _ = WasmIdleDevice, io:format("~s", [WasmIdlePrompt]), ${valueExpr} end)(${deviceArg}, ${promptArg}))`
					: `((fun(WasmIdlePrompt) -> io:format("~s", [WasmIdlePrompt]), ${valueExpr} end)(${promptArg}))`;
			let rewritten = '';
			let cursor = 0;
			while (cursor < code.length) {
				const current = code[cursor];
				if (current === '"' || current === "'") {
					const nextCursor = skipQuotedLiteral(code, cursor);
					rewritten += code.slice(cursor, nextCursor);
					cursor = nextCursor;
					continue;
				}
				if (current === '%') {
					const newlineIndex = code.indexOf('\n', cursor);
					if (newlineIndex === -1) {
						rewritten += code.slice(cursor);
						break;
					}
					rewritten += code.slice(cursor, newlineIndex + 1);
					cursor = newlineIndex + 1;
					continue;
				}
				const callName = erlangStdinCallNames.find((candidate) => {
					if (!code.startsWith(candidate, cursor)) {
						return false;
					}
					const previous = code[cursor - 1] || '';
					return !/[A-Za-z0-9_:@]/.test(previous);
				});
				if (!callName) {
					rewritten += current;
					cursor += 1;
					continue;
				}
				let openParenIndex = cursor + callName.length;
				while (/\s/.test(code[openParenIndex] || '')) {
					openParenIndex += 1;
				}
				if (code[openParenIndex] !== '(') {
					rewritten += current;
					cursor += 1;
					continue;
				}
				const closeParenIndex = findClosingParen(code, openParenIndex);
				if (closeParenIndex === -1) {
					rewritten += code.slice(cursor);
					break;
				}
				const originalCall = code.slice(cursor, closeParenIndex + 1);
				const args = splitTopLevelArgs(code.slice(openParenIndex + 1, closeParenIndex));
				let replacement = originalCall;
				if (callName === 'io:get_line' && (args.length === 1 || args.length === 2)) {
					replacement =
						args.length === 2
							? wrapWithPromptOutput(args[1], readLineLiteral(), args[0])
							: wrapWithPromptOutput(args[0], readLineLiteral());
				} else if (
					callName === 'io:get_chars' &&
					(args.length === 2 || args.length === 3)
				) {
					const count = parseLiteralCount(args[args.length - 1]);
					if (count === null) {
						throw new Error(
							'io:get_chars stdin bridge requires a literal non-negative count'
						);
					}
					replacement =
						args.length === 3
							? wrapWithPromptOutput(args[1], readCountLiteral(count), args[0])
							: wrapWithPromptOutput(args[0], readCountLiteral(count));
				}
				rewritten += replacement;
				cursor = closeParenIndex + 1;
			}
			evalCode = rewritten;
		}
		let response: string;
		const moduleMatch =
			evalLanguage === 'ERLANG' &&
			evalCode.match(/^\s*-module\(\s*([a-z][A-Za-z0-9_@]*|'(?:[^'\\]|\\.)+')\s*\)\s*\./m);
		if (diagnose) {
			await diagnoseBeamSource(
				runtime.module,
				runtime.process,
				code,
				evalLanguage,
				Boolean(moduleMatch)
			);
			postMessage({ results: true });
			return;
		}
		if (evalLanguage === 'ERLANG') {
			if (moduleMatch) {
				await runtime.module.call(runtime.process, ['eval_erlang_module', evalCode]);
				postExecutionReady('Erlang program started');
				response = await runtime.module.call(runtime.process, [
					'eval_erlang',
					`${moduleMatch[1]}:main().`
				]);
			} else {
				postExecutionReady('Erlang expression started');
				response = await runtime.module.call(runtime.process, ['eval_erlang', evalCode]);
			}
		} else {
			postExecutionReady('Elixir program started');
			response = await runtime.module.call(runtime.process, ['eval_elixir', evalCode]);
		}
		const rendered = runtime.module.deserialize(response);
		if (typeof rendered === 'string') {
			postMessage({ results: rendered });
			return;
		}
		if (rendered === undefined) {
			postMessage({ results: true });
			return;
		}
		postMessage({ results: JSON.stringify(rendered) });
	} catch (error) {
		if (log) {
			console.error('[wasm-idle:elixir-worker] failed', error);
		}
		if (runtimePromise) {
			try {
				const runtime = await runtimePromise;
				postMessage({ error: normalizeCallError(runtime.module, error) });
				return;
			} catch {
				// Ignore secondary runtime load errors and surface the original failure instead.
			}
		}
		postMessage({
			error: error instanceof Error ? error.message : String(error)
		});
	} finally {
		if (activeInput === inputOwner) activeInput = undefined;
	}
};
