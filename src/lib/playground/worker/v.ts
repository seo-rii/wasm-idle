import type { SandboxWorkspaceFile } from '$lib/playground/options';
import { normalizeLldbWorkspacePath } from '$lib/playground/lldbSourcePath';
import type { RuntimeAssetCacheOptions } from '@wasm-idle/core';
import { supportsJspi } from '@wasm-idle/core/jspi';
import { createLockVerifiedFetch } from './lockVerifiedFetch';
import { WorkerProgramInput } from './programInput';
import {
	configureWorkerRuntimeAssets,
	handleWorkerAssetMessage,
	type WorkerRuntimeAssetConfig
} from '$lib/playground/worker/assets';
import {
	createVCompiler,
	executeBrowserVArtifact,
	type BrowserVCompiler
} from '@wasm-idle/llvm-core/v';

declare var self: any;
self.document = {
	querySelectorAll() {
		return [];
	}
};

let compiler: BrowserVCompiler | null = null;
const programInput = new WorkerProgramInput();

const normalizeWorkspacePath = (value: string) =>
	value
		.replaceAll('\\', '/')
		.split('/')
		.filter((part) => part && part !== '.' && part !== '..')
		.join('/');

const ensureTrailingNewline = (source: string) => (source.endsWith('\n') ? source : `${source}\n`);

function resolveInputPath(activePath?: string) {
	const normalized = normalizeWorkspacePath(activePath || '');
	if (!normalized) return 'main.v';
	return /\.[A-Za-z0-9_-]+$/.test(normalized) ? normalized : `${normalized}.v`;
}

async function loadVRuntime(
	clangAssets: WorkerRuntimeAssetConfig | undefined,
	vBaseUrl: string,
	maxAssetBytes: number | undefined,
	persistentCache: RuntimeAssetCacheOptions | undefined,
	log: boolean
) {
	configureWorkerRuntimeAssets(clangAssets || null);
	compiler = await createVCompiler({
		runtimeBaseUrl: vBaseUrl,
		clangRuntimeBaseUrl: clangAssets?.baseUrl || '',
		maxAssetBytes,
		// Clang files keep the shared asset loader; this covers the files of wasm-v itself.
		fetchImpl: createLockVerifiedFetch({
			assetRoot: vBaseUrl,
			assetPrefix: 'wasm-v',
			validationKey: 'wasm-v-worker-v1',
			persistentCache
		}),
		log
	});
}

self.onmessage = async (event: { data: any }) => {
	if (programInput.handleMessage(event.data) || handleWorkerAssetMessage(event.data)) return;
	const {
		code,
		buffer,
		load,
		log,
		prepare,
		compileArgs,
		programArgs,
		activePath,
		workspaceFiles,
		stdin,
		clangAssets,
		vBaseUrl,
		persistentCache,
		maxAssetBytes,
		debugMode
	} = event.data;
	if (load) {
		try {
			await loadVRuntime(clangAssets, vBaseUrl, maxAssetBytes, persistentCache, log);
			postMessage({ load: true, ...(supportsJspi() ? { jspi: true } : {}) });
		} catch (error: any) {
			postMessage({ error: error?.message || String(error) });
		}
	} else if (code === '' || (typeof log === 'boolean' && code === undefined)) {
		// The compiler receives the current logging preference for every compilation.
		if (typeof code === 'string') postMessage({ results: true });
	} else if (code) {
		if (!compiler) {
			postMessage({ error: 'V runtime is not loaded.' });
			return;
		}

		try {
			const lldb = debugMode === 'lldb';
			const files = ((workspaceFiles || []) as SandboxWorkspaceFile[]).map((file) => ({
				...file,
				path: lldb ? normalizeLldbWorkspacePath(file.path) : file.path
			}));
			const fileName = resolveInputPath(
				lldb ? normalizeLldbWorkspacePath(activePath || '') : activePath
			);
			const result = await compiler.compile({
				code: lldb ? code : ensureTrailingNewline(code),
				fileName,
				debugMode: lldb ? 'lldb' : 'none',
				compileArgs: compileArgs || [],
				workspaceFiles: files,
				log,
				onProgress: ({ percent, message }) => {
					postMessage({ progress: percent / 100 });
					if (log) postMessage({ log: message });
				}
			});
			if (!result.success || !result.artifact) {
				throw new Error(result.stderr || 'V did not produce a WebAssembly program.');
			}
			if (lldb && !prepare) {
				const descriptor = result.artifact.debug;
				if (!descriptor) throw new Error('V compiler did not produce a DWARF descriptor.');
				const sources = new Map(
					files.map((file) => [`/workspace/${file.path}`, file.content])
				);
				sources.set(`/workspace/${fileName}`, code);
				postMessage({
					lldbArtifact: {
						bytes: result.artifact.bytes,
						descriptor,
						sources: descriptor.files.map((file) => ({
							...file,
							content: sources.get(file.path)!
						}))
					}
				});
				return;
			}
			if (!prepare) {
				const execution = await executeBrowserVArtifact(result.artifact, {
					args: programArgs || [],
					stdin: programInput.forRun(stdin, buffer, event.data.runId),
					stdout: (output) => postMessage({ output }),
					stderr: (output) => postMessage({ output }),
					files: files.map(({ path, content }) => ({ path, contents: content }))
				});
				if (execution.exitCode) {
					throw new Error(`V program exited with ${execution.exitCode}`);
				}
			}
			postMessage({ results: true });
		} catch (error: any) {
			postMessage({ error: error?.message || String(error) });
		}
	}
};
