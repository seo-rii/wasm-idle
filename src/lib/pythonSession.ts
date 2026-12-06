import {
	BusyError,
	RuntimeConfigurationError,
	normalizeWorkspacePath,
	validateWorkspaceFiles,
	type WorkspaceFile
} from '@wasm-idle/core';
import {
	DEFAULT_PYTHON_SESSION_DISPLAY_BYTES,
	DEFAULT_PYTHON_SESSION_INTERRUPT_GRACE_MS,
	DEFAULT_PYTHON_SESSION_LIST_ENTRIES,
	DEFAULT_PYTHON_SESSION_READ_BYTES,
	resolvePythonSessionLimit,
	type PythonSession,
	type PythonSessionExecuteOptions,
	type PythonSessionExecuteReply,
	type PythonSessionExecuteResult,
	type PythonSessionFileList,
	type PythonSessionInterruptReason,
	type PythonSessionOptions,
	type PythonSessionStateLostEvent
} from './playground/pythonSessionOptions';

export type {
	PythonSession,
	PythonSessionDisplayEvent,
	PythonSessionError,
	PythonSessionExecuteOptions,
	PythonSessionExecuteResult,
	PythonSessionFileEntry,
	PythonSessionFileList,
	PythonSessionInterruptReason,
	PythonSessionMimeBundle,
	PythonSessionOptions,
	PythonSessionStateLostEvent,
	PythonSessionStreamEvent,
	PythonSessionStreamName
} from './playground/pythonSessionOptions';

type ExecuteOperation = {
	kind: 'execute';
	/** Aborts a runtime start that this execute is waiting for. */
	startup: AbortController;
	/** The request reached the worker. */
	running: boolean;
	/** Preparation is over and the code itself is running. */
	started: boolean;
	interruptReason?: PythonSessionInterruptReason;
	/** The worker was terminated to stop this execute. */
	forced: boolean;
	/** The termination was asked for by restart() or dispose(), not by an interrupt. */
	replaced: boolean;
	grace?: ReturnType<typeof setTimeout>;
};
type SessionOperation =
	ExecuteOperation | { kind: 'files' } | { kind: 'restart'; promise: Promise<void> };

/**
 * Start a persistent Python interpreter in a dedicated worker. Unlike a playground run, every
 * `execute` shares one namespace, so a consumer can run notebook cells one at a time.
 */
export async function createPythonSession(
	options: PythonSessionOptions = {}
): Promise<PythonSession> {
	const maxDisplayBytes = resolvePythonSessionLimit(
		'maxDisplayBytes',
		options.maxDisplayBytes,
		DEFAULT_PYTHON_SESSION_DISPLAY_BYTES
	);
	const interruptGraceMs = resolvePythonSessionLimit(
		'interruptGraceMs',
		options.interruptGraceMs,
		DEFAULT_PYTHON_SESSION_INTERRUPT_GRACE_MS
	);
	options.signal?.throwIfAborted();
	const { default: Python } = await import('./playground/python');
	options.signal?.throwIfAborted();
	const runtime = new Python();
	// Rejection reason of requests whose worker this session terminated on purpose.
	const stopped = new Error('Python session interpreter was stopped');
	let current: SessionOperation | undefined;
	let executionCount = 0;
	// Whether a worker that holds interpreter state is expected to exist.
	let interpreterLive = false;
	let disposal: Promise<void> | undefined;

	const assertOpen = () => {
		if (disposal) throw new Error('Python session has been disposed');
	};
	const busy = () =>
		new BusyError('Python session already has an active operation', {
			runtimeId: 'PYTHON3',
			phase: 'execute'
		});
	// The adapter reports some worker failures as plain strings.
	const asError = (error: unknown) => (typeof error === 'string' ? new Error(error) : error);
	const startRuntime = async (signal?: AbortSignal) => {
		try {
			await runtime.load(
				options.runtimeAssets ?? '',
				'',
				false,
				[],
				{ persistentCache: options.persistentCache, limits: options.limits, signal },
				options.progress
			);
		} catch (error) {
			throw asError(error);
		}
		interpreterLive = true;
	};
	const discardInterpreter = () => {
		interpreterLive = false;
		executionCount = 0;
		runtime.terminate(stopped);
	};
	/** A worker that disappeared without this session terminating it has failed. */
	const noteWorkerFailure = () => {
		if (runtime.worker || !interpreterLive) return;
		interpreterLive = false;
		executionCount = 0;
		options.onStateLost?.({ reason: 'crash' });
	};
	const ensureRuntime = async (operation: SessionOperation, signal?: AbortSignal) => {
		noteWorkerFailure();
		if (current !== operation || disposal) throw stopped;
		if (!runtime.worker) await startRuntime(signal);
	};
	const requestInterrupt = (
		operation: ExecuteOperation,
		reason: PythonSessionInterruptReason
	) => {
		if (current !== operation || operation.interruptReason) return;
		operation.interruptReason = reason;
		if (!operation.running) {
			operation.startup.abort(stopped);
			return;
		}
		runtime.sessionInterrupt(operation.started);
		// Without shared memory, or in code that never reaches an interrupt check, only
		// terminating the worker stops the interpreter.
		operation.grace = setTimeout(() => {
			if (current !== operation) return;
			operation.forced = true;
			discardInterpreter();
		}, interruptGraceMs);
	};
	/** Settle the active operation because its interpreter is being replaced or released. */
	const replaceActiveOperation = () => {
		const previous = current;
		if (previous?.kind !== 'execute') return;
		previous.interruptReason ??= 'interrupt';
		previous.replaced = true;
		if (previous.running) previous.forced = true;
		else previous.startup.abort(stopped);
	};
	const fileRequest = async <T>(request: Record<string, unknown>): Promise<T> => {
		const operation: SessionOperation = { kind: 'files' };
		current = operation;
		try {
			await ensureRuntime(operation);
			if (current !== operation || disposal) throw stopped;
			return await runtime.sessionRequest<T>(request, {
				persistentCache: options.persistentCache
			});
		} catch (error) {
			if (error === stopped) throw new Error('Python session was restarted or disposed');
			noteWorkerFailure();
			throw asError(error);
		} finally {
			if (current === operation) current = undefined;
		}
	};

	try {
		await startRuntime(options.signal);
	} catch (error) {
		await runtime.dispose();
		throw error;
	}

	return {
		get executionCount() {
			return executionCount;
		},

		async execute(
			code: string,
			executeOptions: PythonSessionExecuteOptions = {}
		): Promise<PythonSessionExecuteResult> {
			assertOpen();
			if (current) throw busy();
			if (typeof code !== 'string') {
				throw new RuntimeConfigurationError('Python source must be a string');
			}
			const { cellId, stdin, signal } = executeOptions;
			if (stdin !== undefined && typeof stdin !== 'string') {
				throw new RuntimeConfigurationError('Python session stdin must be a string');
			}
			const timeoutMs =
				executeOptions.timeoutMs === undefined
					? undefined
					: Math.min(
							2_147_483_647,
							resolvePythonSessionLimit('timeoutMs', executeOptions.timeoutMs, 0)
						);
			const workspaceFiles =
				executeOptions.workspaceFiles === undefined
					? undefined
					: validateWorkspaceFiles(
							executeOptions.workspaceFiles,
							options.workspaceLimits
						);
			const onStream = executeOptions.onStream ?? options.onStream;
			const onDisplay = executeOptions.onDisplay ?? options.onDisplay;
			const operation: ExecuteOperation = {
				kind: 'execute',
				startup: new AbortController(),
				running: false,
				started: false,
				forced: false,
				replaced: false
			};
			current = operation;

			const identified = cellId === undefined ? {} : { cellId };
			const interrupted = (
				count: number,
				stateLost: boolean
			): PythonSessionExecuteResult => ({
				status: 'interrupted',
				executionCount: count,
				...identified,
				interruptReason: operation.interruptReason,
				stateLost
			});
			// A throwing handler must not cost the interpreter its state: the execute runs to
			// completion and then rejects with the first handler error.
			let handlerFailure: { error: unknown } | undefined;
			const deliver = <Event>(
				handler: ((event: Event) => void) | undefined,
				event: Event
			) => {
				if (!handler) return;
				try {
					handler(event);
				} catch (error) {
					handlerFailure ??= { error };
				}
			};
			const onAbort = () => requestInterrupt(operation, 'abort');
			let timeout: ReturnType<typeof setTimeout> | undefined;
			let count = executionCount;
			let result: PythonSessionExecuteResult;
			try {
				signal?.addEventListener('abort', onAbort, { once: true });
				if (signal?.aborted) onAbort();
				if (operation.interruptReason) return interrupted(count, false);
				try {
					await ensureRuntime(operation, operation.startup.signal);
				} catch (error) {
					if (operation.interruptReason) return interrupted(executionCount, false);
					throw error;
				}
				if (operation.interruptReason) return interrupted(executionCount, false);
				count = ++executionCount;
				operation.running = true;
				if (timeoutMs !== undefined) {
					timeout = setTimeout(() => requestInterrupt(operation, 'timeout'), timeoutMs);
				}
				const reply = await runtime.sessionRequest<PythonSessionExecuteReply>(
					{
						type: 'execute',
						code,
						executionCount: count,
						stdin,
						workspaceFiles,
						workspaceLimits: options.workspaceLimits,
						maxDisplayBytes
					},
					{
						progress: options.progress,
						persistentCache: options.persistentCache,
						onEvent: (event) => {
							if (event.event === 'started') {
								operation.started = true;
								// An interrupt requested during preparation was only a cancellation.
								if (operation.interruptReason) runtime.sessionInterrupt();
							} else if (event.event === 'stream') {
								deliver(onStream, {
									name: event.name,
									text: event.text,
									...identified
								});
							} else if (event.event === 'display') {
								deliver(onDisplay, {
									type: event.type,
									data: event.data,
									metadata: event.metadata ?? {},
									...identified,
									...(event.type === 'execute_result'
										? { executionCount: count }
										: {})
								});
							}
						}
					}
				);
				if (!['ok', 'error', 'interrupted'].includes(reply?.status)) {
					throw new Error('Invalid Python session result');
				}
				result = {
					status: reply.status,
					executionCount: count,
					...identified,
					...(reply.error ? { error: reply.error } : {}),
					...(reply.status === 'interrupted' && operation.interruptReason
						? { interruptReason: operation.interruptReason }
						: {}),
					stateLost: false
				};
			} catch (error) {
				if (!operation.forced) {
					noteWorkerFailure();
					throw asError(error);
				}
				if (!operation.replaced) {
					const reason =
						operation.interruptReason as PythonSessionStateLostEvent['reason'];
					deliver(options.onStateLost, { reason });
				}
				result = interrupted(count, true);
			} finally {
				if (timeout !== undefined) clearTimeout(timeout);
				if (operation.grace !== undefined) clearTimeout(operation.grace);
				signal?.removeEventListener('abort', onAbort);
				if (current === operation) current = undefined;
			}
			if (handlerFailure) throw handlerFailure.error;
			return result;
		},

		interrupt() {
			assertOpen();
			if (current?.kind !== 'execute') return false;
			requestInterrupt(current, 'interrupt');
			return true;
		},

		restart() {
			try {
				assertOpen();
			} catch (error) {
				return Promise.reject(error);
			}
			if (current?.kind === 'restart') return current.promise;
			replaceActiveOperation();
			discardInterpreter();
			const operation: SessionOperation = {
				kind: 'restart',
				promise: startRuntime().finally(() => {
					if (current === operation) current = undefined;
				})
			};
			current = operation;
			return operation.promise;
		},

		async readFile(path: string, readOptions: { maxBytes?: number } = {}) {
			assertOpen();
			if (current) throw busy();
			const data = await fileRequest<Uint8Array>({
				type: 'readFile',
				path: normalizeWorkspacePath(path),
				maxBytes: resolvePythonSessionLimit(
					'maxBytes',
					readOptions.maxBytes,
					DEFAULT_PYTHON_SESSION_READ_BYTES
				)
			});
			if (!(data instanceof Uint8Array)) throw new Error('Invalid Python session file');
			return data;
		},

		async listFiles(
			directory?: string,
			listOptions: { recursive?: boolean; maxEntries?: number } = {}
		) {
			assertOpen();
			if (current) throw busy();
			return await fileRequest<PythonSessionFileList>({
				type: 'listFiles',
				directory:
					directory === undefined || directory === '' || directory === '.'
						? undefined
						: normalizeWorkspacePath(directory),
				recursive: listOptions.recursive === true,
				maxEntries: resolvePythonSessionLimit(
					'maxEntries',
					listOptions.maxEntries,
					DEFAULT_PYTHON_SESSION_LIST_ENTRIES
				)
			});
		},

		async writeFiles(files: readonly WorkspaceFile[]) {
			assertOpen();
			if (current) throw busy();
			await fileRequest<boolean>({
				type: 'writeFiles',
				files: validateWorkspaceFiles(files, options.workspaceLimits),
				workspaceLimits: options.workspaceLimits
			});
		},

		dispose() {
			if (disposal) return disposal;
			replaceActiveOperation();
			discardInterpreter();
			disposal = runtime.dispose();
			return disposal;
		}
	};
}
