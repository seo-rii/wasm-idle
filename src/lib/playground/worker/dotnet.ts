import { readSyncChannel } from '../syncWorkerChannel';
import type { ImportLockedRuntimeModuleOptions, RuntimeAssetCacheOptions } from '@wasm-idle/core';
import { importRuntimeModule } from '$lib/playground/runtimeModule';
import { installModuleAssetCache } from './moduleAssetCache';
import { createWorkerOutput } from './workerOutput';

// The runtime loader reads the global fetch at call time; each load installs the cached
// variant over the fetch this Worker started with.
let moduleCache: ImportLockedRuntimeModuleOptions | undefined;

const workerSelf = globalThis as any;

workerSelf.dotnetSidecar = true;
workerSelf.document ??= {
	addEventListener() {},
	dispatchEvent() {
		return true;
	},
	querySelectorAll() {
		return [];
	},
	removeEventListener() {}
};

type DotnetCompileLanguage = 'fsharp' | 'csharp' | 'vbnet';

type DotnetRuntimeModule = {
	supportsInteractiveConsole?: boolean;
	createDotnetCompiler: (options?: {
		loadReferences?: boolean;
		singleThreaded?: boolean;
		onFatalError?: (error: Error) => void;
	}) => {
		prepare?(request?: { language?: DotnetCompileLanguage }): Promise<void>;
		compile(request: {
			code: string;
			language: DotnetCompileLanguage;
			target: 'browser-wasm';
			prepare?: boolean;
			log?: boolean;
			onProgress?: (progress: unknown) => void;
		}): Promise<{
			success: boolean;
			artifact?: unknown;
			stdout?: string;
			stderr?: string;
			diagnostics?: unknown[];
			logs?: string[];
		}>;
	};
	executeBrowserDotnetArtifact: (
		artifact: unknown,
		options?: {
			args?: string[];
			env?: Record<string, string>;
			stdin?: string;
			readStdin?: () => string | null;
			singleThreaded?: boolean;
			maxOutputBytes?: number;
			stdout?: (chunk: string) => void;
			stderr?: (chunk: string) => void;
		}
	) => Promise<{
		exitCode: number | null;
		stdout: string;
		stderr: string;
	}>;
};

let flushRunningOutput: (() => void) | undefined;
let moduleUrl = '';
let loadedModuleUrl = '';
let runtimePromise: Promise<DotnetRuntimeModule> | null = null;
let compiler: ReturnType<DotnetRuntimeModule['createDotnetCompiler']> | null = null;
let compiledArtifact: unknown = null;
let compiledCacheKey = '';

function languageLabel(language: DotnetCompileLanguage) {
	return language === 'csharp' ? 'C#' : language === 'vbnet' ? 'VB.NET' : 'F#';
}

async function loadRuntime(url: string) {
	if (!url) {
		throw new Error(
			'.NET runtime module is not configured. Set runtimeAssets.dotnet.moduleUrl.'
		);
	}
	if (loadedModuleUrl === url && runtimePromise && compiler) {
		return await runtimePromise;
	}
	loadedModuleUrl = url;
	compiledArtifact = null;
	compiledCacheKey = '';
	runtimePromise = (async () => {
		const runtimeModule = await importRuntimeModule<DotnetRuntimeModule>(url, moduleCache);
		if (typeof runtimeModule.createDotnetCompiler !== 'function') {
			throw new Error('wasm-dotnet module must export createDotnetCompiler');
		}
		if (typeof runtimeModule.executeBrowserDotnetArtifact !== 'function') {
			throw new Error('wasm-dotnet module must export executeBrowserDotnetArtifact');
		}
		compiler = runtimeModule.createDotnetCompiler({
			...(runtimeModule.supportsInteractiveConsole ? { singleThreaded: true } : {}),
			onFatalError(error) {
				flushRunningOutput?.();
				postMessage({ error: error.message, fatal: true });
			}
		});
		return runtimeModule;
	})();
	return await runtimePromise;
}

workerSelf.onmessage = async (event: { data: any }) => {
	const {
		load,
		moduleUrl: nextModuleUrl,
		code,
		language = 'fsharp',
		prepare,
		args = [],
		stdin = '',
		stdinChannel,
		maxOutputBytes = 1024 * 1024,
		log,
		persistentCache
	} = event.data;
	try {
		if (load) {
			moduleUrl = nextModuleUrl;
			if (log) {
				console.log(`[wasm-idle:dotnet-worker] load moduleUrl=${moduleUrl}`);
			}
			moduleCache = installModuleAssetCache(
				moduleUrl,
				'wasm-dotnet',
				persistentCache as RuntimeAssetCacheOptions | undefined
			);
			const runtime = await loadRuntime(moduleUrl);
			// Older/custom runtime modules remain compatible without this optional API.
			await compiler?.prepare?.({ language });
			postMessage({
				load: true,
				...(runtime.supportsInteractiveConsole ? { interactiveConsole: true } : {})
			});
			return;
		}

		const runtime = await loadRuntime(moduleUrl);
		const compileLanguage =
			language === 'csharp' ? 'csharp' : language === 'vbnet' ? 'vbnet' : 'fsharp';
		const compileCacheKey = `${compileLanguage}\n${code}`;
		if (!compiledArtifact || compiledCacheKey !== compileCacheKey) {
			if (!compiler) {
				throw new Error('.NET compiler was not initialized');
			}
			if (log) {
				console.log(
					`[wasm-idle:dotnet-worker] compile start language=${compileLanguage} prepare=${String(prepare)} bytes=${code.length}`
				);
			}
			const result = await compiler.compile({
				code,
				language: compileLanguage,
				target: 'browser-wasm',
				prepare,
				log,
				onProgress(progress: unknown) {
					postMessage({ progress });
				}
			});
			for (const diagnostic of result.diagnostics || []) {
				postMessage({ diagnostic });
			}
			for (const line of result.logs || []) {
				postMessage({ output: line.endsWith('\n') ? line : `${line}\n` });
			}
			if (result.stdout) postMessage({ output: result.stdout });
			if (!result.success || !result.artifact) {
				throw new Error(
					result.stderr ||
						result.diagnostics
							?.map((diagnostic: any) => diagnostic.message)
							.join('\n') ||
						`${languageLabel(compileLanguage)} compilation failed`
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

		postMessage({
			progress: {
				kind: 'ready',
				state: 'running',
				reason: 'started',
				label: `Running ${languageLabel(compileLanguage)} program`
			}
		});
		const output = createWorkerOutput((text) => postMessage({ output: text }));
		flushRunningOutput = output.flush;
		try {
			const execution = await runtime.executeBrowserDotnetArtifact(compiledArtifact, {
				...(runtime.supportsInteractiveConsole ? { singleThreaded: true } : {}),
				...(stdinChannel
					? {
							readStdin() {
								output.flush();
								postMessage({ requestStdin: true });
								return readSyncChannel(stdinChannel);
							}
						}
					: {}),
				args,
				env: {
					USER: 'jungol'
				},
				stdin,
				maxOutputBytes,
				stdout: output.write,
				stderr: output.write
			});
			if (execution.exitCode !== 0) {
				throw new Error(
					`${languageLabel(compileLanguage)} program exited with code ${execution.exitCode}`
				);
			}
		} finally {
			output.close();
			flushRunningOutput = undefined;
		}
		postMessage({ results: true });
	} catch (error: any) {
		if (log) {
			console.error('[wasm-idle:dotnet-worker] failed', error);
		}
		postMessage({ error: error?.message || String(error) });
	}
};
