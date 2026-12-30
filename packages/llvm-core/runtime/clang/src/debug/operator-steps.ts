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
	/** Hook typed array, DataView and Atomics methods in a dedicated worker. Indexed stores bypass these hooks. */
	observeNativeMethods?: boolean;
	/** Local host observer. Async imports need JSPI and begin(). Use checkpoints, words or lines on shared memory. */
	observeHostPages?: OperatorPageObserver;
	/** In-process only. Finish async writes before the last operator. */
	hostImports?: (
		write: (address: number, bytes: Uint8Array) => void,
		host: {
			/** Reacquire the Wasm buffer after growth. */
			buffer: () => ArrayBufferLike;
			/** Track indexed and bulk writes. */
			view: (address: number, length: number) => Uint8Array;
			/** Track an existing Wasm view. */
			track: <T extends ArrayBufferView>(target: T) => T;
			/** Native view. Report writes via changed(). */
			rawView: (address: number, length: number) => Uint8Array;
			/** Report a completed native view store. */
			wrote: (view: ArrayBufferView, byteOffset: number, byteLength: number) => void;
			changed: (address: number, length: number) => void;
			writer: () => (address: number, bytes: Uint8Array) => void;
			worker: (address: number, length: number) => OperatorWritePort;
		}
	) => WebAssembly.Imports;
}

/** Trace the active file in a disposable worker. Sibling units link normally. */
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
