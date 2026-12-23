import type { SandboxWorkspaceFile } from '$lib/playground/options';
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
	createCobolCompiler,
	executeBrowserCobolArtifact,
	type BrowserCobolCompiler
} from '@wasm-idle/llvm-core/cobol';

declare var self: any;
self.document = {
	querySelectorAll() {
		return [];
	}
};

let compiler: BrowserCobolCompiler | null = null;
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
	if (!normalized) return 'main.cob';
	return /\.[A-Za-z0-9_-]+$/.test(normalized) ? normalized : `${normalized}.cob`;
}

async function loadCobolRuntime(
	clangAssets: WorkerRuntimeAssetConfig | undefined,
	cobolBaseUrl: string,
	maxAssetBytes: number | undefined,
	persistentCache: RuntimeAssetCacheOptions | undefined,
	log: boolean
) {
	configureWorkerRuntimeAssets(clangAssets || null);
	compiler = await createCobolCompiler({
		runtimeBaseUrl: cobolBaseUrl,
		clangRuntimeBaseUrl: clangAssets?.baseUrl || '',
		maxAssetBytes,
		// Clang files keep the shared asset loader; this covers the files of wasm-cobol itself.
		fetchImpl: createLockVerifiedFetch({
			assetRoot: cobolBaseUrl,
			assetPrefix: 'wasm-cobol',
			validationKey: 'wasm-cobol-worker-v1',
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
		cobolBaseUrl,
		persistentCache,
		maxAssetBytes
	} = event.data;
	if (load) {
		try {
			await loadCobolRuntime(clangAssets, cobolBaseUrl, maxAssetBytes, persistentCache, log);
			postMessage({ load: true, ...(supportsJspi() ? { jspi: true } : {}) });
		} catch (error: any) {
			postMessage({ error: error?.message || String(error) });
		}
	} else if (code === '' || (typeof log === 'boolean' && code === undefined)) {
		// The compiler receives the current logging preference for every compilation.
		if (typeof code === 'string') postMessage({ results: true });
	} else if (code) {
		if (!compiler) {
			postMessage({ error: 'COBOL runtime is not loaded.' });
			return;
		}

		try {
			const files = (workspaceFiles || []) as SandboxWorkspaceFile[];
			const result = await compiler.compile({
				code: ensureTrailingNewline(code),
				fileName: resolveInputPath(activePath),
				sourceFormat: 'free',
				compileArgs: compileArgs || [],
				workspaceFiles: files,
				log,
				onProgress: ({ percent, message }) => {
					postMessage({ progress: percent / 100 });
					if (log) postMessage({ log: message });
				}
			});
			if (!result.success || !result.artifact) {
				throw new Error(result.stderr || 'GnuCOBOL did not produce a WebAssembly program.');
			}
			if (!prepare) {
				const execution = await executeBrowserCobolArtifact(result.artifact, {
					args: programArgs || [],
					stdin: programInput.forRun(stdin, buffer, event.data.runId),
					stdout: (output) => postMessage({ output }),
					stderr: (output) => postMessage({ output }),
					files: files.map(({ path, content }) => ({ path, contents: content }))
				});
				if (execution.exitCode) {
					throw new Error(`COBOL program exited with ${execution.exitCode}`);
				}
			}
			postMessage({ results: true });
		} catch (error: any) {
			postMessage({ error: error?.message || String(error) });
		}
	}
};
