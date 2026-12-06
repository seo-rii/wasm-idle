import {
	RuntimeConfigurationError,
	type ExecutionLimits,
	type RuntimeAssetCacheOptions,
	type WorkspaceFile,
	type WorkspaceLimits
} from '@wasm-idle/core';
import type { SandboxProgress, SandboxRuntimeAssets } from './sandbox';

/** Largest compact ASCII JSON payload for one display or result. */
export const DEFAULT_PYTHON_SESSION_DISPLAY_BYTES = 8 * 1024 * 1024;
/** How long an interrupted execute may keep running before its worker is terminated. */
export const DEFAULT_PYTHON_SESSION_INTERRUPT_GRACE_MS = 2000;
export const DEFAULT_PYTHON_SESSION_READ_BYTES = 64 * 1024 * 1024;
export const DEFAULT_PYTHON_SESSION_LIST_ENTRIES = 1000;

export type PythonSessionStreamName = 'stdout' | 'stderr';

export interface PythonSessionStreamEvent {
	name: PythonSessionStreamName;
	text: string;
	/** The `cellId` of the execute that produced the text. */
	cellId?: string;
}

/**
 * A Jupyter-style MIME bundle. Every value is a string: text formats are verbatim, binary
 * formats (`image/png`, `image/jpeg`) are base64 as in nbformat, and structured values such as
 * `application/json` are JSON text.
 */
export type PythonSessionMimeBundle = Record<string, string>;

export interface PythonSessionDisplayEvent {
	/** `execute_result` is the value of the last expression; everything else is `display_data`. */
	type: 'display_data' | 'execute_result';
	data: PythonSessionMimeBundle;
	/**
	 * Metadata supplied with the bundle. When the size budget permits, `metadata.wasm_idle`
	 * records truncation and can list omitted representations.
	 */
	metadata: Record<string, unknown>;
	cellId?: string;
	/** Set for `execute_result`, like the `n` of Jupyter's `Out[n]`. */
	executionCount?: number;
}

export interface PythonSessionError {
	/** Exception class name, e.g. `ZeroDivisionError`. */
	ename: string;
	/** `str(exception)`. */
	evalue: string;
	/** Formatted traceback lines without the session's own frames. */
	traceback: string[];
}

export type PythonSessionInterruptReason = 'interrupt' | 'abort' | 'timeout';

export interface PythonSessionExecuteResult {
	/**
	 * `error` is a Python exception raised by the code (including `SystemExit`). `interrupted`
	 * is a `KeyboardInterrupt`, a cancelled `await`, or an execute stopped with its worker.
	 */
	status: 'ok' | 'error' | 'interrupted';
	/** One-based number of this execute in the current interpreter; restarts begin at 1 again. */
	executionCount: number;
	cellId?: string;
	/** Present for `error`, and for `interrupted` when Python reported where it stopped. */
	error?: PythonSessionError;
	/** Why the host stopped this execute. Absent when the code raised the interrupt itself. */
	interruptReason?: PythonSessionInterruptReason;
	/**
	 * True when the worker was terminated to stop this execute. Variables, imports and files of
	 * earlier executes are gone; the next call starts a fresh interpreter.
	 */
	stateLost: boolean;
}

export interface PythonSessionExecuteOptions {
	/** Opaque identifier echoed on every event and on the result of this execute. */
	cellId?: string;
	/** Complete standard input. Reads past its end see EOF; a session never waits for input. */
	stdin?: string;
	/**
	 * Files synchronized into the working directory before the code runs, with the ownership
	 * rules of ordinary runs: a file from an earlier list that is absent now is removed and its
	 * imported module is forgotten. Omit to leave the filesystem unchanged.
	 */
	workspaceFiles?: readonly WorkspaceFile[];
	/** Requests an interrupt when aborted; the execute resolves with status `interrupted`. */
	signal?: AbortSignal;
	/** Requests an interrupt after this many milliseconds of package loading and execution. */
	timeoutMs?: number;
	/** Per-execute handlers replace the session handlers for this execute. */
	onStream?: (event: PythonSessionStreamEvent) => void;
	onDisplay?: (event: PythonSessionDisplayEvent) => void;
}

export interface PythonSessionFileEntry {
	/** Path relative to the interpreter's working directory. */
	path: string;
	type: 'file' | 'directory' | 'symlink' | 'other';
	/** Byte length for files, otherwise 0. */
	size: number;
}

export interface PythonSessionFileList {
	entries: PythonSessionFileEntry[];
	/** True when the listing stopped at `maxEntries`. */
	truncated: boolean;
}

export interface PythonSessionStateLostEvent {
	/** `crash` is a worker failure; the others name the request that had to terminate it. */
	reason: PythonSessionInterruptReason | 'crash';
}

export interface PythonSessionOptions {
	runtimeAssets?: SandboxRuntimeAssets;
	persistentCache?: RuntimeAssetCacheOptions;
	/** Aborts the initial runtime startup only. */
	signal?: AbortSignal;
	/** Receives runtime startup and package loading progress. */
	progress?: SandboxProgress;
	limits?: Partial<
		Pick<ExecutionLimits, 'assetTimeoutMs' | 'startupTimeoutMs' | 'maxAssetBytes'>
	>;
	/** Bounds `workspaceFiles` and `writeFiles`. Defaults to the shared workspace limits. */
	workspaceLimits?: Partial<WorkspaceLimits>;
	/** Defaults to 8 MiB for the compact ASCII JSON containing the type, data and metadata. */
	maxDisplayBytes?: number;
	/** Defaults to 2000 ms. */
	interruptGraceMs?: number;
	onStream?: (event: PythonSessionStreamEvent) => void;
	onDisplay?: (event: PythonSessionDisplayEvent) => void;
	/** Called when interpreter state was discarded without a `restart()` call. */
	onStateLost?: (event: PythonSessionStateLostEvent) => void;
}

/** A persistent Python interpreter that runs one code cell at a time. */
export interface PythonSession {
	/** Executes that reached the current interpreter. */
	readonly executionCount: number;
	/**
	 * Runs `code` in the session namespace. Python exceptions resolve as `status: 'error'`;
	 * the promise rejects for invalid arguments, a concurrent operation (`BusyError`), a handler
	 * that threw, and runtime failures such as an unavailable package or a crashed worker.
	 */
	execute(
		code: string,
		options?: PythonSessionExecuteOptions
	): Promise<PythonSessionExecuteResult>;
	/** Asks the running execute to stop. Returns false when no execute is running. */
	interrupt(): boolean;
	/** Discards the interpreter and starts a fresh one. A running execute settles as interrupted. */
	restart(): Promise<void>;
	/** Reads a file relative to the interpreter's working directory. */
	readFile(path: string, options?: { maxBytes?: number }): Promise<Uint8Array>;
	/** Lists a directory relative to the interpreter's working directory, sorted by path. */
	listFiles(
		directory?: string,
		options?: { recursive?: boolean; maxEntries?: number }
	): Promise<PythonSessionFileList>;
	/** Creates or overwrites files in the working directory; nothing is removed. */
	writeFiles(files: readonly WorkspaceFile[]): Promise<void>;
	dispose(): Promise<void>;
}

/** Worker reply that settles an execute request. */
export interface PythonSessionExecuteReply {
	status: PythonSessionExecuteResult['status'];
	error?: PythonSessionError | null;
}

export function resolvePythonSessionLimit(
	name: string,
	value: number | undefined,
	fallback: number
) {
	if (value === undefined) return fallback;
	if (!Number.isSafeInteger(value) || value <= 0) {
		throw new RuntimeConfigurationError(
			`Python session ${name} must be a positive safe integer`
		);
	}
	return value;
}
