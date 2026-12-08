export type SupportedTargetTriple = 'wasm32-wasip1' | 'wasm32-wasip2' | 'wasm32-wasip3';
export type BrowserRustArtifactFormat = 'core-wasm' | 'component';
export type BrowserRustDebugMode = 'none' | 'trace' | 'lldb';
/** Interactive favors compilation latency; speed/size optimize the user program. */
export type BrowserRustOptimizationProfile = 'interactive' | 'speed' | 'size';
export type BrowserRustCompileStage =
	| 'manifest'
	| 'fetch-rustc'
	| 'fetch-sysroot'
	| 'prepare-fs'
	| 'init-thread-pool'
	| 'rustc-main'
	| 'await-bitcode'
	| 'link'
	| 'componentize'
	| 'retry'
	| 'done';

export interface CompilerDiagnostic {
	lineNumber: number;
	columnNumber: number;
	severity: 'error' | 'warning' | 'other';
	message: string;
}

export type CompilerLogLevel = 'log' | 'warn' | 'error' | 'debug';

export interface CompilerLogRecord {
	level: CompilerLogLevel;
	message: string;
}

export interface BrowserRustCompileProgress {
	stage: BrowserRustCompileStage;
	attempt: number;
	maxAttempts: number;
	completed: number;
	total: number;
	percent: number;
	message?: string;
	bytesCompleted?: number;
	bytesTotal?: number;
	delivery?: RuntimeAssetDeliveryBudgetSnapshot;
}

/** Shared across workers with schema 1, or owned by the single delivery realm with schema 2. */
export type RuntimeAssetDeliveryBudgetDescriptor =
	| { readonly schemaVersion: 1; readonly maxBytes: number; readonly state: SharedArrayBuffer }
	| { readonly schemaVersion: 2; readonly maxBytes: number; readonly state: ArrayBuffer };

export interface RuntimeAssetDeliveryBudgetSnapshot {
	readonly maxBytes: number;
	readonly expectedBytes: number;
	readonly deliveredBytes: number;
	readonly remainingBytes: number;
	/** Monotonic change counter for telemetry; it is not a transactional seqlock. */
	readonly sequence: number;
}

export interface BrowserRustWorkerLimits {
	readonly maxWorkers: number;
	readonly maxThreads: number;
}

export interface BrowserRustCompileRequest {
	/** Optional host-owned verified-byte storage; transferred to the nested worker as a private port. */
	assetCache?: import('./runtime-asset-cache.js').RuntimeAssetPersistentCache;
	code: string;
	/**
	 * Reserved for a future multi-channel compiler surface. Passing a value is currently rejected.
	 */
	channel?: string;
	/**
	 * Reserved for a future compile-mode surface. Passing a value is currently rejected.
	 */
	mode?: string;
	/**
	 * Selects the debug artifact contract. `trace` preserves the supplied source as-is, while
	 * `lldb` emits unoptimized embedded DWARF for the wasm32-wasip1 target.
	 */
	debugMode?: BrowserRustDebugMode;
	/** Keeps overflow checks and debug assertions enabled in every profile. */
	optimizationProfile?: BrowserRustOptimizationProfile;
	edition?: string;
	crateType?: string;
	targetTriple?: SupportedTargetTriple;
	log?: boolean;
	/**
	 * Extends the compile timeout floor to 120s for slow browser-hosted rustc startups.
	 */
	extendedTimeout?: boolean;
	/**
	 * @deprecated Use `extendedTimeout` instead. This remains as a compatibility alias.
	 */
	prepare?: boolean;
	/**
	 * Caps the single nested compiler worker and its separate Wasm helper-thread population. The
	 * application host supplies this from the Core execution policy for non-debug compilation.
	 */
	workerLimits?: BrowserRustWorkerLimits;
	/**
	 * Core-owned aggregate delivery budget for one non-debug compiler operation. Application and
	 * language-server hosts provide this capability; legacy standalone consumers may omit it.
	 */
	assetDeliveryBudget?: RuntimeAssetDeliveryBudgetDescriptor;
	onProgress?: (progress: BrowserRustCompileProgress) => void;
}

export interface RuntimeRustCompilerProvenance {
	name: 'rustc';
	version: string;
	revision: string;
	llvmVersion: string;
	llvmRevision: string;
	runtimeVersion: string;
	hostTriple: string;
}

export interface DwarfDebugDescriptor {
	kind: 'dwarf';
	sourceRoot: '/workspace';
	moduleSha256: string;
	files: Array<{
		path: '/workspace/main.rs';
		contentSha256: string;
	}>;
	compiler: RuntimeRustCompilerProvenance;
}

export interface BrowserRustArtifact {
	wasm?: Uint8Array | ArrayBuffer;
	wat?: string;
	targetTriple: SupportedTargetTriple;
	format: BrowserRustArtifactFormat;
	debug?: DwarfDebugDescriptor;
}

export interface BrowserRustCompilerResult {
	success: boolean;
	stdout?: string;
	stderr?: string;
	diagnostics?: CompilerDiagnostic[];
	logs?: string[];
	logRecords?: CompilerLogRecord[];
	artifact?: BrowserRustArtifact;
}

export interface BrowserRustCompiler {
	compile: (request: BrowserRustCompileRequest) => Promise<BrowserRustCompilerResult>;
	/** Type-checks without code generation, linking or a runnable artifact. */
	check: (request: BrowserRustCheckRequest) => Promise<BrowserRustCheckResult>;
}

export type BrowserRustCheckRequest = Omit<
	BrowserRustCompileRequest,
	'debugMode' | 'optimizationProfile'
>;

export type BrowserRustCheckResult = Omit<BrowserRustCompilerResult, 'artifact'> & {
	artifact?: never;
};

export type BrowserRustCompilerFactory = (
	options?: import('./compiler.js').CreateRustCompilerOptions
) => Promise<BrowserRustCompiler>;
export type BrowserRustCompileWorkerRequest = Omit<
	BrowserRustCompileRequest,
	'onProgress' | 'assetCache'
> & { checkOnly?: boolean };
