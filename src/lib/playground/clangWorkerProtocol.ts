import type {
	BrowserClangArtifact,
	BrowserClangCompileProgress,
	BrowserClangCompileRequest,
	BrowserClangPrecompiledHeader,
	BrowserClangWorkspaceFile
} from '@wasm-idle/llvm-core/clang';
import type { CompilerDiagnostic } from '@wasm-idle/llvm-core/clang';
import type { WorkerRuntimeAssetConfig } from './worker/assets';

export type ClangObjectEntry = { bytes: Uint8Array; diagnostics: string };
export type ClangObjectReply = { type: 'object-result'; key: string; entry?: ClangObjectEntry };

export type ClangCompileWorkerRequest = {
	translationUnits?: boolean;
	request: Omit<BrowserClangCompileRequest, 'onProgress'>;
	runtimeBaseUrl: string;
	maxAssetBytes?: number;
	maxOutputBytes?: number;
	languageSysroots?: boolean;
	log?: boolean;
	assets: WorkerRuntimeAssetConfig;
	/** The last precompiled <bits/stdc++.h>; the worker ignores it when its key differs. */
	precompiledHeader?: BrowserClangPrecompiledHeader;
	persistentCache?: import('@wasm-idle/core').RuntimeAssetCacheOptions;
};

/**
 * `precompiledHeader: 'building'` means the worker stays alive after the result and later posts
 * one `precompiled-header` message, with no header when Clang could not build it.
 */
export type ClangCompileWorkerResponse =
	| { type: 'object-lookup'; key: string }
	| { type: 'object-store'; key: string; entry: ClangObjectEntry }
	| { type: 'progress'; progress: BrowserClangCompileProgress }
	| {
			type: 'compiled';
			artifact: BrowserClangArtifact;
			stdout: string;
			stderr: string;
			diagnostics?: CompilerDiagnostic[];
			precompiledHeader?: 'building';
	  }
	| ({
			type: 'error';
			error: string;
			stdout: string;
			stderr: string;
			diagnostics?: CompilerDiagnostic[];
			precompiledHeader?: 'building';
	  } & ({ code?: undefined } | { code: 'output-limit'; limit: number; actual: number }))
	| { type: 'precompiled-header'; header?: BrowserClangPrecompiledHeader };

export type ClangExecuteWorkerRequest = {
	maxWasmMemoryBytes?: number;
	maxOutputBytes?: number;
	artifact: BrowserClangArtifact;
	programArgs?: string[];
	env?: Record<string, string>;
	workspaceFiles?: BrowserClangWorkspaceFile[];
	activePath?: string;
	code?: string;
	/** Legacy transport for workers without JSPI. */
	inputBuffer?: SharedArrayBuffer;
	stdin?: string;
};

export type ClangStdinReply = { type: 'stdin-response'; bytes: Uint8Array | null };

export type ClangExecuteWorkerResponse =
	| { type: 'stdin' }
	| { type: 'output'; output: string }
	| { type: 'done'; exitCode: number | null }
	| { type: 'error'; error: string; code?: 'output-limit'; limit?: number; actual?: number };

/**
 * One stdin response occupies two Int32 control words followed by UTF-8 bytes.
 * Before requesting input the worker sets state to WAITING, posts `stdin`, and
 * waits on word 0. The parent writes bytes and length, then atomically publishes
 * DATA or EOF and notifies word 0. It writes only in response to a request.
 * The worker copies DATA before making another request; EOF remains latched.
 */
export const CLANG_STDIN_HEADER_BYTES = Int32Array.BYTES_PER_ELEMENT * 2;
export const CLANG_STDIN_WAITING = 0;
export const CLANG_STDIN_DATA = 1;
export const CLANG_STDIN_EOF = 2;
