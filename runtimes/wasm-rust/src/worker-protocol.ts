import type { NormalizedRuntimeManifest } from './runtime-manifest.js';
import type {
	BrowserRustCompileStage,
	BrowserRustCompileWorkerRequest,
	CompilerDiagnostic,
	RuntimeAssetDeliveryBudgetSnapshot
} from './types.js';

export interface SharedRuntimeAssetFile {
	runtimePath: string;
	buffer: SharedArrayBuffer;
}

export interface CompileWorkerRequest {
	type: 'compile';
	/** Private, single-request capability supplied by the trusted parent runtime. */
	rustcModulePort?: MessagePort;
	assetCachePort?: MessagePort;
	compilerWorkerUrl: string;
	executableGraphFingerprint?: string;
	verifiedExecutableModuleUrls?: Readonly<Record<string, string>>;
	runtimeBaseUrl: string;
	manifest: NormalizedRuntimeManifest;
	request: BrowserRustCompileWorkerRequest;
	sharedBitcodeBuffer: SharedArrayBuffer;
	sharedWorkspaceBuffer: SharedArrayBuffer;
	sharedStatusBuffer: SharedArrayBuffer;
}

export interface PrivateCompileWorkerRequest extends Omit<
	CompileWorkerRequest,
	| 'type'
	| 'sharedBitcodeBuffer'
	| 'sharedWorkspaceBuffer'
	| 'sharedStatusBuffer'
	| 'assetCachePort'
	| 'rustcModulePort'
> {
	type: 'compile-private';
	rustcModule: WebAssembly.Module;
	sysroot: { runtimePath: string; buffer: ArrayBuffer }[];
}

export interface CompileWorkerSuccessMessage {
	artifactBytes?: Uint8Array<ArrayBuffer>;
	type: 'result';
	stdout: string;
	stderr: string;
	exitCode: number | null;
	diagnostics?: CompilerDiagnostic[];
}

export type CompileWorkerFailureKind =
	| 'helper-thread'
	| 'worker-bootstrap'
	| 'compile-timeout'
	| 'runtime-trap'
	| 'thread-pool-exhausted'
	| 'stale-runtime-metadata'
	| 'compiler-panicked';

export interface CompileWorkerFailureMessage {
	type: 'error';
	message: string;
	failureKind?: CompileWorkerFailureKind;
	stdout?: string;
	stderr?: string;
	diagnostics?: CompilerDiagnostic[];
	exitCode?: number | null;
}

export interface CompileWorkerLogMessage {
	type: 'log';
	message: string;
}

export interface CompileWorkerProgressMessage {
	type: 'progress';
	progress: {
		stage: Extract<
			BrowserRustCompileStage,
			'fetch-rustc' | 'fetch-sysroot' | 'prepare-fs' | 'init-thread-pool' | 'rustc-main'
		>;
		completed: number;
		total: number;
		message?: string;
		bytesCompleted?: number;
		bytesTotal?: number;
		delivery?: RuntimeAssetDeliveryBudgetSnapshot;
	};
}

export type CompileWorkerMessage =
	| CompileWorkerSuccessMessage
	| CompileWorkerFailureMessage
	| CompileWorkerLogMessage
	| CompileWorkerProgressMessage;

export interface RustcThreadWorkerRequest {
	type: 'thread-start';
	rustcThreadWorkerUrl: string;
	runtimeBaseUrl: string;
	manifest: NormalizedRuntimeManifest;
	sourceCode: string;
	log: boolean;
	sharedBitcodeBuffer: SharedArrayBuffer;
	sharedWorkspaceBuffer: SharedArrayBuffer;
	sharedStatusBuffer: SharedArrayBuffer;
	threadCounterBuffer: SharedArrayBuffer;
	sysrootAssets: SharedRuntimeAssetFile[];
	rustcModule: WebAssembly.Module;
	memory: WebAssembly.Memory;
	args: string[];
	threadId: number;
	startArg: number;
	readyBuffer: SharedArrayBuffer;
	threadWorkerBudgetBuffer?: SharedArrayBuffer;
}

export interface RustcThreadPoolInitRequest {
	type: 'thread-pool-init';
	rustcThreadWorkerUrl: string;
	runtimeBaseUrl: string;
	manifest: NormalizedRuntimeManifest;
	sourceCode: string;
	log: boolean;
	sharedBitcodeBuffer: SharedArrayBuffer;
	sharedWorkspaceBuffer: SharedArrayBuffer;
	sharedStatusBuffer: SharedArrayBuffer;
	threadCounterBuffer: SharedArrayBuffer;
	sysrootAssets: SharedRuntimeAssetFile[];
	rustcModule: WebAssembly.Module;
	memory: WebAssembly.Memory;
	args: string[];
	slotIndex: number;
	slotBuffer: SharedArrayBuffer;
	poolBuffers: SharedArrayBuffer[];
	threadWorkerBudgetBuffer?: SharedArrayBuffer;
}

export interface RustcThreadWorkerLogMessage {
	type: 'thread-log';
	threadId: number;
	phase: string;
	detail?: string;
}

export interface RustcThreadWorkerReadyMessage {
	type: 'thread-ready';
}
