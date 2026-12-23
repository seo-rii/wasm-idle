import { requireDebugCommandTransport } from './debugMailbox';
import { ScriptExitError } from './executionObservation';
import type { WorkspaceFile } from '@wasm-idle/core';
import {
	resolveRubyRuntimeAssetConfig,
	resolveGolfscriptRuntimeAssetConfig,
	type PlaygroundRuntimeAssets
} from '$lib/playground/assets';
import {
	GOLFSCRIPT_RUNTIME_DIRECTORY,
	WASM_GOLFSCRIPT_INTERPRETER_RECEIPT
} from '$lib/playground/wasmGolfscriptVersion';
import {
	createRubyRuntimeOwnedPreflightDelivery,
	preflightVerifiedRubyRuntimeAssets
} from '$lib/playground/rubyAssets';
import {
	resolveSandboxExecutionArgs,
	type DebugCommand,
	type DebugSessionEvent,
	type CompilerDiagnostic,
	type SandboxExecutionOptions
} from '$lib/playground/options';
import type { Sandbox, SandboxProgress } from '$lib/playground/sandbox';
import {
	prepareStdinBuffer,
	flushPendingMessageStdin,
	flushBufferedEof,
	flushQueuedStdin,
	resetBufferedStdin
} from '$lib/playground/stdinBuffer';
import { createWasmIdleSharedBuffer } from '$lib/playground/sharedBuffer';
import { WorkerSession } from '$lib/playground/workerSession';
import { RubyDebugSession } from './rubyDebug';
import { DebugDeadline } from './debugDeadline';
import { reportWorkerInputReady, reportWorkerProgress } from '$lib/playground/workerProgress';
import {
	BusyError,
	AssetTooLargeError,
	CancelledError,
	DEFAULT_WORKSPACE_LIMITS,
	DiagnosticLimitError,
	OutputLimitError,
	RUBY_MAX_ASSET_BYTES,
	RUBY_MAX_MANIFEST_BYTES,
	RUBY_MAX_MODULE_BYTES,
	RuntimeConfigurationError,
	TimeoutError,
	fetchPinnedRuntimeAsset,
	resolveExecutionLimits,
	resolveRuntimeAssetCacheOptions,
	validateExecutionWorkspace
} from '@wasm-idle/core';

type RubyOperation = {
	token: symbol;
	phase: 'startup' | 'execute';
	cancelled: boolean;
	cancellationReason?: unknown;
	explicitStdin: boolean;
	ownsStdin: boolean;
	cleanedUp: boolean;
	cleanups: Array<() => void>;
};

const OUTPUT_ENCODER = new TextEncoder();

const abortReason = (signal: AbortSignal, phase: RubyOperation['phase'], label: string) =>
	signal.reason !== undefined
		? signal.reason
		: new DOMException(
				phase === 'startup'
					? `${label} runtime startup aborted`
					: `${label} execution aborted`,
				'AbortError'
			);

class Ruby implements Sandbox {
	output: any = null;
	worker?: Worker;
	private legacyBuffer?: ReturnType<typeof createWasmIdleSharedBuffer>;
	get buffer() {
		return (this.legacyBuffer ??= createWasmIdleSharedBuffer(1024));
	}
	pendingInput: string[] = [];
	begin = 0;
	elapse = 0;
	uid = 0;
	private messageInput = false;
	exit = true;
	wasmUrl = '';
	moduleUrl = '';
	private runtimeAssetKey = '';
	oncompilerdiagnostic?: (diagnostic: CompilerDiagnostic) => void;
	ondebug?: (event: DebugSessionEvent) => void;
	private debugSession?: RubyDebugSession;
	waitingForInput = false;
	pendingEof = false;
	private activeOperation: RubyOperation | null = null;
	private disposed = false;
	private disposePromise: Promise<void> | null = null;
	private readonly disposeCancellation: CancelledError;
	private readonly workerSession: WorkerSession;

	constructor(private readonly workerLanguage: 'ruby' | 'golfscript' = 'ruby') {
		this.disposeCancellation = new CancelledError(`${this.runtimeLabel} sandbox disposed`, {
			phase: 'dispose',
			runtimeId: this.runtimeId,
			recoverable: false
		});
		this.workerSession = new WorkerSession({
			label: this.runtimeLabel,
			onDispose: (worker) => {
				if (this.worker !== worker) return;
				delete this.worker;
				this.exit = true;
				this.waitingForInput = false;
				this.pendingEof = false;
			}
		});
	}

	private get runtimeId() {
		return this.workerLanguage === 'golfscript' ? 'GOLFSCRIPT' : 'RUBY';
	}

	private get runtimeLabel() {
		return this.workerLanguage === 'golfscript' ? 'GolfScript' : 'Ruby';
	}

	private get defaultSourcePath() {
		return this.workerLanguage === 'golfscript' ? 'main.gs' : 'main.rb';
	}

	private validateRuntimeNamespace(activePath: string | undefined, files: WorkspaceFile[]) {
		if (this.workerLanguage !== 'golfscript') return;
		if (
			[activePath ?? this.defaultSourcePath, ...files.map((file) => file.path)].some(
				(path) =>
					path === GOLFSCRIPT_RUNTIME_DIRECTORY ||
					path.startsWith(`${GOLFSCRIPT_RUNTIME_DIRECTORY}/`)
			)
		) {
			throw new RuntimeConfigurationError(
				'GolfScript workspace conflicts with its private runtime mount',
				{
					phase: 'configuration',
					runtimeId: this.runtimeId
				}
			);
		}
	}

	private beginOperation(phase: RubyOperation['phase']) {
		if (this.disposed) {
			throw new RuntimeConfigurationError(`${this.runtimeLabel} sandbox is disposed`, {
				phase: 'dispose',
				runtimeId: this.runtimeId
			});
		}
		if (this.activeOperation) {
			throw new BusyError(`${this.runtimeLabel} runtime already has an active operation`, {
				runtimeId: this.runtimeId,
				phase: this.activeOperation.phase
			});
		}
		const operation: RubyOperation = {
			token: Symbol(phase),
			phase,
			cancelled: false,
			explicitStdin: false,
			ownsStdin: false,
			cleanedUp: false,
			cleanups: []
		};
		this.activeOperation = operation;
		return operation;
	}

	private isOperationActive(operation: RubyOperation) {
		return this.activeOperation?.token === operation.token && !operation.cancelled;
	}

	private releaseOperation(operation: RubyOperation) {
		if (this.activeOperation?.token !== operation.token) return false;
		this.activeOperation = null;
		return true;
	}

	private cleanupOperation(operation: RubyOperation) {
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

	private releaseBeforeSession(operation: RubyOperation, reason: unknown) {
		const outcome = operation.cancelled ? operation.cancellationReason : reason;
		this.releaseOperation(operation);
		this.cleanupOperation(operation);
		return outcome;
	}

	private bindPreSessionAbort(operation: RubyOperation, signal: AbortSignal | undefined) {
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
				reason = abortReason(signal, operation.phase, this.runtimeLabel);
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

	private bindAbortSignal(operation: RubyOperation, signal: AbortSignal | undefined) {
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

	private bindOperationTimeout(operation: RubyOperation, timeoutMs: number) {
		if (!this.isOperationActive(operation)) return;
		let timeout: ReturnType<typeof setTimeout> | undefined;
		operation.cleanups.push(() => {
			if (timeout !== undefined) clearTimeout(timeout);
		});
		try {
			timeout = setTimeout(() => {
				if (!this.isOperationActive(operation)) return;
				const label = operation.phase === 'startup' ? 'startup' : 'execution';
				this.cancelOperation(
					operation,
					new TimeoutError(
						`${this.runtimeLabel} ${label} timed out after ${timeoutMs} ms`,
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

	private resetSharedStdinBuffer() {
		try {
			if (this.legacyBuffer) resetBufferedStdin(this.legacyBuffer);
		} catch {
			// Stdin cleanup must not replace the execution result.
		}
	}

	private prepareRunStdin(operation: RubyOperation, explicitStdin: boolean) {
		operation.ownsStdin = true;
		operation.explicitStdin = explicitStdin;
		if (explicitStdin) {
			this.pendingInput = [];
			this.pendingEof = false;
		}
		this.waitingForInput = false;
		this.resetSharedStdinBuffer();
	}

	private finishRunStdin(operation: RubyOperation) {
		if (!operation.ownsStdin) return;
		const resetSharedBuffer = operation.explicitStdin;
		operation.ownsStdin = false;
		operation.explicitStdin = false;
		this.pendingInput = [];
		this.pendingEof = false;
		this.waitingForInput = false;
		if (resetSharedBuffer) this.resetSharedStdinBuffer();
	}

	private cancelOperation(operation: RubyOperation, reason: unknown) {
		if (!this.isOperationActive(operation)) return;
		operation.cancelled = true;
		operation.cancellationReason = reason;
		this.finishRunStdin(operation);
		this.activeOperation = null;
		this.waitingForInput = false;
		this.pendingEof = false;
		this.uid += 1;
		this.exit = true;
		this.workerSession.terminate(reason);
		this.cleanupOperation(operation);
	}

	load(
		runtimeAssets: string | PlaygroundRuntimeAssets = '',
		_code = '',
		_log = true,
		_args: string[] = [],
		options: SandboxExecutionOptions<WorkspaceFile> = {},
		progress?: SandboxProgress
	) {
		let activeOperation: RubyOperation;
		try {
			activeOperation = this.beginOperation('startup');
		} catch (error) {
			return Promise.reject(error);
		}
		let limits: ReturnType<typeof resolveExecutionLimits>;
		let nextConfig: ReturnType<typeof resolveRubyRuntimeAssetConfig>;
		let golfscriptConfig: ReturnType<typeof resolveGolfscriptRuntimeAssetConfig> | undefined;
		let startupContext: {
			args: string[];
			activePath: string;
			workspaceFiles: WorkspaceFile[];
		};
		let nextAssetKey: string;
		let signal: AbortSignal | undefined;
		let unbindPreSessionAbort: () => void = () => undefined;
		try {
			signal = options.signal;
			unbindPreSessionAbort = this.bindPreSessionAbort(activeOperation, signal);
			if (!this.isOperationActive(activeOperation)) {
				return Promise.reject(
					this.releaseBeforeSession(
						activeOperation,
						`${this.runtimeLabel} runtime startup cancelled`
					)
				);
			}
			limits = resolveExecutionLimits(options.limits);
			if (!this.isOperationActive(activeOperation) || signal?.aborted) {
				return Promise.reject(
					this.releaseBeforeSession(
						activeOperation,
						`${this.runtimeLabel} runtime startup cancelled`
					)
				);
			}
			const workspace = validateExecutionWorkspace(
				_code,
				options.workspaceFiles ?? [],
				options.activePath ?? this.defaultSourcePath,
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
			this.validateRuntimeNamespace(workspace.activePath, workspace.workspaceFiles);
			startupContext = {
				args: [...resolveSandboxExecutionArgs(this.runtimeId, _args, options).programArgs],
				activePath: workspace.activePath ?? this.defaultSourcePath,
				workspaceFiles: workspace.workspaceFiles.map((file) => ({
					path: file.path,
					content: file.content
				}))
			};
			if (!this.isOperationActive(activeOperation) || signal?.aborted) {
				return Promise.reject(
					this.releaseBeforeSession(
						activeOperation,
						`${this.runtimeLabel} runtime startup cancelled`
					)
				);
			}
			const currentUrl = typeof window !== 'undefined' ? window.location.href : '';
			nextConfig = resolveRubyRuntimeAssetConfig(runtimeAssets, currentUrl);
			golfscriptConfig =
				this.workerLanguage === 'golfscript'
					? resolveGolfscriptRuntimeAssetConfig(runtimeAssets, currentUrl)
					: undefined;
			const effectiveMaxAssetBytes = Math.min(limits.maxAssetBytes, RUBY_MAX_ASSET_BYTES);
			if (!nextConfig.splitStdlib) {
				for (const [label, bytes, limit] of [
					[
						'manifest',
						nextConfig.preflightProfile.manifestReceipt.bytes,
						Math.min(effectiveMaxAssetBytes, RUBY_MAX_MANIFEST_BYTES)
					],
					[
						'module JavaScript',
						nextConfig.preflightProfile.moduleJavaScriptReceipt.bytes,
						Math.min(effectiveMaxAssetBytes, RUBY_MAX_MODULE_BYTES)
					],
					[
						'Wasm storage',
						nextConfig.preflightProfile.wasmReceipt.bytes,
						effectiveMaxAssetBytes
					],
					[
						'Wasm logical',
						nextConfig.preflightProfile.wasmReceipt.uncompressedBytes,
						effectiveMaxAssetBytes
					]
				] as const) {
					if ((bytes ?? 0) > limit) {
						throw new AssetTooLargeError(
							`${this.runtimeLabel} runtime ${label} exceeds the ${limit} byte limit`,
							{
								actual: bytes,
								limit,
								phase: 'asset',
								profileId: nextConfig.preflightProfile.profileId,
								runtimeId: this.runtimeId
							}
						);
					}
				}
			}
			nextAssetKey = JSON.stringify([
				nextConfig.preflightKey,
				effectiveMaxAssetBytes,
				...(golfscriptConfig ? [golfscriptConfig.assetKey] : [])
			]);
			if (!this.isOperationActive(activeOperation) || signal?.aborted) {
				return Promise.reject(
					this.releaseBeforeSession(
						activeOperation,
						`${this.runtimeLabel} runtime startup cancelled`
					)
				);
			}
		} catch (error) {
			return Promise.reject(this.releaseBeforeSession(activeOperation, error));
		}
		if (!this.isOperationActive(activeOperation)) {
			return Promise.reject(
				this.releaseBeforeSession(
					activeOperation,
					`${this.runtimeLabel} runtime startup cancelled`
				)
			);
		}
		unbindPreSessionAbort();
		const loading = this.workerSession.load(async (resolve, reject) => {
			const resolveOperation = () => {
				if (!this.releaseOperation(activeOperation)) return;
				resolve();
				this.cleanupOperation(activeOperation);
			};
			const rejectOperation = (reason?: unknown) => {
				if (!this.releaseOperation(activeOperation)) return;
				reject(reason);
				this.cleanupOperation(activeOperation);
			};
			try {
				if (!this.isOperationActive(activeOperation)) return;
				const needsWorkerReset = !this.worker || this.runtimeAssetKey !== nextAssetKey;
				if (!needsWorkerReset) {
					const worker = this.worker;
					progress?.set?.(1);
					if (!this.isOperationActive(activeOperation) || this.worker !== worker) return;
					resolveOperation();
					return;
				}
				const preflightController = new AbortController();
				activeOperation.cleanups.push(() => {
					if (preflightController.signal.aborted) return;
					preflightController.abort(
						activeOperation.cancellationReason ??
							signal?.reason ??
							new DOMException(
								`${this.runtimeLabel} runtime preflight retired`,
								'AbortError'
							)
					);
				});
				const persistentCache = resolveRuntimeAssetCacheOptions(
					typeof runtimeAssets === 'object' ? runtimeAssets.persistentCache : undefined,
					options.persistentCache
				);
				const payload = await preflightVerifiedRubyRuntimeAssets(nextConfig, {
					limits,
					persistentCache,
					signal: preflightController.signal,
					reportProgress: ({ loadedBytes, totalBytes }) => {
						progress?.set?.(
							totalBytes > 0 ? Math.min(0.9, (loadedBytes / totalBytes) * 0.9) : 0
						);
					}
				});
				const interpreterBytes = golfscriptConfig
					? Uint8Array.from(
							await fetchPinnedRuntimeAsset({
								url: golfscriptConfig.interpreterUrl,
								receipt: WASM_GOLFSCRIPT_INTERPRETER_RECEIPT,
								maxAssetBytes: limits.maxAssetBytes,
								persistentCache,
								signal: preflightController.signal
							})
						)
					: undefined;
				if (!this.isOperationActive(activeOperation) || signal?.aborted) return;
				const delivery = createRubyRuntimeOwnedPreflightDelivery(payload);
				let candidateAdopted = false;
				let candidate: Worker | undefined;
				activeOperation.cleanups.push(() => {
					delivery.retire();
					if (candidateAdopted || !candidate) return;
					try {
						candidate.onmessage = null;
						candidate.onerror = null;
						candidate.onmessageerror = null;
						candidate.terminate();
					} catch {
						// Candidate retirement is best effort.
					}
				});
				const WorkerConstructor = (await import('$lib/playground/worker/ruby?worker'))
					.default;
				if (!this.isOperationActive(activeOperation) || signal?.aborted) return;
				candidate = new WorkerConstructor();
				if (!this.isOperationActive(activeOperation) || signal?.aborted) return;
				const worker = candidate;
				let handler: (event: MessageEvent<any>) => void;
				handler = (event) => {
					if (!this.isOperationActive(activeOperation) || worker.onmessage !== handler)
						return;
					try {
						if (event.data?.load) {
							this.worker = worker;
							this.messageInput = event.data.messageInput === true;
							this.workerSession.attach(worker);
							candidateAdopted = true;
							this.wasmUrl = nextConfig.wasmUrl;
							this.moduleUrl = nextConfig.moduleUrl;
							this.runtimeAssetKey = nextAssetKey;
							this.pendingInput = [];
							this.waitingForInput = false;
							this.pendingEof = false;
							progress?.set?.(1);
							resolveOperation();
							return;
						}
						if (event.data?.error !== undefined) rejectOperation(event.data.error);
					} catch (error) {
						rejectOperation(error);
					}
				};
				worker.onmessage = handler;
				worker.onerror = (event) => {
					const location =
						event.filename && event.lineno
							? ` (${event.filename}:${event.lineno}:${event.colno})`
							: '';
					rejectOperation(
						`${this.runtimeLabel} worker script error: ${event.message || 'unknown error'}${location}`
					);
				};
				worker.onmessageerror = () =>
					rejectOperation(`${this.runtimeLabel} worker message deserialization failed`);
				const transferables = delivery.consume();
				try {
					worker.postMessage(
						{
							load: true,
							runtimePreflight: delivery.payload,
							startupContext,
							maxAssetBytes: Math.min(limits.maxAssetBytes, RUBY_MAX_ASSET_BYTES),
							...(interpreterBytes
								? { language: 'golfscript', interpreterBytes }
								: {})
						},
						[...transferables, ...(interpreterBytes ? [interpreterBytes.buffer] : [])]
					);
				} finally {
					delivery.retire();
				}
			} catch (error) {
				rejectOperation(error);
			}
		});
		const timeoutMs = Math.min(2_147_483_647, limits.assetTimeoutMs + limits.startupTimeoutMs);
		this.bindOperationTimeout(activeOperation, timeoutMs);
		this.bindAbortSignal(activeOperation, signal);
		return loading.finally(() => {
			this.releaseOperation(activeOperation);
			this.cleanupOperation(activeOperation);
		});
	}

	write(input: string) {
		if (this.disposed) return;
		this.pendingInput.push(input);
		this.pendingEof = false;
		this.flushPendingInput();
	}

	eof() {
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

	run(
		code: string,
		prepare: boolean,
		_log = true,
		_prog?: SandboxProgress,
		args: string[] = [],
		options: SandboxExecutionOptions<WorkspaceFile> = {}
	): Promise<boolean | string> {
		let activeOperation: RubyOperation;
		try {
			activeOperation = this.beginOperation('execute');
		} catch (error) {
			return Promise.reject(error);
		}
		let limits: ReturnType<typeof resolveExecutionLimits>;
		let signal: AbortSignal | undefined;
		let unbindPreSessionAbort: () => void = () => undefined;
		let request: {
			programArgs: string[];
			stdin: string | undefined;
			activePath: string;
			workspaceFiles: WorkspaceFile[];
		};
		try {
			signal = options.signal;
			unbindPreSessionAbort = this.bindPreSessionAbort(activeOperation, signal);
			if (!this.isOperationActive(activeOperation)) {
				return Promise.reject(
					this.releaseBeforeSession(
						activeOperation,
						`${this.runtimeLabel} execution cancelled`
					)
				);
			}
			limits = resolveExecutionLimits(options.limits);
			const workspace = validateExecutionWorkspace(
				code,
				options.workspaceFiles ?? [],
				options.activePath ?? this.defaultSourcePath,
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
			this.validateRuntimeNamespace(workspace.activePath, workspace.workspaceFiles);
			const programArgs = resolveSandboxExecutionArgs(
				this.runtimeId,
				args,
				options
			).programArgs;
			if (!prepare && this.workerLanguage === 'ruby' && options.debugMode === 'tracepoint') {
				if (!this.messageInput) requireDebugCommandTransport('Ruby');
			}
			const stdin = options.stdin;
			if (stdin !== undefined && typeof stdin !== 'string') {
				throw new RuntimeConfigurationError(`${this.runtimeLabel} stdin must be a string`, {
					phase: 'execute',
					runtimeId: this.runtimeId
				});
			}
			request = {
				programArgs,
				stdin,
				activePath: workspace.activePath ?? this.defaultSourcePath,
				workspaceFiles: workspace.workspaceFiles
			};
			if (!this.isOperationActive(activeOperation) || signal?.aborted) {
				return Promise.reject(
					this.releaseBeforeSession(
						activeOperation,
						`${this.runtimeLabel} execution cancelled`
					)
				);
			}
			unbindPreSessionAbort();
		} catch (error) {
			return Promise.reject(this.releaseBeforeSession(activeOperation, error));
		}
		if (!this.isOperationActive(activeOperation)) {
			return Promise.reject(
				this.releaseBeforeSession(
					activeOperation,
					`${this.runtimeLabel} execution cancelled`
				)
			);
		}
		const worker = this.worker;
		if (!worker) {
			return Promise.reject(this.releaseBeforeSession(activeOperation, 'Worker not loaded'));
		}
		const hasExplicitStdin = request.stdin !== undefined;
		this.prepareRunStdin(activeOperation, hasExplicitStdin);
		this.exit = false;
		let runDebugSession: RubyDebugSession | undefined;
		const running = new Promise<boolean | string>((resolve, reject) => {
			let diagnosticCount = 0;
			let outputBytes = 0;
			const workerOperation = this.workerSession.beginRun(worker, reject);
			const timeoutMs = Math.min(
				2_147_483_647,
				limits.compileTimeoutMs + limits.runTimeoutMs
			);
			let debugDeadline: DebugDeadline | undefined;
			if (!prepare && this.workerLanguage === 'ruby' && options.debugMode === 'tracepoint') {
				debugDeadline = new DebugDeadline(timeoutMs, () =>
					this.cancelOperation(
						activeOperation,
						new TimeoutError(`Ruby execution timed out after ${timeoutMs} ms`, {
							phase: 'execute',
							runtimeId: 'RUBY',
							timeoutMs
						})
					)
				);
				runDebugSession = new RubyDebugSession(
					options.debugPath || request.activePath,
					(event) => {
						if (event.type === 'pause') debugDeadline?.pause();
						if (event.type === 'resume') debugDeadline?.resume();
						this.ondebug?.(event);
					},
					this.messageInput
						? (command) =>
								worker.postMessage({
									control: 'ruby-debug',
									runId: this.uid,
									command
								})
						: undefined
				);
				this.debugSession = runDebugSession;
				const session = runDebugSession;
				activeOperation.cleanups.push(() => {
					debugDeadline?.dispose();
					if (this.debugSession === session) this.debugSession = undefined;
					session.dispose();
				});
			} else this.bindOperationTimeout(activeOperation, timeoutMs);
			this.bindAbortSignal(activeOperation, signal);
			if (!this.isOperationActive(activeOperation)) return;
			const runUid = ++this.uid;
			let handler: (event: Event & { data: any }) => void;
			const ownsRun = () =>
				this.isOperationActive(activeOperation) &&
				this.worker === worker &&
				worker.onmessage === handler &&
				runUid === this.uid;
			const settleRunState = () => {
				this.finishRunStdin(activeOperation);
				this.elapse = Date.now() - this.begin;
				this.exit = true;
				this.waitingForInput = false;
				this.pendingEof = false;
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
				if (
					this.worker !== worker ||
					worker.onmessage !== handler ||
					!this.isOperationActive(activeOperation)
				) {
					return;
				}
				try {
					if (event.data.rubyDebug && runDebugSession) {
						runDebugSession.handle(event.data.rubyDebug);
						return;
					}
					const { output, results, exitCode, error, buffer, diagnostic, progress } =
						event.data;
					if (
						buffer &&
						!hasExplicitStdin &&
						(!this.messageInput || event.data.runId === runUid)
					) {
						this.waitingForInput = true;
						if (!prepare) {
							reportWorkerInputReady(
								_prog,
								`${this.runtimeLabel} runtime ready for input`
							);
							if (!ownsRun()) return;
						}
						this.flushPendingInput();
						if (!ownsRun()) return;
					}
					reportWorkerProgress(_prog, progress);
					if (!ownsRun()) return;
					if (typeof output === 'string' && output.length > 0) {
						const actual = outputBytes + OUTPUT_ENCODER.encode(output).byteLength;
						if (actual > limits.maxOutputBytes) {
							failRun(
								new OutputLimitError(
									`${this.runtimeLabel} output exceeded ${limits.maxOutputBytes} bytes`,
									{
										actual,
										limit: limits.maxOutputBytes,
										phase: 'execute',
										runtimeId: this.runtimeId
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
					if (diagnostic !== undefined) {
						const actual = diagnosticCount + 1;
						if (actual > limits.maxDiagnostics) {
							failRun(
								new DiagnosticLimitError(
									`${this.runtimeLabel} diagnostics exceeded ${limits.maxDiagnostics} messages`,
									{
										actual,
										limit: limits.maxDiagnostics,
										phase: 'execute',
										runtimeId: this.runtimeId
									}
								),
								true
							);
							return;
						}
						diagnosticCount = actual;
						this.oncompilerdiagnostic?.(diagnostic);
						if (!ownsRun()) return;
					}
					if (results !== undefined) {
						if (!claimRun()) return;
						if (Number.isInteger(exitCode) && exitCode > 0)
							reject(new ScriptExitError(exitCode));
						else resolve(results as boolean | string);
						return;
					}
					if (error !== undefined) failRun(error);
				} catch (error) {
					failRun(error, true);
				}
			};
			worker.onmessage = handler;
			this.begin = Date.now();
			try {
				worker.postMessage({
					code,
					prepare,
					...(this.messageInput
						? { runId: runUid }
						: { buffer: prepareStdinBuffer(this.buffer) }),
					args: request.programArgs,
					stdin: request.stdin,
					activePath: request.activePath,
					workspaceFiles: request.workspaceFiles,
					...(runDebugSession
						? {
								rubyDebug: {
									buffer: runDebugSession.mailbox.buffer,
									sourcePath: options.debugPath || request.activePath,
									breakpoints: options.breakpoints ?? [],
									sourceBreakpoints: options.sourceBreakpoints,
									pauseOnEntry: options.pauseOnEntry !== false
								}
							}
						: {}),
					log: _log
				});
			} catch (error) {
				failRun(error);
			}
		});
		return running.finally(() => {
			if (this.isOperationActive(activeOperation)) {
				this.finishRunStdin(activeOperation);
				this.releaseOperation(activeOperation);
				this.exit = true;
				this.waitingForInput = false;
				this.pendingEof = false;
			}
			this.cleanupOperation(activeOperation);
		});
	}

	debugCommand(command: DebugCommand) {
		this.debugSession?.command(command);
	}
	debugPause() {
		this.debugSession?.pause();
	}
	setBreakpoints(lines: number[], sourcePath?: string) {
		this.debugSession?.setBreakpoints(lines, sourcePath);
	}
	debugEvaluate(expression: string) {
		return this.debugSession?.evaluate(expression) ?? Promise.resolve('?');
	}
	async debugScopes(frameId: number) {
		return this.debugSession?.scopes(frameId) ?? [];
	}
	async debugFrameScopes(frameId: number) {
		return this.debugSession?.scopes(frameId, false) ?? [];
	}
	async debugVariables(reference: number, start?: number, count?: number) {
		return this.debugSession?.variables(reference, start, count) ?? [];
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
		this.waitingForInput = false;
		this.pendingEof = false;
		this.uid += 1;
		this.workerSession.terminate(reason);
		this.exit = true;
	}

	async clear() {
		if (this.disposed) return;
		if (this.activeOperation) this.terminate();
		this.pendingInput = [];
		this.waitingForInput = false;
		this.pendingEof = false;
		const worker = this.worker;
		if (worker) {
			try {
				worker.onmessage = null;
			} catch {
				// Idle handler cleanup is best effort.
			}
		}
		this.resetSharedStdinBuffer();
	}

	dispose() {
		if (this.disposePromise) return this.disposePromise;
		this.disposed = true;
		this.disposePromise = Promise.resolve();

		const activeOperation = this.activeOperation;
		delete this.worker;
		this.wasmUrl = '';
		this.moduleUrl = '';
		this.runtimeAssetKey = '';
		this.output = null;
		this.oncompilerdiagnostic = undefined;
		this.pendingInput = [];
		this.waitingForInput = false;
		this.pendingEof = false;
		this.resetSharedStdinBuffer();
		if (activeOperation) {
			this.cancelOperation(activeOperation, this.disposeCancellation);
		} else {
			this.uid += 1;
			this.workerSession.terminate(this.disposeCancellation);
			this.exit = true;
		}
		return this.disposePromise;
	}
}

export default Ruby;
