import { BrowserClangTraceCommands } from '@wasm-idle/llvm-core/clang';
import { supportsJspi } from '@wasm-idle/llvm-core/clang/jspi';
import { WorkerProgramInput } from './programInput';
import { isSharedBufferBackedView } from '$lib/playground/sharedBuffer';
import type { DebugFrame, DebugPauseReason } from '$lib/playground/options';
import { snapshotRustNonDebugResourceLimits } from '$lib/playground/rustWorkerLimits';
import {
	WASM_RUST_EXECUTABLE_GRAPH_PROFILE,
	WASM_RUST_RUNTIME_PROFILE
} from '$lib/playground/wasmRustVersion';
import {
	createRuntimeAssetDeliveryBudget,
	createRuntimeAssetCacheBackend,
	resolveRuntimeAssetCacheOptions,
	type ResolvedRuntimeAssetCacheOptions,
	type RuntimeAssetDeliveryBudgetDescriptor
} from '@wasm-idle/core';

declare var self: any;

type LocalAssetBudget = {
	readonly schemaVersion: 2;
	readonly maxBytes: number;
	readonly state: ArrayBuffer;
};
type RustAssetBudget = RuntimeAssetDeliveryBudgetDescriptor | LocalAssetBudget;

type RustWorkerDebugMode = 'none' | 'trace' | 'lldb';
type RustcModuleServiceFactory = () => { port: MessagePort; close(): void } | undefined;
const lowercaseSha256Pattern = /^[0-9a-f]{64}$/u;

interface RustCompilerModule {
	createLocalRuntimeAssetDeliveryBudget?: (maxBytes: number) => LocalAssetBudget;
	configureVerifiedRuntimeExecutableModuleUrls?: (
		moduleUrls: Readonly<Record<string, string>>,
		graphFingerprint: string
	) => void;
	createRustCompiler?: (options: {
		dependencies: {
			runtimeProfile: RustWorkerRuntimeProfile;
			createRustcModuleService?: RustcModuleServiceFactory;
		};
	}) => Promise<any>;
	default?: RustCompilerModule['createRustCompiler'];
	executeBrowserRustArtifact?: (
		artifact: any,
		runtimeBaseUrl: string,
		options?: {
			args?: string[];
			env?: Record<string, string>;
			stdin?: () => string | null | Promise<string | null>;
			stdout?: (chunk: string) => void;
			stderr?: (chunk: string) => void;
			afterStderrWrite?: () => void | Promise<void>;
		}
	) => Promise<{
		exitCode: number | null;
		stdout: string;
		stderr: string;
	}>;
}

interface RustWorkerRuntimeProfile {
	readonly profileId: string;
	readonly protocolVersion: 1;
	readonly manifestPath: 'runtime/runtime-manifest.v3.json';
	readonly manifestFingerprint: string;
	readonly manifestReceipt: Readonly<{ bytes: number; sha256: string }>;
	readonly moduleUrl: string;
}

type RustCompilerModuleImporter = (url: string) => Promise<RustCompilerModule>;

const testOnlyCompilerModuleImporter =
	import.meta.env.MODE === 'test'
		? (
				globalThis as typeof globalThis & {
					__WASM_IDLE_TEST_ONLY_RUST_COMPILER_MODULE_IMPORTER__?: unknown;
				}
			).__WASM_IDLE_TEST_ONLY_RUST_COMPILER_MODULE_IMPORTER__
		: undefined;
const importRustCompilerModule: RustCompilerModuleImporter =
	typeof testOnlyCompilerModuleImporter === 'function'
		? (testOnlyCompilerModuleImporter as RustCompilerModuleImporter)
		: (url) => import(/* @vite-ignore */ url) as Promise<RustCompilerModule>;

self.document = {
	querySelectorAll() {
		return [];
	}
};

const programInput = new WorkerProgramInput();
let activeTrace: { runId: number; commands: BrowserClangTraceCommands } | undefined;
let compilerUrl = '';
let debugModuleUrl = '';
let runtimeBaseUrl = '';
let runtimeProfile: RustWorkerRuntimeProfile | null = null;
let verifiedModuleUrls: Record<string, string> | null = null;
let executableGraphFingerprint = '';
let loadedCompilerUrl = '';
let loadedExecutableGraphFingerprint = '';
let acceptedCompilerBootstrap = false;
let activeExecution = false;
let persistentCacheBaseline: ResolvedRuntimeAssetCacheOptions | undefined;
let compilerPromise: Promise<{
	createLocalBudget?: RustCompilerModule['createLocalRuntimeAssetDeliveryBudget'];
	compiler: any;
	createCompiler: (createRustcModuleService: RustcModuleServiceFactory) => Promise<any>;
	executeBrowserRustArtifact: NonNullable<RustCompilerModule['executeBrowserRustArtifact']>;
}> | null = null;
let compiledArtifact: any = null;
let compiledCacheKey = '';
let compiledAssetDeliveryBudget: RustAssetBudget | null = null;
let loadedDebugModuleUrl = '';
let debugInstrumenterPromise: Promise<RustDebugInstrumenter> | null = null;

interface RustDebugInstrumenter {
	RUST_DEBUG_MARKER: string;
	instrumentRustDebugSource: (source: string) => string;
}

interface RustDebugState {
	breakpointVersion: number;
	breakpoints: Set<number>;
	pauseOnEntry: boolean;
	stepMode: 'step' | 'next' | 'out' | null;
	resumeSkip: string | null;
	nextDepth: number | null;
	nextLine: number | null;
	stepOutDepth: number | null;
	callStack: DebugFrame[];
}

function compareCodeUnits(left: string, right: string) {
	return left < right ? -1 : left > right ? 1 : 0;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]) {
	return (
		JSON.stringify(Object.keys(value).sort(compareCodeUnits)) ===
		JSON.stringify([...expected].sort(compareCodeUnits))
	);
}

function requireCanonicalBlobUrl(value: unknown, label: string) {
	if (typeof value !== 'string') throw new Error(`${label} must be a canonical Blob URL`);
	let parsed: URL;
	try {
		parsed = new URL(value);
	} catch {
		throw new Error(`${label} must be a canonical Blob URL`);
	}
	if (
		parsed.protocol !== 'blob:' ||
		value.includes('?') ||
		value.includes('#') ||
		parsed.href !== value
	) {
		throw new Error(`${label} must be a canonical Blob URL without a query or fragment`);
	}
	return value;
}

function snapshotRuntimeProfile(value: unknown): RustWorkerRuntimeProfile {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error('wasm-rust runtime profile must match the bundled receipt profile');
	}
	const profile = value as Record<string, unknown>;
	if (
		!hasExactKeys(profile, [
			'manifestFingerprint',
			'manifestPath',
			'manifestReceipt',
			'moduleUrl',
			'profileId',
			'protocolVersion'
		]) ||
		profile.profileId !== WASM_RUST_RUNTIME_PROFILE.profileId ||
		profile.protocolVersion !== WASM_RUST_RUNTIME_PROFILE.protocolVersion ||
		profile.manifestPath !== WASM_RUST_RUNTIME_PROFILE.manifestPath ||
		profile.manifestFingerprint !== WASM_RUST_RUNTIME_PROFILE.manifestFingerprint ||
		!profile.manifestReceipt ||
		typeof profile.manifestReceipt !== 'object' ||
		Array.isArray(profile.manifestReceipt)
	) {
		throw new Error('wasm-rust runtime profile must match the bundled receipt profile');
	}
	const manifestReceipt = profile.manifestReceipt as Record<string, unknown>;
	if (
		!hasExactKeys(manifestReceipt, ['bytes', 'sha256']) ||
		manifestReceipt.bytes !== WASM_RUST_RUNTIME_PROFILE.manifestReceipt.bytes ||
		manifestReceipt.sha256 !== WASM_RUST_RUNTIME_PROFILE.manifestReceipt.sha256
	) {
		throw new Error('wasm-rust runtime profile receipt must match the bundled receipt profile');
	}
	if (typeof profile.moduleUrl !== 'string') {
		throw new Error('wasm-rust runtime profile module URL is invalid');
	}
	let moduleUrl: URL;
	try {
		moduleUrl = new URL(profile.moduleUrl);
	} catch {
		throw new Error('wasm-rust runtime profile module URL is invalid');
	}
	const expectedQuery = `?v=${WASM_RUST_RUNTIME_PROFILE.manifestFingerprint}&rustManifestBytes=${WASM_RUST_RUNTIME_PROFILE.manifestReceipt.bytes}&rustManifestSha256=${WASM_RUST_RUNTIME_PROFILE.manifestReceipt.sha256}`;
	if (
		(moduleUrl.protocol !== 'http:' && moduleUrl.protocol !== 'https:') ||
		moduleUrl.username ||
		moduleUrl.password ||
		profile.moduleUrl.includes('#') ||
		moduleUrl.href !== profile.moduleUrl ||
		/%(?:2e|2f|5c)/iu.test(moduleUrl.pathname) ||
		!moduleUrl.pathname.endsWith(`/${WASM_RUST_EXECUTABLE_GRAPH_PROFILE.entryPath}`) ||
		moduleUrl.search !== expectedQuery
	) {
		throw new Error('wasm-rust runtime profile module URL is invalid');
	}
	return Object.freeze({
		profileId: WASM_RUST_RUNTIME_PROFILE.profileId,
		protocolVersion: WASM_RUST_RUNTIME_PROFILE.protocolVersion,
		manifestPath: WASM_RUST_RUNTIME_PROFILE.manifestPath,
		manifestFingerprint: WASM_RUST_RUNTIME_PROFILE.manifestFingerprint,
		manifestReceipt: Object.freeze({
			bytes: WASM_RUST_RUNTIME_PROFILE.manifestReceipt.bytes,
			sha256: WASM_RUST_RUNTIME_PROFILE.manifestReceipt.sha256
		}),
		moduleUrl: moduleUrl.href
	});
}

function snapshotVerifiedModuleUrls(
	value: unknown,
	runtimeModuleUrl: string
): Readonly<Record<string, string>> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error('wasm-rust verified module URL map is invalid');
	}
	const sourceModuleUrl = new URL(runtimeModuleUrl);
	const sourceBaseUrl = new URL('./', sourceModuleUrl);
	sourceBaseUrl.search = sourceModuleUrl.search;
	const expectedNetworkUrls = Object.keys(WASM_RUST_EXECUTABLE_GRAPH_PROFILE.modules)
		.sort(compareCodeUnits)
		.map((modulePath) => {
			const networkUrl = new URL(modulePath, sourceBaseUrl);
			networkUrl.search = sourceModuleUrl.search;
			return networkUrl.href;
		})
		.sort(compareCodeUnits);
	const entries = Object.entries(value as Record<string, unknown>);
	const actualNetworkUrls = entries.map(([networkUrl]) => networkUrl).sort(compareCodeUnits);
	if (JSON.stringify(actualNetworkUrls) !== JSON.stringify(expectedNetworkUrls)) {
		throw new Error('wasm-rust verified module URL map does not match the bundled graph');
	}
	const snapshot: Record<string, string> = {};
	const blobUrls = new Set<string>();
	for (const [networkUrl, candidateBlobUrl] of entries) {
		const blobUrl = requireCanonicalBlobUrl(candidateBlobUrl, 'wasm-rust verified module URL');
		if (blobUrls.has(blobUrl)) {
			throw new Error('wasm-rust verified module URLs must map one-to-one to Blob URLs');
		}
		blobUrls.add(blobUrl);
		snapshot[networkUrl] = blobUrl;
	}
	return Object.freeze(snapshot);
}

function snapshotCompilerBootstrap(
	url: string,
	profileValue: unknown,
	moduleUrlsValue: unknown,
	graphFingerprint: unknown
) {
	const verifiedCompilerUrl = requireCanonicalBlobUrl(url, 'wasm-rust compiler URL');
	if (graphFingerprint !== WASM_RUST_EXECUTABLE_GRAPH_PROFILE.fingerprint) {
		throw new Error(
			'wasm-rust executable graph fingerprint does not match the bundled receipt profile'
		);
	}
	const profile = snapshotRuntimeProfile(profileValue);
	const moduleUrls = snapshotVerifiedModuleUrls(moduleUrlsValue, profile.moduleUrl);
	if (moduleUrls[profile.moduleUrl] !== verifiedCompilerUrl) {
		throw new Error('wasm-rust compiler URL must identify the bundled graph entry');
	}
	return Object.freeze({
		compilerUrl: verifiedCompilerUrl,
		profile,
		moduleUrls,
		graphFingerprint: WASM_RUST_EXECUTABLE_GRAPH_PROFILE.fingerprint
	});
}

async function loadCompiler(
	url: string,
	profile: RustWorkerRuntimeProfile | null = runtimeProfile,
	moduleUrls: Record<string, string> | null = verifiedModuleUrls,
	graphFingerprint = executableGraphFingerprint
) {
	if (!url) {
		throw new Error('Rust runtime is not configured. Set runtimeAssets.rust.compilerUrl.');
	}
	const bootstrap = snapshotCompilerBootstrap(url, profile, moduleUrls, graphFingerprint);
	if (
		loadedCompilerUrl === bootstrap.compilerUrl &&
		loadedExecutableGraphFingerprint === bootstrap.graphFingerprint &&
		compilerPromise
	) {
		return await compilerPromise;
	}
	compilerUrl = bootstrap.compilerUrl;
	runtimeProfile = bootstrap.profile;
	verifiedModuleUrls = bootstrap.moduleUrls;
	executableGraphFingerprint = bootstrap.graphFingerprint;
	loadedCompilerUrl = bootstrap.compilerUrl;
	loadedExecutableGraphFingerprint = bootstrap.graphFingerprint;
	const runtimeModuleUrl = new URL(bootstrap.profile.moduleUrl);
	const resolvedRuntimeBaseUrl = new URL('./runtime/', runtimeModuleUrl);
	resolvedRuntimeBaseUrl.search = runtimeModuleUrl.search;
	runtimeBaseUrl = resolvedRuntimeBaseUrl.toString();
	compiledArtifact = null;
	compiledCacheKey = '';
	compiledAssetDeliveryBudget = null;
	compilerPromise = (async () => {
		const module = await importRustCompilerModule(bootstrap.compilerUrl);
		if (typeof module.configureVerifiedRuntimeExecutableModuleUrls !== 'function') {
			throw new Error(
				'wasm-rust module must export configureVerifiedRuntimeExecutableModuleUrls'
			);
		}
		module.configureVerifiedRuntimeExecutableModuleUrls(
			bootstrap.moduleUrls,
			bootstrap.graphFingerprint
		);
		const factory =
			typeof module.createRustCompiler === 'function'
				? module.createRustCompiler
				: typeof module.default === 'function'
					? module.default
					: null;
		if (!factory) {
			throw new Error('wasm-rust module must export createRustCompiler or a default factory');
		}
		if (typeof module.executeBrowserRustArtifact !== 'function') {
			throw new Error('wasm-rust module must export executeBrowserRustArtifact');
		}
		return {
			createLocalBudget: module.createLocalRuntimeAssetDeliveryBudget,
			compiler: await factory({
				dependencies: { runtimeProfile: bootstrap.profile }
			}),
			createCompiler: (createRustcModuleService: RustcModuleServiceFactory) =>
				factory({
					dependencies: { runtimeProfile: bootstrap.profile, createRustcModuleService }
				}),
			executeBrowserRustArtifact: module.executeBrowserRustArtifact
		};
	})();
	return await compilerPromise;
}

async function loadDebugInstrumenter(url: string) {
	if (!url) {
		throw new Error('Rust debugging is not configured. Set runtimeAssets.rust.debugModuleUrl.');
	}
	if (loadedDebugModuleUrl === url && debugInstrumenterPromise) {
		return await debugInstrumenterPromise;
	}
	loadedDebugModuleUrl = url;
	debugInstrumenterPromise = (async () => {
		const module = (await import(/* @vite-ignore */ url)) as Partial<RustDebugInstrumenter>;
		if (
			typeof module.RUST_DEBUG_MARKER !== 'string' ||
			typeof module.instrumentRustDebugSource !== 'function'
		) {
			throw new Error(
				'Rust debug instrumenter must export RUST_DEBUG_MARKER and instrumentRustDebugSource.'
			);
		}
		return module as RustDebugInstrumenter;
	})().catch((error) => {
		if (loadedDebugModuleUrl === url) {
			loadedDebugModuleUrl = '';
			debugInstrumenterPromise = null;
		}
		throw error;
	});
	return await debugInstrumenterPromise;
}

function normalizedBreakpointSet(values: unknown) {
	return new Set(
		[...(Array.isArray(values) ? values : [])]
			.map((value) => Number(value))
			.filter((value) => Number.isInteger(value) && value > 0)
	);
}

function refreshRustDebugBreakpoints(state: RustDebugState, control: Int32Array) {
	const version = Atomics.load(control, 2);
	if (state.breakpointVersion === version) return;
	state.breakpointVersion = version;
	const count = Math.max(0, Math.min(Atomics.load(control, 3), control.length - 4));
	const next = new Set<number>();
	for (let index = 0; index < count; index += 1) {
		const line = Atomics.load(control, 4 + index);
		if (Number.isInteger(line) && line > 0) next.add(line);
	}
	state.breakpoints = next;
}

function readRustDebugCommand(control: Int32Array) {
	for (;;) {
		const sequence = Atomics.load(control, 0);
		const command = Atomics.exchange(control, 1, 0);
		if (command) return command;
		Atomics.wait(control, 0, sequence);
	}
}

function createRustDebugHost(options: {
	control: Int32Array | null;
	commands?: BrowserClangTraceCommands;
	breakpoints: unknown;
	pauseOnEntry: boolean;
	marker: string;
}) {
	const state: RustDebugState = {
		breakpointVersion: options.control ? Atomics.load(options.control, 2) : 0,
		breakpoints: options.commands?.breakpoints ?? normalizedBreakpointSet(options.breakpoints),
		pauseOnEntry: options.pauseOnEntry,
		stepMode: null,
		resumeSkip: null,
		nextDepth: null,
		nextLine: null,
		stepOutDepth: null,
		callStack: []
	};
	let stderrBuffer = '';
	const markerPrefix = `${options.marker}:`;

	const queuedMarkers: { line: number; name: string }[] = [];
	const handleMarker = (line: number, functionName: string) => {
		if (options.control) refreshRustDebugBreakpoints(state, options.control);
		const normalizedFunctionName = functionName || 'main';
		const currentFrame = state.callStack.at(-1);
		if (!currentFrame) {
			state.callStack.push({ functionName: normalizedFunctionName, line });
		} else if (currentFrame.functionName === normalizedFunctionName) {
			currentFrame.line = line;
		} else {
			let existingFrameIndex = -1;
			for (let index = state.callStack.length - 2; index >= 0; index -= 1) {
				if (state.callStack[index].functionName === normalizedFunctionName) {
					existingFrameIndex = index;
					break;
				}
			}
			if (existingFrameIndex >= 0) {
				state.callStack.length = existingFrameIndex + 1;
				state.callStack[existingFrameIndex].line = line;
			} else {
				state.callStack.push({ functionName: normalizedFunctionName, line });
			}
		}
		const depth = state.callStack.length;
		const skipKey = `${depth}:${normalizedFunctionName}:${line}`;
		if (state.resumeSkip === skipKey) return;
		if (state.resumeSkip) state.resumeSkip = null;

		let reason: DebugPauseReason | null = null;
		if (state.pauseOnEntry) {
			reason = 'entry';
		} else if (options.commands?.pauseRequested) {
			reason = 'pause';
		} else if (state.breakpoints.has(line)) {
			reason = 'breakpoint';
		} else if (state.stepMode === 'step') {
			reason = 'step';
		} else if (
			state.stepMode === 'next' &&
			state.nextDepth !== null &&
			depth <= state.nextDepth &&
			(depth !== state.nextDepth || line !== state.nextLine)
		) {
			reason = 'nextLine';
		} else if (
			state.stepMode === 'out' &&
			state.stepOutDepth !== null &&
			depth <= state.stepOutDepth
		) {
			reason = 'stepOut';
		}
		if (!reason) return;

		state.pauseOnEntry = false;
		state.stepMode = null;
		state.nextDepth = null;
		state.nextLine = null;
		state.stepOutDepth = null;
		const callStack = state.callStack.slice().reverse();
		postMessage({
			debugEvent: {
				type: 'pause',
				line,
				reason,
				locals: [],
				callStack
			}
		});
		const resume = (command: number) => {
			state.resumeSkip = skipKey;
			if (command === 2) state.stepMode = 'step';
			else if (command === 3) {
				state.stepMode = 'next';
				state.nextDepth = depth;
				state.nextLine = line;
			} else if (command === 4) {
				state.stepMode = 'out';
				state.stepOutDepth = Math.max(0, depth - 1);
			}
		};
		if (options.commands) {
			return options.commands
				.waitForResume(() => '?')
				.then((command) => {
					resume(
						command === 'stepInto'
							? 2
							: command === 'nextLine'
								? 3
								: command === 'stepOut'
									? 4
									: 1
					);
				});
		}
		if (options.control) resume(readRustDebugCommand(options.control));
	};

	const consumeLine = (line: string, hasNewline: boolean) => {
		if (line.startsWith(markerPrefix)) {
			const payload = line.slice(markerPrefix.length);
			const separator = payload.indexOf(':');
			if (separator >= 0) {
				const lineNumber = Math.max(1, Number(payload.slice(0, separator) || 1));
				const name = payload.slice(separator + 1) || 'main';
				if (options.commands) queuedMarkers.push({ line: lineNumber, name });
				else handleMarker(lineNumber, name);
			}
			return '';
		}
		return `${line}${hasNewline ? '\n' : ''}`;
	};

	return {
		afterStderrWrite() {
			if (!queuedMarkers.length) return;
			const pending = queuedMarkers.splice(0);
			return (async () => {
				for (const marker of pending) {
					const checkpoint = options.commands?.checkpoint();
					if (checkpoint) await checkpoint;
					const waiting = handleMarker(marker.line, marker.name);
					if (waiting) await waiting;
				}
			})();
		},
		handleStderr(chunk: string) {
			stderrBuffer += chunk;
			const parts = stderrBuffer.split('\n');
			stderrBuffer = parts.pop() || '';
			return parts.map((line) => consumeLine(line, true)).join('');
		},
		flush() {
			if (!stderrBuffer) return '';
			const chunk = consumeLine(stderrBuffer, false);
			stderrBuffer = '';
			return chunk;
		}
	};
}

self.onmessage = async (event: { data: any }) => {
	if (programInput.handleMessage(event.data)) return;
	if (event.data.control) {
		if (!activeTrace || event.data.runId !== activeTrace.runId) return;
		const commands = activeTrace.commands;
		switch (event.data.control) {
			case 'breakpoints':
				commands.setBreakpoints(event.data.lines);
				break;
			case 'pause':
				commands.pauseRequested = true;
				break;
			case 'resume':
				commands.dispatch(event.data.command);
				break;
		}
		return;
	}
	const {
		load,
		persistentCache,
		compilerUrl: nextCompilerUrl,
		runtimeProfile: nextRuntimeProfile,
		verifiedModuleUrls: nextVerifiedModuleUrls,
		executableGraphFingerprint: nextExecutableGraphFingerprint,
		debugModuleUrl: nextDebugModuleUrl,
		buffer,
		debugBuffer,
		code,
		prepare,
		args = [],
		stdin,
		targetTriple = 'wasm32-wasip1',
		optimizationProfile: requestedOptimizationProfile = 'interactive',
		log,
		debug = false,
		debugMode: requestedDebugMode,
		breakpoints = [],
		pauseOnEntry = false,
		limits: executionLimits
	} = event.data;
	const nextRustcModuleBroker: unknown = event.data.rustcModuleBroker;
	let rustcModuleBroker: MessagePort | undefined;
	let ownsExecution = false;
	try {
		if (nextRustcModuleBroker !== undefined) {
			if (
				typeof MessagePort === 'undefined' ||
				!(nextRustcModuleBroker instanceof MessagePort)
			) {
				throw new Error('Rust module broker must be a private MessagePort');
			}
			rustcModuleBroker = nextRustcModuleBroker;
		}
		if (load) {
			if (acceptedCompilerBootstrap) {
				throw new Error('wasm-rust application worker accepts exactly one bootstrap');
			}
			acceptedCompilerBootstrap = true;
			persistentCacheBaseline = resolveRuntimeAssetCacheOptions(persistentCache);
			compilerUrl = nextCompilerUrl;
			debugModuleUrl = nextDebugModuleUrl;
			runtimeProfile = nextRuntimeProfile || null;
			verifiedModuleUrls = nextVerifiedModuleUrls || null;
			executableGraphFingerprint = nextExecutableGraphFingerprint || '';
			if (log) {
				console.log(`[wasm-idle:rust-worker] load compilerUrl=${compilerUrl}`);
			}
			await loadCompiler(
				compilerUrl,
				runtimeProfile,
				verifiedModuleUrls,
				executableGraphFingerprint
			);
			postMessage({ load: true, ...(supportsJspi() ? { jspi: true } : {}) });
			return;
		}
		if (!acceptedCompilerBootstrap) {
			throw new Error('wasm-rust application worker must be bootstrapped before execution');
		}
		if (activeExecution) {
			throw new Error('wasm-rust application worker already has an active execution');
		}
		activeExecution = true;
		ownsExecution = true;
		const executionCache = resolveRuntimeAssetCacheOptions(
			persistentCacheBaseline,
			persistentCache
		);
		const assetCache = executionCache.enabled
			? createRuntimeAssetCacheBackend(executionCache)
			: undefined;

		const debugMode: RustWorkerDebugMode =
			requestedDebugMode === undefined ? (debug ? 'trace' : 'none') : requestedDebugMode;
		if (debugMode !== 'none' && debugMode !== 'trace' && debugMode !== 'lldb') {
			throw new Error(`Unsupported Rust debug mode: ${String(debugMode)}`);
		}
		const optimizationProfile =
			debugMode === 'none' ? requestedOptimizationProfile : 'interactive';
		const nonDebugResourceLimits =
			debugMode === 'none' ? snapshotRustNonDebugResourceLimits(executionLimits) : undefined;
		const debugBufferRust = debugBuffer ? new Int32Array(debugBuffer) : null;
		if (debugMode === 'trace' && event.data.runId !== undefined && supportsJspi()) {
			activeTrace = { runId: event.data.runId, commands: new BrowserClangTraceCommands() };
			activeTrace.commands.setBreakpoints(breakpoints);
		}
		if (
			debugMode === 'trace' &&
			!activeTrace &&
			(!debugBufferRust || !isSharedBufferBackedView(debugBufferRust))
		) {
			postMessage({ error: 'Rust debugging requires SharedArrayBuffer.' });
			return;
		}
		const runtime = await loadCompiler(compilerUrl);
		let debugInstrumenter: RustDebugInstrumenter | null = null;
		if (debugMode === 'trace') {
			postMessage({
				progress: {
					stage: 'load-debug-instrumenter',
					percent: 1,
					message: 'Loading Rust debugger'
				}
			});
			debugInstrumenter = await loadDebugInstrumenter(debugModuleUrl);
			postMessage({
				progress: {
					stage: 'load-debug-instrumenter',
					percent: 3,
					message: 'Rust debugger loaded'
				}
			});
		}
		const compileCode = debugInstrumenter
			? debugInstrumenter.instrumentRustDebugSource(code)
			: code;
		const compileCacheKey = [
			executableGraphFingerprint,
			debugMode,
			optimizationProfile,
			targetTriple,
			...(nonDebugResourceLimits
				? [String(nonDebugResourceLimits.maxAssetDeliveryBytes)]
				: []),
			compileCode
		].join('\n');
		if (!compiledArtifact || compiledCacheKey !== compileCacheKey) {
			const createBudget =
				typeof SharedArrayBuffer === 'undefined' && runtime.createLocalBudget
					? runtime.createLocalBudget
					: createRuntimeAssetDeliveryBudget;
			const assetDeliveryBudget = nonDebugResourceLimits
				? createBudget(nonDebugResourceLimits.maxAssetDeliveryBytes)
				: undefined;
			if (log) {
				console.log(
					`[wasm-idle:rust-worker] compile start prepare=${String(prepare)} target=${targetTriple} bytes=${compileCode.length}`
				);
			}
			const moduleBroker = rustcModuleBroker;
			const compiler = moduleBroker
				? await runtime.createCompiler(() => {
						if (!ownsExecution) throw new Error('Rust module service run expired');
						const channel = new MessageChannel();
						try {
							moduleBroker.postMessage(
								{ type: 'rustc-module-service', port: channel.port1 },
								[channel.port1]
							);
						} catch (error) {
							channel.port1.close();
							channel.port2.close();
							throw error;
						}
						return { port: channel.port2, close: () => channel.port2.close() };
					})
				: runtime.compiler;
			const result = await compiler.compile({
				...(assetCache ? { assetCache } : {}),
				code: compileCode,
				debugMode,
				optimizationProfile,
				...(nonDebugResourceLimits
					? {
							workerLimits: nonDebugResourceLimits.compilerLimits,
							assetDeliveryBudget
						}
					: {}),
				edition: '2024',
				crateType: 'bin',
				targetTriple,
				prepare,
				log,
				onProgress(progress: unknown) {
					postMessage({ progress });
				}
			});
			if (log) {
				console.log(
					`[wasm-idle:rust-worker] compile settled success=${String(result.success)} hasWasm=${String(Boolean(result.artifact?.wasm))} stdout=${String(Boolean(result.stdout))} stderr=${String(Boolean(result.stderr))}`
				);
			}
			for (const diagnostic of result.diagnostics || []) {
				postMessage({ diagnostic });
			}
			if (result.stdout) postMessage({ output: result.stdout });
			if (!result.success) {
				throw new Error(
					result.stderr ||
						result.diagnostics
							?.map((diagnostic: any) => diagnostic.message)
							.join('\n') ||
						'Rust compilation failed'
				);
			}
			if (result.stderr) postMessage({ output: result.stderr });
			if (!result.artifact?.wasm) {
				throw new Error('wasm-rust did not return a wasm artifact');
			}
			compiledArtifact = result.artifact;
			compiledCacheKey = compileCacheKey;
			compiledAssetDeliveryBudget = assetDeliveryBudget || null;
			if (log) {
				console.log(
					`[wasm-idle:rust-worker] cached artifact target=${compiledArtifact.targetTriple} format=${compiledArtifact.format}`
				);
			}
		}

		if (prepare) {
			if (log) {
				console.log('[wasm-idle:rust-worker] prepare complete');
			}
			postMessage({ results: true });
			return;
		}

		if (debugMode === 'lldb') {
			if (
				compiledArtifact.targetTriple !== 'wasm32-wasip1' ||
				compiledArtifact.format !== 'core-wasm'
			) {
				throw new Error('wasm-rust LLDB artifact must be wasm32-wasip1 core-wasm');
			}
			const descriptor = compiledArtifact.debug;
			if (
				!descriptor ||
				typeof descriptor !== 'object' ||
				descriptor.kind !== 'dwarf' ||
				descriptor.sourceRoot !== '/workspace'
			) {
				throw new Error('wasm-rust did not return an LLDB DWARF descriptor');
			}
			if (
				typeof descriptor.moduleSha256 !== 'string' ||
				!lowercaseSha256Pattern.test(descriptor.moduleSha256)
			) {
				throw new Error('wasm-rust LLDB descriptor has an invalid module SHA-256');
			}
			if (
				!Array.isArray(descriptor.files) ||
				descriptor.files.length !== 1 ||
				!descriptor.files[0] ||
				typeof descriptor.files[0] !== 'object' ||
				descriptor.files[0].path !== '/workspace/main.rs'
			) {
				throw new Error(
					'wasm-rust LLDB descriptor must contain exactly one /workspace/main.rs source'
				);
			}
			const sourceDescriptor = descriptor.files[0];
			if (
				typeof sourceDescriptor.contentSha256 !== 'string' ||
				!lowercaseSha256Pattern.test(sourceDescriptor.contentSha256)
			) {
				throw new Error(
					'wasm-rust LLDB descriptor has an invalid /workspace/main.rs SHA-256'
				);
			}
			const compiler = descriptor.compiler;
			if (
				!compiler ||
				typeof compiler !== 'object' ||
				compiler.name !== 'rustc' ||
				[
					'version',
					'revision',
					'llvmVersion',
					'llvmRevision',
					'runtimeVersion',
					'hostTriple'
				].some(
					(field) =>
						typeof compiler[field] !== 'string' || compiler[field].trim().length === 0
				)
			) {
				throw new Error(
					'wasm-rust LLDB descriptor requires complete rustc compiler provenance'
				);
			}
			const artifactBytes =
				compiledArtifact.wasm instanceof Uint8Array
					? compiledArtifact.wasm
					: new Uint8Array(compiledArtifact.wasm);
			postMessage({
				lldbArtifact: {
					bytes: new Uint8Array(artifactBytes),
					descriptor,
					sources: [
						{
							path: '/workspace/main.rs',
							content: code,
							contentSha256: sourceDescriptor.contentSha256
						}
					]
				}
			});
			return;
		}

		postMessage({ runtimePhase: 'run' });
		if (log) {
			console.log(
				`[wasm-idle:rust-worker] runtime start target=${compiledArtifact.targetTriple} format=${compiledArtifact.format}`
			);
		}
		const rustDebugHost =
			debugMode === 'trace' && (activeTrace || debugBufferRust) && debugInstrumenter
				? createRustDebugHost({
						control: debugBufferRust,
						commands: activeTrace?.commands,
						breakpoints,
						pauseOnEntry: !!pauseOnEntry,
						marker: debugInstrumenter.RUST_DEBUG_MARKER
					})
				: null;
		const readInput =
			stdin === '' ? () => null : programInput.forRun(stdin, buffer, event.data.runId);
		const logInput = (chunk: string | null) => {
			if (log) {
				console.log(
					chunk === null
						? '[wasm-idle:rust-stdin] fd_read(bytes=0, eof=true)'
						: `[wasm-idle:rust-stdin] fd_fill(bytes=${new TextEncoder().encode(chunk).byteLength}, text=${JSON.stringify(chunk)})`
				);
			}
			return chunk;
		};
		const execution = await runtime.executeBrowserRustArtifact(
			compiledArtifact,
			runtimeBaseUrl,
			{
				...(debugMode === 'none' && compiledAssetDeliveryBudget
					? { assetDeliveryBudget: compiledAssetDeliveryBudget }
					: {}),
				...(activeTrace && rustDebugHost
					? { afterStderrWrite: rustDebugHost.afterStderrWrite }
					: {}),
				args,
				env: {
					USER: 'jungol'
				},
				stdin: () => {
					const input = readInput();
					return input instanceof Promise ? input.then(logInput) : logInput(input);
				},
				stdout: (output) => {
					if (output) {
						postMessage({ output });
					}
				},
				stderr: (output) => {
					const visibleOutput = rustDebugHost
						? rustDebugHost.handleStderr(output)
						: output;
					if (visibleOutput) postMessage({ output: visibleOutput });
				}
			}
		);
		const flushedDebugOutput = rustDebugHost?.flush();
		if (flushedDebugOutput) postMessage({ output: flushedDebugOutput });
		if (log) {
			console.log(
				`[wasm-idle:rust-worker] wasi run complete exitCode=${String(execution.exitCode)}`
			);
		}
		if (execution.exitCode !== 0) {
			throw new Error(
				execution.stderr
					? `Rust program exited with code ${execution.exitCode}\n${execution.stderr}`
					: `Rust program exited with code ${execution.exitCode}`
			);
		}
		postMessage({ results: true });
	} catch (error: any) {
		if (log) {
			console.error('[wasm-idle:rust-worker] failed', error);
		}
		const errorMessage = String(error?.message || error);
		const maxErrorBytes =
			Number.isSafeInteger(executionLimits?.maxOutputBytes) &&
			executionLimits.maxOutputBytes > 0
				? executionLimits.maxOutputBytes
				: 1024 * 1024;
		postMessage({
			error:
				new TextEncoder().encode(errorMessage).byteLength <= maxErrorBytes
					? errorMessage
					: `Rust worker error exceeded ${maxErrorBytes} bytes`
		});
	} finally {
		if (ownsExecution) {
			activeTrace = undefined;
			activeExecution = false;
			ownsExecution = false;
		}
		rustcModuleBroker?.close();
	}
};
