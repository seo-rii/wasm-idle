import { acceptCompiledTeaVmModule, loadStreamingJavaCompiler } from './javaStreaming';
import { createWorkerOutput } from './workerOutput';
import {
	createJavaStdinBridge,
	prepareJavaRuntimeStdinInjection
} from '$lib/playground/javaRuntimeStdin';
import { resolveJavaSourceIdentity } from '$lib/playground/javaSource';
import { prepareJavaExceptionBridge } from '$lib/playground/javaRuntimeErrors';
import { selectJavaMainInvocation } from '$lib/playground/javaMain';
import type { RuntimeAssetCacheOptions } from '@wasm-idle/core';
import { getJspi } from '@wasm-idle/core/jspi';
import { WorkerProgramInput } from './programInput';
import { createJavaPromiseEntry, JavaDebugCommands, teaVmImportAnnotation } from './javaJspi';
import { shareJavaScannerShim } from '../javaStdin';
import { createJavaDebugBridge } from '../javaDebugBridge';
import { readDebugCommand } from '../debugMailbox';
import { createJavaDebugRuntime, type JavaDebugFile } from './javaDebugRuntime';
import {
	configureWorkerRuntimeAssets,
	handleWorkerAssetMessage,
	loadWorkerRuntimeAsset,
	type WorkerRuntimeAssetConfig
} from '$lib/playground/worker/assets';

declare const self: {
	postMessage: (message: any) => void;
	addEventListener: (
		type: 'message',
		listener: (event: MessageEvent<any>) => void | Promise<void>
	) => void;
};

const programInput = new WorkerProgramInput();
let activeDebugCommands: JavaDebugCommands | undefined;
let compilerLib: any = null;
let compiler: any = null;
let runtimeLoad:
	| ((code: string | ArrayBufferView | WebAssembly.Module, options?: object) => Promise<any>)
	| null = null;
let exceptionDeobfuscator: Uint8Array | WebAssembly.Module | null = null;
let loadedBaseUrl = '';
let output: ReturnType<typeof createWorkerOutput> | null = null;
let compiledCode = '';
let compiledStdin = '';
let compiledMainClass = '';
let compiledExceptionFormatter = '';
let compiledWasm: Uint8Array | null = null;
let compiledModule: WebAssembly.Module | null = null;
let acceptsCompiledModule = false;
let compiledDiagnostics: object[] = [];
let compiledActivePath = '';
let compiledWorkspaceFiles: Array<{ path: string; content: string }> = [];
let compiledDebugEnabled = false;
let compiledDebugFiles: JavaDebugFile[] = [];
// Only the isolated debugger evaluator opts in. Entries contain immutable compiled
// code, never instances/imports/heap state; every evaluation still loads a fresh instance.
const evaluationArtifacts = new Map<
	string,
	{
		wasm: Uint8Array;
		module: WebAssembly.Module;
		mainClass: string;
		formatter: string;
		diagnostics: object[];
		bytes: number;
	}
>();
const MAX_EVALUATION_ARTIFACTS = 8;
const MAX_EVALUATION_ARTIFACT_BYTES = 16 * 1024 * 1024;
let evaluationArtifactBytes = 0;
let currentSourcePaths = new Set<string>();
const decoder = new TextDecoder();

const toInt8Array = (bytes: Uint8Array) =>
	new Int8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

const flushStdout = () => output?.flush();
const flushStderr = flushStdout;
const pushStdout = (charCode: number) => output?.write(charCode);
const pushStderr = pushStdout;

self.addEventListener('message', async (event) => {
	if (handleWorkerAssetMessage(event.data) || programInput.handleMessage(event.data)) return;
	if (event.data.control === 'java-debug') {
		if (
			activeDebugCommands?.runId === event.data.runId &&
			typeof event.data.command === 'string'
		)
			activeDebugCommands?.push(event.data.command);
		return;
	}
	const {
		load,
		assets,
		buffer,
		code,
		prepare,
		debugMode,
		cacheEvaluationArtifacts,
		javaDebug,
		args = [],
		stdin = '',
		hasExplicitStdin = false,
		activePath,
		workspaceFiles = []
	} = event.data;
	try {
		if (load) {
			const runtimeAssets = assets as
				| (WorkerRuntimeAssetConfig & {
						streamCompiler?: boolean;
						persistentCache?: RuntimeAssetCacheOptions;
				  })
				| undefined;
			configureWorkerRuntimeAssets(runtimeAssets || null);
			const baseUrl = runtimeAssets?.baseUrl || '';
			const streamCompiler = runtimeAssets?.streamCompiler === true;
			if (!compiler || loadedBaseUrl !== baseUrl) {
				// Observe every branch immediately: failed assets must not leave an
				// unhandled rejection while another branch is still initializing Wasm.
				const [nextRuntime, sdk, runtimeClasslib, deobfuscator] = await Promise.all([
					(async () => {
						const [runtimeModule, compilerAsset] = await Promise.all([
							(async () => {
								let runtimeSource = decoder.decode(
									(await loadWorkerRuntimeAsset('compiler.wasm-runtime.js')).bytes
								);
								// Custom runtime loaders retain their original byte-input contract.
								acceptsCompiledModule = streamCompiler;
								if (acceptsCompiledModule)
									runtimeSource = acceptCompiledTeaVmModule(runtimeSource);
								const runtimeUrl = URL.createObjectURL(
									new Blob([runtimeSource], {
										type: 'text/javascript;charset=utf-8'
									})
								);
								try {
									return await import(/* @vite-ignore */ runtimeUrl);
								} finally {
									URL.revokeObjectURL(runtimeUrl);
								}
							})(),
							(async () => {
								const module = streamCompiler
									? await loadStreamingJavaCompiler(
											baseUrl,
											runtimeAssets?.maxAssetBytes ?? 128 * 1024 * 1024,
											runtimeAssets?.persistentCache
										)
									: undefined;
								return module
									? { bytes: module }
									: loadWorkerRuntimeAsset('compiler.wasm');
							})()
						]);
						const load = runtimeModule.load as NonNullable<typeof runtimeLoad>;
						const module = await load(compilerAsset.bytes, {
							stackDeobfuscator: { enabled: false }
						});
						return {
							load,
							lib: module.exports,
							compiler: module.exports.createCompiler()
						};
					})(),
					loadWorkerRuntimeAsset('compile-classlib-teavm.bin').then(({ bytes }) =>
						toInt8Array(bytes)
					),
					loadWorkerRuntimeAsset('runtime-classlib-teavm.bin').then(({ bytes }) =>
						toInt8Array(bytes)
					),
					loadWorkerRuntimeAsset('compiler.wasm-deobfuscator.wasm').then(
						async ({ bytes }) => {
							const module = await (
								WebAssembly.compile as (
									bytes: BufferSource,
									options: { builtins: string[] }
								) => Promise<WebAssembly.Module>
							)(bytes as BufferSource, { builtins: ['js-string'] });
							// Validate before acknowledging load. Only the adapted loader accepts a
							// compiled deobfuscator; ordinary/custom loaders require Wasm bytes.
							return streamCompiler ? module : Uint8Array.from(bytes);
						}
					)
				]);
				// Publish only a fully initialized compiler; a failed first attempt
				// must retry instead of acknowledging a partially initialized runtime.
				nextRuntime.compiler.setSdk(sdk);
				nextRuntime.compiler.setTeaVMClasslib(runtimeClasslib);
				compilerLib = nextRuntime.lib;
				compiler = nextRuntime.compiler;
				runtimeLoad = nextRuntime.load;
				exceptionDeobfuscator = deobfuscator;
				loadedBaseUrl = baseUrl;
				compiledCode = '';
				compiledStdin = '';
				compiledMainClass = '';
				compiledExceptionFormatter = '';
				compiledWasm = null;
				compiledModule = null;
				compiledDiagnostics = [];
				compiledActivePath = '';
				compiledWorkspaceFiles = [];
				compiledDebugEnabled = false;
				compiledDebugFiles = [];
				evaluationArtifacts.clear();
				evaluationArtifactBytes = 0;
				currentSourcePaths = new Set();
			}
			self.postMessage({
				load: true,
				...(acceptsCompiledModule && getJspi() ? { messageInput: true } : {})
			});
			return;
		}

		if (!compiler || !runtimeLoad || !exceptionDeobfuscator)
			throw new Error('TeaVM compiler not loaded');
		output?.close();
		output = createWorkerOutput((text) => self.postMessage({ output: text }));
		const explicitStdin = hasExplicitStdin === true;
		const jspi =
			acceptsCompiledModule && Number.isSafeInteger(event.data.runId) ? getJspi() : undefined;
		const sourceIdentity = resolveJavaSourceIdentity(code, activePath);
		const sourcePath =
			typeof activePath === 'string' && activePath ? activePath : sourceIdentity.sourcePath;
		if (
			!Array.isArray(workspaceFiles) ||
			!workspaceFiles.every(
				(file) =>
					file &&
					typeof file.path === 'string' &&
					(typeof file.content === 'string' || file.content instanceof Uint8Array)
			)
		) {
			throw new Error('Invalid Java workspace files');
		}
		// Container files arrive as bytes; Java compiler inputs are strict UTF-8 source text.
		const sourceDecoder = new TextDecoder('utf-8', { fatal: true });
		const sourceFiles: Array<{ path: string; content: string }> = workspaceFiles
			.filter((file: { path: string }) => file.path.endsWith('.java'))
			.map((file: { path: string; content: string | Uint8Array }) => ({
				path: file.path,
				content:
					typeof file.content === 'string'
						? file.content
						: sourceDecoder.decode(file.content)
			}));
		// All compilation units read the same Java InputStream, including its unread chunk.
		let inputPackage: string | undefined;
		if (jspi && sourceFiles.some((file) => file.content.includes('System'))) {
			let candidate = 'wasm_idle_input';
			const sources = [code, ...sourceFiles.map((file) => file.content)];
			while (sources.some((text) => text.includes(candidate))) candidate += '_';
			inputPackage = candidate;
		}
		const inject = (source: string) =>
			prepareJavaRuntimeStdinInjection(source, !!jspi, inputPackage);
		const primary = inject(code);
		const otherInjections = inputPackage ? sourceFiles.map((file) => inject(file.content)) : [];
		const stdinInjection = primary.usesStdin
			? primary
			: (otherInjections.find((result) => result.usesStdin) ?? primary);
		const debugEnabled = debugMode === 'trace';
		if (jspi && debugEnabled)
			activeDebugCommands = new JavaDebugCommands(event.data.runId, () =>
				self.postMessage({ javaDebug: { consumed: true } })
			);
		if (debugMode && debugMode !== 'none' && !debugEnabled)
			throw new Error('Java supports the trace debugger backend');
		const workspaceChanged =
			compiledActivePath !== sourcePath ||
			compiledWorkspaceFiles.length !== sourceFiles.length ||
			compiledWorkspaceFiles.some(
				(file, index) =>
					file.path !== sourceFiles[index]?.path ||
					file.content !== sourceFiles[index]?.content
			);
		if (
			stdinInjection.usesStdin &&
			stdinInjection.helperSourcePath &&
			(sourcePath === stdinInjection.helperSourcePath ||
				sourceFiles.some((file) => file.path === stdinInjection.helperSourcePath))
		) {
			throw new Error(
				`Java workspace conflicts with generated stdin helper: ${stdinInjection.helperSourcePath}`
			);
		}
		const evaluationKey =
			cacheEvaluationArtifacts === true &&
			acceptsCompiledModule &&
			!debugEnabled &&
			sourceFiles.length === 0
				? JSON.stringify([code, sourcePath, stdinInjection.stdinCacheKey])
				: undefined;
		const cachedEvaluation = evaluationKey ? evaluationArtifacts.get(evaluationKey) : undefined;
		if (evaluationKey && cachedEvaluation) {
			evaluationArtifacts.delete(evaluationKey);
			evaluationArtifacts.set(evaluationKey, cachedEvaluation);
			compiledCode = code;
			compiledStdin = stdinInjection.stdinCacheKey;
			compiledMainClass = cachedEvaluation.mainClass;
			compiledExceptionFormatter = cachedEvaluation.formatter;
			compiledWasm = cachedEvaluation.wasm;
			compiledModule = cachedEvaluation.module;
			compiledDiagnostics = cachedEvaluation.diagnostics;
			compiledActivePath = sourcePath;
			compiledWorkspaceFiles = [];
			compiledDebugEnabled = false;
			compiledDebugFiles = [];
		}

		if (
			compiledCode !== code ||
			compiledDebugEnabled !== debugEnabled ||
			compiledStdin !== stdinInjection.stdinCacheKey ||
			(!cachedEvaluation && workspaceChanged) ||
			!compiledWasm
		) {
			// A failed rebuild must never leave a previous artifact eligible for reuse.
			compiledWasm = null;
			compiledModule = null;
			compiledDiagnostics = [];
			compiledDebugFiles = [];
			currentSourcePaths = new Set(
				[sourcePath, ...sourceFiles.map((file) => file.path)].flatMap((path) => [
					path,
					path.split('/').pop() || path
				])
			);
			let mainSource = primary.transformedCode;
			let otherSources = inputPackage
				? sourceFiles.map((file, index) => ({
						...file,
						content: otherInjections[index].transformedCode
					}))
				: sourceFiles;
			let debugBridge: ReturnType<typeof createJavaDebugBridge> | undefined;
			const debugFiles: JavaDebugFile[] = [];
			if (debugEnabled) {
				const { instrumentJavaDebugSource } = await import('../javaDebugSource');
				const originals = [{ path: sourcePath, content: code }, ...sourceFiles];
				let nonce: string;
				do {
					nonce = crypto.randomUUID().replaceAll('-', '');
				} while (
					originals.some(
						(file) => file.content.includes(nonce) || file.path.includes(nonce)
					)
				);
				debugBridge = createJavaDebugBridge(
					`WasmIdleJavaDebug_${nonce}`,
					`wasm_idle_debug_${nonce}`,
					!!jspi
				);
				const instrumented: Array<{ path: string; content: string }> = [];
				for (const file of originals) {
					if (file.path !== sourcePath && !file.path.endsWith('.java')) {
						instrumented.push(file);
						continue;
					}
					const result = instrumentJavaDebugSource(
						file.content,
						file.path,
						debugBridge.qualifiedName
					);
					const hash = new Uint8Array(
						await crypto.subtle.digest(
							'SHA-256',
							new TextEncoder().encode(file.content)
						)
					);
					debugFiles.push({
						path: file.path,
						sourceContentSha256: [...hash]
							.map((byte) => byte.toString(16).padStart(2, '0'))
							.join(''),
						lineCount: file.content.trimEnd().split(/\r\n|\r|\n/).length,
						locations: result.locations
					});
					instrumented.push({ path: file.path, content: result.code });
				}
				mainSource = inject(instrumented[0].content).transformedCode;
				otherSources = instrumented
					.slice(1)
					.map((file) =>
						inputPackage
							? { ...file, content: inject(file.content).transformedCode }
							: file
					);
			}
			if (inputPackage) {
				const scannerPackages = new Set<string>();
				mainSource = shareJavaScannerShim(mainSource, scannerPackages);
				otherSources = otherSources.map((file) => ({
					...file,
					content: shareJavaScannerShim(file.content, scannerPackages)
				}));
			}
			const diagnosticLines: string[] = [];
			const diagnosticMessages: object[] = [];
			let compilingExceptionBridge = false;
			const diagnosticRegistration = compiler.onDiagnostic((diagnostic: any) => {
				const severity = diagnostic.severity
					? String(diagnostic.severity).toLowerCase()
					: 'error';
				const location = diagnostic.fileName
					? `${diagnostic.fileName}:${diagnostic.lineNumber || 0}${diagnostic.columnNumber ? `:${diagnostic.columnNumber}` : ''}`
					: 'TeaVM';
				diagnosticLines.push(`${location}: ${severity}: ${diagnostic.message}`);
				if (compilingExceptionBridge) return;
				const fileName = diagnostic.fileName ? String(diagnostic.fileName) : null;
				if (fileName && !currentSourcePaths.has(fileName)) {
					return;
				}
				const diagnosticMessage = {
					diagnostic: {
						fileName,
						lineNumber: Number(diagnostic.lineNumber) || 1,
						columnNumber: Number(diagnostic.columnNumber) || 1,
						severity:
							severity === 'warning'
								? 'warning'
								: severity === 'other'
									? 'other'
									: 'error',
						message: String(diagnostic.message || '')
					}
				};
				diagnosticMessages.push(diagnosticMessage);
				self.postMessage(diagnosticMessage);
			});
			const disposeDiagnosticRegistration = () => {
				if (typeof diagnosticRegistration === 'function') {
					diagnosticRegistration();
					return;
				}
				diagnosticRegistration?.destroy?.();
			};
			compiler.clearSourceFiles?.();
			compiler.clearInputClassFiles?.();
			compiler.clearOutputFiles?.();
			if (jspi && (stdinInjection.usesStdin || debugEnabled))
				compiler.addSourceFile('org/teavm/interop/Import.java', teaVmImportAnnotation);
			compiler.addSourceFile(sourcePath, mainSource);
			for (const file of otherSources) {
				compiler.addSourceFile(file.path, file.content);
			}
			if (debugBridge) compiler.addSourceFile(debugBridge.sourceFileName, debugBridge.source);
			if (
				stdinInjection.usesStdin &&
				stdinInjection.helperSourcePath &&
				stdinInjection.helperSource
			) {
				compiler.addSourceFile(
					stdinInjection.helperSourcePath,
					stdinInjection.helperSource
				);
				currentSourcePaths.add(stdinInjection.helperSourcePath);
				currentSourcePaths.add(
					stdinInjection.helperSourcePath.split('/').pop() ||
						stdinInjection.helperSourcePath
				);
			}
			const javacOk = compiler.compile();
			if (!javacOk) {
				disposeDiagnosticRegistration();
				throw new Error(diagnosticLines.join('\n') || 'TeaVM javac compilation failed');
			}
			const mainClasses = Array.from(compiler.detectMainClasses() as string[]);
			if (mainClasses.length !== 1) {
				disposeDiagnosticRegistration();
				throw new Error(
					mainClasses.length === 0
						? 'Main method not found'
						: 'Multiple main methods found'
				);
			}
			const mainClass = mainClasses[0].replaceAll('/', '.');
			// Compile the launcher against the original class files so user diagnostics and
			// main-method validation stay independent, and original source lines are unchanged.
			const classFiles = Array.from(compiler.listOutputFiles() as string[]);
			let invocation: ReturnType<typeof selectJavaMainInvocation>;
			try {
				invocation = selectJavaMainInvocation(
					new Uint8Array(
						compiler.getOutputFile(`${mainClass.replaceAll('.', '/')}.class`)
					)
				);
			} catch (error) {
				disposeDiagnosticRegistration();
				throw error;
			}
			const exceptionBridge = prepareJavaExceptionBridge(
				mainClass,
				[
					code,
					...sourceFiles.map((file) => file.content),
					stdinInjection.helperSource || ''
				],
				classFiles,
				invocation
			);
			for (const path of classFiles) {
				if (path.endsWith('.class'))
					compiler.addClassFile(path, compiler.getOutputFile(path));
			}
			compiler.clearSourceFiles();
			compiler.addSourceFile(exceptionBridge.sourceFileName, exceptionBridge.source);
			compiler.addSourceFile(
				exceptionBridge.formatterSourceFileName,
				exceptionBridge.formatterSource
			);
			let bridgeOk: boolean;
			try {
				compilingExceptionBridge = true;
				bridgeOk = compiler.compile();
			} finally {
				compilingExceptionBridge = false;
			}
			if (!bridgeOk) {
				disposeDiagnosticRegistration();
				throw new Error(
					diagnosticLines.join('\n') || 'Java exception bridge compilation failed'
				);
			}
			const generateOk = compiler.generateWebAssembly({
				outputName: 'app',
				mainClass: exceptionBridge.mainClass
			});
			disposeDiagnosticRegistration();
			if (!generateOk) {
				throw new Error(
					diagnosticLines.join('\n') || 'TeaVM WebAssembly generation failed'
				);
			}
			const nextWasm = new Uint8Array(compiler.getWebAssemblyOutputFile('app.wasm'));
			const nextModule = acceptsCompiledModule
				? await (
						WebAssembly.compile as (
							bytes: BufferSource,
							options: { builtins: string[] }
						) => Promise<WebAssembly.Module>
					)(nextWasm as BufferSource, { builtins: ['js-string'] })
				: null;
			compiledCode = code;
			compiledStdin = stdinInjection.stdinCacheKey;
			compiledMainClass = mainClass;
			compiledExceptionFormatter = exceptionBridge.formatExport;
			compiledWasm = nextWasm;
			compiledModule = nextModule;
			compiledActivePath = sourcePath;
			compiledWorkspaceFiles = sourceFiles.map((file) => ({ ...file }));
			compiledDebugEnabled = debugEnabled;
			compiledDebugFiles = debugFiles;
			compiledDiagnostics = diagnosticMessages;
			if (evaluationKey && nextModule) {
				// Bound source, diagnostic and Wasm input bytes, not engine compiled-code RSS.
				const bytes =
					nextWasm.byteLength +
					evaluationKey.length * 2 +
					JSON.stringify(diagnosticMessages).length * 2;
				if (bytes <= MAX_EVALUATION_ARTIFACT_BYTES) {
					while (
						evaluationArtifacts.size >= MAX_EVALUATION_ARTIFACTS ||
						evaluationArtifactBytes + bytes > MAX_EVALUATION_ARTIFACT_BYTES
					) {
						const oldest = evaluationArtifacts.keys().next().value!;
						evaluationArtifactBytes -= evaluationArtifacts.get(oldest)!.bytes;
						evaluationArtifacts.delete(oldest);
					}
					evaluationArtifacts.set(evaluationKey, {
						wasm: nextWasm,
						module: nextModule,
						mainClass,
						formatter: exceptionBridge.formatExport,
						diagnostics: diagnosticMessages,
						bytes
					});
					evaluationArtifactBytes += bytes;
				}
			}
		} else {
			// Every operation has its own diagnostic sink, even when compilation is reused.
			for (const diagnostic of compiledDiagnostics) self.postMessage(diagnostic);
		}

		if (prepare) {
			self.postMessage({ results: true });
			return;
		}

		const readInput = programInput.forRun(
			explicitStdin ? stdin : undefined,
			buffer,
			event.data.runId
		);
		const stdinBridge = createJavaStdinBridge(stdin, explicitStdin, () => {
			// Publish prompts before the host blocks waiting for interactive input.
			flushStdout();
			flushStderr();
			const chunk = readInput();
			if (chunk instanceof Promise)
				throw new Error('TeaVM read stdin outside its suspension point');
			return chunk;
		});
		const workerGlobal = globalThis as typeof globalThis & {
			window?: Window & typeof globalThis;
			wasmIdleJavaStdin?: unknown;
			wasmIdleJavaOutput?: unknown;
			wasmIdleJavaDebug?: unknown;
		};
		const previousWindow = workerGlobal.window;
		const hadStdinBridge = Object.prototype.hasOwnProperty.call(
			workerGlobal,
			'wasmIdleJavaStdin'
		);
		const previousStdinBridge = workerGlobal.wasmIdleJavaStdin;
		const hadOutputBridge = Object.prototype.hasOwnProperty.call(
			workerGlobal,
			'wasmIdleJavaOutput'
		);
		const previousOutputBridge = workerGlobal.wasmIdleJavaOutput;
		const hadDebugBridge = Object.prototype.hasOwnProperty.call(
			workerGlobal,
			'wasmIdleJavaDebug'
		);
		const previousDebugBridge = workerGlobal.wasmIdleJavaDebug;
		const errorConstructor = Error as ErrorConstructor & { stackTraceLimit?: number };
		const stackTraceLimit = Object.getOwnPropertyDescriptor(
			errorConstructor,
			'stackTraceLimit'
		);
		workerGlobal.window = workerGlobal as Window & typeof globalThis;
		workerGlobal.wasmIdleJavaStdin = stdinBridge;
		workerGlobal.wasmIdleJavaOutput = { flush: () => output?.flush() };
		try {
			if (debugEnabled) {
				if (!javaDebug) throw new Error('Java debugger command transport is missing');
				// V8 defaults to ten physical frames; retain full depth for recursive next/out.
				if (typeof errorConstructor.stackTraceLimit === 'number')
					errorConstructor.stackTraceLimit = Infinity;
				workerGlobal.wasmIdleJavaDebug = createJavaDebugRuntime(
					compiledDebugFiles,
					{
						activePath: sourcePath,
						debugPath: javaDebug.sourcePath,
						breakpoints: javaDebug.breakpoints ?? [],
						sourceBreakpoints: javaDebug.sourceBreakpoints,
						pauseOnEntry: javaDebug.pauseOnEntry !== false
					},
					(event, stopId) => {
						if (event.type === 'pause') {
							flushStdout();
							flushStderr();
						}
						self.postMessage({ javaDebug: { event, stopId } });
					},
					(blocking) => {
						// Synchronous Java loops prevent output timers from running. Keep
						// elapsed batches visible while hooks poll, without flushing every hook.
						if (!blocking) output?.flushIfDue();
						if (activeDebugCommands) return activeDebugCommands.read(blocking);
						return readDebugCommand(
							javaDebug.buffer,
							blocking,
							() => self.postMessage({ javaDebug: { consumed: true } }),
							'Java'
						);
					},
					(response) => self.postMessage({ javaDebug: { response } })
				);
			}
			const entry =
				jspi && (stdinInjection.usesStdin || debugEnabled)
					? createJavaPromiseEntry()
					: undefined;
			const module = await runtimeLoad(compiledModule ?? compiledWasm!, {
				installImports(imports: any) {
					imports.teavmConsole.putcharStdout = pushStdout;
					imports.teavmConsole.putcharStderr = pushStderr;
					if (jspi && entry) {
						entry.install(imports);
						imports.wasm_idle = {
							waitStdin: new jspi.Suspending(() => {
								flushStdout();
								return stdinBridge.waitForInput(readInput);
							}),
							pollDebug: new jspi.Suspending(() => activeDebugCommands?.yieldIfDue()),
							waitDebug: new jspi.Suspending(() => activeDebugCommands?.wait())
						};
					}
				},
				stackDeobfuscator: {
					enabled: true,
					path: exceptionDeobfuscator,
					infoLocation: 'embedded'
				}
			});
			self.postMessage({
				progress: {
					kind: 'ready',
					state: 'running',
					reason: 'started',
					label: 'Java program started'
				}
			});
			try {
				if (entry) await entry.run(module.exports.main, args);
				else module.exports.main(args);
			} catch (error) {
				// JSExceptions retrieves the real Java Throwable; its class, causes, and
				// source stack survive even when getMessage() is null or empty.
				let javaError: unknown;
				try {
					javaError = module.exports[compiledExceptionFormatter](error);
				} catch {
					// A formatting failure must not replace the original runtime failure.
				}
				if (typeof javaError === 'string' && javaError) throw new Error(javaError);
				throw error;
			}
			flushStdout();
			flushStderr();
			self.postMessage({ results: true, mainClass: compiledMainClass });
		} finally {
			stdinBridge.dispose();
			if (hadOutputBridge) workerGlobal.wasmIdleJavaOutput = previousOutputBridge;
			else delete workerGlobal.wasmIdleJavaOutput;
			if (hadDebugBridge) workerGlobal.wasmIdleJavaDebug = previousDebugBridge;
			else delete workerGlobal.wasmIdleJavaDebug;
			if (stackTraceLimit)
				Object.defineProperty(errorConstructor, 'stackTraceLimit', stackTraceLimit);
			else Reflect.deleteProperty(errorConstructor, 'stackTraceLimit');
			if (hadStdinBridge) workerGlobal.wasmIdleJavaStdin = previousStdinBridge;
			else delete workerGlobal.wasmIdleJavaStdin;
			if (previousWindow === undefined) {
				Reflect.deleteProperty(workerGlobal, 'window');
			} else {
				workerGlobal.window = previousWindow;
			}
		}
	} catch (error) {
		flushStdout();
		flushStderr();
		self.postMessage({
			error: error instanceof Error ? error.message : String(error)
		});
	} finally {
		activeDebugCommands = undefined;
		output?.close();
		output = null;
	}
});
