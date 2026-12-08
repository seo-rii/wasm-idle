import { closeSyncChannel, createSyncChannel, writeSyncChannel } from './syncWorkerChannel';
import { bashPrivateProfile } from './bashPrivateProfile';
import { WASM_BASH_RUNTIME_PROFILE } from './wasmBashVersion';
import { fetchPinnedRuntimeAsset } from '@wasm-idle/core';
import type { PrivateBashImage } from './bashWorkerProtocol';
import type { WorkspaceFile } from '@wasm-idle/core';
import {
	resolveBashRuntimeAssetConfig,
	type PlaygroundRuntimeAssets
} from '$lib/playground/assets';
import type { CompilerDiagnostic, SandboxExecutionOptions } from '$lib/playground/options';
import type { Sandbox, SandboxProgress } from '$lib/playground/sandbox';
import {
	BASH_WORKER_PROTOCOL_VERSION,
	isBashWorkerToHostMessage,
	type BashHostToWorkerMessage,
	type BashSerializedError,
	type BashWorkerToHostMessage
} from '$lib/playground/bashWorkerProtocol';
import { reportWorkerProgress } from '$lib/playground/workerProgress';
import {
	AssetTooLargeError,
	AssetIntegrityError,
	AssetNotFoundError,
	BusyError,
	CancelledError,
	CompileError,
	DEFAULT_WORKSPACE_LIMITS,
	DiagnosticLimitError,
	OutputLimitError,
	ProtocolError,
	ResourceLimitError,
	RuntimeConfigurationError,
	RuntimeExecutionError,
	TimeoutError,
	UnsupportedBrowserFeatureError,
	UnsupportedLanguageError,
	WasmIdleError,
	WorkerStartupError,
	preflightBashRuntimeAssets,
	resolveExecutionLimits,
	resolveRuntimeAssetCacheOptions,
	validateExecutionWorkspace,
	type BashRuntimePreflightPayload,
	type ExecutionLimits,
	type RuntimeAssetCacheOptions,
	type RuntimePhase,
	type WorkspaceLimits
} from '@wasm-idle/core';

type ResolvedBashConfig = {
	privateProfile: boolean;
	baseUrl: string;
	manifestUrl: string;
	moduleUrl: string;
	wasmerWasmUrl: string;
	webcUrl: string;
	preflightKey: string;
	preflightProfile: ReturnType<typeof resolveBashRuntimeAssetConfig>['preflightProfile'];
	identity: string;
	limits: ExecutionLimits;
};

type BashOwnedDelivery = {
	identity: string;
	payload: BashRuntimePreflightPayload | PrivateBashImage | null;
	sessionId: number;
	state: 'available' | 'consumed' | 'retired';
	transferables: ArrayBuffer[];
};

type BashWorkerHandle = {
	jspi?: boolean;
	identity: string;
	ready: boolean;
	retired: boolean;
	sessionId: number;
	worker: Worker;
};

type BashRunRequest = {
	activePath: string;
	code: string;
	limits: ExecutionLimits;
	log: boolean;
	programArgs: string[];
	stdin?: string;
	workspaceFiles: WorkspaceFile[];
	workspaceLimits: WorkspaceLimits;
};

type BashOperation = {
	stdinChannel?: string;
	persistentCache?: RuntimeAssetCacheOptions;
	config: ResolvedBashConfig | null;
	decoders: Readonly<{
		stderr: TextDecoder;
		stdout: TextDecoder;
	}>;
	handle: BashWorkerHandle | null;
	kind: 'load' | 'run';
	onAbort?: () => void;
	preflightController?: AbortController;
	delivery?: BashOwnedDelivery;
	outputBytes: number;
	progress?: SandboxProgress;
	executionReady: boolean;
	reject: (reason?: unknown) => void;
	requestId: number;
	resolve: (value?: boolean | string | void) => void;
	runRequest?: BashRunRequest;
	settled: boolean;
	started: boolean;
	signal?: AbortSignal;
	stage: 'startup' | 'execute';
	stdinReady: boolean;
	timeout?: ReturnType<typeof setTimeout>;
	token: symbol;
};

const MAX_TIMER_DELAY_MS = 2_147_483_647;
const textEncoder = new TextEncoder();

const abortReason = (signal: AbortSignal, phase: BashOperation['stage']) =>
	signal.reason !== undefined
		? signal.reason
		: new DOMException(
				phase === 'startup' ? 'Bash runtime startup aborted' : 'Bash execution aborted',
				'AbortError'
			);

const createBashConfigIdentity = (preflightKey: string, limits: ExecutionLimits) =>
	JSON.stringify([
		preflightKey,
		{
			maxAssetBytes: limits.maxAssetBytes,
			maxWasmMemoryBytes: limits.maxWasmMemoryBytes,
			maxWorkers: limits.maxWorkers,
			maxThreads: limits.maxThreads
		}
	]);

class Bash implements Sandbox {
	output?: (data: string) => void;
	oncompilerdiagnostic?: (diagnostic: CompilerDiagnostic) => void;
	webcUrl = '';
	pendingInput: string[] = [];
	pendingEof = false;
	begin = 0;
	elapse = 0;
	uid = 0;
	exit = true;
	private activeOperation: BashOperation | null = null;
	private readyWorker: BashWorkerHandle | null = null;
	private loadedConfig: ResolvedBashConfig | null = null;
	private persistentCache?: RuntimeAssetCacheOptions;
	private requestUid = 0;
	private sessionUid = 0;
	private disposed = false;
	private disposePromise: Promise<void> | null = null;
	private readonly disposeCancellation = new CancelledError('Bash sandbox disposed', {
		phase: 'dispose',
		runtimeId: 'BASH',
		recoverable: false
	});

	load(
		runtimeAssets: string | PlaygroundRuntimeAssets = '',
		_code = '',
		log = true,
		_args: string[] = [],
		options: SandboxExecutionOptions<WorkspaceFile> = {},
		progress?: SandboxProgress
	): Promise<void> {
		if (this.disposed) {
			return Promise.reject(
				new RuntimeConfigurationError('Bash sandbox is disposed', {
					phase: 'dispose',
					runtimeId: 'BASH'
				})
			);
		}
		if (this.activeOperation) {
			return Promise.reject(
				new BusyError('Bash runtime already has an active operation', {
					phase: this.activeOperation.stage,
					runtimeId: 'BASH'
				})
			);
		}

		let resolvePromise!: () => void;
		let rejectPromise!: (reason?: unknown) => void;
		const promise = new Promise<void>((resolve, reject) => {
			resolvePromise = resolve;
			rejectPromise = reject;
		});
		const operation: BashOperation = {
			config: null,
			decoders: {
				stderr: new TextDecoder('utf-8', { ignoreBOM: true }),
				stdout: new TextDecoder('utf-8', { ignoreBOM: true })
			},
			handle: null,
			kind: 'load',
			outputBytes: 0,
			progress,
			executionReady: false,
			reject: rejectPromise,
			requestId: 0,
			resolve: () => resolvePromise(),
			settled: false,
			started: false,
			stage: 'startup',
			stdinReady: false,
			token: Symbol('bash-load')
		};
		this.activeOperation = operation;

		try {
			const signal = options.signal;
			this.requireActive(operation);
			if (signal?.aborted) throw abortReason(signal, 'startup');
			const limits = resolveExecutionLimits(options.limits);
			this.requireActive(operation);

			const currentUrl = typeof window !== 'undefined' ? window.location.href : '';
			const resolved = resolveBashRuntimeAssetConfig(runtimeAssets, currentUrl);
			this.requireActive(operation);
			this.persistentCache =
				typeof runtimeAssets === 'string' ? undefined : runtimeAssets.persistentCache;
			operation.persistentCache = resolveRuntimeAssetCacheOptions(
				this.persistentCache,
				options.persistentCache
			);
			const config: ResolvedBashConfig = {
				...resolved,
				privateProfile:
					globalThis.crossOriginIsolated === false &&
					resolved.manifestFingerprint ===
						WASM_BASH_RUNTIME_PROFILE.manifestFingerprint &&
					resolved.moduleUrl ===
						`${resolved.baseUrl}sdk/index.mjs.bin?v=${resolved.preflightProfile.sdkJavaScriptReceipt.sha256}` &&
					resolved.webcUrl ===
						`${resolved.baseUrl}bash.webc.gz.bin?v=${resolved.preflightProfile.webcReceipt.sha256}` &&
					resolved.wasmerWasmUrl ===
						`${resolved.baseUrl}sdk/wasmer_js_bg.wasm.gz.bin?v=${resolved.preflightProfile.wasmerWasmReceipt.sha256}` &&
					resolved.manifestUrl ===
						`${resolved.baseUrl}runtime-manifest.v2.json?v=${resolved.manifestFingerprint}`,
				identity: createBashConfigIdentity(resolved.preflightKey, limits),
				limits
			};
			operation.config = config;
			operation.signal = signal;
			this.bindAbort(operation);
			this.requireActive(operation);

			if (this.readyWorker?.ready && this.readyWorker.identity === config.identity) {
				progress?.set?.(1, 'Bash runtime ready');
				this.requireActive(operation);
				this.loadedConfig = config;
				this.webcUrl = config.webcUrl;
				this.finishOperation(operation);
				return promise;
			}

			this.bindTimeout(
				operation,
				Math.min(MAX_TIMER_DELAY_MS, limits.assetTimeoutMs + limits.startupTimeoutMs)
			);
			this.requireActive(operation);
			void this.createWorker(operation)
				.then((handle) => {
					if (!this.isActive(operation)) {
						this.retireWorker(handle);
						return;
					}
					this.dispatchLoad(operation, handle, log);
				})
				.catch(() => undefined);
		} catch (error) {
			this.failOperation(operation, error, false);
		}
		return promise;
	}

	run(
		code: string,
		prepare: boolean,
		log = true,
		progress?: SandboxProgress,
		args: string[] = [],
		options: SandboxExecutionOptions<WorkspaceFile> = {}
	): Promise<boolean | string> {
		if (this.disposed) {
			return Promise.reject(
				new RuntimeConfigurationError('Bash sandbox is disposed', {
					phase: 'dispose',
					runtimeId: 'BASH'
				})
			);
		}
		if (this.activeOperation) {
			return Promise.reject(
				new BusyError('Bash runtime already has an active operation', {
					phase: this.activeOperation.stage,
					runtimeId: 'BASH'
				})
			);
		}
		if (prepare) return Promise.resolve(true);
		if (!this.loadedConfig) return Promise.reject(new Error('Bash runtime is not loaded'));

		let resolvePromise!: (value: boolean | string) => void;
		let rejectPromise!: (reason?: unknown) => void;
		const promise = new Promise<boolean | string>((resolve, reject) => {
			resolvePromise = resolve;
			rejectPromise = reject;
		});
		const operation: BashOperation = {
			config: this.loadedConfig,
			decoders: {
				stderr: new TextDecoder('utf-8', { ignoreBOM: true }),
				stdout: new TextDecoder('utf-8', { ignoreBOM: true })
			},
			handle: null,
			kind: 'run',
			outputBytes: 0,
			progress,
			executionReady: false,
			reject: rejectPromise,
			requestId: 0,
			resolve: (value) => resolvePromise(value as boolean | string),
			settled: false,
			started: false,
			stage: this.readyWorker ? 'execute' : 'startup',
			stdinReady: false,
			token: Symbol('bash-run')
		};
		this.activeOperation = operation;

		try {
			const signal = options.signal;
			this.requireActive(operation);
			if (signal?.aborted) throw abortReason(signal, operation.stage);
			operation.persistentCache = resolveRuntimeAssetCacheOptions(
				this.persistentCache,
				options.persistentCache
			);
			const limits = resolveExecutionLimits(options.limits);
			this.requireActive(operation);
			if (!this.readyWorker) {
				const loadedConfig = this.requireConfig(operation);
				const startupLimits: ExecutionLimits = {
					...limits,
					assetTimeoutMs: Math.min(
						loadedConfig.limits.assetTimeoutMs,
						limits.assetTimeoutMs
					),
					maxAssetBytes: Math.min(
						loadedConfig.limits.maxAssetBytes,
						limits.maxAssetBytes
					),
					maxThreads: Math.min(loadedConfig.limits.maxThreads, limits.maxThreads),
					maxWasmMemoryBytes: Math.min(
						loadedConfig.limits.maxWasmMemoryBytes,
						limits.maxWasmMemoryBytes
					),
					maxWorkers: Math.min(loadedConfig.limits.maxWorkers, limits.maxWorkers),
					startupTimeoutMs: Math.min(
						loadedConfig.limits.startupTimeoutMs,
						limits.startupTimeoutMs
					)
				};
				operation.config = {
					...loadedConfig,
					identity: createBashConfigIdentity(loadedConfig.preflightKey, startupLimits),
					limits: startupLimits
				};
			}
			const programArgsSource = options.programArgs ?? args;
			if (!Array.isArray(programArgsSource)) {
				throw new TypeError('Bash program arguments must be an array');
			}
			const programArgs = [...programArgsSource];
			const workspaceFilesSource = options.workspaceFiles ?? [];
			if (!Array.isArray(workspaceFilesSource)) {
				throw new TypeError('Bash workspace files must be an array');
			}
			const workspaceFiles = workspaceFilesSource.map((file) => ({
				path: file.path,
				content: file.content
			}));
			const activePath = options.activePath ?? 'main.sh';
			const workspaceLimitSource = options.workspaceLimits ?? {};
			const workspaceLimits: WorkspaceLimits = {
				maxFiles: workspaceLimitSource.maxFiles ?? DEFAULT_WORKSPACE_LIMITS.maxFiles,
				maxFileBytes: Math.min(
					workspaceLimitSource.maxFileBytes ?? DEFAULT_WORKSPACE_LIMITS.maxFileBytes,
					limits.maxWorkspaceBytes
				),
				maxTotalBytes: Math.min(
					workspaceLimitSource.maxTotalBytes ?? DEFAULT_WORKSPACE_LIMITS.maxTotalBytes,
					limits.maxWorkspaceBytes
				),
				maxPathBytes:
					workspaceLimitSource.maxPathBytes ?? DEFAULT_WORKSPACE_LIMITS.maxPathBytes,
				caseSensitive:
					workspaceLimitSource.caseSensitive ?? DEFAULT_WORKSPACE_LIMITS.caseSensitive
			};
			const workspace = validateExecutionWorkspace(
				code,
				workspaceFiles,
				activePath,
				workspaceLimits
			);
			this.requireActive(operation);
			const stdin = options.stdin;
			this.requireActive(operation);
			operation.signal = signal;
			operation.runRequest = {
				activePath: workspace.activePath ?? 'main.sh',
				code,
				limits,
				log,
				programArgs,
				stdin,
				workspaceFiles: workspace.workspaceFiles,
				workspaceLimits
			};
			this.bindAbort(operation);
			this.requireActive(operation);
			const needsStartup = !this.readyWorker;
			const startupConfig = this.requireConfig(operation);
			const timeoutMs = Math.min(
				MAX_TIMER_DELAY_MS,
				limits.compileTimeoutMs +
					limits.runTimeoutMs +
					(needsStartup
						? startupConfig.limits.assetTimeoutMs +
							startupConfig.limits.startupTimeoutMs
						: 0)
			);
			this.bindTimeout(operation, timeoutMs);
			this.requireActive(operation);
			operation.started = true;
			this.begin = Date.now();
			this.exit = false;
			if (stdin !== undefined) {
				this.pendingInput = [];
				this.pendingEof = false;
			}

			if (this.readyWorker) {
				operation.handle = this.readyWorker;
				operation.stage = 'execute';
				this.dispatchRun(operation, this.readyWorker);
			} else {
				void this.createWorker(operation)
					.then((handle) => {
						if (!this.isActive(operation)) {
							this.retireWorker(handle);
							return;
						}
						this.dispatchLoad(operation, handle, false);
					})
					.catch(() => undefined);
			}
		} catch (error) {
			this.failOperation(operation, error, false);
		}
		return promise;
	}

	write(input: string) {
		if (this.disposed) return;
		this.pendingInput.push(input);
		this.pendingEof = false;
		const operation = this.activeOperation;
		if (operation?.kind === 'run' && operation.stdinReady) this.flushStdin(operation);
	}

	eof() {
		if (this.disposed) return;
		this.pendingEof = true;
		const operation = this.activeOperation;
		if (operation?.kind === 'run' && operation.stdinReady) this.flushStdin(operation);
	}

	kill() {
		this.terminate();
	}

	terminate(reason: unknown = 'Process terminated') {
		if (this.disposed) return;
		const operation = this.activeOperation;
		if (operation) {
			this.failOperation(operation, reason, true);
			return;
		}
		const readyWorker = this.readyWorker;
		if (readyWorker) this.retireWorker(readyWorker);
		this.pendingInput = [];
		this.pendingEof = false;
		this.exit = true;
	}

	async clear() {
		if (this.disposed) return;
		this.terminate();
		const readyWorker = this.readyWorker;
		if (readyWorker) this.retireWorker(readyWorker);
		this.pendingInput = [];
		this.pendingEof = false;
		this.loadedConfig = null;
		this.webcUrl = '';
	}

	dispose() {
		if (this.disposePromise) return this.disposePromise;
		this.disposed = true;
		this.disposePromise = Promise.resolve();

		const operation = this.activeOperation;
		const readyWorker = this.readyWorker;
		this.readyWorker = null;
		this.loadedConfig = null;
		this.webcUrl = '';
		this.output = undefined;
		this.oncompilerdiagnostic = undefined;
		this.pendingInput = [];
		this.pendingEof = false;
		if (operation) this.failOperation(operation, this.disposeCancellation, true);
		if (readyWorker) this.retireWorker(readyWorker);
		this.exit = true;
		return this.disposePromise;
	}

	private isActive(operation: BashOperation) {
		return this.activeOperation?.token === operation.token && !operation.settled;
	}

	private requireActive(operation: BashOperation) {
		if (!this.isActive(operation)) throw new Error('Bash operation was superseded');
	}

	private requireConfig(operation: BashOperation) {
		if (!operation.config) {
			throw new RuntimeConfigurationError('Bash operation has no runtime configuration', {
				phase: 'startup',
				runtimeId: 'BASH'
			});
		}
		return operation.config;
	}

	private retireDelivery(operation: BashOperation) {
		const delivery = operation.delivery;
		if (!delivery || delivery.state === 'retired') return;
		delivery.state = 'retired';
		delivery.payload = null;
		delivery.transferables.length = 0;
		operation.delivery = undefined;
	}

	private bindAbort(operation: BashOperation) {
		const signal = operation.signal;
		if (!signal) return;
		const onAbort = () => {
			if (!this.isActive(operation)) return;
			let reason: unknown;
			try {
				reason = abortReason(signal, operation.stage);
			} catch (error) {
				reason = error;
			}
			if (this.isActive(operation)) this.failOperation(operation, reason, true);
		};
		operation.onAbort = onAbort;
		try {
			signal.addEventListener('abort', onAbort, { once: true });
			if (signal.aborted) onAbort();
		} catch (error) {
			if (this.isActive(operation)) this.failOperation(operation, error, true);
		}
	}

	private bindTimeout(operation: BashOperation, timeoutMs: number) {
		try {
			operation.timeout = setTimeout(() => {
				if (!this.isActive(operation)) return;
				const phase: RuntimePhase = operation.stage === 'startup' ? 'startup' : 'execute';
				this.failOperation(
					operation,
					new TimeoutError(`Bash ${operation.stage} timed out after ${timeoutMs} ms`, {
						phase,
						runtimeId: 'BASH',
						timeoutMs
					}),
					true
				);
			}, timeoutMs);
		} catch (error) {
			this.failOperation(operation, error, false);
		}
	}

	private cleanupOperation(operation: BashOperation) {
		if (operation.stdinChannel) closeSyncChannel(operation.stdinChannel);
		if (operation.timeout !== undefined) {
			try {
				clearTimeout(operation.timeout);
			} catch {
				// Timer cleanup must not replace the operation result.
			}
			operation.timeout = undefined;
		}
		if (operation.signal && operation.onAbort) {
			try {
				operation.signal.removeEventListener('abort', operation.onAbort);
			} catch {
				// Listener cleanup must not replace the operation result.
			}
			operation.onAbort = undefined;
		}
	}

	private finishOperation(operation: BashOperation, value?: boolean | string | void) {
		if (!this.isActive(operation)) return;
		operation.settled = true;
		this.activeOperation = null;
		this.cleanupOperation(operation);
		operation.preflightController = undefined;
		this.retireDelivery(operation);
		if (operation.kind === 'run') {
			if (operation.runRequest?.stdin !== undefined) {
				this.pendingInput = [];
				this.pendingEof = false;
			}
			this.elapse = Date.now() - this.begin;
			this.exit = true;
		}
		operation.resolve(value);
	}

	private failOperation(operation: BashOperation, reason: unknown, retireHandle: boolean) {
		if (!this.isActive(operation)) return;
		operation.settled = true;
		this.activeOperation = null;
		this.cleanupOperation(operation);
		try {
			operation.preflightController?.abort(reason);
		} catch {
			// Preserve the original failure.
		}
		operation.preflightController = undefined;
		this.retireDelivery(operation);
		if (retireHandle && operation.handle) this.retireWorker(operation.handle);
		if (operation.kind === 'run' && operation.started) {
			this.pendingInput = [];
			this.pendingEof = false;
			this.elapse = Date.now() - this.begin;
			this.exit = true;
		}
		operation.reject(reason);
	}

	private async createWorker(operation: BashOperation) {
		const config = this.requireConfig(operation);
		const preflightController = new AbortController();
		operation.preflightController = preflightController;
		const loadedByAsset = new Map<string, number>();
		const deliveryTotal =
			config.preflightProfile.manifestReceipt.bytes! +
			config.preflightProfile.sdkJavaScriptReceipt.bytes! +
			config.preflightProfile.wasmerWasmReceipt.bytes! +
			config.preflightProfile.webcReceipt.bytes!;
		let payload: BashRuntimePreflightPayload | PrivateBashImage | null = null;
		try {
			if (config.privateProfile) {
				const base = new URL('../wasm-bash-private/', config.baseUrl);
				const read = (
					receipt: (typeof bashPrivateProfile)[keyof typeof bashPrivateProfile]
				) => {
					if (receipt.uncompressedBytes > config.limits.maxAssetBytes)
						throw new AssetTooLargeError('GNU Bash image exceeds the asset budget', {
							limit: config.limits.maxAssetBytes,
							actual: receipt.uncompressedBytes,
							runtimeId: 'BASH'
						});
					return fetchPinnedRuntimeAsset({
						url: new URL(receipt.filename + '?v=' + receipt.sha256, base).href,
						receipt,
						persistentCache: operation.persistentCache,
						signal: preflightController.signal,
						maxAssetBytes: config.limits.maxAssetBytes
					});
				};
				const [glue, wasm] = await Promise.all([
					read(bashPrivateProfile.glue),
					read(bashPrivateProfile.wasm)
				]);
				payload = Object.freeze({ glue, wasm });
			} else
				payload = await preflightBashRuntimeAssets({
					baseUrl: config.baseUrl,
					manifestUrl: config.manifestUrl,
					sdkJavaScriptUrl: config.moduleUrl,
					wasmerWasmUrl: config.wasmerWasmUrl,
					webcUrl: config.webcUrl,
					profile: config.preflightProfile,
					limits: config.limits,
					persistentCache: operation.persistentCache,
					signal: preflightController.signal,
					reportProgress: ({ assetKey, loadedBytes }) => {
						loadedByAsset.set(assetKey, loadedBytes);
						let totalLoaded = 0;
						for (const loaded of loadedByAsset.values()) totalLoaded += loaded;
						operation.progress?.set?.(
							Math.min(0.75, (totalLoaded / deliveryTotal) * 0.75),
							`Verifying Bash ${assetKey}`
						);
					},
					reportDecompressionProgress: (asset, loadedBytes, totalBytes) => {
						operation.progress?.set?.(
							0.75 + Math.min(0.2, (loadedBytes / totalBytes) * 0.2),
							`Decompressing Bash ${asset}`
						);
					}
				});
		} catch (error) {
			this.failOperation(operation, error, false);
			throw error;
		} finally {
			operation.preflightController = undefined;
		}
		if (!this.isActive(operation)) {
			payload = null;
			throw new Error('Bash operation was cancelled');
		}
		let WorkerConstructor: new () => Worker;
		try {
			WorkerConstructor = config.privateProfile
				? (await import('$lib/playground/worker/bashPrivate?worker')).default
				: (await import('$lib/playground/worker/bash?worker')).default;
		} catch (cause) {
			const error = new WorkerStartupError('Failed to load the Bash outer worker module', {
				cause,
				runtimeId: 'BASH'
			});
			this.failOperation(operation, error, false);
			payload = null;
			throw error;
		}
		if (!this.isActive(operation)) {
			payload = null;
			throw new Error('Bash operation was cancelled');
		}

		let worker: Worker;
		try {
			worker = new WorkerConstructor();
		} catch (cause) {
			const error = new WorkerStartupError('Failed to start the Bash outer worker', {
				cause,
				runtimeId: 'BASH'
			});
			this.failOperation(operation, error, false);
			payload = null;
			throw error;
		}
		const sessionId = ++this.sessionUid;
		if (!Object.isFrozen(payload)) {
			try {
				worker.terminate();
			} catch {
				// Preserve the ownership contract failure.
			}
			const error = new ProtocolError('Bash preflight payload must be frozen', {
				runtimeId: 'BASH'
			});
			this.failOperation(operation, error, false);
			payload = null;
			throw error;
		}
		const transferables: ArrayBuffer[] = [];
		const uniqueBuffers = new Set<ArrayBuffer>();
		for (const bytes of 'glue' in payload
			? [payload.glue, payload.wasm]
			: [
					payload.manifestBytes,
					payload.sdkJavaScriptBytes,
					payload.wasmerWasmBytes,
					payload.webcBytes
				]) {
			const buffer = bytes.buffer;
			if (
				bytes.byteLength <= 0 ||
				bytes.byteOffset !== 0 ||
				bytes.byteLength !== buffer.byteLength ||
				Object.prototype.toString.call(buffer) !== '[object ArrayBuffer]' ||
				(typeof SharedArrayBuffer === 'function' && buffer instanceof SharedArrayBuffer) ||
				uniqueBuffers.has(buffer as ArrayBuffer)
			) {
				try {
					worker.terminate();
				} catch {
					// Preserve the ownership contract failure.
				}
				const error = new ProtocolError(
					'Bash preflight payload must own four unique whole ArrayBuffers',
					{ runtimeId: 'BASH' }
				);
				this.failOperation(operation, error, false);
				payload = null;
				throw error;
			}
			uniqueBuffers.add(buffer as ArrayBuffer);
			transferables.push(buffer as ArrayBuffer);
		}
		const handle: BashWorkerHandle = {
			identity: config.identity,
			ready: false,
			retired: false,
			sessionId,
			worker
		};
		operation.handle = handle;
		operation.delivery = {
			identity: config.identity,
			payload,
			sessionId,
			state: 'available',
			transferables
		};
		payload = null;
		worker.onmessage = (event: MessageEvent<unknown>) => {
			this.handleWorkerMessage(handle, event.data);
		};
		worker.onerror = (event: ErrorEvent) => {
			this.handleWorkerFailure(handle, event);
		};
		worker.onmessageerror = (event: MessageEvent<unknown>) => {
			this.handleWorkerProtocolFailure(handle, event);
		};
		return handle;
	}

	private dispatchLoad(operation: BashOperation, handle: BashWorkerHandle, log: boolean) {
		if (!this.isActive(operation) || operation.handle !== handle) return;
		const config = this.requireConfig(operation);
		const delivery = operation.delivery;
		if (
			!delivery ||
			delivery.state !== 'available' ||
			delivery.identity !== config.identity ||
			delivery.sessionId !== handle.sessionId ||
			!delivery.payload ||
			delivery.transferables.length !== (config.privateProfile ? 2 : 4)
		) {
			this.failOperation(
				operation,
				new ProtocolError('Bash preflight delivery is unavailable or stale', {
					runtimeId: 'BASH'
				}),
				true
			);
			return;
		}
		operation.stage = 'startup';
		operation.requestId = ++this.requestUid;
		const runtimePreflight = delivery.payload;
		const transferables = delivery.transferables.splice(0);
		delivery.payload = null;
		delivery.state = 'consumed';
		const message: BashHostToWorkerMessage = {
			...('glue' in runtimePreflight
				? { type: 'load-private' as const, image: runtimePreflight }
				: { type: 'load' as const, runtimePreflight }),
			protocolVersion: BASH_WORKER_PROTOCOL_VERSION,
			sessionId: handle.sessionId,
			requestId: operation.requestId,
			limits: config.limits,
			log
		};
		try {
			this.postMessage(operation, handle, message, transferables);
		} finally {
			this.retireDelivery(operation);
		}
	}

	private dispatchRun(operation: BashOperation, handle: BashWorkerHandle) {
		const request = operation.runRequest;
		if (!request || !this.isActive(operation) || operation.handle !== handle) return;
		operation.stage = 'execute';
		if (
			this.requireConfig(operation).privateProfile &&
			request.stdin === undefined &&
			(handle.jspi === false ||
				typeof (WebAssembly as { Suspending?: unknown }).Suspending !== 'function')
		)
			operation.stdinChannel = createSyncChannel();
		operation.requestId = ++this.requestUid;
		const message: BashHostToWorkerMessage = {
			type: 'run',
			protocolVersion: BASH_WORKER_PROTOCOL_VERSION,
			sessionId: handle.sessionId,
			requestId: operation.requestId,
			code: request.code,
			activePath: request.activePath,
			workspaceFiles: request.workspaceFiles,
			programArgs: request.programArgs,
			stdin: request.stdin,
			...(operation.stdinChannel ? { stdinChannel: operation.stdinChannel } : {}),
			limits: request.limits,
			workspaceLimits: request.workspaceLimits,
			log: request.log
		};
		this.postMessage(operation, handle, message);
	}

	private postMessage(
		operation: BashOperation,
		handle: BashWorkerHandle,
		message: BashHostToWorkerMessage,
		transfer: Transferable[] = []
	) {
		if (!this.isActive(operation) || operation.handle !== handle) return;
		try {
			handle.worker.postMessage(message, transfer);
		} catch (cause) {
			this.failOperation(
				operation,
				new ProtocolError(`Failed to send Bash worker ${message.type} message`, {
					cause,
					runtimeId: 'BASH'
				}),
				true
			);
		}
	}

	private handleWorkerMessage(handle: BashWorkerHandle, message: unknown) {
		const operation = this.activeOperation;
		if (!operation || operation.handle !== handle || handle.retired) return;
		if (!message || typeof message !== 'object') {
			this.failProtocol(operation, 'Bash worker returned a non-object message', message);
			return;
		}
		const envelope = message as Record<string, unknown>;
		if (envelope.protocolVersion !== BASH_WORKER_PROTOCOL_VERSION) {
			this.failProtocol(
				operation,
				`Unsupported Bash worker protocol version: ${String(envelope.protocolVersion)}`,
				message
			);
			return;
		}
		if (
			!Number.isSafeInteger(envelope.sessionId) ||
			(envelope.sessionId as number) <= 0 ||
			!Number.isSafeInteger(envelope.requestId) ||
			(envelope.requestId as number) <= 0
		) {
			this.failProtocol(
				operation,
				'Bash worker returned an invalid request identity',
				message
			);
			return;
		}
		if (envelope.sessionId !== handle.sessionId) {
			this.failProtocol(
				operation,
				'Bash worker returned an unexpected session identity',
				message
			);
			return;
		}
		if (operation.requestId === 0) {
			this.failProtocol(operation, 'Bash worker responded before request dispatch', message);
			return;
		}
		if ((envelope.requestId as number) < operation.requestId) return;
		if (envelope.requestId !== operation.requestId) {
			this.failProtocol(operation, 'Bash worker returned a future request identity', message);
			return;
		}
		if (!isBashWorkerToHostMessage(message)) {
			this.failProtocol(operation, 'Bash worker returned an invalid message', message);
			return;
		}

		switch (message.type) {
			case 'progress':
				try {
					operation.progress?.set?.(message.value, message.stage);
				} catch (error) {
					this.failOperation(operation, error, true);
				}
				return;
			case 'loaded': {
				handle.jspi = message.jspi;
				if (operation.stage !== 'startup') {
					this.failProtocol(operation, 'Bash worker loaded outside startup', message);
					return;
				}
				if (operation.kind === 'run') {
					handle.ready = true;
					this.readyWorker = handle;
					this.dispatchRun(operation, handle);
					return;
				}
				try {
					operation.progress?.set?.(1, 'Bash runtime ready');
				} catch (error) {
					this.failOperation(operation, error, true);
					return;
				}
				if (!this.isActive(operation)) return;
				const config = this.requireConfig(operation);
				const previousWorker = this.readyWorker;
				handle.ready = true;
				this.readyWorker = handle;
				this.loadedConfig = config;
				this.webcUrl = config.webcUrl;
				this.finishOperation(operation);
				if (previousWorker && previousWorker !== handle) this.retireWorker(previousWorker);
				return;
			}
			case 'execution-ready':
				if (operation.kind !== 'run' || operation.stage !== 'execute') {
					this.failProtocol(
						operation,
						'Bash worker reported execution readiness outside execution',
						message
					);
					return;
				}
				if (operation.executionReady) return;
				operation.executionReady = true;
				try {
					reportWorkerProgress(operation.progress, message.progress);
				} catch (error) {
					this.failOperation(operation, error, true);
					return;
				}
				return;
			case 'stdin-ready':
				if (operation.kind !== 'run' || operation.stage !== 'execute') {
					this.failProtocol(
						operation,
						'Bash worker requested stdin outside execution',
						message
					);
					return;
				}
				if (!operation.executionReady) {
					operation.executionReady = true;
					try {
						reportWorkerProgress(operation.progress, {
							kind: 'ready',
							state: 'waiting-input',
							reason: 'stdin-request',
							label: 'Bash process is ready for input'
						});
					} catch (error) {
						this.failOperation(operation, error, true);
						return;
					}
					if (!this.isActive(operation)) return;
				}
				operation.stdinReady = true;
				this.flushStdin(operation);
				return;
			case 'output':
				this.handleOutput(operation, message.stream, message.bytes);
				return;
			case 'result':
				if (operation.kind !== 'run' || operation.stage !== 'execute') {
					this.failProtocol(
						operation,
						'Bash worker returned a result outside execution',
						message
					);
					return;
				}
				this.flushDecodedOutput(operation);
				if (this.isActive(operation)) this.finishOperation(operation, message.result);
				return;
			case 'error':
				this.failOperation(
					operation,
					this.deserializeWorkerError(message.error, message.phase),
					true
				);
				return;
			default:
				this.failProtocol(operation, 'Bash worker returned an unknown message', message);
		}
	}

	private handleOutput(operation: BashOperation, stream: 'stdout' | 'stderr', bytes: Uint8Array) {
		if (operation.kind !== 'run' || operation.stage !== 'execute') {
			this.failProtocol(operation, 'Bash worker emitted output outside execution', bytes);
			return;
		}
		if (
			!ArrayBuffer.isView(bytes) ||
			Object.prototype.toString.call(bytes) !== '[object Uint8Array]'
		) {
			this.failProtocol(operation, 'Bash worker output must be Uint8Array bytes', bytes);
			return;
		}
		const actual = operation.outputBytes + bytes.byteLength;
		const limit = operation.runRequest?.limits.maxOutputBytes ?? 0;
		if (actual > limit) {
			this.failOperation(
				operation,
				new OutputLimitError(`Bash output exceeded ${limit} bytes`, {
					actual,
					limit,
					phase: 'execute',
					runtimeId: 'BASH'
				}),
				true
			);
			return;
		}
		operation.outputBytes = actual;
		const output = operation.decoders[stream].decode(bytes, { stream: true });
		if (!output) return;
		try {
			this.output?.(output);
		} catch (error) {
			this.failOperation(operation, error, true);
		}
	}

	private flushDecodedOutput(operation: BashOperation) {
		for (const stream of ['stdout', 'stderr'] as const) {
			let output: string;
			try {
				output = operation.decoders[stream].decode();
			} catch (error) {
				this.failProtocol(operation, 'Bash output was not valid streaming UTF-8', error);
				return;
			}
			if (!output) continue;
			try {
				this.output?.(output);
			} catch (error) {
				this.failOperation(operation, error, true);
				return;
			}
		}
	}

	private flushStdin(operation: BashOperation) {
		const handle = operation.handle;
		if (!handle || !this.isActive(operation) || !operation.stdinReady) return;
		while (this.pendingInput.length > 0 && this.isActive(operation)) {
			const input = this.pendingInput.shift()!;
			if (operation.stdinChannel) {
				writeSyncChannel(operation.stdinChannel, input);
				continue;
			}
			const bytes = textEncoder.encode(input);
			const message: BashHostToWorkerMessage = {
				type: 'stdin',
				protocolVersion: BASH_WORKER_PROTOCOL_VERSION,
				sessionId: handle.sessionId,
				requestId: operation.requestId,
				bytes
			};
			this.postMessage(operation, handle, message, [bytes.buffer]);
		}
		if (this.pendingEof && this.isActive(operation)) {
			this.pendingEof = false;
			if (operation.stdinChannel) {
				writeSyncChannel(operation.stdinChannel, null);
				return;
			}
			this.postMessage(operation, handle, {
				type: 'stdin-eof',
				protocolVersion: BASH_WORKER_PROTOCOL_VERSION,
				sessionId: handle.sessionId,
				requestId: operation.requestId
			});
		}
	}

	private handleWorkerFailure(handle: BashWorkerHandle, event: ErrorEvent) {
		const operation = this.activeOperation;
		if (handle.retired) return;
		if (!operation || operation.handle !== handle) {
			if (this.readyWorker === handle) this.retireWorker(handle);
			return;
		}
		const location =
			event.filename && event.lineno
				? ` (${event.filename}:${event.lineno}:${event.colno})`
				: '';
		const message = `Bash outer worker script error: ${event.message || 'unknown error'}${location}`;
		const error =
			operation.stage === 'startup'
				? new WorkerStartupError(message, { cause: event, runtimeId: 'BASH' })
				: new RuntimeExecutionError(message, {
						cause: event,
						phase: 'execute',
						runtimeId: 'BASH'
					});
		this.failOperation(operation, error, true);
	}

	private handleWorkerProtocolFailure(handle: BashWorkerHandle, cause: unknown) {
		const operation = this.activeOperation;
		if (handle.retired) return;
		if (!operation || operation.handle !== handle) {
			if (this.readyWorker === handle) this.retireWorker(handle);
			return;
		}
		this.failOperation(
			operation,
			new ProtocolError('Bash worker message deserialization failed', {
				cause,
				runtimeId: 'BASH'
			}),
			true
		);
	}

	private failProtocol(operation: BashOperation, message: string, cause: unknown) {
		this.failOperation(
			operation,
			new ProtocolError(message, { cause, runtimeId: 'BASH' }),
			true
		);
	}

	private deserializeWorkerError(error: BashSerializedError, phase: RuntimePhase) {
		const context = {
			cause: error,
			phase,
			...(error.profileId ? { profileId: error.profileId } : {}),
			...(error.recoverable === undefined ? {} : { recoverable: error.recoverable }),
			runtimeId: 'BASH'
		};
		let deserialized: Error;
		if (phase === 'protocol' || error.code === 'protocol') {
			deserialized = new ProtocolError(error.message, context);
		} else {
			switch (error.code) {
				case 'unsupported-language':
					deserialized = error.languageId
						? new UnsupportedLanguageError(error.languageId, context)
						: new WasmIdleError(error.message, {
								...context,
								code: 'unsupported-language'
							});
					break;
				case 'busy':
					deserialized = new BusyError(error.message, context);
					break;
				case 'runtime-configuration':
					deserialized = new RuntimeConfigurationError(error.message, context);
					break;
				case 'asset-not-found':
					deserialized = new AssetNotFoundError(error.message, context);
					break;
				case 'asset-integrity':
					deserialized = new AssetIntegrityError(error.message, context);
					break;
				case 'asset-too-large':
					deserialized = new AssetTooLargeError(error.message, {
						...context,
						actual: error.actual,
						limit: error.limit
					});
					break;
				case 'worker-startup':
					deserialized = new WorkerStartupError(error.message, context);
					break;
				case 'compile':
					deserialized = new CompileError(error.message, context);
					break;
				case 'runtime':
					deserialized = new RuntimeExecutionError(error.message, context);
					break;
				case 'timeout':
					deserialized =
						error.timeoutMs === undefined
							? new WasmIdleError(error.message, { ...context, code: 'timeout' })
							: new TimeoutError(error.message, {
									...context,
									timeoutMs: error.timeoutMs
								});
					break;
				case 'cancelled':
					deserialized = new CancelledError(error.message, context);
					break;
				case 'resource-limit':
					deserialized =
						error.actual === undefined ||
						error.limit === undefined ||
						error.resource === undefined
							? new WasmIdleError(error.message, {
									...context,
									code: 'resource-limit'
								})
							: new ResourceLimitError(error.message, {
									...context,
									actual: error.actual,
									limit: error.limit,
									resource: error.resource
								});
					break;
				case 'output-limit':
					deserialized =
						error.actual === undefined || error.limit === undefined
							? new WasmIdleError(error.message, {
									...context,
									code: 'output-limit'
								})
							: new OutputLimitError(error.message, {
									...context,
									actual: error.actual,
									limit: error.limit
								});
					break;
				case 'diagnostic-limit':
					deserialized =
						error.actual === undefined || error.limit === undefined
							? new WasmIdleError(error.message, {
									...context,
									code: 'diagnostic-limit'
								})
							: new DiagnosticLimitError(error.message, {
									...context,
									actual: error.actual,
									limit: error.limit
								});
					break;
				case 'unsupported-browser-feature':
					deserialized = error.feature
						? new UnsupportedBrowserFeatureError(error.feature, context)
						: new WasmIdleError(error.message, {
								...context,
								code: 'unsupported-browser-feature'
							});
					break;
				default:
					deserialized =
						phase === 'execute'
							? new RuntimeExecutionError(error.message, context)
							: new WorkerStartupError(error.message, context);
			}
		}
		if (deserialized.name === 'WasmIdleError' && error.name) {
			deserialized.name = error.name;
		}
		if (error.stack) deserialized.stack = error.stack;
		return deserialized;
	}

	private retireWorker(handle: BashWorkerHandle) {
		if (handle.retired) return;
		handle.retired = true;
		if (this.readyWorker === handle) this.readyWorker = null;
		try {
			handle.worker.onmessage = null;
		} catch {
			// Handler cleanup remains best effort.
		}
		try {
			handle.worker.onerror = null;
		} catch {
			// Handler cleanup remains best effort.
		}
		try {
			handle.worker.onmessageerror = null;
		} catch {
			// Handler cleanup remains best effort.
		}
		try {
			handle.worker.terminate();
		} catch {
			// The worker may already be detached.
		}
	}
}

export default Bash;
