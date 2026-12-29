import type { ReadExecutionInput } from '../execution-input.js';
import {
	observeLinkedWrites,
	writeJournal,
	type OperatorPageObserver,
	type OperatorWritePort
} from './operator-writes.js';
import { createOperatorTrace } from './operator-trace.js';
import { definitions, prepare, splitPreamble } from './operator-plan.js';
export type { OperatorFrame, OperatorStep, OperatorMember } from './operator-trace.js';
import Runtime from '../artifact-runtime.js';
import { executeBrowserClangArtifact } from '../browser-execution.js';
import { normalizeWorkspacePath } from '../workspace.js';
import type { BrowserClangWorkspaceFile, BrowserClangRuntimeOptions } from '../types.js';

export {
	createOperatorWorkerObserver,
	type OperatorPageObserver,
	type OperatorWritePort
} from './operator-writes.js';

export interface OperatorStepRequest {
	language: 'C' | 'CPP';
	code: string;
	stdin?: string | ReadExecutionInput;
	maxSteps?: number;
	cppVersion?: string;
	cVersion?: string;
	programArgs?: string[];
	compileArgs?: string[];
	activePath?: string;
	workspaceFiles?: BrowserClangWorkspaceFile[];
	/** Temporarily observe typed array, DataView and Atomics methods in
	 * this dedicated worker. Existing indexed assignments bypass methods. */
	observeNativeMethods?: boolean;
	/** Optional desktop backend for unmodified host imports. Awaited imports need JSPI and a session-capable observer.
	 * Shared memory requires a word or cache-line observer. Never posted to another worker. */
	observeHostPages?: OperatorPageObserver;
	/** In-process host integration. Async completions must write before the
	 * last operator, for example during a JSPI wait. Never sent over postMessage. */
	hostImports?: (
		write: (address: number, bytes: Uint8Array) => void,
		host: {
			/** Current Wasm buffer for trusted native imports. Reacquire after growth. */
			buffer: () => ArrayBufferLike;
			/** Tracked indexed writes and mutating methods. */
			view: (address: number, length: number) => Uint8Array;
			/** Wrap an existing typed array or DataView over this memory. */
			track: <T extends ArrayBufferView>(target: T) => T;
			/** Native view for browser APIs. Report completions with changed. */
			rawView: (address: number, length: number) => Uint8Array;
			/** Called by instrumented native view writers after a successful store. */
			wrote: (view: ArrayBufferView, byteOffset: number, byteLength: number) => void;
			changed: (address: number, length: number) => void;
			writer: () => (address: number, bytes: Uint8Array) => void;
			worker: (address: number, length: number) => OperatorWritePort;
		}
	) => WebAssembly.Imports;
}

/**
 * Opt-in teaching trace. Sibling units link normally. Only the active file gets operator sites. Run in a disposable worker.
 * Existing trace and LLDB modes do not pay for an AST pass or record/replay state.
 */
export async function recordClangOperators(
	options: BrowserClangRuntimeOptions,
	request: OperatorStepRequest
) {
	const { code, language, stdin = '', maxSteps = 4000 } = request;
	if (language !== 'C' && language !== 'CPP') throw new TypeError('Expected C or CPP');
	if (new TextEncoder().encode(code).byteLength > 48000)
		throw new RangeError('Source exceeds 48000 bytes');
	if (!Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 10000)
		throw new RangeError('maxSteps must be in [1, 10000]');
	const path =
		normalizeWorkspacePath(request.activePath ?? '') ||
		(language === 'C' ? 'main.c' : 'main.cpp');
	const workspaceFiles = request.workspaceFiles?.filter(
		(f) => normalizeWorkspacePath(f.path) !== path
	);
	const version = { cVersion: request.cVersion ?? '17', cppVersion: request.cppVersion ?? '17' };
	const args = request.compileArgs ?? [];
	let output = '';
	const runtime = new Runtime({
		...options,
		stdout: (s) => {
			if (output.length + s.length > 4 * 1024 * 1024)
				throw new Error('Clang output exceeds 4 MiB');
			output += s;
		}
	});
	await runtime.ready;
	let compiled;
	try {
		const { prefix, unit } = splitPreamble(code);
		const precompiled = prefix ? ['-include-pch', 'operator.pch'] : [];
		if (prefix) {
			await runtime.compile({
				code: prefix,
				input: path + '.operator.h',
				workspaceFiles,
				obj: 'operator.pch',
				language,
				...version,
				emitOperatorPreamble: true,
				compileArgs: [...args, '-w']
			});
			output = '';
		}
		await runtime.compile({
			code: unit,
			input: path,
			workspaceFiles,
			obj: 'operator-ast.o',
			language,
			...version,
			compileArgs: [...args, ...precompiled, '-ast-dump=json', '-w']
		});
		const functions = definitions(JSON.parse(output), path);
		output = '';
		const plan = prepare(code, functions, language === 'CPP');
		const artifact = await runtime.compileArtifact(plan.code, {
			language,
			...version,
			fileName: path,
			workspaceFiles,
			compileArgs: [
				...args,
				'-O0',
				'-Wno-unused-value',
				...(plan.traceStores
					? ['-fsanitize-coverage-type=3', '-fsanitize-coverage-trace-stores']
					: [])
			]
		});
		compiled = {
			artifact: plan.watchWrites ? await observeLinkedWrites(artifact) : artifact,
			sites: plan.sites
		};
	} catch (cause) {
		throw new Error(output.slice(-2000) || String(cause), { cause });
	}
	const { sites, artifact } = compiled;
	const trace = createOperatorTrace(sites, maxSteps);
	let input: string | null = typeof stdin === 'string' ? stdin : null;
	let journal: ReturnType<typeof writeJournal> | undefined;
	try {
		const result = await executeBrowserClangArtifact(artifact, {
			signal: options.signal,
			maxOutputBytes: 65536,
			args: request.programArgs,
			stdin:
				typeof stdin === 'function'
					? stdin
					: () => {
							const chunk = input;
							input = null;
							return chunk || null;
						},
			extraImports: ({ instance }) => {
				journal = writeJournal(
					instance,
					Boolean(request.hostImports && request.observeNativeMethods),
					request.observeHostPages,
					options.signal
				);
				return {
					...journal.imports(request.hostImports?.(journal.write, journal.host), true),
					wasm_idle_step: { value: trace.value, writes: journal.writes }
				};
			}
		});
		return { ...result, events: trace.events, pages: trace.pages, truncated: trace.truncated };
	} finally {
		journal?.close();
	}
}
