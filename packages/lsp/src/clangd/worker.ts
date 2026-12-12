import {
	BrowserMessageReader,
	BrowserMessageWriter,
	type BrowserMessageWriter as BrowserMessageWriterInstance
} from '../jsonrpc.js';
import { verifyRuntimeAssetIntegrity } from '@wasm-idle/core';
import { decompressGzip } from '@wasm-idle/llvm-core';
import { supportsJspi } from '@wasm-idle/core/jspi';
import { clangSystemIncludePaths } from '@wasm-idle/llvm-core/core/clang-profile';
import { writeGccCompatibilityHeaders } from '@wasm-idle/llvm-core/core/gcc-compat';
import { installClangSimdHeaders } from '@wasm-idle/llvm-core/core/clang-simd';
import {
	CLANG_RESOURCE_HEADER_DIRECTORY,
	CLANG_RESOURCE_HEADER_PROVENANCE,
	installClangResourceHeaders
} from '@wasm-idle/llvm-core/core/clang-resource-headers';
import {
	CLANGD_CPP_FILE_PATH,
	CLANGD_WORKSPACE_PATH,
	createClangdConfiguration,
	createClangdCompileFlags,
	normalizeClangdBaseUrl
} from './config.js';
import {
	clangdDigest,
	hasSingleThreadClangdProfile,
	singleThreadClangdArgs,
	singleThreadClangdSource,
	usePrivateClangdMemory
} from './single-thread.js';
import { ClangdWorkspaceIndex, clangdFileLanguage } from './workspace-index.js';
import { readClangdCompileCommands } from './compilation-database.js';
import { ClangdStdinQueue } from './stdin-queue.js';
import { JsonStream } from '@wasm-idle/llvm-core/core/json-stream';
import type { ClangdWorkerInboundMessage } from './protocol.js';
import {
	ClangdWorkspaceFileRegistry,
	normalizeClangdWorkspaceFilePath,
	prepareClangdWorkspace
} from './workspace.js';
import { mountClangdHeaders } from './headers.js';

interface ClangdWorkerScope {
	close(): void;
	addEventListener(
		type: 'message',
		listener: (event: MessageEvent<ClangdWorkerInboundMessage>) => void
	): void;
	postMessage(message: unknown, transfer?: Transferable[]): void;
	reportError?: (message: string) => void;
}

declare const self: ClangdWorkerScope;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const jsonStream = new JsonStream();

const stdinQueue = new ClangdStdinQueue();
let debugEnabled = false;
let stderrBuffer = '';

const describeMessage = (data: unknown) => {
	const record = data as { id?: unknown; method?: unknown } | null;
	if (!record || typeof record !== 'object') return typeof data;
	if (typeof record.method === 'string') return record.method;
	if (record.id !== undefined) return `response:${String(record.id)}`;
	return 'unknown';
};

const isJsonRpcMessage = (data: unknown) => {
	const record = data as { jsonrpc?: unknown } | null;
	return !!record && typeof record === 'object' && record.jsonrpc === '2.0';
};

const debugLog = (...args: unknown[]) => {
	if (debugEnabled) console.debug('[wasm-idle:clangd-worker]', ...args);
};

const stdin = () => stdinQueue.read();
const stdinReady = () => stdinQueue.ready();

let writer: BrowserMessageWriterInstance | null = null;
let workspaceIndex: ClangdWorkspaceIndex | undefined;
let clangdRuntime: any = null;
let workspaceFiles = new ClangdWorkspaceFileRegistry();

const stdout = (charCode: number) => {
	const json = jsonStream.insert(charCode);
	if (!json || !writer) return;
	const message = JSON.parse(json);
	if (workspaceIndex?.hidesNotification(message)) return;
	debugLog('stdout', describeMessage(message));
	writer.write(message);
};

const queueMessage = (data: unknown) => {
	const body = JSON.stringify(data).replace(/[\u007F-\uFFFF]/g, (character) => {
		return '\\u' + character.codePointAt(0)?.toString(16).padStart(4, '0');
	});
	const bodyByteLength = textEncoder.encode(body).byteLength;
	stdinQueue.push(textEncoder.encode(`Content-Length: ${bodyByteLength}\r\n\r\n${body}`));
	debugLog('stdin queued bytes', bodyByteLength);
};

const stderr = (charCode: number) => {
	if (!debugEnabled) return;
	if (charCode === 10 || charCode === 13) {
		if (stderrBuffer) debugLog('stderr', stderrBuffer);
		stderrBuffer = '';
		return;
	}
	stderrBuffer += String.fromCharCode(charCode);
};

const onAbort = () => {
	writer?.end();
	self.reportError?.('clangd aborted');
};

const syncWorkspaceFile = (filePath: string, content?: string) => {
	const normalizedPath = normalizeClangdWorkspaceFilePath(filePath);
	if (!clangdRuntime) return;
	const registered = workspaceFiles.register(normalizedPath);
	const lastSlash = registered.path.lastIndexOf('/');
	const directoryPath =
		lastSlash > 0 ? registered.path.slice(0, lastSlash) : CLANGD_WORKSPACE_PATH;
	try {
		if (content === undefined && clangdRuntime.FS.analyzePath(registered.path).exists) return;
		clangdRuntime.FS.mkdirTree(directoryPath);
		clangdRuntime.FS.writeFile(registered.path, content ?? '');
	} catch (error) {
		if (registered.added) workspaceFiles.unregister(registered.path);
		throw error;
	}
};

self.addEventListener('message', async (event: MessageEvent<ClangdWorkerInboundMessage>) => {
	if (event.data?.type === 'sync-file') {
		try {
			if (typeof event.data.name !== 'string') {
				throw new TypeError('clangd sync-file name must be a string');
			}
			syncWorkspaceFile(event.data.name);
		} catch (error) {
			self.postMessage({
				type: 'error',
				message: `Failed to sync clangd workspace file: ${error instanceof Error ? error.message : String(error)}`
			});
		}
		return;
	}
	if (event.data?.type !== 'init') return;

	debugEnabled = !!event.data.debug;
	try {
		if (typeof event.data.baseUrl !== 'string' || !event.data.baseUrl.trim()) {
			throw new Error('clangd init requires an explicit baseUrl');
		}
		const workspace = prepareClangdWorkspace(event.data.workspaceFiles);
		workspaceFiles = workspace.registry;
		const baseUrl = normalizeClangdBaseUrl(event.data.baseUrl.trim()) + '/';
		debugLog('init', baseUrl);
		if (!event.data.assets) throw new Error('clangd init requires preloaded runtime assets');
		const jsBytes = new Uint8Array(event.data.assets.clangdJs);
		self.postMessage({ type: 'progress', stage: 'module-loading', value: 1, max: 3 });

		const preparedModule = event.data.assets.clangdModule;
		let wasmBytes: Uint8Array<ArrayBuffer> | undefined;
		if (!preparedModule) {
			if (!event.data.assets.clangdWasmGz)
				throw new Error('clangd init requires Wasm bytes or a verified Module');
			const compressedWasmBytes = new Uint8Array(event.data.assets.clangdWasmGz);
			self.postMessage({ type: 'progress', stage: 'decompression', value: 2, max: 3 });
			wasmBytes = Uint8Array.from(
				await decompressGzip(compressedWasmBytes, 'clangd.wasm.gz')
			);
		}
		if (wasmBytes && event.data.assets.clangdWasmIntegrity) {
			await verifyRuntimeAssetIntegrity({
				asset: 'clangd.wasm.gz',
				bytes: wasmBytes,
				expected: event.data.assets.clangdWasmIntegrity,
				stage: 'uncompressed',
				mimeType: 'application/wasm',
				runtimeId: 'clangd'
			});
		}
		const wasmDigest = wasmBytes
			? (event.data.assets.clangdWasmIntegrity?.uncompressedSha256 ??
				(await clangdDigest(wasmBytes)))
			: event.data.assets.clangdWasmSha256;
		const privateMemory = wasmBytes
			? globalThis.crossOriginIsolated === false && hasSingleThreadClangdProfile(wasmDigest!)
			: event.data.assets.clangdPrivateMemory === true;
		const prebuilt = event.data.assets.clangdPrebuilt;
		if (prebuilt) {
			if (
				!privateMemory ||
				!preparedModule ||
				prebuilt.wasmSha256 !== wasmDigest ||
				(prebuilt.jspi && !supportsJspi()) ||
				(await clangdDigest(jsBytes)) !== prebuilt.scriptSha256
			)
				throw new Error(
					'Private clangd profile does not match the verified module and script'
				);
		} else if (privateMemory) {
			if (!wasmDigest || !hasSingleThreadClangdProfile(wasmDigest))
				throw new Error('Unrecognized private-memory clangd module');
			if (wasmBytes) usePrivateClangdMemory(wasmBytes, wasmDigest);
		}
		const jsSource =
			privateMemory && !prebuilt
				? await singleThreadClangdSource(jsBytes, supportsJspi())
				: textDecoder.decode(jsBytes);
		const jsDataUrl = URL.createObjectURL(
			new Blob([jsSource], { type: 'text/javascript;charset=utf-8' })
		);

		self.postMessage({ type: 'progress', stage: 'wasm-initialization', value: 3, max: 3 });
		let wasmDataUrl: string | undefined;
		if (wasmBytes) {
			const wasmBlob = new Blob([wasmBytes], {
				type: 'application/wasm'
			});
			wasmDataUrl = URL.createObjectURL(wasmBlob);
		} else if (
			!(preparedModule instanceof WebAssembly.Module) ||
			!Number.isSafeInteger(event.data.assets.clangdWasmBytes) ||
			event.data.assets.clangdWasmBytes! <= 0 ||
			event.data.assets.clangdWasmBytes! > 128 * 1024 * 1024 ||
			!/^[a-f0-9]{64}$/.test(event.data.assets.clangdWasmSha256 || '')
		) {
			throw new Error('Invalid prepared clangd Module metadata');
		}

		const jsModule = import(/* @vite-ignore */ jsDataUrl);
		const { default: Clangd } = await jsModule;
		clangdRuntime = await Clangd({
			thisProgram: '/usr/bin/clangd',
			mainScriptUrlOrBlob: jsDataUrl,
			locateFile: (path: string, prefix: string) =>
				path.endsWith('.wasm') && wasmDataUrl ? wasmDataUrl : `${prefix}${path}`,
			...(preparedModule
				? {
						instantiateWasm: (
							imports: WebAssembly.Imports,
							receiveInstance: (
								instance: WebAssembly.Instance,
								module: WebAssembly.Module
							) => void
						) => {
							const instance = new WebAssembly.Instance(preparedModule, imports);
							// Supplying the Module is essential: Emscripten sends it to pthread workers.
							receiveInstance(instance, preparedModule);
							return instance.exports;
						}
					}
				: {}),
			stdinReady,
			stdin,
			stdout,
			stderr,
			onExit: onAbort,
			onAbort
		});

		clangdRuntime.FS.mkdirTree(CLANGD_WORKSPACE_PATH);
		writeGccCompatibilityHeaders(clangdRuntime.FS, '/usr');
		// These builds use the same pinned LLVM 22 sources. Other clangd builds
		// keep their own resource headers instead of receiving this overlay.
		const isPinnedClangd = [
			'0d71e7a7f8e6dd369cb2a0b22cc4016d649f370e5b905adb6092536deb0ee019',
			'f2bef5c4b4aa8691f0b996286231c5778a17119c41537ae4108c7ff2795f7fc3',
			'f712eb98cba42f560121a09b655567a5fbc900e6568a29a9c6949d81a17fec5c'
		].includes(wasmDigest!);
		const resourceDir = event.data.assets.clangdHeaders
			? mountClangdHeaders(clangdRuntime.FS, event.data.assets.clangdHeaders)
			: isPinnedClangd
				? CLANG_RESOURCE_HEADER_DIRECTORY
				: undefined;
		if (resourceDir && !event.data.assets.clangdHeaders) {
			installClangResourceHeaders(
				{
					readFile: (path) =>
						clangdRuntime.FS.analyzePath(path).exists
							? clangdRuntime.FS.readFile(path)
							: null,
					mkdirTree: (path) => clangdRuntime.FS.mkdirTree(path),
					writeFile: (path, contents) => clangdRuntime.FS.writeFile(path, contents)
				},
				CLANG_RESOURCE_HEADER_PROVENANCE,
				resourceDir
			);
		}
		// This pack includes LLVM 22's wasm_simd128.h and must match clangd's
		// builtins. Leave custom compiler builds and header profiles unchanged.
		const simd = isPinnedClangd && resourceDir === CLANG_RESOURCE_HEADER_DIRECTORY;
		if (simd) installClangSimdHeaders(clangdRuntime.FS, '/usr');
		syncWorkspaceFile(CLANGD_CPP_FILE_PATH);
		for (const file of workspace.files ?? []) syncWorkspaceFile(file.path, file.content);
		const profile = { ...event.data.compileProfile, resourceDir, simd };
		const commands = readClangdCompileCommands(workspace.files ?? []);
		for (const [path, command] of commands) {
			const language =
				clangdFileLanguage(path, profile.sourceLanguage) ?? profile.sourceLanguage;
			const [driver, ...args] = command.compilationCommand;
			command.compilationCommand = [
				driver,
				...createClangdCompileFlags(language, {
					...profile,
					compileArgs: [...(profile.compileArgs ?? []), ...args]
				})
			];
		}
		if (privateMemory || commands.size)
			workspaceIndex = new ClangdWorkspaceIndex(
				privateMemory ? (workspace.files ?? []) : [],
				Object.fromEntries(commands),
				profile.sourceLanguage
			);
		clangdRuntime.FS.writeFile(
			`${CLANGD_WORKSPACE_PATH}/.clangd`,
			createClangdConfiguration(profile, [...commands.keys()]) +
				// With --sync clangd would index the entire C++ standard library
				// inline before publishing the first diagnostics. Headers included
				// by the translation unit remain available to its AST and completion.
				(privateMemory ? '\n---\nIndex:\n  StandardLibrary: false\n' : '')
		);
		const systemHeaders = clangSystemIncludePaths('OBJCXX', '/usr', resourceDir);
		for (const [path, source] of Object.entries(event.data.assets.objectiveCHeaders || {})) {
			if (
				!path ||
				path.startsWith('/') ||
				path.split('/').some((part) => !part || part === '..' || part === '.') ||
				/[\\\x00-\x1f]/u.test(path) ||
				typeof source !== 'string'
			)
				throw new Error('Invalid Objective-C header path or contents');
			// GNUstep's bootstrap package contains C-only substitutes for standard headers.
			// Use clangd's C++/WASI headers when available. Its Foundation build uses
			// the bundled setjmp declarations on targets without Wasm exceptions.
			if (
				path !== 'setjmp.h' &&
				systemHeaders.some((dir) => clangdRuntime.FS.analyzePath(`${dir}/${path}`).exists)
			)
				continue;
			const target = `/objc/${path}`;
			clangdRuntime.FS.mkdirTree(target.slice(0, target.lastIndexOf('/')));
			clangdRuntime.FS.writeFile(target, source);
		}
		debugLog('callMain start');
		const callMainResult = clangdRuntime.callMain(
			privateMemory ? [...singleThreadClangdArgs] : []
		);
		if (callMainResult instanceof Promise) {
			callMainResult.catch((error: unknown) =>
				self.postMessage({
					type: 'error',
					message: error instanceof Error ? error.message : String(error)
				})
			);
		}
		debugLog('callMain returned', callMainResult);

		writer = new BrowserMessageWriter(self);
		const reader = new BrowserMessageReader(self);
		reader.listen((data: unknown) => {
			if (!isJsonRpcMessage(data)) {
				debugLog('ignored control message', describeMessage(data));
				return;
			}
			// Upstream starts a detached five-minute watchdog after exit. This
			// dedicated single-thread worker can exit its process directly.
			if (privateMemory && (data as { method?: unknown }).method === 'exit') {
				self.close();
				return;
			}
			debugLog('stdin message', describeMessage(data));
			if (workspaceIndex) workspaceIndex.forward(data as { method?: string }, queueMessage);
			else queueMessage(data);
		});
		self.postMessage({
			type: 'ready',
			value: wasmBytes?.byteLength ?? event.data.assets.clangdWasmBytes!
		});
	} catch (error) {
		self.postMessage({
			type: 'error',
			message: error instanceof Error ? error.message : String(error)
		});
	}
});
