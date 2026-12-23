import type { ImportLockedRuntimeModuleOptions } from '@wasm-idle/core';
import { createWasiClockPoll } from '@wasm-idle/core/wasi-host';
import { WorkerProgramInput } from './programInput';
import {
	BufferedExecutionInput,
	getJspi,
	supportsJspi,
	suspendingWasiImports
} from '@wasm-idle/core/jspi';
import type { SandboxWorkspaceFile } from '$lib/playground/options';
import { importRuntimeModule } from '$lib/playground/runtimeModule';
import { waitForBufferedStdin } from '$lib/playground/stdinBuffer';
import { installModuleAssetCache } from './moduleAssetCache';

declare var self: any;
const programInput = new WorkerProgramInput();

const encoder = new TextEncoder();

let moduleUrl = '';
let moduleCache: ImportLockedRuntimeModuleOptions | undefined;
let loadedModuleUrl = '';
let runtimePromise: Promise<{
	compiler: any;
	supportsSuspendingImports: boolean;
	executeBrowserWatArtifact: (
		artifact: any,
		options?: {
			onReady?: () => void;
			stdout?: (chunk: string) => void;
			stderr?: (chunk: string) => void;
			files?: SandboxWorkspaceFile[];
			activePath?: string;
			imports?: WebAssembly.Imports;
			args?: readonly string[];
			readStdin?: (length: number) => Uint8Array;
			installWasi?: (
				wasi: import('@bjorn3/browser_wasi_shim').WASI
			) => WebAssembly.ModuleImports;
			invoke?: (fn: () => unknown) => Promise<unknown>;
		}
	) => Promise<{
		exitCode: number | null;
		stdout: string;
		stderr: string;
	}>;
}> | null = null;
let compiledArtifact: any = null;
let compiledCacheKey = '';

class WatStdin {
	private initialStdin: string | null;
	private readonly fixedInitialStdin: boolean;
	private currentBytes = new Uint8Array(0);
	private currentOffset = 0;

	constructor(
		initialStdin: string | undefined,
		private readonly buffer: Int32Array | null,
		private readonly log: boolean
	) {
		this.initialStdin = typeof initialStdin === 'string' ? initialStdin : null;
		this.fixedInitialStdin = typeof initialStdin === 'string';
	}

	private refill() {
		while (this.currentOffset >= this.currentBytes.length) {
			const chunk = this.readChunk();
			if (chunk == null) return false;
			if (!chunk) continue;
			this.currentBytes = encoder.encode(chunk);
			this.currentOffset = 0;
		}
		return true;
	}
	readByte() {
		return this.refill() ? this.currentBytes[this.currentOffset++]! : -1;
	}
	read(length: number) {
		if (!length || !this.refill()) return new Uint8Array();
		const bytes = this.currentBytes.subarray(this.currentOffset, this.currentOffset + length);
		this.currentOffset += bytes.length;
		return bytes;
	}

	private readChunk() {
		if (this.initialStdin != null) {
			const chunk = this.initialStdin;
			this.initialStdin = null;
			return chunk;
		}
		if (this.fixedInitialStdin || !this.buffer) return null;
		const chunk = waitForBufferedStdin(this.buffer, () => postMessage({ buffer: true }));
		if (this.log) {
			console.log(
				chunk == null
					? '[wasm-idle:wat-stdin] read(bytes=0, eof=true)'
					: `[wasm-idle:wat-stdin] read(bytes=${encoder.encode(chunk).byteLength}, text=${JSON.stringify(chunk)})`
			);
		}
		return chunk;
	}
}

async function loadRuntime(url: string) {
	if (!url) {
		throw new Error('WAT runtime is not configured. Set runtimeAssets.wat.moduleUrl.');
	}
	if (loadedModuleUrl === url && runtimePromise) {
		return await runtimePromise;
	}
	loadedModuleUrl = url;
	compiledArtifact = null;
	compiledCacheKey = '';
	runtimePromise = (async () => {
		const module = await importRuntimeModule<any>(url, moduleCache);
		const factory =
			typeof module.createWatCompiler === 'function'
				? module.createWatCompiler
				: typeof module.default === 'function'
					? module.default
					: null;
		if (!factory) {
			throw new Error('wasm-wat module must export createWatCompiler or a default factory');
		}
		if (typeof module.executeBrowserWatArtifact !== 'function') {
			throw new Error('wasm-wat module must export executeBrowserWatArtifact');
		}
		return {
			compiler: await factory(),
			supportsSuspendingImports: module.supportsSuspendingImports === true,
			executeBrowserWatArtifact: module.executeBrowserWatArtifact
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

self.onmessage = async (event: { data: any }) => {
	if (programInput.handleMessage(event.data)) return;
	const {
		load,
		moduleUrl: nextModuleUrl,
		code,
		prepare,
		buffer,
		stdin,
		activePath = 'main.wat',
		args = [],
		workspaceFiles = [],
		log,
		persistentCache
	} = event.data;
	try {
		if (load) {
			moduleUrl = nextModuleUrl;
			if (log) {
				console.log(`[wasm-idle:wat-worker] load moduleUrl=${moduleUrl}`);
			}
			moduleCache = installModuleAssetCache(moduleUrl, 'wasm-wat', persistentCache);
			const runtime = await loadRuntime(moduleUrl);
			postMessage({ load: true, jspi: runtime.supportsSuspendingImports && supportsJspi() });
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
					`[wasm-idle:wat-worker] compile start prepare=${String(prepare)} bytes=${code.length}`
				);
			}
			const result = await runtime.compiler.compile({
				code,
				fileName: activePath,
				log
			});
			if (log) {
				console.log(
					`[wasm-idle:wat-worker] compile settled success=${String(result.success)} stdout=${String(Boolean(result.stdout))} stderr=${String(Boolean(result.stderr))}`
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
						'WAT compilation failed'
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

		const jspi =
			runtime.supportsSuspendingImports && event.data.runId !== undefined
				? getJspi()
				: undefined;
		const input = new BufferedExecutionInput(
			programInput.forRun(stdin, buffer, event.data.runId)
		);
		const readByte = () => {
			const chunk = input.read(1);
			return chunk instanceof Promise
				? chunk.then((bytes) => bytes[0] ?? -1)
				: (chunk[0] ?? -1);
		};
		const stdinReader = new WatStdin(
			stdin,
			buffer ? new Int32Array(buffer) : null,
			Boolean(log)
		);
		const execution = await runtime.executeBrowserWatArtifact(compiledArtifact, {
			...(jspi
				? {
						installWasi(wasi: import('@bjorn3/browser_wasi_shim').WASI) {
							return {
								...(typeof stdin === 'string'
									? wasi.wasiImport
									: suspendingWasiImports(jspi, wasi, wasi.fds[0], input)),
								poll_oneoff: new jspi.Suspending(
									createWasiClockPoll(
										() => wasi.inst.exports.memory.buffer,
										wasi.wasiImport.poll_oneoff
									)
								)
							};
						},
						invoke: (fn: () => unknown) => jspi.promising(fn)()
					}
				: {}),
			files: workspaceFiles,
			args,
			readStdin: (length) => stdinReader.read(length),
			activePath,
			onReady: () =>
				postMessage({
					progress: {
						kind: 'ready',
						state: 'running',
						reason: 'started',
						label: 'WAT program started'
					}
				}),
			imports: {
				env: {
					readByte:
						jspi && typeof stdin !== 'string'
							? new jspi.Suspending(readByte)
							: () => stdinReader.readByte()
				}
			},
			stdout: (output) => {
				if (output) postMessage({ output });
			},
			stderr: (output) => {
				if (output) postMessage({ output });
			}
		});
		if (execution.exitCode !== 0) {
			// stderr was already streamed to the terminal above.
			throw new Error(`WAT module exited with code ${execution.exitCode}`);
		}
		postMessage({ results: true });
	} catch (error: any) {
		if (log) {
			console.error('[wasm-idle:wat-worker] failed', error);
		}
		postMessage({ error: error?.message || String(error) });
	}
};
