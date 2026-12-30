import type { WorkspaceFile } from '@wasm-idle/core';
import type {
	CompilerDiagnostic,
	DebugCommand,
	DebugSessionEvent,
	DebugVariable,
	SandboxExecutionOptions
} from '$lib/playground/options';
import { WorkerAssetBridge } from '$lib/playground/assetBridge';
import { RuntimeAssetCache } from './runtimeAssetCache';
import { buildPythonSnapshot } from './pythonSnapshotBuilder';
import { ScriptExitError } from './executionObservation';
import { resolveRuntimeAssetConfig, type PlaygroundRuntimeAssets } from '$lib/playground/assets';
import type { Sandbox, SandboxProgress } from '$lib/playground/sandbox';
import {
	prepareStdinBuffer,
	bufferedSequence,
	flushBufferedEof,
	flushQueuedStdin,
	resetBufferedStdin,
	waitForBufferedSequenceChange
} from '$lib/playground/stdinBuffer';
import {
	createWasmIdleSharedBuffer,
	isSharedBufferBacked,
	requireSharedArrayBuffer
} from '$lib/playground/sharedBuffer';
import { WorkerSession } from '$lib/playground/workerSession';
import { reportWorkerProgress } from '$lib/playground/workerProgress';
import {
	resolvePythonCompileRequest,
	type PythonCompileOptions,
	type PythonCompileResult
} from './pythonCompileOptions';
import {
	BusyError,
	DEFAULT_WORKSPACE_LIMITS,
	OutputLimitError,
	RuntimeConfigurationError,
	TimeoutError,
	resolveExecutionLimits,
	validateExecutionWorkspace
} from '@wasm-idle/core';

const debugBreakpointBufferInts = 1028;
const outputEncoder = new TextEncoder();

type PythonOperation = {
	token: symbol;
	phase: 'startup' | 'compile' | 'execute';
	cancelled: boolean;
	cancellationReason?: unknown;
	cleanedUp: boolean;
	cleanups: Array<() => void>;
};

const abortReason = (signal: AbortSignal, phase: PythonOperation['phase'], label = 'Python') =>
	signal.reason !== undefined
		? signal.reason
		: new DOMException(
				phase === 'startup'
					? `${label} runtime startup aborted`
					: `${label} ${phase === 'compile' ? 'compilation' : 'execution'} aborted`,
				'AbortError'
			);

class Python implements Sandbox {
	ts = Date.now();
	output: any = null;
	ondebug?: (event: DebugSessionEvent) => void;
	image?: (data: { mime: string; b64: string; ts?: number }) => void;
	worker?: Worker = <any>null;
	buffer = createWasmIdleSharedBuffer(1024);
	private sharedDebug?: {
		control: ReturnType<typeof createWasmIdleSharedBuffer>;
		watch: ReturnType<typeof createWasmIdleSharedBuffer>;
		result: ReturnType<typeof createWasmIdleSharedBuffer>;
	};
	private get debugStorage() {
		return (this.sharedDebug ??= {
			control: createWasmIdleSharedBuffer(
				Int32Array.BYTES_PER_ELEMENT * debugBreakpointBufferInts
			),
			watch: createWasmIdleSharedBuffer(1024),
			// Up to 50 JSON-escaped locals, also used for paged inspection.
			result: createWasmIdleSharedBuffer(320 * 1024)
		});
	}
	get debugBuffer() {
		return this.debugStorage.control;
	}
	get watchBuffer() {
		return this.debugStorage.watch;
	}
	get watchResultBuffer() {
		return this.debugStorage.result;
	}
	private workerSupportsJspi = false;
	private stdinPort?: MessagePort;
	private debugPort?: MessagePort;
	private pausedVariablesReference: number | undefined;
	private inspectionController = new AbortController();
	private inspectionFailure: Error | undefined;
	private inspectionQueue: Promise<unknown> = Promise.resolve();
	interruptBuffer = createWasmIdleSharedBuffer(1);
	pendingInput: string[] = [];
	begin = 0;
	elapse = 0;
	uid = 0;
	waitingForInput = false;
	pendingEof = false;
	exit = true;
	assetBridge: WorkerAssetBridge | null = null;
	private activeOperation: PythonOperation | null = null;
	private runtimeAssetCache = new RuntimeAssetCache();
	private ownsRuntimeAssetCache = true;
	private disposed = false;
	private disposal?: Promise<void>;
	private workerExtensionKey?: string;
	/** Language executed by the shared Pyodide worker; subclasses run other Python-hosted languages. */
	protected readonly workerLanguage: 'python' | 'hy' | 'coconut' | 'aheui' | 'apecode' = 'python';

	private get usesInterpreterStdio() {
		return this.workerLanguage === 'aheui' || this.workerLanguage === 'apecode';
	}

	private get runtimeId() {
		if (this.workerLanguage === 'apecode') return 'APECODE';
		return this.workerLanguage === 'aheui' ? 'AHEUI' : 'PYTHON3';
	}

	private get runtimeLabel() {
		if (this.workerLanguage === 'apecode') return 'APECode';
		return this.workerLanguage === 'aheui' ? 'Aheui' : 'Python';
	}

	private resetInterpreterInput() {
		if (!this.usesInterpreterStdio) return;
		this.pendingInput = [];
		resetBufferedStdin(this.buffer);
	}

	/** Compiler diagnostics reported by a Python-hosted language's own compiler. */
	protected reportCompilerDiagnostic(_diagnostic: CompilerDiagnostic) {}

	/** Extra worker load configuration for Python-hosted languages, keyed for worker reuse. */
	protected workerLoadExtension(
		_runtimeAssets: string | PlaygroundRuntimeAssets,
		_currentUrl: string
	): Record<string, unknown> | undefined {
		return undefined;
	}
	private readonly workerSession = new WorkerSession({
		label: 'Python',
		onDispose: (worker) => {
			if (this.worker !== worker) return;
			delete this.worker;
			this.assetBridge?.dispose();
			this.assetBridge = null;
			this.exit = true;
			this.waitingForInput = false;
			this.pendingEof = false;
			this.ondebug?.({ type: 'stop' });
		}
	});

	private beginOperation(phase: PythonOperation['phase']) {
		if (this.disposed) throw new Error(`${this.runtimeLabel} runtime has been disposed`);
		if (this.activeOperation) {
			throw new BusyError(`${this.runtimeLabel} runtime already has an active operation`, {
				runtimeId: this.runtimeId,
				phase: this.activeOperation.phase
			});
		}
		const operation: PythonOperation = {
			token: Symbol(phase),
			phase,
			cancelled: false,
			cleanedUp: false,
			cleanups: []
		};
		this.activeOperation = operation;
		return operation;
	}

	private isOperationActive(operation: PythonOperation) {
		return this.activeOperation?.token === operation.token && !operation.cancelled;
	}

	private releaseOperation(operation: PythonOperation) {
		if (this.activeOperation?.token !== operation.token) return false;
		this.activeOperation = null;
		return true;
	}

	private cleanupOperation(operation: PythonOperation) {
		if (operation.cleanedUp) return;
		operation.cleanedUp = true;
		for (const cleanup of operation.cleanups.splice(0)) {
			try {
				cleanup();
			} catch {
				// Caller-owned lifecycle cleanup must not replace the operation result.
			}
		}
	}

	private releaseBeforeSession(operation: PythonOperation, reason: unknown) {
		const outcome = operation.cancelled ? operation.cancellationReason : reason;
		this.releaseOperation(operation);
		this.cleanupOperation(operation);
		return outcome;
	}

	private cancelOperation(operation: PythonOperation, reason: unknown) {
		if (!this.isOperationActive(operation)) return;
		this.setInspectionPause();
		operation.cancelled = true;
		operation.cancellationReason = reason;
		this.activeOperation = null;
		this.waitingForInput = false;
		this.pendingEof = false;
		this.resetInterpreterInput();
		this.uid += 1;
		this.exit = true;
		this.workerSession.terminate(reason);
		this.cleanupOperation(operation);
	}

	private bindAbortSignal(operation: PythonOperation, signal: AbortSignal | undefined) {
		if (!signal || !this.isOperationActive(operation)) return;
		let registered = false;
		const onAbort = () => {
			if (!this.isOperationActive(operation)) return;
			let reason: unknown;
			try {
				reason = abortReason(signal, operation.phase, this.runtimeLabel);
			} catch (error) {
				reason = error;
			}
			this.cancelOperation(operation, reason);
		};
		operation.cleanups.push(() => {
			if (registered) signal.removeEventListener('abort', onAbort);
		});
		try {
			registered = true;
			signal.addEventListener('abort', onAbort, { once: true });
			if (signal.aborted) onAbort();
		} catch (error) {
			this.cancelOperation(operation, error);
		}
	}

	private bindOperationTimeout(operation: PythonOperation, timeoutMs: number) {
		if (!this.isOperationActive(operation)) return;
		timeoutMs = Math.min(2_147_483_647, timeoutMs);
		let timeout: ReturnType<typeof setTimeout> | undefined;
		operation.cleanups.push(() => {
			if (timeout !== undefined) clearTimeout(timeout);
		});
		try {
			timeout = setTimeout(() => {
				if (!this.isOperationActive(operation)) return;
				this.cancelOperation(
					operation,
					new TimeoutError(
						`${this.runtimeLabel} ${operation.phase === 'startup' ? 'startup' : operation.phase === 'compile' ? 'compilation' : 'execution'} timed out after ${timeoutMs} ms`,
						{
							phase: operation.phase,
							runtimeId: this.runtimeId,
							timeoutMs
						}
					)
				);
			}, timeoutMs);
			if (operation.cleanedUp) clearTimeout(timeout);
		} catch (error) {
			this.cancelOperation(operation, error);
		}
	}

	load(
		runtimeAssets: string | PlaygroundRuntimeAssets = '',
		code = '',
		log = true,
		_args: string[] = [],
		options: SandboxExecutionOptions<WorkspaceFile> = {},
		progress?: SandboxProgress
	) {
		let operation: PythonOperation;
		try {
			operation = this.beginOperation('startup');
		} catch (error) {
			return Promise.reject(error);
		}
		let limits: ReturnType<typeof resolveExecutionLimits>;
		let signal: AbortSignal | undefined;
		try {
			signal = options.signal;
			limits = resolveExecutionLimits(options.limits);
			if (!this.isOperationActive(operation)) {
				return Promise.reject(
					this.releaseBeforeSession(operation, 'Python runtime startup cancelled')
				);
			}
			if (signal?.aborted) {
				return Promise.reject(
					this.releaseBeforeSession(
						operation,
						abortReason(signal, 'startup', this.runtimeLabel)
					)
				);
			}
		} catch (error) {
			return Promise.reject(this.releaseBeforeSession(operation, error));
		}

		const loading = this.workerSession.load(async (resolve, reject) => {
			const resolveOperation = () => {
				if (!this.releaseOperation(operation)) return;
				resolve();
				this.cleanupOperation(operation);
			};
			const rejectOperation = (reason?: unknown) => {
				if (!this.releaseOperation(operation)) return;
				reject(reason);
				this.cleanupOperation(operation);
			};
			try {
				if (!this.isOperationActive(operation)) return;
				this.pendingInput = [];
				this.waitingForInput = false;
				this.pendingEof = false;
				const assetConfig = resolveRuntimeAssetConfig(
					'python',
					runtimeAssets,
					typeof window !== 'undefined' ? window.location.href : '',
					options.persistentCache
				);
				const extension = this.workerLoadExtension(
					runtimeAssets,
					typeof window !== 'undefined' ? window.location.href : ''
				);
				const extensionKey = JSON.stringify(extension ?? null);
				if (!this.isOperationActive(operation)) return;
				const needsWorkerReset =
					!this.worker ||
					!this.assetBridge ||
					this.workerExtensionKey !== extensionKey ||
					!this.assetBridge.matches(assetConfig, limits.maxAssetBytes);
				if (needsWorkerReset && this.worker) this.workerSession.reset();
				if (!this.isOperationActive(operation)) return;

				if (!this.worker) {
					const WorkerConstructor = (await import('$lib/playground/worker/python?worker'))
						.default;
					if (!this.isOperationActive(operation)) return;
					const worker = new WorkerConstructor();
					if (!this.isOperationActive(operation)) {
						worker.terminate();
						return;
					}
					this.worker = worker;
					this.workerExtensionKey = extensionKey;
					this.workerSession.attach(worker);
					const assetBridge = new WorkerAssetBridge(
						worker,
						'python',
						assetConfig,
						progress,
						limits.maxAssetBytes,
						false,
						this.runtimeAssetCache
					);
					if (!this.isOperationActive(operation) || this.worker !== worker) {
						assetBridge.dispose();
						return;
					}
					this.assetBridge = assetBridge;
					let handler: (event: MessageEvent<any>) => void;
					handler = (event) => {
						if (this.worker !== worker || worker.onmessage !== handler) return;
						try {
							if (this.assetBridge?.handleMessage(event)) return;
							if (!this.isOperationActive(operation)) return;
							reportWorkerProgress(progress, event.data?.progress);
							if (event.data?.load) {
								this.workerSupportsJspi = event.data.jspi === true;
								progress?.set?.(1);
								const snapshotKey = event.data.pythonSnapshotKey;
								if (typeof snapshotKey === 'string' && !this.disposed)
									void buildPythonSnapshot({
										key: snapshotKey,
										assetConfig,
										maxAssetBytes: limits.maxAssetBytes,
										cache: this.runtimeAssetCache,
										createWorker: async () =>
											new (
												await import('$lib/playground/worker/python?worker')
											).default()
									});
								resolveOperation();
								return;
							}
							if (event.data?.error !== undefined) rejectOperation(event.data.error);
						} catch (error) {
							if (this.isOperationActive(operation)) rejectOperation(error);
							else this.workerSession.terminate(error);
						}
					};
					worker.onmessage = handler;
					worker.postMessage({
						load: true,
						log,
						code,
						persistentCache: assetConfig.persistentCache,
						...(extension ? { extension } : {}),
						assets: {
							baseUrl: assetConfig.baseUrl,
							maxAssetBytes: limits.maxAssetBytes,
							useAssetBridge: assetConfig.useAssetBridge,
							useModuleBridge: true
						}
					});
					return;
				}

				const worker = this.worker;
				if (!this.assetBridge) {
					rejectOperation('Worker asset bridge unavailable');
					return;
				}
				this.assetBridge.rebind(worker, assetConfig, progress, limits.maxAssetBytes);
				progress?.set?.(1);
				if (!this.isOperationActive(operation) || this.worker !== worker) return;
				resolveOperation();
			} catch (error) {
				rejectOperation(error);
			}
		});
		const timeoutMs = Math.min(2_147_483_647, limits.assetTimeoutMs + limits.startupTimeoutMs);
		this.bindOperationTimeout(operation, timeoutMs);
		this.bindAbortSignal(operation, signal);
		return loading.finally(() => {
			this.releaseOperation(operation);
			this.cleanupOperation(operation);
		});
	}

	write(input: string) {
		if (!input) return;
		this.pendingInput.push(input);
		this.pendingEof = false;
		this.flushPendingInput();
	}

	eof() {
		this.pendingEof = true;
		this.flushPendingInput();
	}

	/** Used by compilePython's dedicated instance; never runs source or resolves its imports. */
	compile(code: string, options: PythonCompileOptions = {}): Promise<PythonCompileResult> {
		let operation: PythonOperation;
		try {
			operation = this.beginOperation('compile');
		} catch (error) {
			return Promise.reject(error);
		}
		let request: ReturnType<typeof resolvePythonCompileRequest>;
		const worker = this.worker;
		try {
			if (this.workerLanguage !== 'python') {
				throw new RuntimeConfigurationError(
					'Bytecode compilation is only available for Python'
				);
			}
			request = resolvePythonCompileRequest(code, options);
			options.signal?.throwIfAborted();
			if (!worker) throw new Error('Python worker not loaded');
			this.assetBridge?.setExecutionPersistentCache(options.persistentCache);
		} catch (error) {
			return Promise.reject(this.releaseBeforeSession(operation, error));
		}
		const { fileName, optimize, limits, invalidationMode, timestamp } = request;
		const path = fileName.slice(0, -3) + '.pyc';
		this.exit = false;
		this.begin = Date.now();
		let handler: ((event: MessageEvent) => void) | undefined;
		const compiling = new Promise<PythonCompileResult>((resolve, reject) => {
			const workerOperation = this.workerSession.beginRun(worker, reject);
			this.bindOperationTimeout(operation, limits.compileTimeoutMs);
			this.bindAbortSignal(operation, options.signal);
			if (!this.isOperationActive(operation)) return;
			const finish = (result?: PythonCompileResult, error?: unknown) => {
				if (!this.isOperationActive(operation)) return;
				this.workerSession.complete(workerOperation);
				this.releaseOperation(operation);
				this.cleanupOperation(operation);
				if (result) resolve(result);
				else reject(error);
			};
			handler = (event) => {
				if (!this.isOperationActive(operation) || this.worker !== worker) return;
				try {
					if (this.assetBridge?.handleMessage(event)) return;
					reportWorkerProgress(options.progress, event.data?.progress);
					if (!this.isOperationActive(operation)) return;
					if (event.data?.error !== undefined) {
						const outputLimit = event.data.outputLimit;
						finish(
							undefined,
							outputLimit
								? new OutputLimitError(String(event.data.error), {
										runtimeId: 'PYTHON3',
										phase: 'compile',
										actual: outputLimit.actual,
										limit: outputLimit.limit
									})
								: event.data.error
						);
						return;
					}
					if (event.data?.compiled === undefined) return;
					const result = event.data.compiled as PythonCompileResult;
					if (
						!result ||
						result.path !== path ||
						!(result.data instanceof Uint8Array) ||
						result.data.byteLength < 16 ||
						typeof result.pythonVersion !== 'string' ||
						typeof result.cacheTag !== 'string' ||
						typeof result.magicNumber !== 'string' ||
						!/^[0-9a-f]{8}$/.test(result.magicNumber)
					)
						throw new Error('Invalid Python bytecode result');
					if (result.data.byteLength > limits.maxOutputBytes) {
						throw new OutputLimitError(
							'Python bytecode exceeds the configured byte limit',
							{
								runtimeId: 'PYTHON3',
								phase: 'compile',
								actual: result.data.byteLength,
								limit: limits.maxOutputBytes
							}
						);
					}
					finish(result);
				} catch (error) {
					this.cancelOperation(operation, error);
				}
			};
			worker!.onmessage = handler;
			try {
				worker!.postMessage({
					compile: true,
					language: 'python',
					code,
					fileName,
					optimize,
					target: request.target,
					invalidationMode,
					timestamp,
					maxArtifactBytes: limits.maxOutputBytes
				});
			} catch (error) {
				finish(undefined, error);
			}
		});
		return compiling.finally(() => {
			this.releaseOperation(operation);
			this.cleanupOperation(operation);
			this.exit = true;
			this.elapse = Date.now() - this.begin;
			if (worker?.onmessage === handler) worker.onmessage = null;
		});
	}

	/**
	 * One request of the persistent session protocol, used by createPythonSession. The worker's
	 * events for the request are forwarded until it reports completion; nothing here terminates
	 * the worker, so interpreter state survives every outcome except a worker failure.
	 */
	sessionRequest<T = unknown>(
		request: Record<string, unknown>,
		options: {
			onEvent?: (event: Record<string, any>) => void;
			progress?: SandboxProgress;
			persistentCache?: SandboxExecutionOptions['persistentCache'];
		} = {}
	): Promise<T> {
		let operation: PythonOperation;
		try {
			operation = this.beginOperation('execute');
		} catch (error) {
			return Promise.reject(error);
		}
		const worker = this.worker;
		try {
			if (this.workerLanguage !== 'python') {
				throw new RuntimeConfigurationError('Sessions are only available for Python', {
					runtimeId: this.runtimeId
				});
			}
			if (!worker) throw new Error('Python worker not loaded');
			this.assetBridge?.setExecutionPersistentCache(options.persistentCache);
		} catch (error) {
			return Promise.reject(this.releaseBeforeSession(operation, error));
		}
		const id = ++this.uid;
		this.exit = false;
		this.begin = Date.now();
		// A signal left by an earlier request must not interrupt this one.
		new Uint8Array(this.interruptBuffer)[0] = 0;
		let handler: ((event: MessageEvent) => void) | undefined;
		const exchange = new Promise<T>((resolve, reject) => {
			const workerOperation = this.workerSession.beginRun(worker, reject);
			if (!this.isOperationActive(operation)) return;
			const finish = (settle: () => void) => {
				if (!this.isOperationActive(operation)) return;
				this.workerSession.complete(workerOperation);
				this.releaseOperation(operation);
				this.cleanupOperation(operation);
				settle();
			};
			handler = (event) => {
				if (!this.isOperationActive(operation) || this.worker !== worker) return;
				try {
					if (this.assetBridge?.handleMessage(event)) return;
					reportWorkerProgress(options.progress, event.data?.progress);
					if (!this.isOperationActive(operation)) return;
					const reply = event.data?.session;
					if (!reply || reply.id !== id) return;
					if (reply.failed !== undefined) {
						finish(() => reject(new Error(String(reply.failed))));
					} else if ('done' in reply) {
						finish(() => resolve(reply.done as T));
					} else {
						options.onEvent?.(reply);
					}
				} catch (error) {
					this.cancelOperation(operation, error);
				}
			};
			worker.onmessage = handler;
			try {
				worker.postMessage({
					session: { ...request, id, interrupt: this.interruptBuffer }
				});
			} catch (error) {
				finish(() => reject(error));
			}
		});
		return exchange.finally(() => {
			this.releaseOperation(operation);
			this.cleanupOperation(operation);
			this.exit = true;
			this.elapse = Date.now() - this.begin;
			if (worker.onmessage === handler) worker.onmessage = null;
		});
	}

	/**
	 * Ask the active session request to stop without discarding the interpreter: cancel a cell
	 * that is preparing or waiting and, with `signalRunningCode`, signal running bytecode through
	 * the interrupt buffer (shared memory only). The signal is withheld while packages install,
	 * because it would be raised inside the installer and leave it half done.
	 */
	sessionInterrupt(signalRunningCode = true) {
		const worker = this.worker;
		if (!worker || this.activeOperation?.phase !== 'execute') return false;
		// Pyodide raises KeyboardInterrupt for SIGINT (2) at its next interrupt check.
		if (signalRunningCode && isSharedBufferBacked(this.interruptBuffer))
			new Uint8Array(this.interruptBuffer)[0] = 2;
		try {
			worker.postMessage({ session: { type: 'interrupt' } });
		} catch {
			// The interrupt buffer still stops running code; the caller's deadline covers the rest.
		}
		return true;
	}

	private flushPendingInput() {
		if (!this.waitingForInput) return;
		if (this.stdinPort) {
			while (this.pendingInput[0] === '') this.pendingInput.shift();
			const chunk = this.pendingInput.shift();
			if (chunk === undefined && !this.pendingEof) return;
			this.stdinPort.postMessage(chunk ?? null);
			this.stdinPort.close();
			this.stdinPort = undefined;
			if (chunk === undefined) this.pendingEof = false;
			this.waitingForInput = false;
			return;
		}
		if (flushQueuedStdin(this.pendingInput, this.buffer)) {
			this.waitingForInput = false;
			return;
		}
		if (this.pendingEof) {
			flushBufferedEof(this.buffer);
			this.pendingEof = false;
			this.waitingForInput = false;
		}
	}

	run(
		code: string,
		prepare: boolean,
		_log = true,
		_prog?: SandboxProgress,
		_args: string[] = [],
		options: SandboxExecutionOptions<WorkspaceFile> = {}
	): Promise<boolean | string> {
		let activeOperation: PythonOperation;
		try {
			activeOperation = this.beginOperation('execute');
		} catch (error) {
			return Promise.reject(error);
		}
		const worker = this.worker;
		let signal: AbortSignal | undefined;
		let debug: boolean;
		let breakpoints: number[];
		let stdin: string | undefined;
		let pauseOnEntry: boolean;
		let activePath: string | undefined;
		let debugPath: string | undefined;
		let workspaceFiles: WorkspaceFile[] | undefined;
		let limits: ReturnType<typeof resolveExecutionLimits> | undefined;
		try {
			signal = options.signal;
			debug = !!options.debug;
			breakpoints = [...(options.breakpoints || [])];
			stdin = options.stdin;
			pauseOnEntry = !!options.pauseOnEntry;
			activePath = options.activePath;
			debugPath = options.debugPath;
			workspaceFiles = options.workspaceFiles;
			if (this.workerLanguage === 'python' || this.workerLanguage === 'coconut') {
				// Coconut runs its compiled program through the same Python script process.
				const label = this.workerLanguage === 'coconut' ? 'Coconut' : 'Python';
				if (_args.length || options.programArgs?.length) {
					throw new RuntimeConfigurationError(
						`${label} does not support program arguments`,
						{ runtimeId: this.runtimeId }
					);
				}
				if (options.env !== undefined) {
					throw new RuntimeConfigurationError(
						`${label} does not support environment overrides`,
						{ runtimeId: this.runtimeId }
					);
				}
			}
			if (this.usesInterpreterStdio) {
				limits = resolveExecutionLimits(options.limits);
				if (_args.length || options.programArgs?.length) {
					throw new RuntimeConfigurationError(
						`${this.runtimeLabel} does not accept program arguments`,
						{ runtimeId: this.runtimeId }
					);
				}
				if (debug || (options.debugMode && options.debugMode !== 'none')) {
					throw new RuntimeConfigurationError(
						`${this.runtimeLabel} debugging is not supported`,
						{ runtimeId: this.runtimeId }
					);
				}
				const workspace = validateExecutionWorkspace(
					code,
					workspaceFiles ?? [],
					activePath ?? (this.workerLanguage === 'apecode' ? 'main.ape' : 'main.aheui'),
					{
						...options.workspaceLimits,
						maxFileBytes: Math.min(
							options.workspaceLimits?.maxFileBytes ??
								DEFAULT_WORKSPACE_LIMITS.maxFileBytes,
							limits.maxWorkspaceBytes
						),
						maxTotalBytes: Math.min(
							options.workspaceLimits?.maxTotalBytes ??
								DEFAULT_WORKSPACE_LIMITS.maxTotalBytes,
							limits.maxWorkspaceBytes
						)
					}
				);
				activePath = workspace.activePath;
				workspaceFiles = workspace.workspaceFiles;
			}
			const persistentCache = options.persistentCache;
			if (!this.isOperationActive(activeOperation)) {
				return Promise.reject(
					this.releaseBeforeSession(activeOperation, 'Python execution cancelled')
				);
			}
			if (debug && !this.workerSupportsJspi) requireSharedArrayBuffer('Python debugging');
			this.assetBridge?.setExecutionPersistentCache(persistentCache);
			if (debug && !this.workerSupportsJspi) this.setBreakpoints(breakpoints);
		} catch (error) {
			return Promise.reject(this.releaseBeforeSession(activeOperation, error));
		}
		if (!worker || this.worker !== worker) {
			return Promise.reject(this.releaseBeforeSession(activeOperation, 'Worker not loaded'));
		}
		this.resetInterpreterInput();
		if (this.usesInterpreterStdio) {
			this.waitingForInput = false;
			this.pendingEof = false;
		}

		this.setInspectionPause();
		this.exit = false;
		const running = new Promise<boolean | string>((resolve, reject) => {
			const workerOperation = this.workerSession.beginRun(worker, reject);
			if (limits)
				this.bindOperationTimeout(
					activeOperation,
					prepare ? limits.compileTimeoutMs : limits.runTimeoutMs
				);
			this.bindAbortSignal(activeOperation, signal);
			if (!this.isOperationActive(activeOperation)) return;
			const interrupt = new Uint8Array(this.interruptBuffer),
				runUid = ++this.uid;
			let handler: (event: Event & { data: any }) => void;
			let outputBytes = 0;
			const ownsRun = () =>
				this.isOperationActive(activeOperation) &&
				this.worker === worker &&
				worker.onmessage === handler &&
				runUid === this.uid;
			const debugChannel =
				debug && this.workerSupportsJspi ? new MessageChannel() : undefined;
			this.debugPort = debugChannel?.port1;
			activeOperation.cleanups.push(() => {
				this.debugPort?.close();
				this.debugPort = undefined;
				this.stdinPort?.close();
				this.stdinPort = undefined;
			});
			const settleRunState = () => {
				this.setInspectionPause();
				this.elapse = Date.now() - this.begin;
				this.exit = true;
				this.waitingForInput = false;
				this.pendingEof = false;
				this.resetInterpreterInput();
			};
			const claimRun = () => {
				if (!ownsRun()) return false;
				settleRunState();
				this.workerSession.complete(workerOperation);
				this.releaseOperation(activeOperation);
				this.cleanupOperation(activeOperation);
				try {
					if (worker.onmessage === handler) worker.onmessage = null;
				} catch {
					// Handler cleanup must not replace the execution result.
				}
				return true;
			};
			const failRun = (reason: unknown, disposeWorker = false) => {
				if (disposeWorker) {
					if (!ownsRun()) return;
					this.cancelOperation(activeOperation, reason);
					return;
				}
				if (!claimRun()) return;
				reject(reason);
			};
			handler = (event) => {
				if (!ownsRun()) return;
				try {
					if (this.assetBridge?.handleMessage(event as MessageEvent<any>)) return;
					const {
						output,
						results,
						exitCode,
						log,
						error,
						buffer,
						type,
						data: payload,
						debugEvent,
						compilerDiagnostic
					} = event.data;
					reportWorkerProgress(_prog, event.data?.progress);
					if (!ownsRun()) return;
					if (buffer) {
						if (!prepare) {
							_prog?.report?.({
								kind: 'ready',
								state: 'waiting-input',
								reason: 'stdin-request',
								label: `${this.runtimeLabel} program is waiting for input`
							});
						}
						this.stdinPort = event.data.stdinPort;
						this.waitingForInput = true;
						this.flushPendingInput();
						if (!ownsRun()) return;
					}
					if (type === 'img' && payload) this.image?.(payload);
					if (!ownsRun()) return;
					if (
						compilerDiagnostic &&
						Number.isSafeInteger(compilerDiagnostic.lineNumber) &&
						typeof compilerDiagnostic.message === 'string'
					) {
						this.reportCompilerDiagnostic({ ...compilerDiagnostic });
						if (!ownsRun()) return;
					}
					if (output) {
						if (limits) {
							outputBytes += outputEncoder.encode(output).byteLength;
							if (outputBytes > limits.maxOutputBytes) {
								failRun(
									new OutputLimitError(
										`${this.runtimeLabel} output exceeded the configured byte limit`,
										{
											runtimeId: this.runtimeId,
											phase: 'execute',
											actual: outputBytes,
											limit: limits.maxOutputBytes
										}
									),
									true
								);
								return;
							}
						}
						this.output?.(output);
					}
					if (!ownsRun()) return;
					if (debugEvent) {
						this.setInspectionPause(
							debugEvent.type === 'pause'
								? debugEvent.scopes?.[0]?.variablesReference
								: undefined
						);
						this.ondebug?.(debugEvent);
					}
					if (!ownsRun()) return;
					if (log) console.log(log);
					if (results !== undefined) {
						this.ondebug?.({ type: 'stop' });
						if (!claimRun()) return;
						if (Number.isInteger(exitCode) && exitCode > 0) {
							reject(new ScriptExitError(exitCode));
						} else {
							resolve(results as boolean | string);
						}
						return;
					}
					if (error !== undefined) {
						this.ondebug?.({ type: 'stop' });
						failRun(error);
					}
				} catch (error) {
					failRun(error, true);
				}
			};
			interrupt[0] = 0;
			worker.onmessage = handler;
			this.begin = Date.now();
			try {
				const request = {
					code,
					prepare,
					language: this.workerLanguage,
					buffer: prepareStdinBuffer(this.buffer),
					...(debugChannel
						? { debugPort: debugChannel.port2 }
						: debug
							? {
									debugBuffer: this.debugBuffer,
									watchBuffer: this.watchBuffer,
									watchResultBuffer: this.watchResultBuffer
								}
							: {}),
					interrupt: this.interruptBuffer,
					context: {},
					stdin,
					debug,
					breakpoints,
					pauseOnEntry,
					activePath,
					debugPath,
					workspaceFiles
				};
				if (debugChannel) worker.postMessage(request, [debugChannel.port2]);
				else worker.postMessage(request);
			} catch (error) {
				failRun(error);
			}
		});
		return running.finally(() => {
			if (this.isOperationActive(activeOperation)) {
				this.releaseOperation(activeOperation);
				this.exit = true;
				this.waitingForInput = false;
				this.pendingEof = false;
				this.resetInterpreterInput();
			}
			this.cleanupOperation(activeOperation);
		});
	}

	debugCommand(command: DebugCommand) {
		this.setInspectionPause();
		const value =
			command === 'stepInto' ? 2 : command === 'nextLine' ? 3 : command === 'stepOut' ? 4 : 1;
		if (this.debugPort) {
			this.debugPort.postMessage({ command: value });
		} else {
			const control = new Int32Array(this.debugBuffer);
			Atomics.store(control, 1, value);
			Atomics.add(control, 0, 1);
			Atomics.notify(control, 0);
		}
		this.ondebug?.({ type: 'resume', command });
	}

	setBreakpoints(lines: number[]) {
		const next = [...new Set(lines.filter((line) => Number.isInteger(line) && line > 0))]
			.sort((left, right) => left - right)
			.slice(0, Math.max(0, debugBreakpointBufferInts - 4));
		if (this.debugPort) {
			this.debugPort.postMessage({ lines: next });
			return;
		}
		const control = new Int32Array(this.debugBuffer);
		for (let index = 4; index < control.length; index += 1) {
			Atomics.store(control, index, next[index - 4] || 0);
		}
		Atomics.store(control, 3, next.length);
		Atomics.add(control, 2, 1);
	}

	private setInspectionPause(reference?: number) {
		this.inspectionController.abort();
		this.inspectionController = new AbortController();
		this.inspectionFailure = undefined;
		this.pausedVariablesReference = reference;
	}

	private async inspect(command: number, expression: string, signal: AbortSignal) {
		if (signal.aborted) return '?';
		if (!this.worker) throw new Error('Worker not loaded');
		if (this.debugPort) {
			const { port1, port2 } = new MessageChannel();
			try {
				this.debugPort.postMessage({ command, expression, reply: port2 }, [port2]);
				return await new Promise<string>((resolve, reject) => {
					const abort = () => finish('?');
					const timeout = setTimeout(() => finish(undefined), 5000);
					function finish(value: string | undefined) {
						clearTimeout(timeout);
						signal.removeEventListener('abort', abort);
						if (value === undefined)
							reject(new Error('Python debugger inspection timed out'));
						else resolve(value);
					}
					signal.addEventListener('abort', abort, { once: true });
					port1.onmessage = ({ data }) => finish(data);
				});
			} finally {
				port1.close();
			}
		}
		resetBufferedStdin(this.watchResultBuffer);
		const previousSequence = bufferedSequence(this.watchResultBuffer);
		flushQueuedStdin([expression], this.watchBuffer);
		const control = new Int32Array(this.debugBuffer);
		Atomics.store(control, 1, command);
		Atomics.add(control, 0, 1);
		Atomics.notify(control, 0);
		try {
			return (
				(await waitForBufferedSequenceChange(
					this.watchResultBuffer,
					previousSequence,
					5000,
					signal
				)) ?? '?'
			);
		} catch (error) {
			if (signal.aborted) return '?';
			if (signal === this.inspectionController.signal) {
				// Replies have no request identifier. A timed-out target evaluation can
				// still finish, so this pause cannot safely reuse its response mailbox.
				const failure = new Error(
					'Python debugger inspection timed out. Resume or step to a new pause before inspecting again.',
					{ cause: error }
				);
				this.inspectionFailure = failure;
				this.inspectionController.abort(failure);
				throw failure;
			}
			throw error;
		}
	}

	debugEvaluate(expression: string) {
		const reference = this.pausedVariablesReference;
		const signal = this.inspectionController.signal;
		const request = this.inspectionQueue.then(async () => {
			if (signal === this.inspectionController.signal && this.inspectionFailure)
				throw this.inspectionFailure;
			if (
				signal.aborted ||
				reference === undefined ||
				reference !== this.pausedVariablesReference
			)
				return '?';
			const value = await this.inspect(5, expression, signal);
			return !signal.aborted && reference === this.pausedVariablesReference ? value : '?';
		});
		this.inspectionQueue = request.catch(() => {});
		return request;
	}

	debugVariables(reference: number, start = 0, count = 50): Promise<DebugVariable[]> {
		if (
			!Number.isSafeInteger(reference) ||
			!Number.isSafeInteger(start) ||
			start < 0 ||
			!Number.isSafeInteger(count) ||
			count < 1
		)
			return Promise.resolve([]);
		const signal = this.inspectionController.signal;
		const request = this.inspectionQueue.then(async () => {
			if (signal === this.inspectionController.signal && this.inspectionFailure)
				throw this.inspectionFailure;
			if (signal.aborted || reference !== this.pausedVariablesReference) return [];
			const result = await this.inspect(
				6,
				JSON.stringify({ reference, start, count: Math.min(50, count) }),
				signal
			);
			if (signal.aborted || reference !== this.pausedVariablesReference) return [];
			const page: unknown = JSON.parse(result);
			return Array.isArray(page) ? (page as DebugVariable[]) : [];
		});
		this.inspectionQueue = request.catch(() => {});
		return request;
	}

	kill() {
		this.terminate();
	}

	terminate(reason: unknown = 'Process terminated') {
		this.setInspectionPause();
		const activeOperation = this.activeOperation;
		if (activeOperation) {
			this.cancelOperation(activeOperation, reason);
			return;
		}
		this.waitingForInput = false;
		this.pendingEof = false;
		this.uid += 1;
		new Uint8Array(this.interruptBuffer)[0] = 2;
		if (this.sharedDebug) {
			const control = new Int32Array(this.sharedDebug.control);
			Atomics.add(control, 0, 1);
			Atomics.notify(control, 0);
		}
		this.workerSession.terminate(reason);
		this.exit = true;
	}

	async clear() {
		this.terminate();
		this.pendingInput = [];
		this.waitingForInput = false;
		this.pendingEof = false;
		if (this.worker) this.worker.onmessage = null;
		resetBufferedStdin(this.buffer);
		if (this.sharedDebug) {
			resetBufferedStdin(this.sharedDebug.watch);
			resetBufferedStdin(this.sharedDebug.result);
			new Int32Array(this.sharedDebug.control).fill(0);
		}
		new Uint8Array(this.interruptBuffer).fill(0);
	}

	setRuntimeAssetCache(cache: RuntimeAssetCache) {
		if (this.disposed) throw new Error('Python runtime has been disposed');
		if (this.worker || this.activeOperation)
			throw new Error('Cannot replace an active runtime cache');
		if (cache === this.runtimeAssetCache) return;
		if (this.ownsRuntimeAssetCache) this.runtimeAssetCache.dispose();
		this.runtimeAssetCache = cache;
		this.ownsRuntimeAssetCache = false;
	}

	dispose(): Promise<void> {
		if (this.disposal) return this.disposal;
		this.disposed = true;
		this.disposal = Promise.resolve()
			.then(() => this.clear())
			.finally(() => {
				if (this.ownsRuntimeAssetCache) this.runtimeAssetCache.dispose();
				this.output = null;
				this.ondebug = undefined;
				this.image = undefined;
			});
		return this.disposal;
	}
}

export default Python;
