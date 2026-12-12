import { ScriptExitError } from '../playground/executionObservation.js';
import type { ProgressLike, RuntimeProgressEvent, WorkspaceFile } from '@wasm-idle/core';
import type { SandboxRuntimeAssets } from '../playground/sandbox.js';

export const CONTAINER_WORKER_PROTOCOL = 1;
export const OWNER_CLEANUP_DEADLINE_MS = 2_000;

/** null references the active file in the owner. Strings can bootstrap an unpublished project. */
export type ContainerExecutionSource = string | null;

/** Plain paths are shell-owned. Only editor-created parents may be replaced by a file. */
export type SavedWorkspaceDirectory = string | { path: string; implicit: true };

export interface ContainerWorkerInitialization {
	runtimeAssets: SandboxRuntimeAssets;
	applicationRootURL: string;
	workspaceId: string;
	emptyDirectories?: readonly SavedWorkspaceDirectory[];
}
export type ContainerWorkspaceFile = WorkspaceFile;
export interface ContainerWorkspaceFileMetadata {
	path: string;
	bytes: number;
}
export interface ContainerWorkspaceDelta {
	/** A cursor belongs to one owner's most recent read of this language project. */
	revision: number;
	reset: boolean;
	files: ContainerWorkspaceFile[];
	deleted: string[];
}
export interface ContainerWorkspaceEntry {
	/** Path relative to /workspace, independent of the selected language. */
	path: string;
	type: 'file' | 'directory' | 'symlink';
	size: number;
	/** The editor created this directory as a parent and may replace it with a file. */
	editorOwned?: true;
}
export interface ContainerWorkerEvent {
	language?: string;
	name: 'output' | 'debug' | 'diagnostic' | 'image' | 'shell-output' | 'workspace';
	data: unknown;
	requestId?: number;
}
export type ContainerWorkerProgress =
	| { kind: 'set'; value: number; stage?: string }
	| { kind: 'report'; event: RuntimeProgressEvent };
export interface ContainerWorkerCallOptions {
	signal?: AbortSignal;
	progress?: ProgressLike;
}
export interface ContainerWorkerError {
	name: string;
	message: string;
	code?: string;
	exitCode?: number;
}
export type ContainerWorkerRequest = {
	version: typeof CONTAINER_WORKER_PROTOCOL;
	channel: string;
	id: number;
} & (
	| {
			type: 'init';
			settings: ContainerWorkerInitialization;
			syncIO?: import('../playground/syncWorkerChannel.js').SyncWorkerRelay;
	  }
	| { type: 'call'; method: string; args: unknown[] }
	| { type: 'cancel' }
);
export type ContainerWorkerResponse = {
	version: typeof CONTAINER_WORKER_PROTOCOL;
	channel: string;
	id: number;
} & (
	| { type: 'result'; value: unknown }
	| { type: 'error'; error: ContainerWorkerError }
	| { type: 'event'; event: ContainerWorkerEvent }
	| { type: 'progress'; progress: ContainerWorkerProgress }
);

export function serializeContainerWorkerError(error: unknown): ContainerWorkerError {
	const value = error as { name?: unknown; message?: unknown; code?: unknown } | null;
	return {
		name: typeof value?.name === 'string' ? value.name : 'Error',
		message: typeof value?.message === 'string' ? value.message : String(error),
		...(error instanceof ScriptExitError ? { exitCode: error.exitCode } : {}),
		...(typeof value?.code === 'string' ? { code: value.code } : {})
	};
}

/** A worker receives data snapshots; AbortSignal is transferred as cancellation messages. */
export function snapshotContainerArguments<T>(value: T, transfer?: ArrayBuffer[]): T {
	const clean = (input: unknown): unknown => {
		if (input instanceof Uint8Array) {
			// Never detach a caller-owned buffer or send unrelated bytes in a subview.
			const copy = Uint8Array.from(input);
			transfer?.push(copy.buffer);
			return copy;
		}
		if (input instanceof ArrayBuffer) {
			const copy = input.slice(0);
			transfer?.push(copy);
			return copy;
		}
		if (Array.isArray(input)) return input.map(clean);
		if (
			input &&
			typeof input === 'object' &&
			Object.getPrototypeOf(input) === Object.prototype
		) {
			return Object.fromEntries(
				Object.entries(input)
					.filter(
						([key, entry]) =>
							key !== 'signal' ||
							typeof AbortSignal === 'undefined' ||
							!(entry instanceof AbortSignal)
					)
					.map(([key, entry]) => [key, clean(entry)])
			);
		}
		if (
			input &&
			(typeof input === 'object' || typeof input === 'function' || typeof input === 'symbol')
		)
			return structuredClone(input);
		return input;
	};
	return clean(value) as T;
}
