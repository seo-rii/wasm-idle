/** The judge workspace, environment and limits of an Aonohako batch job. */
export interface AonohakoOptions {
	/** Default `/work`. */
	workRoot?: '/work' | '/tmp';
	/** Names the job directory. Default: a random unsigned 32-bit integer per loaded program. */
	runId?: number;
	/** Guest CPUs, 1 (default) to 16. More than one needs cross-origin isolation. */
	cpus?: number;
	/** Address space of the whole emulator process, 512 to 4160 MiB. Default: unlimited. */
	addressSpaceMiB?: number;
	/** Main stack reserved by QEMU, 8 to 128 MiB. Default 128. */
	stackReserveMiB?: number;
	/** QEMU's translated code cache, 1 to 128 MiB. Omit for automatic sizing. */
	translationCacheMiB?: number;
	/** Allow child processes. Default false, as in binary jobs. Threads are still allowed. */
	allowProcesses?: boolean;
	/** Allow thread-directed signals in the emulator. Default false, as in binary jobs. */
	allowThreadSignals?: boolean;
	/** Per-file RLIMIT_FSIZE in bytes, up to 1 GiB. Zero or omitted uses 128 MiB. */
	fileSizeBytes?: number;
	/** Limit of preloaded standard input. Default 64 MiB. */
	stdinBytes?: number;
	/** Limit of standard output. A run that exceeds it fails. Default 8 MiB. */
	stdoutBytes?: number;
	/** Bytes to return and forward from stdout, 0 to 8 MiB. Defaults to stdoutBytes. */
	stdoutCaptureBytes?: number;
	/** Bytes of stderr to keep, capped by stdoutBytes. Use 0 to discard. Default 1 MiB. */
	stderrBytes?: number;
}

export interface UnkernelRunnerOptions {
	/** The directory that `scripts/prepare-unkernel-assets.mjs` writes, as a URL. */
	assetBaseUrl: string | URL;
	/** RAM per guest in MiB (384 to 2048). Omit to request 384 with SDK fallback. */
	memoryMiB?: number;
	/** Mount Debian's named time zones. Requires assets prepared with `--time-zones`. Default off. */
	timeZones?: boolean;
	/** Load glibc 2.41 iconv modules for the Aonohako GCC bundle. Requires `--iconv`. Default off. */
	iconv?: boolean;
	/** Count guest x86-64 work. Requires assets prepared with `--durante`. Default off.
	 * An optional unsigned 64-bit budget stops a run when work strictly exceeds it. */
	durante?: boolean | { workBudget: bigint | number };
	/** Cancels the start. */
	signal?: AbortSignal;
	/** Time allowed for asset downloads and the initial boot only. Default 60 seconds. */
	timeoutMs?: number;
}

export interface UnkernelOperationOptions {
	/** Cancels the operation. The runner stays usable. */
	signal?: AbortSignal;
	/** Limit from the moment the operation leaves the queue. Default 60 seconds. */
	timeoutMs?: number;
}

export interface UnkernelLoadOptions extends UnkernelOperationOptions {
	/** Run as a judge job. Without it, the program runs as an ordinary guest user. */
	aonohako?: AonohakoOptions;
}

export type UnkernelInput = string | Uint8Array | ReadableStream<string | Uint8Array>;

export interface UnkernelRunOptions extends UnkernelOperationOptions {
	/**
	 * Standard input. A stream is read on demand, for interactive programs. With `aonohako`,
	 * text and bytes arrive as a regular file, as in the judge. Everything else is a pipe.
	 */
	stdin?: UnkernelInput;
	/** The program is about to continue from its checkpoint. */
	onStarted?(): void;
	onStdout?(text: string): void;
	onStderr?(text: string): void;
}

/** Diagnostic guest work, including initialization before the snapshot. Not CPU time. */
export type DuranteMeasurement =
	| { backend: 'qemu'; status: 'unavailable' }
	| {
			backend: 'qemu';
			status: 'complete' | 'work_budget_exceeded';
			/** Guest instructions charged on entry to each translated block. */
			instructions: bigint;
			/** Bytes requested by REP MOVS and REP STOS. */
			movsBytes: bigint;
			stosBytes: bigint;
			/** Sum of the three counters. On a budget stop this covers the observed prefix. */
			work: bigint;
	  };

export interface UnkernelRunResult {
	/** `null` when a signal ended the program. */
	exitCode: number | null;
	/** The number of the signal that ended the program, or `null`. */
	signal: number | null;
	stdout: string;
	stderr: string;
	/** Only with `aonohako`: output was dropped at its limit or at invalid UTF-8. */
	stdoutTruncated?: boolean;
	stderrTruncated?: boolean;
	/** Present only on runners with Durante enabled. */
	durante?: DuranteMeasurement;
}

/** A program that waits in a snapshot just before its first visible action. */
export interface UnkernelProgram {
	/** Every run starts from the same untouched guest. Runs of one runner queue up. */
	run(options?: UnkernelRunOptions): Promise<UnkernelRunResult>;
	/** Frees the snapshot. Runs that are queued or active still finish. */
	dispose(): void;
}

export interface UnkernelRunner {
	/** Starts a static x86-64 Linux ELF executable up to its checkpoint. */
	load(elf: Uint8Array, options?: UnkernelLoadOptions): Promise<UnkernelProgram>;
	/** Loads and runs a program once. `timeoutMs` covers both. */
	run(
		elf: Uint8Array,
		options?: UnkernelLoadOptions & UnkernelRunOptions
	): Promise<UnkernelRunResult>;
	/** Ends every guest and rejects everything that is unfinished. */
	dispose(): void;
}
