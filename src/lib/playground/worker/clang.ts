import type {
	BrowserClangPrecompiledHeader,
	BrowserClangRuntime as Clang
} from '@wasm-idle/llvm-core/clang';
import {
	BrowserClangTraceCommands,
	normalizeDwarfWorkspacePath,
	supportsJspi
} from '@wasm-idle/llvm-core/clang';
import { waitForBufferedStdin } from '$lib/playground/stdinBuffer';
import { isSharedBufferBackedView } from '$lib/playground/sharedBuffer';
import {
	configureWorkerRuntimeAssets,
	handleWorkerAssetMessage,
	type WorkerRuntimeAssetConfig
} from '$lib/playground/worker/assets';

import { withVerifiedStreaming } from './clangStreaming';
import { BUNDLED_CLANG_LANGUAGE_SYSROOT_PROFILES } from '../clangAssetIntegrity';

declare var self: any;
// Preserve native Worker globals: a partial document makes dev loaders misdetect a DOM.
let stdinBufferClang: Int32Array,
	debugBufferClang: Int32Array,
	watchBufferClang: Int32Array,
	watchResultBufferClang: Int32Array,
	interruptBufferClang: Uint8Array,
	clang: Clang;
const outputEncoder = new TextEncoder();
let maximumOutput = Infinity;
let outputBytes = 0;
function checkBufferedOutput(additional: number) {
	if (outputBytes + additional > maximumOutput)
		throw new Error(`C/C++ output exceeded ${maximumOutput} bytes`);
}
let hasInitialStdinClang = false;
let initialStdinClang: string | null = null;
let runId: number | undefined;
let traceCommands: BrowserClangTraceCommands | undefined;
let receiveStdin: ((chunk: string | null) => void) | undefined;

function readMessageStdin(): string | null | Promise<string | null> {
	if (hasInitialStdinClang) {
		const chunk = initialStdinClang;
		initialStdinClang = null;
		return chunk;
	}
	return new Promise((resolve) => {
		receiveStdin = resolve;
		postMessage({ buffer: true, runId });
	});
}
// Sent once per worker by the host; the runtime mounts it only for matching compiles.
let precompiledHeaderClang: BrowserClangPrecompiledHeader | undefined;

/** Ask the host to build the header in a helper worker when this compile could have used one. */
function missingPrecompiledHeader() {
	return clang?.precompiledHeaderPlan && !clang.usedPrecompiledHeader
		? { precompiledHeaderKey: clang.precompiledHeaderPlan.key }
		: {};
}

function postProgress(percent: number, stage: string) {
	postMessage({ progress: { percent, stage } });
}

function normalizeLldbWorkspaceFiles(
	files: readonly { path: string; content: string | Uint8Array }[]
) {
	// Both compiler phases and LLDB accept text; retain BOMs and original FS bytes.
	const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
	return files.map((file) => {
		let content = file.content;
		if (typeof content !== 'string') {
			const path = `/workspace/${normalizeDwarfWorkspacePath(file.path)}`;
			if (!(content instanceof Uint8Array))
				throw new TypeError(
					`LLDB workspace file content must be a string or Uint8Array: ${path}`
				);
			try {
				content = decoder.decode(content);
			} catch (cause) {
				throw new Error(`LLDB workspace file is not valid UTF-8: ${path}`, { cause });
			}
		}
		return { ...file, content };
	});
}

async function loadClang(
	path: string,
	log: boolean,
	maxAssetBytes: number | undefined,
	verifiedStreaming = false,
	languageSysrootProfiles = false,
	persistentCache?: import('@wasm-idle/core').RuntimeAssetCacheOptions,
	language?: unknown
) {
	const { BrowserClangRuntime, loadRuntimeManifest, resolveRuntimeManifestUrl } =
		await import('@wasm-idle/llvm-core/clang');
	const manifest = await loadRuntimeManifest(
		resolveRuntimeManifestUrl(path),
		fetch,
		undefined,
		maxAssetBytes
	);
	const runtimeManifest = languageSysrootProfiles
		? {
				...manifest,
				compiler: {
					...manifest.compiler,
					sysroot: {
						...manifest.compiler.sysroot,
						profiles: BUNDLED_CLANG_LANGUAGE_SYSROOT_PROFILES
					}
				}
			}
		: manifest;
	const Runtime = withVerifiedStreaming(
		BrowserClangRuntime,
		path,
		maxAssetBytes,
		verifiedStreaming
	);
	clang = new Runtime({
		stdout: (output) => {
			const bytes = outputEncoder.encode(output).length;
			checkBufferedOutput(bytes);
			outputBytes += bytes;
			postMessage({ output });
		},
		...(supportsJspi() ? { stdinAsync: readMessageStdin } : {}),
		onDebugEvent: (debugEvent) => postMessage({ debugEvent }),
		stdin: () => {
			if (hasInitialStdinClang) {
				const chunk = initialStdinClang;
				initialStdinClang = null;
				return chunk ?? '';
			}
			return (
				waitForBufferedStdin(stdinBufferClang, () => postMessage({ buffer: true })) ?? ''
			);
		},
		progress: (value) => postMessage({ progress: value }),
		log,
		maxAssetBytes,
		runtimeBaseUrl: path,
		manifest: runtimeManifest,
		persistentCache
	});
	// A prewarmed worker is otherwise idle until the first run, which would then download the
	// C++ sysroot addon and the linker. Helper workers (no language) skip this.
	if (language === 'C' || language === 'CPP') clang.prefetch(language);
	await clang.ready;
}

// The operator worker belongs to exactly one replay. Only its immutable block
// store survives compilation. A seek asks for slices of an existing version.
let operatorPages: { read(ref: number, start: number, count: number): unknown[] } | undefined;
self.onmessage = async (event: { data: any }) => {
	if (handleWorkerAssetMessage(event.data)) return;
	const data = event.data;
	if (data.operatorPage) {
		const { id, ref, start, count } = data.operatorPage;
		postMessage({ id, members: operatorPages?.read(ref, start, Math.min(count, 50)) ?? [] });
		return;
	}
	if (data.operatorRecording) {
		try {
			configureWorkerRuntimeAssets(data.assets);
			const { recordClangOperators } = await import('@wasm-idle/llvm-core/clang/operators');
			const { loadRuntimeManifest, resolveRuntimeManifestUrl } =
				await import('@wasm-idle/llvm-core/clang');
			const runtimeBaseUrl = data.assets.baseUrl;
			const manifest = await loadRuntimeManifest(resolveRuntimeManifestUrl(runtimeBaseUrl));
			const { pages, ...recording } = await recordClangOperators(
				{ runtimeBaseUrl, manifest },
				data
			);
			operatorPages = pages.hasPages ? pages : undefined;
			postMessage({ recording, paged: !!operatorPages });
		} catch (error) {
			postMessage({ error: String(error) });
		}
		return;
	}
	if (data.control) {
		if (data.runId !== runId) return;
		switch (data.control) {
			case 'stdin':
				receiveStdin?.(data.chunk);
				receiveStdin = undefined;
				break;
			case 'breakpoints':
				traceCommands?.setBreakpoints(data.lines);
				break;
			case 'pause':
				if (traceCommands) traceCommands.pauseRequested = true;
				break;
			case 'resume':
				traceCommands?.dispatch(data.command);
				break;
			case 'evaluate':
				postMessage({
					evaluation: data.id,
					result: traceCommands?.evaluate(data.expression) ?? '?',
					runId
				});
				break;
		}
		return;
	}
	const {
		code,
		buffer,
		debugBuffer,
		watchBuffer,
		watchResultBuffer,
		load,
		interrupt,
		log,
		path,
		assets,
		prepare,
		language,
		compileArgs,
		programArgs,
		activePath,
		workspaceFiles,
		cppVersion,
		cVersion,
		debugMode,
		debug,
		breakpoints,
		pauseOnEntry,
		stdin,
		maxAssetBytes,
		persistentCache
	} = event.data;
	maximumOutput = data.maxOutputBytes ?? Infinity;
	outputBytes = 0;
	const runLimits = {
		maxWasmMemoryBytes: data.maxWasmMemoryBytes,
		onBufferedOutput: checkBufferedOutput
	};
	const resolvedDebugMode = debugMode || (debug ? 'trace' : 'none');
	if (event.data.precompiledHeader) precompiledHeaderClang = event.data.precompiledHeader;
	if (load) {
		try {
			const runtimeAssets = assets as WorkerRuntimeAssetConfig | undefined;
			configureWorkerRuntimeAssets(runtimeAssets || null);
			await loadClang(
				runtimeAssets?.baseUrl || path || '',
				log,
				maxAssetBytes,
				event.data.verifiedStreaming === true,
				event.data.languageSysrootProfiles === true,
				persistentCache,
				language
			);
			postMessage({ load: true, jspi: supportsJspi() });
		} catch (error: any) {
			self.postMessage({ error: error.message || 'Unable to load the C/C++ runtime.' });
		}
	} else if (event.data.precompileHeader) {
		const header = await clang
			.buildPrecompiledHeaderFor(code, {
				language,
				compileArgs,
				activePath,
				cppVersion,
				cVersion,
				debugMode: resolvedDebugMode,
				persistentCache
			})
			.catch(() => undefined);
		self.postMessage(
			{ precompiledHeader: header ?? null },
			header ? [header.bytes.buffer] : []
		);
	} else if (prepare) {
		stdinBufferClang = new Int32Array(buffer);
		debugBufferClang = new Int32Array(debugBuffer);
		watchBufferClang = new Int32Array(watchBuffer);
		watchResultBufferClang = new Int32Array(watchResultBuffer);
		interruptBufferClang = new Uint8Array(interrupt);
		hasInitialStdinClang = typeof stdin === 'string';
		initialStdinClang = hasInitialStdinClang ? stdin : null;
		if (
			resolvedDebugMode === 'trace' &&
			!supportsJspi() &&
			!isSharedBufferBackedView(debugBufferClang)
		) {
			self.postMessage({ error: 'C/C++ debugging requires SharedArrayBuffer.' });
			return;
		}

		try {
			postProgress(5, `Compiling ${language === 'C' ? 'C' : 'C++'} source`);
			await clang.compileArtifact(code, {
				...runLimits,
				language,
				compileArgs,
				programArgs,
				activePath,
				workspaceFiles:
					resolvedDebugMode === 'lldb'
						? normalizeLldbWorkspaceFiles(workspaceFiles || [])
						: workspaceFiles,
				cppVersion,
				cVersion,
				debugMode: resolvedDebugMode,
				breakpoints,
				pauseOnEntry,
				debugBuffer: debugBufferClang,
				interruptBuffer: interruptBufferClang,
				watchBuffer: watchBufferClang,
				watchResultBuffer: watchResultBufferClang,
				precompiledHeader: precompiledHeaderClang,
				persistentCache
			});
			if (clang.usedPrecompiledHeader)
				postProgress(95, 'Compiled with precompiled <bits/stdc++.h>');
			postProgress(100, `${language === 'C' ? 'C' : 'C++'} program ready`);
			self.postMessage({ results: true, ...missingPrecompiledHeader() });
		} catch (error: any) {
			self.postMessage({ error: error.message, ...missingPrecompiledHeader() });
		}
	} else if (typeof code === 'string') {
		runId = data.runId;
		traceCommands =
			resolvedDebugMode === 'trace' && supportsJspi()
				? new BrowserClangTraceCommands()
				: undefined;
		traceCommands?.setBreakpoints(breakpoints || []);
		clang.log = log;
		stdinBufferClang = new Int32Array(buffer);
		debugBufferClang = new Int32Array(debugBuffer);
		watchBufferClang = new Int32Array(watchBuffer);
		watchResultBufferClang = new Int32Array(watchResultBuffer);
		interruptBufferClang = new Uint8Array(interrupt);
		hasInitialStdinClang = typeof stdin === 'string';
		initialStdinClang = hasInitialStdinClang ? stdin : null;
		if (
			resolvedDebugMode === 'trace' &&
			!supportsJspi() &&
			!isSharedBufferBackedView(debugBufferClang)
		) {
			self.postMessage({ error: 'C/C++ debugging requires SharedArrayBuffer.' });
			return;
		}

		try {
			if (resolvedDebugMode === 'lldb') {
				const inputPath =
					normalizeDwarfWorkspacePath(
						activePath || (language === 'C' ? 'main.c' : 'main.cc')
					) || (language === 'C' ? 'main.c' : 'main.cc');
				const sources = new Map<string, string>();
				const compilerWorkspaceFiles = normalizeLldbWorkspaceFiles(workspaceFiles || []);
				for (const file of compilerWorkspaceFiles) {
					const sourcePath = normalizeDwarfWorkspacePath(file.path);
					if (sourcePath) sources.set(`/workspace/${sourcePath}`, file.content);
				}
				sources.set(`/workspace/${inputPath}`, code);
				const artifact = await clang.compileArtifact(code, {
					...runLimits,
					language,
					compileArgs,
					programArgs,
					activePath,
					workspaceFiles: compilerWorkspaceFiles,
					cppVersion,
					cVersion,
					debugMode: 'lldb',
					precompiledHeader: precompiledHeaderClang,
					persistentCache
				});
				if (!artifact.debug) {
					throw new Error('wasm-clang did not return an LLDB DWARF descriptor');
				}
				self.postMessage({
					lldbArtifact: {
						bytes: new Uint8Array(artifact.bytes),
						descriptor: artifact.debug,
						sources: artifact.debug.files.map(({ path, contentSha256 }) => {
							const content = sources.get(path);
							if (content === undefined) {
								throw new Error(`Missing LLDB source content for ${path}`);
							}
							return { path, content, contentSha256 };
						})
					}
				});
				return;
			}
			await clang.compileLinkRun(code, {
				...runLimits,
				language,
				compileArgs,
				programArgs,
				activePath,
				workspaceFiles,
				cppVersion,
				cVersion,
				debugMode: resolvedDebugMode,
				breakpoints,
				pauseOnEntry,
				debugCommands: traceCommands,
				debugBuffer: traceCommands ? undefined : debugBufferClang,
				interruptBuffer: interruptBufferClang,
				watchBuffer: watchBufferClang,
				watchResultBuffer: watchResultBufferClang,
				precompiledHeader: precompiledHeaderClang,
				persistentCache
			});
			self.postMessage({ results: true, ...missingPrecompiledHeader() });
		} catch (error: any) {
			self.postMessage({ error: error.message, ...missingPrecompiledHeader() });
		} finally {
			runId = undefined;
			receiveStdin = undefined;
			traceCommands = undefined;
		}
	}
};
