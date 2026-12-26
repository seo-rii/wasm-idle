import type { BoundSandbox, PlaygroundBinding, SandboxExecutionOptions } from '@wasm-idle/terminal';
import type { DebugLanguageAdapter } from '@wasm-idle/debug';
import type { ProgressLike } from '@wasm-idle/core';
import { WorkerAssetBridge } from '$lib/playground/assetBridge';
import { resolveRuntimeAssetConfig, type PlaygroundRuntimeAssets } from '$lib/playground/assets';
import {
	createOperatorReplay,
	type OperatorLanguage,
	type OperatorPosition,
	type Recording
} from './operatorReplay';

async function record(
	language: OperatorLanguage,
	code: string,
	assets: PlaygroundRuntimeAssets,
	options: SandboxExecutionOptions,
	signal: AbortSignal,
	progress?: ProgressLike
): Promise<Recording> {
	const python = language === 'PYTHON';
	const runtime = python ? 'python' : 'clang';
	const config = resolveRuntimeAssetConfig(runtime, assets, window.location.href);
	const WorkerClass = python
		? (await import('$lib/playground/worker/python?worker')).default
		: (await import('$lib/playground/worker/clang?worker')).default;
	signal.throwIfAborted();
	const worker = new WorkerClass();
	let bridge: WorkerAssetBridge | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let abort: () => void = () => {};
	try {
		bridge = new WorkerAssetBridge(worker, runtime, config, progress);
		return await new Promise<Recording>((resolve, reject) => {
			abort = () => reject(signal.reason);
			signal.addEventListener('abort', abort, { once: true });
			timer = setTimeout(
				() => reject(new Error('Operator recording timed out after 60 seconds.')),
				60000
			);
			worker.onerror = (e) => reject(new Error(e.message || 'Operator worker failed.'));
			worker.onmessageerror = () => reject(new Error('Invalid operator worker response.'));
			worker.onmessage = (event) => {
				if (bridge?.handleMessage(event)) return;
				if (event.data?.error) reject(new Error(String(event.data.error)));
				if (event.data?.recording) resolve(event.data.recording);
			};
			worker.postMessage({
				load: true,
				operatorRecording: true,
				code,
				language: python ? 'python' : language,
				assets: {
					baseUrl: config.baseUrl,
					useAssetBridge: config.useAssetBridge,
					useModuleBridge: true
				},
				stdin: options.stdin ?? '',
				cppVersion: options.cppVersion,
				cVersion: options.cVersion,
				compileArgs: options.compileArgs,
				programArgs: options.programArgs
			});
		});
	} finally {
		clearTimeout(timer);
		signal.removeEventListener('abort', abort);
		worker.terminate();
		bridge?.dispose();
	}
}

/** The terminal owns this binding for just one Debug run. Normal Run never selects it. */
export function createOperatorDebug(
	runtimeAssets: PlaygroundRuntimeAssets,
	adapter: DebugLanguageAdapter,
	display: (position: OperatorPosition | null) => void
) {
	let replay: ReturnType<typeof createOperatorReplay> | undefined;
	let interrupt: (() => void) | undefined;
	const playground: PlaygroundBinding = {
		runtimeAssets,
		async load(language) {
			if (language !== 'C' && language !== 'CPP' && language !== 'PYTHON')
				throw new Error('Unsupported operator language');
			const stop = () => interrupt?.();
			const sandbox: BoundSandbox = {
				runtimeAssets,
				eof() {},
				async load() {},
				async clear() {
					stop();
				},
				terminate: stop,
				kill: stop,
				async run(code, prepare, _log, progress, _args, execution = {}) {
					if (prepare) return true;
					const options = execution as SandboxExecutionOptions;
					const path = '/workspace/' + options.activePath;
					const controller = new AbortController();
					const signal = controller.signal;
					let finish!: () => void;
					const done = new Promise<void>((resolve) => {
						finish = resolve;
					});
					const cancel = () => {
						controller.abort();
						finish();
					};
					interrupt = cancel;
					try {
						options.signal?.throwIfAborted();
						options.signal?.addEventListener('abort', cancel, { once: true });
						const trace = await record(
							language,
							code,
							runtimeAssets,
							options,
							signal,
							progress
						);
						signal.throwIfAborted();
						sandbox.output?.(trace.stdout + trace.stderr);
						if (trace.exitCode !== 0)
							sandbox.output?.('\nExit code ' + trace.exitCode + '\n');
						replay = createOperatorReplay(
							trace,
							code,
							path,
							(e) => sandbox.ondebug?.(e),
							display,
							finish
						);
						replay.setBreakpoints(
							options.sourceBreakpoints?.find((b) => b.sourcePath === path)?.lines ??
								options.breakpoints ??
								[]
						);
						replay.seek(0, 'entry');
						await done;
						return true;
					} finally {
						options.signal?.removeEventListener('abort', cancel);
						interrupt = undefined;
						replay = undefined;
						display(null);
						sandbox.ondebug?.({ type: 'stop' });
					}
				},
				debugCommand(command) {
					replay?.command(command);
				},
				setBreakpoints(lines, path) {
					replay?.setBreakpoints(lines, path);
				},
				async debugVariables(reference, start, count) {
					return replay?.variables(reference, start, count) ?? [];
				},
				async debugScopes(id) {
					return replay?.select(id) ?? [];
				},
				async debugFrameScopes(id) {
					return replay?.scopes(id) ?? [];
				},
				async debugEvaluate(expression) {
					return adapter.evaluateExpression(expression, replay?.locals() ?? []);
				}
			};
			return sandbox;
		}
	};
	return { playground, seek: (index: number) => replay?.seek(index) };
}
