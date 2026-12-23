import { supportsJspi } from '@wasm-idle/core/jspi';
import { WorkerProgramInput } from './programInput';
import { normalizeLldbWorkspacePath } from '$lib/playground/lldbSourcePath';
import {
	loadVerifiedDOuterAssets,
	snapshotDOuterAssetConfig,
	type DOuterAssetConfig
} from '$lib/playground/dOuterAssets';
import {
	createRuntimeAssetsKey,
	requestRuntimeWasmModule,
	verifyRuntimeAssetIntegrity,
	type RuntimeAssetCacheOptions
} from '@wasm-idle/core';
import { createLockVerifiedFetch } from './lockVerifiedFetch';

declare var self: any;

const programInput = new WorkerProgramInput();
let runtimeConfig: DOuterAssetConfig | null = null;
let runtimeCache: RuntimeAssetCacheOptions | undefined;
let loadedRuntimeKey = '';
let runtimePromise: Promise<{
	compiler: any;
	compilerProvenance?: { name: string; version: string; binarySha256: string };
	executeBrowserDArtifact: (
		artifact: any,
		options?: {
			args?: string[];
			env?: Record<string, string>;
			stdin?: () => string | null | Promise<string | null>;
			stdout?: (chunk: string) => void;
			stderr?: (chunk: string) => void;
		}
	) => Promise<{
		exitCode: number | null;
		stdout: string;
		stderr: string;
	}>;
}> | null = null;
let compiledArtifact: any = null;
let compiledCacheKey = '';
let compilerModulePorts: Partial<Record<'ldc2' | 'lld', MessagePort>> | undefined;

async function loadRuntime(config: DOuterAssetConfig) {
	const snapshot = snapshotDOuterAssetConfig(config);
	const runtimeKey = createRuntimeAssetsKey({ d: snapshot });
	if (!runtimeKey) throw new TypeError('D runtime asset key could not be created');
	if (loadedRuntimeKey === runtimeKey && runtimePromise) {
		return await runtimePromise;
	}
	loadedRuntimeKey = runtimeKey;
	compiledArtifact = null;
	compiledCacheKey = '';
	const pendingRuntime = (async () => {
		// The manifest also names linker files that other runtimes share at the release root.
		const fetchImpl = createLockVerifiedFetch({
			assetRoot: new URL('../', snapshot.moduleUrl).href,
			assetPrefix: '',
			validationKey: 'wasm-d-worker-v1',
			persistentCache: runtimeCache
		});
		const { moduleBytes, manifestBytes } = await loadVerifiedDOuterAssets(snapshot, fetchImpl);
		const moduleObjectUrl = URL.createObjectURL(
			new Blob([moduleBytes.slice().buffer], { type: 'text/javascript' })
		);
		let module: any;
		try {
			module = await import(/* @vite-ignore */ moduleObjectUrl);
		} finally {
			try {
				URL.revokeObjectURL(moduleObjectUrl);
			} catch {
				// Cleanup must not replace module import success or failure.
			}
		}
		const factory =
			typeof module.createDCompiler === 'function'
				? module.createDCompiler
				: typeof module.default === 'function'
					? module.default
					: null;
		if (!factory) {
			throw new Error('wasm-d module must export createDCompiler or a default factory');
		}
		if (typeof module.executeBrowserDArtifact !== 'function') {
			throw new Error('wasm-d module must export executeBrowserDArtifact');
		}
		if (typeof module.parseRuntimeManifest !== 'function') {
			throw new Error('wasm-d module must export parseRuntimeManifest');
		}
		const manifestSource = new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes);
		const manifest = module.parseRuntimeManifest(JSON.parse(manifestSource));
		const manifestUrl = new URL(snapshot.manifestUrl);
		const runtimeBaseUrl = new URL('./', manifestUrl);
		runtimeBaseUrl.search = manifestUrl.search;
		return {
			compilerProvenance: manifest.compiler?.ldc2?.integrity
				? {
						name: 'ldc',
						version: manifest.version,
						binarySha256: manifest.compiler.ldc2.integrity.uncompressedSha256
					}
				: undefined,
			compiler: await factory({
				runtimeBaseUrl: runtimeBaseUrl.href,
				manifest,
				verifyRuntimeAssetIntegrity,
				fetchImpl,
				compileModule(kind: 'ldc2' | 'lld', bytes: Uint8Array, signal?: AbortSignal) {
					const port = compilerModulePorts?.[kind];
					return port
						? requestRuntimeWasmModule(Uint8Array.from(bytes), port, { signal })
						: WebAssembly.compile(Uint8Array.from(bytes).buffer);
				}
			}),
			executeBrowserDArtifact: module.executeBrowserDArtifact
		};
	})();
	runtimePromise = pendingRuntime;
	try {
		return await pendingRuntime;
	} catch (error) {
		if (runtimePromise === pendingRuntime && loadedRuntimeKey === runtimeKey) {
			runtimePromise = null;
			loadedRuntimeKey = '';
		}
		throw error;
	}
}

function normalizeDiagnostic(diagnostic: any) {
	return {
		fileName: diagnostic?.fileName ?? null,
		lineNumber: Math.max(1, Number(diagnostic?.lineNumber || 1)),
		columnNumber:
			typeof diagnostic?.columnNumber === 'number'
				? Math.max(1, diagnostic.columnNumber)
				: undefined,
		severity:
			diagnostic?.severity === 'warning' || diagnostic?.severity === 'other'
				? diagnostic.severity
				: 'error',
		message: String(diagnostic?.message || '')
	};
}

self.onmessage = async (event: { data: any }) => {
	if (programInput.handleMessage(event.data)) return;
	const {
		load,
		moduleUrl: nextModuleUrl,
		manifestUrl: nextManifestUrl,
		outerIntegrity,
		buffer,
		code,
		prepare,
		args = [],
		compileArgs: requestedCompileArgs = [],
		stdin,
		fileName = 'main.d',
		log,
		debugMode
	} = event.data;
	try {
		const compileArgs = [...requestedCompileArgs];
		if (load) {
			runtimeConfig = snapshotDOuterAssetConfig({
				moduleUrl: nextModuleUrl,
				manifestUrl: nextManifestUrl,
				integrity: outerIntegrity
			});
			runtimeCache = event.data.persistentCache;
			if (log) console.log(`[wasm-idle:d-worker] load moduleUrl=${runtimeConfig.moduleUrl}`);
			await loadRuntime(runtimeConfig);
			postMessage({ load: true, ...(supportsJspi() ? { jspi: true } : {}) });
			return;
		}

		compilerModulePorts = event.data.compilerModulePorts;
		if (!runtimeConfig) throw new Error('D runtime has not been loaded');
		const runtime = await loadRuntime(runtimeConfig);
		const lldb = debugMode === 'lldb';
		const sourcePath = normalizeLldbWorkspacePath(fileName);
		const compilerFileName = sourcePath.split('/').at(-1) || 'main.d';
		// Debugger requirements take precedence over user optimization and DWARF flags.
		const compilerArgs = [
			...compileArgs,
			...(lldb
				? [
						'-g',
						'-O0',
						'-dwarf-version=4',
						`--fdebug-prefix-map=/work/${compilerFileName}=/workspace/${sourcePath}`
					]
				: [])
		];
		const compileCacheKey = JSON.stringify([debugMode || 'none', fileName, code, compilerArgs]);
		if (!compiledArtifact || compiledCacheKey !== compileCacheKey) {
			if (log) {
				console.log(
					`[wasm-idle:d-worker] compile start prepare=${String(prepare)} file=${fileName} bytes=${code.length}`
				);
			}
			const result = await runtime.compiler.compile({
				code,
				fileName,
				target: 'wasm32-wasi',
				log,
				compileArgs: compilerArgs,
				onProgress(progress: unknown) {
					postMessage({ progress });
				}
			});
			if (log) {
				console.log(
					`[wasm-idle:d-worker] compile settled success=${String(result.success)} hasWasm=${String(Boolean(result.artifact?.wasm))} stdout=${String(Boolean(result.stdout))} stderr=${String(Boolean(result.stderr))}`
				);
			}
			for (const diagnostic of result.diagnostics || []) {
				postMessage({ diagnostic: normalizeDiagnostic(diagnostic) });
			}
			if (result.stdout) postMessage({ output: result.stdout });
			if (!result.success) {
				throw new Error(
					result.stderr ||
						result.diagnostics
							?.map((diagnostic: any) => diagnostic.message)
							.join('\n') ||
						'D compilation failed'
				);
			}
			if (result.stderr) postMessage({ output: result.stderr });
			if (!result.artifact?.wasm && !result.artifact?.bytes) {
				throw new Error('wasm-d did not return a wasm artifact');
			}
			compiledArtifact = result.artifact;
			compiledCacheKey = compileCacheKey;
		}

		if (prepare) {
			postMessage({ results: true });
			return;
		}
		if (lldb) {
			if (!runtime.compilerProvenance)
				throw new Error('D LLDB debugging requires verified compiler provenance.');
			if (!compiledArtifact.bytes)
				throw new Error(
					'D LLDB debugging requires the compiler to return WebAssembly bytes.'
				);
			const bytes = new Uint8Array(compiledArtifact.bytes);
			const sha256 = async (value: Uint8Array) =>
				Array.from(
					new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(value))),
					(byte) => byte.toString(16).padStart(2, '0')
				).join('');
			const contentSha256 = await sha256(new TextEncoder().encode(code));
			const path = `/workspace/${sourcePath}`;
			postMessage({
				lldbArtifact: {
					bytes,
					descriptor: {
						kind: 'dwarf',
						sourceRoot: '/workspace',
						moduleSha256: await sha256(bytes),
						files: [{ path, contentSha256 }],
						compiler: runtime.compilerProvenance
					},
					sources: [{ path, content: code, contentSha256 }]
				}
			});
			return;
		}

		const readInput = programInput.forRun(stdin, buffer, event.data.runId);
		const logInput = (chunk: string | null) => {
			if (log) {
				console.log(
					chunk === null
						? '[wasm-idle:d-stdin] read(bytes=0, eof=true)'
						: `[wasm-idle:d-stdin] read(bytes=${new TextEncoder().encode(chunk).byteLength}, text=${JSON.stringify(chunk)})`
				);
			}
			return chunk;
		};
		const execution = await runtime.executeBrowserDArtifact(compiledArtifact, {
			args,
			env: {
				USER: 'jungol'
			},
			stdin: () => {
				const input = readInput();
				return input instanceof Promise ? input.then(logInput) : logInput(input);
			},
			stdout: (output: string) => {
				if (output) postMessage({ output });
			},
			stderr: (output: string) => {
				if (output) postMessage({ output });
			}
		});
		if (execution.exitCode !== 0) {
			// stderr was already streamed to the terminal above.
			throw new Error(`D program exited with code ${execution.exitCode}`);
		}
		postMessage({ results: true });
	} catch (error: any) {
		if (log) console.error('[wasm-idle:d-worker] failed', error);
		postMessage({ error: error?.message || String(error) });
	}
};
