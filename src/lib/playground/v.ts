import { WorkerAssetBridge } from '$lib/playground/assetBridge';
import { CompiledLldbSandbox } from '$lib/playground/compiledLldb';
import type { RuntimeAssetCache } from '$lib/playground/runtimeAssetCache';
import {
	resolveVBaseUrl,
	resolveRuntimeAssetConfig,
	type PlaygroundRuntimeAssets
} from '$lib/playground/assets';
import {
	BusyError,
	CancelledError,
	DEFAULT_WORKSPACE_LIMITS,
	OutputLimitError,
	RuntimeConfigurationError,
	TimeoutError,
	resolveExecutionLimits,
	resolveRuntimeAssetCacheOptions,
	validateExecutionWorkspace
} from '@wasm-idle/core';
import type { SandboxExecutionOptions } from '$lib/playground/options';
import { resolveSandboxExecutionArgs } from '$lib/playground/options';
import type { Sandbox, SandboxProgress } from '$lib/playground/sandbox';
import {
	createWasmIdleSharedBuffer,
	type WasmIdleSharedBuffer
} from '$lib/playground/sharedBuffer';
import { WorkerSession } from '$lib/playground/workerSession';
import { reportWorkerInputReady } from '$lib/playground/workerProgress';
import {
	flushPendingMessageStdin,
	prepareStdinBuffer,
	flushBufferedEof,
	flushQueuedStdin,
	resetBufferedStdin
} from '$lib/playground/stdinBuffer';

type VOperation = {
	token: symbol;
	phase: 'startup' | 'execute';
	cancelled: boolean;
	cancellationReason?: unknown;
	cleanedUp: boolean;
	cleanups: Array<() => void>;
	explicitStdin: boolean;
};

const OUTPUT_ENCODER = new TextEncoder();

const abortReason = (signal: AbortSignal, phase: VOperation['phase']) =>
	signal.reason !== undefined
		? signal.reason
		: new DOMException(
				phase === 'startup' ? 'V runtime startup aborted' : 'V execution aborted',
				'AbortError'
			);

class VLang extends CompiledLldbSandbox implements Sandbox {
	protected lldbEntryFunction = 'main__main';
	language = 'V';
	worker?: Worker = <any>null;
	private legacyBuffer?: WasmIdleSharedBuffer;
	get buffer() {
		return (this.legacyBuffer ??= createWasmIdleSharedBuffer(4096));
	}
	pendingInput: string[] = [];
	private messageInput = false;
	begin = 0;
	elapse = 0;
	uid = 0;
	log = true;
	waitingForInput = false;
	pendingEof = false;
	exit = true;
	assetBridge: WorkerAssetBridge | null = null;
	activeVBaseUrl = '';
	private activeOperation: VOperation | null = null;
	private runtimeAssetCache?: RuntimeAssetCache;
	private disposed = false;
	private disposePromise: Promise<void> | null = null;
	private readonly disposeCancellation = new CancelledError('V sandbox disposed', {
		phase: 'dispose',
		runtimeId: 'V',
		recoverable: false
	});
	private readonly workerSession = new WorkerSession({
		label: 'V',
		onDispose: (worker) => {
			if (this.worker === worker) {
				const assetBridge = this.assetBridge;
				delete this.worker;
				this.assetBridge = null;
				this.activeVBaseUrl = '';
				try {
					assetBridge?.dispose();
				} catch {
					// Asset cleanup must not replace the worker operation result.
				}
			}
			this.exit = true;
			this.waitingForInput = false;
			this.pendingEof = false;
		}
	});

	setRuntimeAssetCache(cache: RuntimeAssetCache) {
		if (this.runtimeAssetCache === cache) return;
		if (this.disposed || this.worker || this.activeOperation) {
			throw new RuntimeConfigurationError('Cannot replace an active V compiler cache');
		}
		this.runtimeAssetCache = cache;
	}

	private beginOperation(phase: VOperation['phase']) {
		if (this.disposed) {
			throw new RuntimeConfigurationError('V sandbox is disposed', {
				phase: 'dispose',
				runtimeId: 'V'
			});
		}
		if (this.activeOperation) {
			throw new BusyError('V runtime already has an active operation', {
				runtimeId: 'V',
				phase: this.activeOperation.phase
			});
		}
		const operation: VOperation = {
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

	private isOperationActive(operation: VOperation) {
		return this.activeOperation?.token === operation.token && !operation.cancelled;
	}

	private releaseOperation(operation: VOperation) {
		if (this.activeOperation?.token !== operation.token) return false;
		this.activeOperation = null;
		return true;
	}

	private cleanupOperation(operation: VOperation) {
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

	private releaseBeforeSession(operation: VOperation, reason: unknown) {
		const outcome = operation.cancelled ? operation.cancellationReason : reason;
		this.releaseOperation(operation);
		this.cleanupOperation(operation);
		return outcome;
	}

	private bindPreSessionAbort(operation: VOperation, signal: AbortSignal | undefined) {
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

	private bindAbortSignal(operation: VOperation, signal: AbortSignal | undefined) {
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

	private bindOperationTimeout(operation: VOperation, timeoutMs: number) {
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
					new TimeoutError(`V ${label} timed out after ${timeoutMs} ms`, {
						phase: operation.phase,
						runtimeId: 'V',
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

	private finishExplicitStdin(operation: VOperation) {
		if (!operation.explicitStdin) return;
		operation.explicitStdin = false;
		this.resetExplicitStdinState();
	}

	load(
		runtimeAssets: string | PlaygroundRuntimeAssets = '',
		code = '',
		log = true,
		args: string[] = [],
		options: SandboxExecutionOptions = {},
		progress?: SandboxProgress
	) {
		let operation: VOperation;
		try {
			operation = this.beginOperation('startup');
		} catch (error) {
			return Promise.reject(error);
		}
		let signal: AbortSignal | undefined;
		let limits: ReturnType<typeof resolveExecutionLimits>;
		let unbindPreSessionAbort: () => void = () => undefined;
		try {
			this.configureLldb(runtimeAssets, options);
			signal = options.signal;
			unbindPreSessionAbort = this.bindPreSessionAbort(operation, signal);
			if (!this.isOperationActive(operation) || signal?.aborted) {
				return Promise.reject(
					this.releaseBeforeSession(operation, 'V runtime startup cancelled')
				);
			}
			limits = resolveExecutionLimits(options.limits);
			if (!this.isOperationActive(operation) || signal?.aborted) {
				return Promise.reject(
					this.releaseBeforeSession(operation, 'V runtime startup cancelled')
				);
			}
			unbindPreSessionAbort();
		} catch (error) {
			return Promise.reject(this.releaseBeforeSession(operation, error));
		}
		if (!this.isOperationActive(operation)) {
			return Promise.reject(
				this.releaseBeforeSession(operation, 'V runtime startup cancelled')
			);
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
				const currentUrl = typeof window !== 'undefined' ? window.location.href : '';
				const clangAssets = resolveRuntimeAssetConfig('clang', runtimeAssets, currentUrl);
				if (!this.isOperationActive(operation)) return;
				const vBaseUrl = resolveVBaseUrl(runtimeAssets, currentUrl);
				if (!this.isOperationActive(operation)) return;
				const needsWorkerReset =
					!this.worker ||
					!this.assetBridge ||
					!this.assetBridge.matches(clangAssets, limits.maxAssetBytes) ||
					this.activeVBaseUrl !== vBaseUrl;
				if (needsWorkerReset && this.worker) {
					this.workerSession.reset();
				}
				if (!this.worker) {
					const WorkerConstructor = (await import('$lib/playground/worker/v?worker'))
						.default;
					if (!this.isOperationActive(operation)) return;
					const worker = new WorkerConstructor();
					if (!this.isOperationActive(operation)) {
						worker.terminate();
						return;
					}
					let assetBridge: WorkerAssetBridge;
					try {
						assetBridge = new WorkerAssetBridge(
							worker,
							'clang',
							clangAssets,
							progress,
							limits.maxAssetBytes,
							false,
							this.runtimeAssetCache
						);
					} catch (error) {
						try {
							worker.terminate();
						} catch {
							// Worker cleanup must not replace the progress callback error.
						}
						throw error;
					}
					if (!this.isOperationActive(operation)) {
						try {
							assetBridge.dispose();
						} catch {
							// Stale asset cleanup is best effort.
						}
						try {
							worker.terminate();
						} catch {
							// The unattached worker is already detached.
						}
						return;
					}
					this.worker = worker;
					this.assetBridge = assetBridge;
					this.workerSession.attach(worker);
					let handler: (event: MessageEvent<any>) => void;
					const ownsWorker = () =>
						this.worker === worker &&
						this.assetBridge === assetBridge &&
						worker.onmessage === handler;
					const ownsLoad = () => this.isOperationActive(operation) && ownsWorker();
					handler = (event: MessageEvent<any>) => {
						if (!ownsWorker()) return;
						try {
							if (assetBridge.handleMessage(event)) return;
							if (!ownsLoad()) return;
							if (event.data?.progress != null) {
								progress?.set?.(event.data.progress);
								if (!ownsLoad()) return;
							}
							if (event.data?.load) {
								this.messageInput = event.data.jspi === true;
								this.log = log;
								this.activeVBaseUrl = vBaseUrl;
								resolveOperation();
								return;
							}
							if (event.data?.error !== undefined) rejectOperation(event.data.error);
						} catch (error) {
							rejectOperation(error);
						}
					};
					worker.onmessage = handler;
					worker.postMessage({
						load: true,
						log,
						code,
						args,
						clangAssets: {
							baseUrl: clangAssets.baseUrl,
							maxAssetBytes: limits.maxAssetBytes,
							useAssetBridge: clangAssets.useAssetBridge
						},
						vBaseUrl,
						persistentCache: resolveRuntimeAssetCacheOptions(
							typeof runtimeAssets === 'object'
								? runtimeAssets.persistentCache
								: undefined,
							options.persistentCache
						),
						maxAssetBytes: limits.maxAssetBytes
					});
				} else {
					const worker = this.worker;
					const assetBridge = this.assetBridge;
					if (!assetBridge) {
						return rejectOperation('V asset bridge is not loaded');
					}
					assetBridge.rebind(worker, clangAssets, progress, limits.maxAssetBytes);
					if (
						!this.isOperationActive(operation) ||
						this.worker !== worker ||
						this.assetBridge !== assetBridge
					) {
						return;
					}
					worker.postMessage({ log });
					this.log = log;
					this.activeVBaseUrl = vBaseUrl;
					resolveOperation();
				}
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
		if (!this.waitingForInput) return;
		if (this.messageInput) {
			flushPendingMessageStdin(this, this.worker, this.uid);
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

	async run(
		code: string,
		prepare: boolean,
		log = this.log,
		prog?: SandboxProgress,
		args: string[] = [],
		options: SandboxExecutionOptions = {}
	): Promise<boolean | string> {
		let activeOperation: VOperation;
		try {
			activeOperation = this.beginOperation('execute');
		} catch (error) {
			return Promise.reject(error);
		}
		let signal: AbortSignal | undefined;
		let unbindPreSessionAbort: () => void = () => undefined;
		let worker: Worker;
		let assetBridge: WorkerAssetBridge;
		let compileArgs: string[];
		let programArgs: string[];
		let limits: ReturnType<typeof resolveExecutionLimits>;
		let workspace: ReturnType<typeof validateExecutionWorkspace>;
		let stdin: SandboxExecutionOptions['stdin'];
		const debugMode = options.debugMode || (options.debug ? 'trace' : 'none');
		try {
			if (!this.isOperationActive(activeOperation)) {
				return Promise.reject(
					this.releaseBeforeSession(activeOperation, 'V execution cancelled')
				);
			}
			if (debugMode !== 'none' && debugMode !== 'lldb') {
				return Promise.reject(
					this.releaseBeforeSession(
						activeOperation,
						'V debugging requires debugMode: lldb.'
					)
				);
			}
			if (debugMode === 'lldb') {
				this.prepareLldb(options, 'main.v');
			}
			signal = options.signal;
			unbindPreSessionAbort = this.bindPreSessionAbort(activeOperation, signal);
			if (!this.isOperationActive(activeOperation) || signal?.aborted) {
				return Promise.reject(
					this.releaseBeforeSession(activeOperation, 'V execution cancelled')
				);
			}
			const currentWorker = this.worker;
			worker = currentWorker as Worker;
			if (!worker) throw 'Worker not loaded';
			const currentAssetBridge = this.assetBridge;
			assetBridge = currentAssetBridge as WorkerAssetBridge;
			if (!assetBridge) throw 'V asset bridge is not loaded';
			({ compileArgs, programArgs } = resolveSandboxExecutionArgs(
				this.language,
				args,
				options
			));
			limits = resolveExecutionLimits(options.limits);
			const workspaceFiles = options.workspaceFiles ?? [];
			const activePath = options.activePath ?? 'main.v';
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
					this.releaseBeforeSession(activeOperation, 'V execution cancelled')
				);
			}
			unbindPreSessionAbort();
		} catch (error) {
			return Promise.reject(this.releaseBeforeSession(activeOperation, error));
		}
		if (!this.isOperationActive(activeOperation)) {
			return Promise.reject(
				this.releaseBeforeSession(activeOperation, 'V execution cancelled')
			);
		}
		const hasExplicitStdin = stdin !== undefined;
		if (hasExplicitStdin) {
			activeOperation.explicitStdin = true;
			this.resetExplicitStdinState();
		}
		this.exit = false;
		try {
			return await new Promise<boolean | string>((resolve, reject) => {
				let outputBytes = 0;
				const workerOperation = this.workerSession.beginRun(worker, reject);
				const timeoutMs = Math.min(
					2_147_483_647,
					limits.compileTimeoutMs + limits.runTimeoutMs
				);
				const cancelCompileTimeout = this.bindOperationTimeout(activeOperation, timeoutMs);
				this.bindAbortSignal(activeOperation, signal);
				if (!this.isOperationActive(activeOperation)) return;
				const runUid = ++this.uid;
				let handler: (event: Event & { data: any }) => void;
				let handedOff = false;
				const ownsWorker = () =>
					this.worker === worker &&
					this.assetBridge === assetBridge &&
					worker.onmessage === handler;
				const ownsRun = () =>
					this.isOperationActive(activeOperation) &&
					(handedOff || ownsWorker()) &&
					runUid === this.uid;
				const claimRun = () => {
					if (!ownsRun()) return false;
					this.lldbPending = false;
					this.finishExplicitStdin(activeOperation);
					this.workerSession.complete(workerOperation);
					this.releaseOperation(activeOperation);
					this.cleanupOperation(activeOperation);
					this.elapse = Date.now() - this.begin;
					this.exit = true;
					this.waitingForInput = false;
					this.pendingEof = false;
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
				handler = (event) => {
					if (!ownsWorker()) return;
					try {
						if (assetBridge.handleMessage(event as MessageEvent<any>)) return;
						if (!ownsRun()) return;
						const {
							output,
							results,
							log: workerLog,
							error,
							buffer,
							progress,
							lldbArtifact
						} = event.data;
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
												`V output exceeded ${limits.maxOutputBytes} bytes`,
												{
													actual: outputBytes,
													limit: limits.maxOutputBytes,
													phase: 'execute',
													runtimeId: 'V'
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
							if (this.workerSession.release(worker)) {
								assetBridge.dispose();
								this.assetBridge = null;
								delete this.worker;
							}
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
							(!this.messageInput || event.data.runId === runUid)
						) {
							this.waitingForInput = true;
							if (!prepare) {
								reportWorkerInputReady(prog, 'V runtime ready for input');
								if (!ownsRun()) return;
							}
							this.flushPendingInput();
							if (!ownsRun()) return;
						}
						if (output) {
							const actual =
								outputBytes + OUTPUT_ENCODER.encode(String(output)).byteLength;
							if (actual > limits.maxOutputBytes) {
								failRun(
									new OutputLimitError(
										`V output exceeded ${limits.maxOutputBytes} bytes`,
										{
											actual,
											limit: limits.maxOutputBytes,
											phase: 'execute',
											runtimeId: 'V'
										}
									),
									true
								);
								return;
							}
							outputBytes = actual;
							this.output?.(output);
							if (!ownsRun()) return;
						}
						if (results !== undefined) {
							if (!claimRun()) return;
							resolve(results as boolean | string);
							return;
						}
						if (workerLog) {
							console.log(workerLog);
							if (!ownsRun()) return;
						}
						if (error !== undefined) {
							failRun(error);
							return;
						}
						if (progress != null) {
							prog?.set?.(progress);
							if (!ownsRun()) return;
						}
					} catch (error) {
						failRun(error, true);
					}
				};
				worker.onmessage = handler;
				if (!ownsRun()) return;
				this.begin = Date.now();
				try {
					worker.postMessage({
						code,
						prepare,
						...(this.messageInput
							? { runId: runUid }
							: { buffer: prepareStdinBuffer(this.buffer) }),
						stdin,
						log,
						compileArgs,
						programArgs,
						activePath: workspace.activePath,
						workspaceFiles: workspace.workspaceFiles,
						debugMode
					});
				} catch (error) {
					failRun(error);
				}
			});
		} finally {
			if (this.releaseOperation(activeOperation)) {
				this.finishExplicitStdin(activeOperation);
				this.exit = true;
			}
			this.cleanupOperation(activeOperation);
		}
	}

	private cancelOperation(operation: VOperation, reason: unknown) {
		if (!this.isOperationActive(operation)) return;
		operation.cancelled = true;
		operation.cancellationReason = reason;
		// Retain ownership while stop listeners run so reentrant cancellation cannot
		// replace the original reason or start a replacement before teardown finishes.
		void this.stopLldb();
		this.finishCancellation(operation);
	}

	private finishCancellation(operation: VOperation) {
		if (!this.releaseOperation(operation)) return;
		this.finishExplicitStdin(operation);
		this.waitingForInput = false;
		this.pendingEof = false;
		this.uid += 1;
		this.workerSession.terminate(operation.cancellationReason);
		this.exit = true;
		this.cleanupOperation(operation);
	}

	kill() {
		this.terminate();
	}

	terminate(reason: unknown = 'Process terminated') {
		if (this.disposed) return;
		const operation = this.activeOperation;
		if (operation) {
			this.cancelOperation(operation, reason);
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
		this.terminate();
		this.pendingInput = [];
		this.waitingForInput = false;
		this.pendingEof = false;
		if (this.legacyBuffer) resetBufferedStdin(this.legacyBuffer);
		await new Promise((resolve) => setTimeout(resolve, 200));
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
		const assetBridge = this.assetBridge;
		delete this.worker;
		this.assetBridge = null;
		this.activeVBaseUrl = '';
		this.output = undefined;
		this.resetExplicitStdinState();
		try {
			assetBridge?.dispose();
		} catch {
			// Asset cleanup is best effort after host state becomes unreachable.
		}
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

export default VLang;
