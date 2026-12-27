import { createOperatorTrace } from './operator-trace.js';
import { definitions, prepare, splitPreamble } from './operator-plan.js';
export type { OperatorFrame, OperatorStep, OperatorMember } from './operator-trace.js';
import Runtime from '../artifact-runtime.js';
import { executeBrowserClangArtifact } from '../browser-execution.js';
import type { BrowserClangRuntimeOptions } from '../types.js';

export interface OperatorStepRequest {
	language: 'C' | 'CPP';
	code: string;
	stdin?: string;
	maxSteps?: number;
	cppVersion?: string;
	cVersion?: string;
	programArgs?: string[];
	compileArgs?: string[];
}

/**
 * Opt-in, single-translation-unit teaching trace. Run in a disposable worker.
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
	const path = language === 'C' ? 'main.c' : 'main.cpp';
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
				input: 'operator.h',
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
			compileArgs: [
				...args,
				'-O0',
				'-Wno-unused-value',
				...(plan.traceStores
					? ['-fsanitize-coverage-type=3', '-fsanitize-coverage-trace-stores']
					: [])
			]
		});
		compiled = { artifact, sites: plan.sites };
	} catch (cause) {
		throw new Error(output.slice(-2000) || String(cause), { cause });
	}
	const { sites, artifact } = compiled;
	const trace = createOperatorTrace(sites, maxSteps);
	let input: string | null = stdin;
	const result = await executeBrowserClangArtifact(artifact, {
		signal: options.signal,
		maxOutputBytes: 65536,
		args: request.programArgs,
		stdin: () => {
			const chunk = input;
			input = null;
			return chunk || null;
		},
		extraImports: { wasm_idle_step: { value: trace.value } }
	});
	return { ...result, events: trace.events, pages: trace.pages, truncated: trace.truncated };
}
