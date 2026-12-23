import {
	resolveDRuntimeAssetConfig,
	type PlaygroundRuntimeAssets,
	type ResolvedDRuntimeAssetConfig
} from '$lib/playground/assets';
import { CompiledLldbSandbox } from '$lib/playground/compiledLldb';
import {
	BusyError,
	CancelledError,
	createRuntimeAssetsKey,
	createRuntimeWasmModuleService,
	DEFAULT_WORKSPACE_LIMITS,
	DiagnosticLimitError,
	OutputLimitError,
	RuntimeConfigurationError,
	RuntimeAssetCache,
	TimeoutError,
	resolveExecutionLimits,
	resolveRuntimeAssetCacheOptions,
	validateExecutionWorkspace
} from '@wasm-idle/core';
import {
	resolveSandboxExecutionArgs,
	type CompilerDiagnostic,
	type SandboxExecutionOptions
} from '$lib/playground/options';
import type { Sandbox, SandboxProgress } from '$lib/playground/sandbox';
import {
	prepareStdinBuffer,
	flushBufferedEof,
	flushPendingMessageStdin,
	flushQueuedStdin,
	resetBufferedStdin
} from '$lib/playground/stdinBuffer';
import {
	createWasmIdleSharedBuffer,
	type WasmIdleSharedBuffer
} from '$lib/playground/sharedBuffer';
import { WorkerSession } from '$lib/playground/workerSession';
import { reportWorkerInputReady, reportWorkerProgress } from '$lib/playground/workerProgress';
import { WASM_D_COMPILER_PROFILE } from '$lib/playground/wasmDVersion';
import { WASM_D_OUTER_ASSET_RECEIPTS } from '$lib/playground/wasmDIntegrity';

type DOperation = {
	token: symbol;
	phase: 'startup' | 'execute';
	cancelled: boolean;
	cancellationReason?: unknown;
	cleanedUp: boolean;
	cleanups: Array<() => void>;
	explicitStdin: boolean;
};

const OUTPUT_ENCODER = new TextEncoder();

const abortReason = (signal: AbortSignal, phase: DOperation['phase']) =>
	signal.reason !== undefined
		? signal.reason
		: new DOMException(
				phase === 'startup' ? 'D runtime startup aborted' : 'D execution aborted',
				'AbortError'
			);

class D extends CompiledLldbSandbox implements Sandbox {
	protected lldbEntryFunction = '_Dmain';
	output: any = null;
	worker?: Worker = <any>null;
	private legacyBuffer?: WasmIdleSharedBuffer;
	get buffer() {
		return (this.legacyBuffer ??= createWasmIdleSharedBuffer(1024));
	}
	pendingInput: string[] = [];
	begin = 0;
	elapse = 0;
	uid = 0;
	exit = true;
	moduleUrl = '';
	manifestUrl = '';
	outerIntegrity?: ResolvedDRuntimeAssetConfig['integrity'];
	activeDAssetsKey = '';
	oncompilerdiagnostic?: (diagnostic: CompilerDiagnostic) => void;
	private messageInput = false;
	waitingForInput = false;
	pendingEof = false;
	private activeOperation: DOperation | null = null;
	private lldbAssets: Pick<PlaygroundRuntimeAssets, 'rootUrl' | 'debug' | 'persistentCache'> = {};
	private disposed = false;
	private runtimeAssetCache = new RuntimeAssetCache();
	private ownsRuntimeAssetCache = true;
	private disposePromise: Promise<void> | null = null;
	private readonly disposeCancellation = new CancelledError('D sandbox disposed', {
		phase: 'dispose',
		runtimeId: 'D',
		recoverable: false
	});
	private readonly workerSession = new WorkerSession({
		label: 'D',
		onDispose: (worker) => {
			if (this.worker === worker) delete this.worker;
			this.exit = true;
			this.waitingForInput = false;
			this.pendingEof = false;
		}
	});

	private requireOperationIdle() {
		if (!this.activeOperation) return;
		throw new BusyError('D runtime already has an active operation', {
			runtimeId: 'D',
			phase: this.activeOperation.phase
		});
	}

	private beginOperation(phase: DOperation['phase']) {
		if (this.disposed) {
			throw new RuntimeConfigurationError('D sandbox is disposed', {
				phase: 'dispose',
				runtimeId: 'D'
			});
		}
		this.requireOperationIdle();
		const operation: DOperation = {
			token: Symbol(phase),
			phase,
			cancelled: false,
			cleanedUp: false,
			cleanups: [],
			explicitStdin: false
		};
		this.activeOperation = operation;
		return operation;
	}

	private isOperationActive(operation: DOperation) {
		return this.activeOperation?.token === operation.token && !operation.cancelled;
	}

	private releaseOperation(operation: DOperation) {
		if (this.activeOperation?.token !== operation.token) return false;
		this.activeOperation = null;
		return true;
	}

	private cleanupOperation(operation: DOperation) {
		if (operation.cleanedUp) return;
		operation.cleanedUp = true;
		const cleanups = operation.cleanups.splice(0);
		for (const cleanup of cleanups) {
			try {
				cleanup();
			} catch {
				// Caller-owned lifecycle cleanup must not replace the operation result.
			}
		}
	}

	private releaseBeforeSession(operation: DOperation, reason: unknown) {
		const outcome = operation.cancelled ? operation.cancellationReason : reason;
		this.releaseOperation(operation);
		this.cleanupOperation(operation);
		return outcome;
	}

	private bindPreSessionAbort(operation: DOperation, signal: AbortSignal | undefined) {
		if (!signal || !this.isOperationActive(operation)) return () => undefined;
		let registered = false;
		let unbound = false;
		const unbind = () => {
			if (unbound) return;
			unbound = true;
			if (registered) signal.removeEventListener('abort', onAbort);
		};
		const onAbort = () => {
			if (!this.isOperationActive(operation)) return;
			let reason: unknown;
			try {
				reason = abortReason(signal, operation.phase);
			} catch (error) {
				reason = error;
			}
			operation.cancelled = true;
			operation.cancellationReason = reason;
			this.releaseOperation(operation);
			this.cleanupOperation(operation);
		};
		operation.cleanups.push(unbind);
		try {
			registered = true;
			signal.addEventListener('abort', onAbort, { once: true });
			if (signal.aborted) onAbort();
		} catch (error) {
			if (this.isOperationActive(operation)) {
				operation.cancelled = true;
				operation.cancellationReason = error;
				this.releaseOperation(operation);
				this.cleanupOperation(operation);
			}
		}
		return unbind;
	}

	private bindAbortSignal(operation: DOperation, signal: AbortSignal | undefined) {
		if (!signal || !this.isOperationActive(operation)) return;
		let registered = false;
		const onAbort = () => {
			if (!this.isOperationActive(operation)) return;
			let reason: unknown;
			try {
				reason = abortReason(signal, operation.phase);
			} catch (error) {
				reason = error;
			}
			this.cancelOperation(operation, reason);
		};
		operation.cleanups.push(() => {
			if (!registered) return;
			try {
				signal.removeEventListener('abort', onAbort);
			} catch {
				// Listener cleanup must not replace the operation result.
			}
		});
		try {
			registered = true;
			signal.addEventListener('abort', onAbort, { once: true });
			if (signal.aborted) onAbort();
		} catch (error) {
			this.cancelOperation(operation, error);
		}
	}

	private bindOperationTimeout(operation: DOperation, timeoutMs: number) {
		if (!this.isOperationActive(operation)) return;
		let timeout: ReturnType<typeof setTimeout> | undefined;
		const cancelTimeout = () => {
			if (timeout !== undefined) clearTimeout(timeout);
		};
		operation.cleanups.push(cancelTimeout);
		try {
			timeout = setTimeout(() => {
				if (!this.isOperationActive(operation)) return;
				const label = operation.phase === 'startup' ? 'startup' : 'execution';
				this.cancelOperation(
					operation,
					new TimeoutError(`D ${label} timed out after ${timeoutMs} ms`, {
						phase: operation.phase,
						runtimeId: 'D',
						timeoutMs
					})
				);
			}, timeoutMs);
			if (operation.cleanedUp) clearTimeout(timeout);
		} catch (error) {
			this.cancelOperation(operation, error);
		}
		return cancelTimeout;
	}

	private resetExplicitStdinState() {
		this.pendingInput = [];
		this.pendingEof = false;
		this.waitingForInput = false;
		try {
			if (this.legacyBuffer) resetBufferedStdin(this.legacyBuffer);
		} catch {
			// Explicit stdin never consumes the shared terminal buffer.
		}
	}

	private finishExplicitStdin(operation: DOperation) {
		if (!operation.explicitStdin) return;
		operation.explicitStdin = false;
		this.resetExplicitStdinState();
	}

	load(
		runtimeAssets: string | PlaygroundRuntimeAssets = '',
		_code = '',
		_log = true,
		_args: string[] = [],
		options: SandboxExecutionOptions = {},
		progress?: SandboxProgress
	) {
		let activeOperation: DOperation;
		try {
			activeOperation = this.beginOperation('startup');
		} catch (error) {
			return Promise.reject(error);
		}
		let signal: AbortSignal | undefined;
		let limits: ReturnType<typeof resolveExecutionLimits>;
		let unbindPreSessionAbort: () => void = () => undefined;
		try {
			// Ordinary D execution only needs its compiler bundle. Keep debugger settings
			// across worker retirement, but resolve their URLs only for an LLDB run.
			const assets: PlaygroundRuntimeAssets =
				typeof runtimeAssets === 'string' ? { rootUrl: runtimeAssets } : runtimeAssets;
			this.lldbAssets = {
				rootUrl: assets.rootUrl,
				debug: assets.debug ? { ...assets.debug } : undefined,
				persistentCache: options.persistentCache ?? assets.persistentCache
			};
			signal = options.signal;
			unbindPreSessionAbort = this.bindPreSessionAbort(activeOperation, signal);
			if (!this.isOperationActive(activeOperation) || signal?.aborted) {
				return Promise.reject(
					this.releaseBeforeSession(activeOperation, 'D runtime startup cancelled')
				);
			}
			limits = resolveExecutionLimits(options.limits);
			if (!this.isOperationActive(activeOperation) || signal?.aborted) {
				return Promise.reject(
					this.releaseBeforeSession(activeOperation, 'D runtime startup cancelled')
				);
			}
			unbindPreSessionAbort();
		} catch (error) {
			return Promise.reject(this.releaseBeforeSession(activeOperation, error));
		}
		if (!this.isOperationActive(activeOperation)) {
			return Promise.reject(
				this.releaseBeforeSession(activeOperation, 'D runtime startup cancelled')
			);
		}
		const loadPromise = this.workerSession.load(async (resolve, reject) => {
			const resolveLoad = () => {
				if (!this.releaseOperation(activeOperation)) return;
				resolve();
				this.cleanupOperation(activeOperation);
			};
			const rejectLoad = (reason?: unknown) => {
				if (!this.releaseOperation(activeOperation)) return;
				reject(reason);
				this.cleanupOperation(activeOperation);
			};
			try {
				if (!this.isOperationActive(activeOperation)) return;
				this.pendingInput = [];
				this.waitingForInput = false;
				this.pendingEof = false;
				const currentUrl = typeof window !== 'undefined' ? window.location.href : '';
				const nextAssets = resolveDRuntimeAssetConfig(runtimeAssets, currentUrl);
				if (!this.isOperationActive(activeOperation)) return;
				const persistentCache = resolveRuntimeAssetCacheOptions(
					typeof runtimeAssets === 'object' ? runtimeAssets.persistentCache : undefined,
					options.persistentCache
				);
				const runtimeKey = createRuntimeAssetsKey({ d: nextAssets });
				if (!runtimeKey) throw new TypeError('D runtime asset key could not be created');
				const nextAssetsKey = JSON.stringify([runtimeKey, persistentCache]);
				const needsWorkerReset = !this.worker || this.activeDAssetsKey !== nextAssetsKey;
				this.moduleUrl = nextAssets.moduleUrl;
				this.manifestUrl = nextAssets.manifestUrl;
				this.outerIntegrity = nextAssets.integrity;
				this.activeDAssetsKey = nextAssetsKey;
				if (needsWorkerReset && this.worker) {
					this.workerSession.reset();
				}
				if (!this.worker) {
					const WorkerConstructor = (await import('$lib/playground/worker/d?worker'))
						.default;
					if (!this.isOperationActive(activeOperation)) return;
					const worker = new WorkerConstructor();
					if (!this.isOperationActive(activeOperation)) {
						worker.terminate();
						return;
					}
					this.worker = worker;
					this.workerSession.attach(worker);
					let handler: (event: MessageEvent<any>) => void;
					const ownsLoad = () =>
						this.isOperationActive(activeOperation) &&
						this.worker === worker &&
						worker.onmessage === handler;
					const failLoad = (error: unknown) => {
						if (!ownsLoad()) return;
						rejectLoad(error);
					};
					handler = (event: MessageEvent<any>) => {
						if (!ownsLoad()) return;
						try {
							reportWorkerProgress(progress, event.data?.progress);
							if (!ownsLoad()) return;
							if (event.data?.load) {
								this.messageInput = event.data.jspi === true;
								progress?.set?.(1);
								if (!ownsLoad()) return;
								resolveLoad();
								return;
							}
							if (event.data?.error) rejectLoad(event.data.error);
						} catch (error) {
							failLoad(error);
						}
					};
					worker.onmessage = handler;
					worker.postMessage({
						load: true,
						moduleUrl: this.moduleUrl,
						manifestUrl: this.manifestUrl,
						outerIntegrity: this.outerIntegrity,
						persistentCache,
						log: _log
					});
				} else {
					const worker = this.worker;
					progress?.set?.(1);
					if (!this.isOperationActive(activeOperation) || this.worker !== worker) return;
					resolveLoad();
				}
			} catch (error) {
				rejectLoad(error);
			}
		});
		const timeoutMs = Math.min(2_147_483_647, limits.assetTimeoutMs + limits.startupTimeoutMs);
		this.bindOperationTimeout(activeOperation, timeoutMs);
		this.bindAbortSignal(activeOperation, signal);
		return loadPromise.finally(() => {
			this.releaseOperation(activeOperation);
			this.cleanupOperation(activeOperation);
		});
	}

	write(input: string) {
		if (this.lldbSession) {
			void this.lldbSession.write(input);
			return;
		}
		if (this.disposed) return;
		this.pendingInput.push(input);
		this.pendingEof = false;
		this.flushPendingInput();
	}

	eof() {
		if (this.lldbSession) {
			void this.lldbSession.eof();
			return;
		}
		if (this.disposed) return;
		this.pendingEof = true;
		this.flushPendingInput();
	}

	private flushPendingInput() {
		if (this.messageInput) {
			flushPendingMessageStdin(this, this.worker, this.uid);
			return;
		}
		if (!this.waitingForInput) return;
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

	async run(
		code: string,
		prepare: boolean,
		log = true,
		progress?: SandboxProgress,
		args: string[] = [],
		options: SandboxExecutionOptions = {}
	): Promise<boolean | string> {
		if (!this.worker && this.moduleUrl && this.outerIntegrity && !this.disposed) {
			await this.load(
				{
					...this.lldbAssets,
					d: {
						moduleUrl: this.moduleUrl,
						manifestUrl: this.manifestUrl,
						integrity: this.outerIntegrity
					}
				},
				'',
				log,
				[],
				options,
				progress
			);
		}
		return this.runLoaded(code, prepare, log, progress, args, options);
	}

	private runLoaded(
		code: string,
		prepare: boolean,
		_log = true,
		_prog?: SandboxProgress,
		args: string[] = [],
		options: SandboxExecutionOptions = {}
	): Promise<boolean | string> {
		let activeOperation: DOperation;
		try {
			activeOperation = this.beginOperation('execute');
		} catch (error) {
			return Promise.reject(error);
		}
		const worker = this.worker;
		if (!worker) {
			return Promise.reject(this.releaseBeforeSession(activeOperation, 'Worker not loaded'));
		}
		let signal: AbortSignal | undefined;
		let unbindPreSessionAbort: () => void = () => undefined;
		let compileArgs: string[];
		let programArgs: string[];
		let limits: ReturnType<typeof resolveExecutionLimits>;
		let workspace: ReturnType<typeof validateExecutionWorkspace>;
		let stdin: SandboxExecutionOptions['stdin'];
		const debugMode = options.debugMode || (options.debug ? 'trace' : 'none');
		try {
			if (debugMode !== 'none' && debugMode !== 'lldb') {
				throw new Error('D debugging requires debugMode: lldb.');
			}
			if (debugMode === 'lldb') {
				if (options.workspaceFiles?.some((file) => file.path !== options.activePath)) {
					throw new Error(
						'The packaged D compiler supports one source file per LLDB session.'
					);
				}
				this.configureLldb(this.lldbAssets, options);
				this.prepareLldb(options, 'main.d');
			}
			signal = options.signal;
			unbindPreSessionAbort = this.bindPreSessionAbort(activeOperation, signal);
			if (!this.isOperationActive(activeOperation)) {
				return Promise.reject(
					this.releaseBeforeSession(activeOperation, 'D execution cancelled')
				);
			}
			({ compileArgs, programArgs } = resolveSandboxExecutionArgs('D', args, options));
			limits = resolveExecutionLimits(options.limits);
			const workspaceFiles = options.workspaceFiles ?? [];
			const activePath = options.activePath ?? 'main.d';
			const workspaceLimits = options.workspaceLimits;
			workspace = validateExecutionWorkspace(code, workspaceFiles, activePath, {
				...workspaceLimits,
				maxFileBytes: Math.min(
					workspaceLimits?.maxFileBytes ?? DEFAULT_WORKSPACE_LIMITS.maxFileBytes,
					limits.maxWorkspaceBytes
				),
				maxTotalBytes: Math.min(
					workspaceLimits?.maxTotalBytes ?? DEFAULT_WORKSPACE_LIMITS.maxTotalBytes,
					limits.maxWorkspaceBytes
				)
			});
			stdin = options.stdin;
			if (!this.isOperationActive(activeOperation) || signal?.aborted) {
				return Promise.reject(
					this.releaseBeforeSession(activeOperation, 'D execution cancelled')
				);
			}
			unbindPreSessionAbort();
		} catch (error) {
			return Promise.reject(this.releaseBeforeSession(activeOperation, error));
		}
		if (!this.isOperationActive(activeOperation)) {
			return Promise.reject(
				this.releaseBeforeSession(activeOperation, 'D execution cancelled')
			);
		}
		const hasExplicitStdin = stdin !== undefined;
		if (hasExplicitStdin) {
			activeOperation.explicitStdin = true;
			this.resetExplicitStdinState();
		}
		this.exit = false;
		const running = new Promise<boolean | string>((resolve, reject) => {
			const _uid = ++this.uid;
			let diagnosticCount = 0;
			let outputBytes = 0;
			const operation = this.workerSession.beginRun(worker, reject);
			const timeoutMs = Math.min(
				2_147_483_647,
				limits.compileTimeoutMs + limits.runTimeoutMs
			);
			const cancelCompileTimeout = this.bindOperationTimeout(activeOperation, timeoutMs);
			this.bindAbortSignal(activeOperation, signal);
			if (!this.isOperationActive(activeOperation)) return;
			let handler: (event: Event & { data: any }) => void;
			let handedOff = false;
			const ownsRun = () =>
				this.isOperationActive(activeOperation) &&
				(handedOff || (this.worker === worker && worker.onmessage === handler)) &&
				_uid === this.uid;
			const claimRun = () => {
				if (!ownsRun()) return false;
				this.lldbPending = false;
				this.finishExplicitStdin(activeOperation);
				this.elapse = Date.now() - this.begin;
				this.exit = true;
				this.waitingForInput = false;
				this.pendingEof = false;
				this.workerSession.complete(operation);
				this.releaseOperation(activeOperation);
				this.cleanupOperation(activeOperation);
				try {
					if (worker.onmessage === handler) worker.onmessage = null;
				} catch {
					// Handler cleanup must not replace the operation result.
				}
				// Only immutable compiler modules survive an execution. Retire the worker, its
				// Emscripten heaps, filesystem and compiled guest before the next run. A
				// prepare-only call has executed no guest; keep its compiled artifact for
				// the following execution instead of compiling the same source twice.
				if (!prepare) this.workerSession.reset();
				return true;
			};
			const failRun = (error: unknown, disposeWorker = false) => {
				if (!ownsRun()) return;
				if (disposeWorker) {
					this.cancelOperation(activeOperation, error);
					return;
				}
				if (!claimRun()) return;
				reject(error);
			};
			handler = (event: Event & { data: any }) => {
				if (!ownsRun()) return;
				try {
					const { output, results, error, buffer, diagnostic, progress, lldbArtifact } =
						event.data;
					if (lldbArtifact) {
						cancelCompileTimeout?.();
						handedOff = true;
						const completion = this.startLldb(
							lldbArtifact,
							options,
							programArgs,
							this.pendingInput,
							this.pendingEof,
							(output) => {
								if (!ownsRun()) return;
								outputBytes += OUTPUT_ENCODER.encode(output).byteLength;
								if (outputBytes > limits.maxOutputBytes) {
									failRun(
										new OutputLimitError(
											`D output exceeded ${limits.maxOutputBytes} bytes`,
											{
												actual: outputBytes,
												limit: limits.maxOutputBytes,
												phase: 'execute',
												runtimeId: 'D'
											}
										),
										true
									);
									return;
								}
								this.output?.(output);
							}
						);
						this.pendingEof = false;
						if (this.workerSession.release(worker)) delete this.worker;
						void completion.then(
							(result) => {
								if (claimRun()) resolve(result);
							},
							(error) => failRun(error)
						);
						return;
					}
					if (
						buffer &&
						!hasExplicitStdin &&
						(!this.messageInput || event.data.runId === _uid)
					) {
						this.waitingForInput = true;
						if (!prepare) {
							reportWorkerInputReady(_prog, 'D runtime ready for input');
							if (!ownsRun()) return;
						}
						this.flushPendingInput();
						if (!ownsRun()) return;
					}
					reportWorkerProgress(_prog, progress);
					if (!ownsRun()) return;
					if (output) {
						const actual =
							outputBytes + OUTPUT_ENCODER.encode(String(output)).byteLength;
						if (actual > limits.maxOutputBytes) {
							failRun(
								new OutputLimitError(
									`D output exceeded ${limits.maxOutputBytes} bytes`,
									{
										actual,
										limit: limits.maxOutputBytes,
										phase: 'execute',
										runtimeId: 'D'
									}
								),
								true
							);
							return;
						}
						outputBytes = actual;
						this.output?.(output);
					}
					if (!ownsRun()) return;
					if (diagnostic) {
						const actual = diagnosticCount + 1;
						if (actual > limits.maxDiagnostics) {
							failRun(
								new DiagnosticLimitError(
									`D diagnostics exceeded ${limits.maxDiagnostics} messages`,
									{
										actual,
										limit: limits.maxDiagnostics,
										phase: 'execute',
										runtimeId: 'D'
									}
								),
								true
							);
							return;
						}
						diagnosticCount = actual;
						this.oncompilerdiagnostic?.(diagnostic);
					}
					if (!ownsRun()) return;
					if (results) {
						if (!claimRun()) return;
						resolve(results as string);
						return;
					}
					if (error) failRun(error);
				} catch (error) {
					failRun(error, true);
				}
			};
			worker.onmessage = handler;
			if (!ownsRun()) return;
			this.begin = Date.now();
			try {
				const modulePorts: Partial<Record<'ldc2' | 'lld', MessagePort>> = {};
				const profile = WASM_D_COMPILER_PROFILE;
				// Custom runtime bundles keep their independent compiler path. A worker
				// cannot choose the host's receipt, loader profile or authorization key.
				if (
					typeof MessageChannel === 'function' &&
					this.outerIntegrity?.['runtime/runtime-manifest.v1.json'].sha256 ===
						profile.manifestSha256 &&
					this.outerIntegrity?.['index.js'].sha256 ===
						WASM_D_OUTER_ASSET_RECEIPTS['index.js'].sha256
				) {
					for (const kind of ['ldc2', 'lld'] as const) {
						const service = createRuntimeWasmModuleService({
							cache: this.runtimeAssetCache,
							receipt: profile[kind],
							identity: JSON.stringify([
								'wasm-d-verified-compiler-v1',
								this.activeDAssetsKey,
								profile.version,
								profile.manifestSha256,
								kind,
								...(kind === 'lld'
									? [
											profile.lldProfile,
											profile.lldLoaderSha256,
											profile.lldDataSha256
										]
									: [])
							]),
							compileKey:
								kind === 'lld'
									? 'emscripten-lld16-instantiate-v1'
									: 'ldc2-wasi-preview1-v1',
							maxAssetBytes: limits.maxAssetBytes,
							signal
						});
						activeOperation.cleanups.push(() => service.close());
						modulePorts[kind] = service.port;
					}
				}
				const message = {
					code,
					prepare,
					...(this.messageInput
						? { runId: _uid }
						: { buffer: prepareStdinBuffer(this.buffer) }),
					compileArgs,
					args: programArgs,
					stdin,
					fileName: workspace.activePath,
					log: _log,
					debugMode,
					...(modulePorts.ldc2 ? { compilerModulePorts: modulePorts } : {})
				};
				const transfers = Object.values(modulePorts);
				if (transfers.length) worker.postMessage(message, transfers);
				else worker.postMessage(message);
			} catch (error) {
				failRun(error, true);
			}
		});
		return running.finally(() => {
			if (this.releaseOperation(activeOperation)) {
				this.finishExplicitStdin(activeOperation);
				this.exit = true;
			}
			this.cleanupOperation(activeOperation);
		});
	}

	private cancelOperation(operation: DOperation, reason: unknown) {
		if (!this.isOperationActive(operation)) return;
		operation.cancelled = true;
		operation.cancellationReason = reason;
		// Retain ownership while stop listeners run so reentrant cancellation cannot
		// replace the original reason or start a replacement before teardown finishes.
		void this.stopLldb();
		this.finishCancellation(operation);
	}

	private finishCancellation(operation: DOperation) {
		if (!this.releaseOperation(operation)) return;
		this.uid += 1;
		this.finishExplicitStdin(operation);
		this.waitingForInput = false;
		this.pendingEof = false;
		this.exit = true;
		this.workerSession.terminate(operation.cancellationReason);
		this.cleanupOperation(operation);
	}

	setRuntimeAssetCache(cache: RuntimeAssetCache) {
		if (cache === this.runtimeAssetCache) return;
		if (this.worker || this.activeOperation || this.disposed) {
			throw new Error(
				'Cannot replace the D runtime asset cache while its worker is active or disposed'
			);
		}
		if (this.ownsRuntimeAssetCache) this.runtimeAssetCache.dispose();
		this.runtimeAssetCache = cache;
		this.ownsRuntimeAssetCache = false;
	}

	kill() {
		this.terminate();
	}

	terminate(reason: unknown = 'Process terminated') {
		if (this.disposed) return;
		const activeOperation = this.activeOperation;
		if (activeOperation) {
			this.cancelOperation(activeOperation, reason);
			return;
		}
		void this.stopLldb();
		this.waitingForInput = false;
		this.pendingEof = false;
		this.uid += 1;
		this.workerSession.terminate(reason);
		this.exit = true;
	}

	async clear() {
		if (this.disposed) return;
		this.pendingInput = [];
		this.waitingForInput = false;
		this.pendingEof = false;
		if (this.legacyBuffer) resetBufferedStdin(this.legacyBuffer);
		if (this.activeOperation) {
			this.terminate();
			return;
		}
		if (this.worker) this.worker.onmessage = null;
	}

	dispose() {
		if (this.disposePromise) return this.disposePromise;
		this.disposed = true;
		this.disposePromise = Promise.resolve();

		const activeOperation = this.activeOperation;
		if (activeOperation && !activeOperation.cancelled) {
			activeOperation.cancelled = true;
			activeOperation.cancellationReason = this.disposeCancellation;
		}
		void this.stopLldb();
		if (this.ownsRuntimeAssetCache) this.runtimeAssetCache.dispose();
		delete this.worker;
		this.moduleUrl = '';
		this.manifestUrl = '';
		this.outerIntegrity = undefined;
		this.activeDAssetsKey = '';
		this.lldbAssets = {};
		this.output = null;
		this.oncompilerdiagnostic = undefined;
		this.resetExplicitStdinState();
		if (activeOperation) {
			this.finishCancellation(activeOperation);
		} else {
			this.uid += 1;
			this.workerSession.terminate(this.disposeCancellation);
			this.exit = true;
		}
		return this.disposePromise;
	}
}

export default D;
