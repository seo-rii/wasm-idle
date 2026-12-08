import type {
	RuntimeClangdConfig,
	RuntimeCompilerConfig,
	RuntimeManifestTarget,
	SupportedClangTarget
} from '../../clang/src/types.js';
import type {
	DebugSourceBreakpoint,
	DebugSteppingOptions,
	DebugVariablePresentationHint,
	RuntimeAssetCacheOptions
} from '@wasm-idle/core';

export type DebugSessionGeneration = string;

export interface DebugSourceFile {
	path: `/workspace/${string}`;
	content: string;
	contentSha256?: string;
}

export interface DebugSource {
	name?: string;
	path: string;
	sourceReference?: number;
}

export interface ResolvedBreakpoint {
	id?: number;
	verified: boolean;
	line?: number;
	column?: number;
	message?: string;
	source?: DebugSource;
}

export interface DebugThread {
	id: number;
	name: string;
}

export interface DebugStackFrame {
	id: number;
	name: string;
	source?: DebugSource;
	line: number;
	column: number;
	instructionPointerReference?: string;
}

export interface DebugScope {
	name: string;
	variablesReference: number;
	expensive: boolean;
	presentationHint?: string;
	namedVariables?: number;
	indexedVariables?: number;
}

export interface DebugVariable {
	name: string;
	value: string;
	type?: string;
	presentationHint?: DebugVariablePresentationHint;
	evaluateName?: string;
	variablesReference: number;
	memoryReference?: string;
	namedVariables?: number;
	indexedVariables?: number;
}

export interface DebugMemory {
	address: string;
	data?: string;
	unreadableBytes?: number;
}

export interface DebugEvaluateResult {
	result: string;
	type?: string;
	variablesReference: number;
	memoryReference?: string;
	namedVariables?: number;
	indexedVariables?: number;
	presentationHint?: DebugVariablePresentationHint;
}

export interface DebugCapabilities {
	supportsValueFormattingOptions?: boolean;
	supportsConfigurationDoneRequest?: boolean;
	supportsReadMemoryRequest?: boolean;
	supportsWriteMemoryRequest?: boolean;
	supportsEvaluateForHovers?: boolean;
	supportsConditionalBreakpoints?: boolean;
	supportsHitConditionalBreakpoints?: boolean;
	supportsLogPoints?: boolean;
	supportsDataBreakpoints?: boolean;
	supportsTerminateRequest?: boolean;
}

export interface DapProtocolMessage {
	seq: number;
	type: 'request' | 'response' | 'event';
}

export interface DapRequest<TArguments = unknown> extends DapProtocolMessage {
	type: 'request';
	command: string;
	arguments?: TArguments;
}

export interface DapResponse<TBody = unknown> extends DapProtocolMessage {
	type: 'response';
	request_seq: number;
	success: boolean;
	command: string;
	message?: string;
	body?: TBody;
}

export interface DapEvent<TBody = unknown> extends DapProtocolMessage {
	type: 'event';
	event: string;
	body?: TBody;
}

export type DapMessage = DapRequest | DapResponse | DapEvent;

export interface DapRequestOptions {
	/** Override the client response timeout. Set to `null` for commands that resolve on a later stop. */
	responseTimeoutMs?: number | null;
}

export interface DapRequestSession {
	request<TBody = unknown>(
		command: string,
		args?: unknown,
		options?: DapRequestOptions
	): Promise<TBody>;
	onEvent(listener: (event: DapEvent) => void): () => void;
}

export interface RuntimeDebugAsset {
	/** Producer-verified support for a fresh instance of a precompiled runtime module. */
	moduleInstantiation?: 'emscripten-instantiate-wasm-v1';
	js: string;
	wasm: string;
	worker: string;
	jsSha256: string;
	wasmSha256: string;
	workerSha256: string;
}

export interface RuntimeLldbAsset extends RuntimeDebugAsset {
	llvmVersion: string;
	llvmRevision: string;
	patchesSha256: string;
}

export interface RuntimeWamrAsset extends RuntimeDebugAsset {
	name: 'wamr';
	revision: string;
}

export interface RuntimeDebugCapabilities {
	breakpoints: boolean;
	stepping: boolean;
	stackTrace: boolean;
	locals: boolean;
	globals: boolean;
	readMemory: boolean;
	writeMemory: boolean;
	evaluateExpressions: boolean;
	dataBreakpoints: boolean;
	wasmThreads: boolean;
	conditionalBreakpoints?: boolean;
	hitConditionalBreakpoints?: boolean;
	logPoints?: boolean;
	skipLibraryCode?: boolean;
	returnValues?: boolean;
}

export interface RuntimeDebuggerConfig {
	protocolVersion: 1;
	transport: 'shared-ring-v1' | 'message-port-jspi-v1';
	lldb: RuntimeLldbAsset;
	targetRuntime: RuntimeWamrAsset;
	capabilities: RuntimeDebugCapabilities;
}

export interface RuntimeManifestV2 {
	manifestVersion: 2;
	version: string;
	defaultTarget: SupportedClangTarget;
	compiler: RuntimeCompilerConfig;
	targets: Record<SupportedClangTarget, RuntimeManifestTarget>;
	clangd: RuntimeClangdConfig;
	debugger: RuntimeDebuggerConfig;
}

export interface DebugRuntimeAssets {
	lldb: {
		js: URL;
		wasm: URL;
		worker: URL;
	};
	targetRuntime: {
		js: URL;
		wasm: URL;
		worker: URL;
	};
}

export interface VerifiedDebugAssetBytes {
	js: ArrayBuffer;
	wasm: ArrayBuffer;
	worker: ArrayBuffer;
}

export interface VerifiedDebugRuntimeAssets {
	lldb: VerifiedDebugAssetBytes;
	targetRuntime: VerifiedDebugAssetBytes;
}

export interface DebugLaunchConfig {
	program: '/workspace/program.wasm';
	stopOnEntry?: boolean;
	args?: string[];
	env?: Record<string, string>;
	cwd?: '/workspace';
}

export interface DebugBreakpointConfiguration {
	source: DebugSource;
	lines: number[];
	breakpoints?: DebugSourceBreakpoint[];
}

export type DebugWorkerKind = 'lldb' | 'target';
export type BrowserLldbCallbackKind =
	'event' | 'lifecycle' | 'memory' | 'output' | 'debugger-output';

export interface SharedByteQueueDescriptor {
	control: SharedArrayBuffer;
	data: SharedArrayBuffer;
	generation: number;
}

export interface LldbWorkerInitializeMessage {
	compiledModule?: WebAssembly.Module;
	type: 'initialize-lldb';
	generation: DebugSessionGeneration;
	module: Uint8Array;
	sources: DebugSourceFile[];
	dapInput: SharedByteQueueDescriptor;
	dapOutput: SharedByteQueueDescriptor;
	rspInput: SharedByteQueueDescriptor;
	rspOutput: SharedByteQueueDescriptor;
	assets: {
		js: ArrayBuffer;
		wasm: ArrayBuffer;
		worker: ArrayBuffer;
	};
}

export interface TargetWorkerInitializeMessage {
	compiledModule?: WebAssembly.Module;
	type: 'initialize-target';
	generation: DebugSessionGeneration;
	module: Uint8Array;
	args?: string[];
	env?: Record<string, string>;
	cwd?: '/workspace';
	workspaceFiles: DebugSourceFile[];
	rspInput: SharedByteQueueDescriptor;
	rspOutput: SharedByteQueueDescriptor;
	stdout: SharedByteQueueDescriptor;
	stderr: SharedByteQueueDescriptor;
	assets: {
		js: ArrayBuffer;
		wasm: ArrayBuffer;
		worker: ArrayBuffer;
	};
	stdin?: SharedByteQueueDescriptor;
}

export interface PrivateTargetWorkerInitializeMessage extends Pick<
	TargetWorkerInitializeMessage,
	'generation' | 'module' | 'args' | 'env' | 'cwd' | 'workspaceFiles' | 'compiledModule'
> {
	type: 'initialize-target-private';
	rspPort: MessagePort;
	stdinPort?: MessagePort;
	assets: Pick<VerifiedDebugAssetBytes, 'js' | 'wasm'>;
}

export interface PrivateLldbWorkerInitializeMessage extends Pick<
	LldbWorkerInitializeMessage,
	'generation' | 'module' | 'sources' | 'compiledModule'
> {
	type: 'initialize-lldb-private';
	dapPort: MessagePort;
	rspPort: MessagePort;
	assets: Pick<VerifiedDebugAssetBytes, 'js' | 'wasm'>;
}

export type DebugWorkerInboundMessage =
	| PrivateLldbWorkerInitializeMessage
	| PrivateTargetWorkerInitializeMessage
	| LldbWorkerInitializeMessage
	| TargetWorkerInitializeMessage
	| {
			type: 'interrupt-target';
			generation: DebugSessionGeneration;
	  }
	| {
			type: 'dispose';
			generation: DebugSessionGeneration;
	  };

export type DebugWorkerOutboundMessage =
	| {
			type: 'ready';
			worker: DebugWorkerKind;
			generation: DebugSessionGeneration;
	  }
	| {
			type: 'output';
			channel: 'stdout' | 'stderr';
			data: string;
			generation: DebugSessionGeneration;
	  }
	| {
			type: 'memory';
			worker: DebugWorkerKind;
			bytes: number;
			generation: DebugSessionGeneration;
	  }
	| {
			type: 'exit';
			exitCode: number | null;
			generation: DebugSessionGeneration;
	  }
	| {
			type: 'error';
			worker: DebugWorkerKind;
			message: string;
			generation: DebugSessionGeneration;
	  };

export interface WorkerLike {
	postMessage(message: DebugWorkerInboundMessage, transfer?: Transferable[]): void;
	addEventListener(
		type: 'message',
		listener: (event: MessageEvent<DebugWorkerOutboundMessage>) => void
	): void;
	removeEventListener(
		type: 'message',
		listener: (event: MessageEvent<DebugWorkerOutboundMessage>) => void
	): void;
	addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
	removeEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
	addEventListener(type: 'messageerror', listener: (event: MessageEvent<unknown>) => void): void;
	removeEventListener(
		type: 'messageerror',
		listener: (event: MessageEvent<unknown>) => void
	): void;
	terminate(): void;
}

export interface BrowserLldbSessionOptions {
	/** Opt in to at most two verified runtime Modules; requires producer support. Default false. */
	compiledModuleCache?: boolean;
	manifest: RuntimeManifestV2;
	runtimeBaseUrl: string | URL;
	module: Uint8Array | ArrayBuffer;
	moduleSha256?: string;
	sources: DebugSourceFile[];
	breakpoints?: DebugBreakpointConfiguration[];
	steppingOptions?: DebugSteppingOptions;
	launch?: Partial<DebugLaunchConfig>;
	/** Test/embedding hook. Production callers should normally use the bundled worker factory. */
	workerFactory?: (kind: DebugWorkerKind) => WorkerLike;
	queueCapacity?: number;
	/** DAP response timeout, started after a complete request frame is written. */
	requestTimeoutMs?: number;
	/** Maximum time a request frame may remain blocked by transport backpressure. */
	transportWriteTimeoutMs?: number;
	readyTimeoutMs?: number;
	fetchImpl?: typeof fetch;
	/** Persistent verified runtime bytes; false bypasses reads and writes. */
	persistentCache?: RuntimeAssetCacheOptions;
	/** Receives the target runtime's stdout and stderr, excluding LLDB worker diagnostics. */
	onOutput?: (channel: 'stdout' | 'stderr', data: string) => void;
	/** Opt in to raw LLDB worker diagnostics, separate from target program output. */
	onDebuggerOutput?: (channel: 'stdout' | 'stderr', data: string) => void;
	onMemory?: (worker: DebugWorkerKind, bytes: number) => void;
	onLifecycle?: (
		event:
			| { type: 'worker-error'; worker: DebugWorkerKind; message: string }
			| { type: 'target-exit'; exitCode: number | null }
	) => void;
	/** Receives exceptions thrown by consumer callbacks without interrupting the debug session. */
	onCallbackError?: (error: unknown, callback: BrowserLldbCallbackKind) => void;
}
