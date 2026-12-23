import type { ImportLockedRuntimeModuleOptions } from '@wasm-idle/core';
import { loadLuaModule } from '$lib/playground/luaDialectAsset';
import { installModuleAssetCache } from './moduleAssetCache';
import { WorkerProgramInput } from './programInput';
import { readLuaDebugCommand } from '$lib/playground/luaDebug';
import type { LuaDebugEvent } from '../../../../runtimes/wasm-lua/src/mobdebug';
import type { SandboxWorkspaceFile } from '$lib/playground/options';
import {
	buildFennelCompileChunk,
	buildFennelRunChunk,
	loadFennelCompilerSource,
	parseFennelDiagnostic,
	stripHostLuaTraceback,
	type FennelCompilerAsset
} from '$lib/playground/fennelBootstrap';
import {
	buildTealCheckChunk,
	buildTealRunChunk,
	formatTealDiagnostics,
	loadTealCompilerSource,
	parseTealCheckOutput,
	type TealCompilerAsset
} from '$lib/playground/tealBootstrap';

declare var self: any;

const programInput = new WorkerProgramInput();
class LuaDebugCommands {
	private commands: string[] = [];
	private wake?: () => void;
	constructor(readonly runId: number) {}

	push(command: string) {
		if (this.commands.length >= 64 || new TextEncoder().encode(command).byteLength > 65_536) {
			postMessage({ error: 'Lua debugger command queue limit exceeded.' });
			return;
		}
		this.commands.push(command);
		this.wake?.();
	}
	read = () => {
		const command = this.commands.shift();
		if (command) postMessage({ debugCommandConsumed: true });
		return command ?? '';
	};
	wait = async (blocking: boolean) => {
		if (!blocking) await new Promise<void>((resolve) => setTimeout(resolve, 0));
		else if (!this.commands.length) {
			await new Promise<void>((resolve) => {
				this.wake = resolve;
			});
			this.wake = undefined;
		}
	};
}
let activeDebug: LuaDebugCommands | undefined;
let moduleUrl = '';
let moduleCache: ImportLockedRuntimeModuleOptions | undefined;
let loadedModuleUrl = '';
let runtimePromise: Promise<{
	compiler: any;
	messageInput: boolean;
	executeBrowserLuaArtifact: (
		artifact: any,
		options?: {
			args?: string[];
			workspaceFiles?: { path: string; content: string | Uint8Array }[];
			onReady?: () => void;
			stdin?: () => string | null | Promise<string | null>;
			stdout?: (chunk: string) => void;
			stderr?: (chunk: string) => void;
			debug?: {
				breakpoints: number[];
				pauseOnEntry: boolean;
				readCommand: (blocking: boolean) => string | null;
				waitForCommand?: (blocking: boolean) => Promise<void>;
				onEvent: (event: LuaDebugEvent) => void;
			};
		}
	) => Promise<{
		exitCode: number | null;
		stdout: string;
		stderr: string;
	}>;
}> | null = null;
let compiledArtifact: any = null;
let compiledCacheKey = '';
type LuaRuntime = Awaited<ReturnType<typeof loadRuntime>>;
type LuaCompileResult = Awaited<ReturnType<LuaRuntime['compiler']['compile']>>;
/**
 * A language whose official compiler is a Lua program evaluated on this VM (Fennel's
 * fennel.lua, Teal's tl.lua). Its errors are reported once, without the host Lua traceback.
 */
interface HostedLuaDialect {
	label: string;
	compile(
		runtime: LuaRuntime,
		code: string,
		fileName: string,
		workspaceFiles: SandboxWorkspaceFile[]
	): Promise<LuaCompileResult>;
}
// Set when this worker hosts a Lua dialect with a verified official compiler source.
let hostedDialect: HostedLuaDialect | null = null;
let runtimeLabel = 'Lua';

async function loadRuntime(url: string) {
	if (!url) {
		throw new Error('Lua runtime is not configured. Set runtimeAssets.lua.moduleUrl.');
	}
	if (loadedModuleUrl === url && runtimePromise) {
		return await runtimePromise;
	}
	loadedModuleUrl = url;
	compiledArtifact = null;
	compiledCacheKey = '';
	runtimePromise = (async () => {
		const module = await loadLuaModule(url, moduleCache);
		const factory =
			typeof module.createLuaCompiler === 'function'
				? module.createLuaCompiler
				: typeof module.default === 'function'
					? module.default
					: null;
		if (!factory) {
			throw new Error('wasm-lua module must export createLuaCompiler or a default factory');
		}
		if (typeof module.executeBrowserLuaArtifact !== 'function') {
			throw new Error('wasm-lua module must export executeBrowserLuaArtifact');
		}
		return {
			compiler: await factory(),
			messageInput: module.supportsLuaMessageInput === true,
			executeBrowserLuaArtifact: module.executeBrowserLuaArtifact
		};
	})();
	return await runtimePromise;
}

function normalizeDiagnostic(diagnostic: any) {
	return {
		fileName: diagnostic?.fileName ?? null,
		lineNumber: Math.max(1, Number(diagnostic?.lineNumber || 1)),
		columnNumber:
			typeof diagnostic?.columnNumber === 'number'
				? Math.max(1, diagnostic.columnNumber)
				: undefined,
		endColumnNumber:
			typeof diagnostic?.endColumnNumber === 'number'
				? Math.max(1, diagnostic.endColumnNumber)
				: undefined,
		severity:
			diagnostic?.severity === 'warning' || diagnostic?.severity === 'other'
				? diagnostic.severity
				: 'error',
		message: String(diagnostic?.message || '')
	};
}

async function compileFennel(runtime: LuaRuntime, fennel: string, code: string, fileName: string) {
	// Run the official Fennel compiler once without stdin so syntax and compile errors are
	// reported before execution starts.
	const check = await runtime.executeBrowserLuaArtifact(
		{ source: buildFennelCompileChunk(fennel, code, fileName), fileName },
		{ stdin: () => null }
	);
	if (check.exitCode !== 0) {
		const message = stripHostLuaTraceback(check.stderr);
		return {
			success: false,
			diagnostics: [parseFennelDiagnostic(message, fileName)],
			stdout: '',
			stderr: message
		};
	}
	return {
		success: true,
		artifact: { source: buildFennelRunChunk(fennel, code, fileName), fileName },
		diagnostics: [],
		stdout: '',
		stderr: ''
	};
}

async function compileTeal(
	runtime: LuaRuntime,
	tl: string,
	code: string,
	fileName: string,
	workspaceFiles: SandboxWorkspaceFile[]
) {
	// Run the official Teal compiler once without stdin, like `tl run`: syntax errors and type
	// errors stop here, before the program starts; warnings are reported and the program runs.
	const check = await runtime.executeBrowserLuaArtifact(
		{ source: buildTealCheckChunk(tl, code, fileName), fileName },
		{ stdin: () => null, workspaceFiles }
	);
	const report = parseTealCheckOutput(check.stdout);
	const formatted = formatTealDiagnostics(report.diagnostics);
	if (check.exitCode !== 0 || report.lua === null) {
		const failure = check.exitCode !== 0 ? stripHostLuaTraceback(check.stderr) : '';
		return {
			success: false,
			diagnostics: report.diagnostics,
			stdout: '',
			stderr: [formatted.trimEnd(), failure].filter(Boolean).join('\n')
		};
	}
	return {
		success: true,
		artifact: { source: buildTealRunChunk(tl, report.lua, fileName), fileName },
		diagnostics: report.diagnostics,
		stdout: '',
		stderr: formatted
	};
}

self.onmessage = async (event: { data: any }) => {
	if (programInput.handleMessage(event.data)) return;
	if (event.data?.control === 'lua-debug') {
		if (activeDebug?.runId === event.data.runId && typeof event.data.command === 'string')
			activeDebug?.push(event.data.command);
		return;
	}
	const {
		load,
		moduleUrl: nextModuleUrl,
		fennelCompiler,
		tealCompiler,
		buffer,
		code,
		prepare,
		args = [],
		stdin,
		activePath = 'main.lua',
		workspaceFiles = [],
		log,
		persistentCache
	} = event.data;
	try {
		if (load) {
			moduleUrl = nextModuleUrl;
			if (log) {
				console.log(`[wasm-idle:lua-worker] load moduleUrl=${moduleUrl}`);
			}
			moduleCache = installModuleAssetCache(moduleUrl, 'wasm-lua', persistentCache);
			const runtime = await loadRuntime(moduleUrl);
			if (fennelCompiler) {
				const fennelSource = await loadFennelCompilerSource(
					fennelCompiler as FennelCompilerAsset,
					persistentCache
				);
				hostedDialect = {
					label: 'Fennel',
					compile: (runtime, code, fileName) =>
						compileFennel(runtime, fennelSource, code, fileName)
				};
			} else if (tealCompiler) {
				const tlSource = await loadTealCompilerSource(
					tealCompiler as TealCompilerAsset,
					persistentCache
				);
				hostedDialect = {
					label: 'Teal',
					compile: (runtime, code, fileName, files) =>
						compileTeal(runtime, tlSource, code, fileName, files)
				};
			}
			if (hostedDialect) {
				runtimeLabel = hostedDialect.label;
				compiledArtifact = null;
				compiledCacheKey = '';
			}
			postMessage(runtime.messageInput ? { load: true, messageInput: true } : { load: true });
			return;
		}

		const runtime = await loadRuntime(moduleUrl);
		const compileCacheKey = JSON.stringify({
			activePath,
			code,
			workspaceFiles
		});
		if (!compiledArtifact || compiledCacheKey !== compileCacheKey) {
			if (log) {
				console.log(
					`[wasm-idle:lua-worker] compile start prepare=${String(prepare)} bytes=${code.length}`
				);
			}
			const result = hostedDialect
				? await hostedDialect.compile(runtime, code, activePath, workspaceFiles)
				: await runtime.compiler.compile({
						code,
						fileName: activePath,
						log
					});
			if (log) {
				console.log(
					`[wasm-idle:lua-worker] compile settled success=${String(result.success)} stdout=${String(Boolean(result.stdout))} stderr=${String(Boolean(result.stderr))}`
				);
			}
			for (const diagnostic of result.diagnostics || []) {
				postMessage({ diagnostic: normalizeDiagnostic(diagnostic) });
			}
			if (result.stdout) postMessage({ output: result.stdout });
			if (!result.success || !result.artifact) {
				throw new Error(
					result.stderr ||
						result.diagnostics
							?.map((diagnostic: any) => diagnostic.message)
							.join('\n') ||
						`${runtimeLabel} compilation failed`
				);
			}
			if (result.stderr) postMessage({ output: result.stderr });
			compiledArtifact = result.artifact;
			compiledCacheKey = compileCacheKey;
		}

		if (prepare) {
			postMessage({ results: true });
			return;
		}

		const direct = runtime.messageInput && event.data.runId !== undefined;
		const read = programInput.forRun(stdin, buffer, direct ? event.data.runId : undefined);
		const debug =
			direct && event.data.debug ? new LuaDebugCommands(event.data.runId) : undefined;
		activeDebug = debug;
		const reportInput = (chunk: string | null) => {
			if (log)
				console.log(
					chunk === null
						? '[wasm-idle:lua-stdin] read(bytes=0, eof=true)'
						: `[wasm-idle:lua-stdin] read(bytes=${new TextEncoder().encode(chunk).byteLength}, text=${JSON.stringify(chunk)})`
				);
			return chunk;
		};
		if (event.data.debug && hostedDialect)
			throw new Error(`${hostedDialect.label} source debugging is not supported.`);
		const execution = await runtime.executeBrowserLuaArtifact(compiledArtifact, {
			args,
			workspaceFiles,
			...(event.data.debug
				? {
						debug: {
							breakpoints: event.data.breakpoints ?? [],
							pauseOnEntry: event.data.pauseOnEntry !== false,
							readCommand:
								debug?.read ??
								((blocking) =>
									readLuaDebugCommand(event.data.debugBuffer, blocking, () =>
										postMessage({ debugCommandConsumed: true })
									)),
							waitForCommand: debug?.wait,
							onEvent: (debugEvent: LuaDebugEvent) =>
								postMessage({ luaDebug: debugEvent })
						}
					}
				: {}),
			onReady: () =>
				postMessage({
					progress: {
						kind: 'ready',
						state: 'running',
						reason: 'started',
						label: 'Lua program started'
					}
				}),
			stdin() {
				const result = read();
				return result instanceof Promise ? result.then(reportInput) : reportInput(result);
			},
			stdout: (output) => {
				if (output) postMessage({ output });
			},
			stderr: (output) => {
				// Hosted dialect errors are reported once, without the host Lua traceback, below.
				if (output && !hostedDialect) postMessage({ output });
			}
		});
		if (execution.exitCode !== 0) {
			// Lua stderr was already streamed above; hosted dialect stderr is only reported here.
			const stderr = hostedDialect ? stripHostLuaTraceback(execution.stderr) : '';
			throw new Error(
				stderr
					? `${runtimeLabel} program exited with code ${execution.exitCode}\n${stderr}`
					: `${runtimeLabel} program exited with code ${execution.exitCode}`
			);
		}
		postMessage({ results: true });
	} catch (error: any) {
		if (log) {
			console.error('[wasm-idle:lua-worker] failed', error);
		}
		postMessage({ error: error?.message || String(error) });
	} finally {
		activeDebug = undefined;
	}
};
