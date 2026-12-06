import playground, { createPlaygroundBinding } from '$lib/playground';

export default playground;
export { createPlaygroundBinding, playground };
export {
	compilePython,
	type PythonCompileOptions,
	type PythonCompileResult
} from './pythonCompiler';
export {
	createPythonSession,
	type PythonSession,
	type PythonSessionDisplayEvent,
	type PythonSessionError,
	type PythonSessionExecuteOptions,
	type PythonSessionExecuteResult,
	type PythonSessionFileEntry,
	type PythonSessionFileList,
	type PythonSessionInterruptReason,
	type PythonSessionMimeBundle,
	type PythonSessionOptions,
	type PythonSessionStateLostEvent,
	type PythonSessionStreamEvent,
	type PythonSessionStreamName
} from './pythonSession';
export { createRuntimeSession } from '$lib/playground/runtimeSession';
export {
	configureRuntimeAssetCache,
	createRuntimeAssetCacheBackend,
	fetchPinnedRuntimeAsset,
	prefetchRuntimeAssets,
	resolveRuntimeAssetLockEntry,
	type PrefetchRuntimeAssetsOptions,
	type PrefetchRuntimeAssetsResult,
	type RuntimeAssetCacheStats,
	type RuntimeAssetCacheBackend,
	type RuntimeAssetCacheBackendIdentity,
	type PinnedRuntimeAssetRequest,
	getRuntimeAssetCacheOptions,
	getRuntimeAssetCacheStats,
	clearRuntimeAssetCache,
	pruneRuntimeAssetCache,
	requestRuntimeAssetCachePersistence,
	type RuntimeAssetCacheOptions
} from '@wasm-idle/core';
export type { PlaygroundRuntimeSession } from '$lib/playground/runtimeSession';
export {
	isSharedArrayBufferAvailable,
	requireSharedArrayBuffer
} from '$lib/playground/sharedBuffer';
export type {
	DebugCommand,
	DebugEvaluateOptions,
	DebugEvaluateResult,
	DebugSourceBreakpoint,
	DebugSourceBreakpoints,
	DebugSteppingOptions,
	DebugSessionCapabilities,
	DebugVariablePresentationHint,
	DebugFrame,
	DebugSessionEvent,
	DebugVariable,
	TerminalControl
} from '@wasm-idle/core';
export type { CompilerDiagnostic, SandboxExecutionOptions } from '$lib/playground/options';
export type {
	PlaygroundRuntimeAssets,
	RuntimeAssetConfig,
	RuntimeAssetLoadRequest,
	RuntimeAssetLoader,
	RuntimeAssetLoaderResult
} from '$lib/playground/assets';
export type {
	BoundSandbox,
	PlaygroundBinding,
	PlaygroundTerminalProps,
	SandboxProgress,
	SandboxRuntimeAssets
} from '$lib/playground/sandbox';

export type { PlaygroundBindingOptions } from '@wasm-idle/core';
