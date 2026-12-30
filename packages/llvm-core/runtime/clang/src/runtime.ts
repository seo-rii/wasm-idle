import {
	createRuntimeGeneratedAssetCacheBackend,
	resolveRuntimeAssetCacheOptions,
	type RuntimeAssetCacheOptions,
	type RuntimeGeneratedAssetCacheBackend
} from '@wasm-idle/core';
import {
	resolveDebugMode,
	type BrowserClangArtifact,
	type BrowserClangBitcodeCompileOptions,
	type BrowserClangDebugMode,
	type BrowserClangCompileRequest,
	BrowserClangPauseEvent,
	BrowserClangRuntimeOptions,
	BrowserClangRuntimeRunOptions,
	DebugArrayElementKind,
	DebugPauseReason,
	DebugStructFieldMetadata,
	ProgressSink,
	RuntimeCompilerConfig,
	DebugVariable,
	DebugVariableMetadata
} from './types.js';
import App from './app.js';
import {
	CLANG_WASI_TARGET,
	OBJECTIVE_C_RUNTIME_FLAGS,
	clangCppHeaderArgs,
	clangSystemIncludePaths,
	clangWorkspaceBuildSources,
	resolveClangLanguageArgs,
	type ClangSourceLanguage
} from '../../core/src/clang-profile.js';
import { installGccCompatibilityHeaders } from '../../core/src/gcc-compat.js';
import { installClangResourceHeaders } from '../../core/src/clang-resource-headers.js';
import { clangSimdFrontendArgs, installClangSimdHeaders } from '../../core/src/clang-simd.js';
import { installClangCppHeaders } from '../../core/src/clang-cpp-headers.js';
import MemFS from '../../core/src/memfs.js';
import untar from '../../core/src/tar.js';
import { green, yellow, normal } from '../../core/src/color.js';
import { createCombinedProgress, type CombinedProgressSlots } from './progress.js';
import { resolveRuntimeAssetUrls, type RuntimeAssetUrls } from './runtime-assets.js';
import {
	DEFAULT_MAX_DECOMPRESSED_ASSET_BYTES,
	compile,
	getCompiledModuleFingerprint,
	readBuffer
} from '../../core/src/wasm.js';
import {
	normalizeDwarfWorkspacePath,
	normalizeWorkspacePath,
	resolveBuildArtifactNames
} from './workspace.js';
import { createDwarfDebugDescriptor } from './dwarf.js';
import { resolveWasmMemoryLimit } from './memory-limit.js';
import {
	PRECOMPILED_HEADER_PATH,
	STDCPP_HEADER_PATH,
	precompiledHeaderArgsEligible,
	precompiledHeaderErrorPattern,
	fingerprintPrecompiledHeaderBytes,
	fingerprintRuntimeHeaders,
	startsWithStdcppInclude,
	type BrowserClangPrecompiledHeader
} from './precompiled-header.js';

export {
	normalizeDwarfWorkspacePath,
	normalizeWorkspacePath,
	resolveBuildArtifactNames
} from './workspace.js';

const defaultClangResourceDir = '/lib/clang/8.0.1';
const defaultCompilerRuntimeLibDir = 'lib/clang/8.0.1/lib/wasi';
const internalBuildRoot = '__wasm_idle_build';
const bitcodeCompilations = new WeakSet<object>();
const printscanLongDoublePath = 'lib/wasm32-wasi/libc-printscan-long-double.a';

const hasUnknownLanguageOverride = (compileArgs: readonly unknown[]) =>
	compileArgs.some(
		(argument) =>
			typeof argument !== 'string' || argument.startsWith('-x') || argument.startsWith('@')
	);

const lldbForbiddenCompileArgs = new Set([
	'-target',
	'--target',
	'-triple',
	'-target-feature',
	'-target-cpu',
	'-target-abi',
	'-mcpu',
	'-march',
	'-mattr',
	'-mthread-model',
	'-mllvm',
	'-pthread',
	'-fopenmp',
	'-msimd128',
	'-mno-simd128',
	'-matomics',
	'-mno-atomics',
	'-mmemory64',
	'-mno-memory64',
	'-mshared-memory',
	'-mno-shared-memory',
	'-mmulti-memory',
	'-mno-multi-memory'
]);
const lldbForbiddenCompileArgPrefixes = [
	'-target=',
	'--target=',
	'-triple=',
	'-target-feature=',
	'-target-cpu=',
	'-target-abi=',
	'-mcpu=',
	'-march=',
	'-mattr=',
	'-mthread-model=',
	'-mllvm='
];

export type { ClangSourceLanguage } from '../../core/src/clang-profile.js';

const sourceEncoder = new TextEncoder();

function validatedSource(text: string) {
	// TextEncoder would silently replace an unpaired UTF-16 surrogate.
	if (/\p{Surrogate}/u.test(text)) throw new URIError('URI malformed');
	return text;
}

function maskDebugSyntax(line: string, startsInBlockComment: boolean) {
	const masked = [...line];
	let inBlockComment = startsInBlockComment;
	let quote: '"' | "'" | undefined;
	let escaped = false;
	for (let index = 0; index < line.length; index += 1) {
		const character = line[index];
		const nextCharacter = line[index + 1];
		if (inBlockComment) {
			masked[index] = ' ';
			if (character === '*' && nextCharacter === '/') {
				masked[index + 1] = ' ';
				index += 1;
				inBlockComment = false;
			}
			continue;
		}
		if (quote) {
			masked[index] = ' ';
			if (escaped) escaped = false;
			else if (character === '\\') escaped = true;
			else if (character === quote) quote = undefined;
			continue;
		}
		if (character === '/' && nextCharacter === '*') {
			masked[index] = ' ';
			masked[index + 1] = ' ';
			index += 1;
			inBlockComment = true;
			continue;
		}
		if (character === '/' && nextCharacter === '/') {
			for (let commentIndex = index; commentIndex < line.length; commentIndex += 1) {
				masked[commentIndex] = ' ';
			}
			break;
		}
		if (character === '"' || character === "'") {
			masked[index] = ' ';
			quote = character;
		}
	}
	return { line: masked.join(''), inBlockComment };
}

class Clang {
	ready: Promise<void>;
	memfs: MemFS;
	stdout: (str: string) => void;
	moduleCache: { [key: string]: WebAssembly.Module };
	moduleLoads: { [key: string]: Promise<WebAssembly.Module> };

	showTiming: boolean;
	log: boolean;
	debug = false;
	debugBreakpoints = new Set<number>();
	debugPauseOnEntry = false;
	debugCommands?: BrowserClangRuntimeRunOptions['debugCommands'];
	debugBuffer?: Int32Array;
	debugInterruptBuffer?: Uint8Array;
	debugWatchBuffer?: Int32Array;
	debugWatchResultBuffer?: Int32Array;
	onDebugEvent?: (event: {
		type: 'pause';
		line: number;
		reason: DebugPauseReason;
		locals: DebugVariable[];
		callStack: { functionName: string; line: number }[];
	}) => void;
	debugVariableMetadata: Record<number, DebugVariableMetadata[]> = {};
	debugGlobalMetadata: DebugVariableMetadata[] = [];
	debugFunctionMetadata: Record<number, string> = {};
	lastBuildKey = '';
	/** Set by compile() when a translation unit can use a precompiled <bits/stdc++.h>. */
	precompiledHeaderPlan?: {
		key: string;
		args: string[];
		cache?: RuntimeGeneratedAssetCacheBackend;
	};
	usedPrecompiledHeader = false;
	private mountedPrecompiledHeaderKey = '';
	path: string;
	assetUrls: RuntimeAssetUrls;
	compilerConfig?: RuntimeCompilerConfig;
	wasm?: WebAssembly.Module;
	lastArtifactPath = 'main.wasm';
	traceStartedAt = 0;
	progress: CombinedProgressSlots;
	private readonly maxAssetBytes: number;
	private readonly signal?: AbortSignal;
	private readonly fetchImpl?: typeof fetch;
	private readonly stdinAsync?: BrowserClangRuntimeOptions['stdinAsync'];
	private cppSysrootReady?: Promise<void>;
	private printscanLongDoubleReady?: Promise<void>;
	private readonly persistentCache?: RuntimeAssetCacheOptions;
	private readonly sysrootFingerprints: Promise<string | undefined>[] = [];
	private readonly runtimeHeaders = new Map<string, Uint8Array>();
	private pchFingerprint?: Promise<
		{ compiler: string; sysroot: string[]; runtimeHeaders: string } | undefined
	>;
	// Guests start from source files, without compiler outputs or previous guest mutations.
	protected guestFiles?: ReadonlyArray<{ path: string; content: string }>;
	// Original file contents underneath the current artifact workspace snapshot.
	protected readonly mountedWorkspace = new Map<string, Uint8Array | undefined>();
	private workspaceOverridesSystemHeaders = false;
	private simdCompatibility = false;

	constructor(options: BrowserClangRuntimeOptions) {
		const maxAssetBytes = options.maxAssetBytes ?? DEFAULT_MAX_DECOMPRESSED_ASSET_BYTES;
		if (!Number.isSafeInteger(maxAssetBytes) || maxAssetBytes <= 0) {
			throw new TypeError('Clang maxAssetBytes must be a positive safe integer');
		}
		this.maxAssetBytes = maxAssetBytes;
		this.signal = options.signal;
		this.fetchImpl = options.fetchImpl;
		this.stdinAsync = options.stdinAsync;
		this.persistentCache = options.persistentCache;
		this.moduleCache = {};
		this.moduleLoads = {};
		this.stdout = options.stdout || (() => {});
		this.showTiming = options.showTiming || false;
		this.log = options.log || false;
		this.path = options.runtimeBaseUrl.toString();
		this.assetUrls = resolveRuntimeAssetUrls(this.path, options.manifest);
		this.compilerConfig = options.manifest?.compiler;
		this.onDebugEvent = options.onDebugEvent;
		this.progress = createCombinedProgress((value) => options.progress?.(value));

		this.memfs = new MemFS({
			stdout: this.stdout,
			stdin: options.stdin || (() => ''),
			moduleUrl: this.assetUrls.memfs,
			progress: this.progress.memfs,
			signal: options.signal,
			fetchImpl: options.fetchImpl,
			maxAssetBytes,
			trace: (message) => this.trace(message),
			isTraceEnabled: () => this.debug && this.log
		});

		const clangReady = this.getModule(
			this.assetUrls.clang,
			this.progress.clang,
			options.signal
		);
		// Download the sysroot while MemFS is still initializing. Observe both promises
		// immediately so either failure rejects startup even if the other asset stalls.
		const initialSysrootUrl = this.assetUrls.cSysroot || this.assetUrls.sysroot;
		const sysrootReady = this.fetchImpl
			? readBuffer(
					initialSysrootUrl,
					undefined,
					maxAssetBytes,
					options.signal,
					this.fetchImpl
				)
			: options.signal
				? readBuffer(initialSysrootUrl, undefined, maxAssetBytes, options.signal)
				: readBuffer(initialSysrootUrl, undefined, maxAssetBytes);
		const fileSystemInputsReady = Promise.all([this.memfs.ready, sysrootReady]);
		const fileSystemReady = fileSystemInputsReady.then(async ([, buffer]) => {
			this.sysrootFingerprints.push(fingerprintPrecompiledHeaderBytes(buffer));
			await this.hostLogAsync(
				`Untarring ${initialSysrootUrl}`,
				Promise.resolve().then(() => {
					options.signal?.throwIfAborted();
					return untar(buffer, this.memfs);
				})
			);
			options.signal?.throwIfAborted();
			const pinnedResourceHeaders = installClangResourceHeaders(
				{
					readFile: (path) =>
						this.memfs.hasFile(path)
							? this.memfs.getFileContents(path.replace(/^\/+/, ''))
							: null,
					mkdirTree: (path) => this.memfs.addDirectory(path.replace(/^\/+/, '')),
					writeFile: (path, contents) => this.installRuntimeHeader(path, contents)
				},
				this.compilerConfig?.provenance,
				this.compilerConfig?.resourceDir
			);
			if (pinnedResourceHeaders) {
				installClangSimdHeaders({
					mkdirTree: (path) => this.memfs.addDirectory(path.replace(/^\/+/, '')),
					writeFile: (path, contents) => this.installRuntimeHeader(path, contents)
				});
				this.simdCompatibility = true;
			}
			if (!this.assetUrls.cppAddon) await this.installCppHeaders();
		});
		this.ready = Promise.all([clangReady, fileSystemReady]).then(() => undefined);
	}

	private ensureCppSysroot(): Promise<void> {
		const addonUrl = this.assetUrls.cppAddon;
		if (!addonUrl) return this.ready;
		if (this.cppSysrootReady) return this.cppSysrootReady;

		// Start the download immediately, but mount only after the C base and MemFS are ready.
		const download = this.fetchImpl
			? readBuffer(addonUrl, undefined, this.maxAssetBytes, this.signal, this.fetchImpl)
			: this.signal
				? readBuffer(addonUrl, undefined, this.maxAssetBytes, this.signal)
				: readBuffer(addonUrl, undefined, this.maxAssetBytes);
		const pending = Promise.all([this.ready, download]).then(async ([, buffer]) => {
			this.sysrootFingerprints.push(fingerprintPrecompiledHeaderBytes(buffer));
			await this.hostLogAsync(
				`Untarring ${addonUrl}`,
				Promise.resolve().then(() => {
					this.signal?.throwIfAborted();
					return untar(buffer, {
						addDirectory: (path) => this.memfs.addDirectory(path),
						addFile: (path, bytes) => this.installSysrootFile(path, bytes)
					});
				})
			);
			this.signal?.throwIfAborted();
			await this.installCppHeaders();
		});
		this.cppSysrootReady = pending;
		// A failed download has not modified MemFS and can be retried. A failed mount is
		// retained because it may have installed some entries before the failure.
		void download.catch(() => {
			if (this.cppSysrootReady === pending) this.cppSysrootReady = undefined;
		});
		return pending;
	}

	/**
	 * Start downloading what a later compile and link of `language` needs, without waiting.
	 *
	 * A prewarmed runtime otherwise sits idle after `ready` and downloads the C++ sysroot addon,
	 * the linker and the long double archive only when the first program runs. The C++ addon is
	 * needed before compilation, so it starts now (it still mounts only after the base sysroot).
	 * The linker and archive are needed only after compilation, so they start once the
	 * compile-critical assets are ready instead of competing with them. Every step reuses the
	 * memoized loader that compile() and link() await, and a failed prefetch is retried there.
	 */
	prefetch(language: ClangSourceLanguage = 'CPP'): void {
		if (language !== 'C') void this.ensureCppSysroot().catch(() => undefined);
		void this.ready.then(
			() => {
				if (this.signal?.aborted) return;
				void this.getModule(this.assetUrls.lld).catch(() => undefined);
				void this.prepareLongDoubleLinkArgs().catch(() => undefined);
			},
			() => undefined
		);
	}

	private async installCppHeaders(): Promise<void> {
		installGccCompatibilityHeaders({
			addDirectory: (path) => this.memfs.addDirectory(path),
			addFile: (path, contents) =>
				this.installRuntimeHeader(path, new TextEncoder().encode(contents))
		});
		await installClangCppHeaders(
			{
				readFile: (path) => {
					const normalized = path.replace(/^\/+/, '');
					if (this.mountedWorkspace.has(normalized))
						return this.mountedWorkspace.get(normalized) ?? null;
					return this.memfs.hasFile(normalized)
						? this.memfs.getFileContents(normalized)
						: null;
				},
				mkdirTree: (path) => this.memfs.addDirectory(path.replace(/^\/+/, '')),
				writeFile: (path, contents) => this.installRuntimeHeader(path, contents)
			},
			this.compilerConfig?.provenance
		);
	}

	private installSysrootFile(path: string, contents: Uint8Array): void {
		// A lazy add-on may arrive after user files are mounted. Preserve the visible
		// override, and restore the newly installed system file when the override goes away.
		if (this.mountedWorkspace.size) {
			const normalized = normalizeWorkspacePath(path);
			if (this.mountedWorkspace.has(normalized)) {
				this.mountedWorkspace.set(normalized, Uint8Array.from(contents));
				return;
			}
		}
		this.memfs.addFile(path, contents);
	}

	private installRuntimeHeader(path: string, contents: Uint8Array): void {
		const normalized = path.replace(/^\/+/, '');
		this.installSysrootFile(normalized, contents);
		this.runtimeHeaders.set(normalized, Uint8Array.from(contents));
	}

	/** Module adapters may return a trusted content digest only after their integrity gate. */
	async getCompilerFingerprint(): Promise<string | undefined> {
		return getCompiledModuleFingerprint(await this.getModule(this.assetUrls.clang));
	}

	async getPrecompiledHeaderFingerprint() {
		if (!this.pchFingerprint) {
			this.pchFingerprint = Promise.all([
				this.getCompilerFingerprint(),
				Promise.all(this.sysrootFingerprints),
				fingerprintRuntimeHeaders(this.runtimeHeaders)
			])
				.then(([compiler, sysroot, runtimeHeaders]) =>
					compiler &&
					runtimeHeaders &&
					sysroot.length &&
					sysroot.every((hash): hash is string => !!hash)
						? { compiler, sysroot, runtimeHeaders }
						: undefined
				)
				.catch(() => undefined);
		}
		return this.pchFingerprint;
	}

	/** Prepare libc's optional long double replacement before a direct wasm-ld invocation. */
	async prepareLongDoubleLinkArgs(): Promise<string[]> {
		await this.ready;
		const assetUrl = this.assetUrls.printscanLongDouble;
		if (assetUrl && !this.memfs.hasFile(printscanLongDoublePath)) {
			if (!this.printscanLongDoubleReady) {
				const pending = (
					this.fetchImpl
						? readBuffer(
								assetUrl,
								undefined,
								this.maxAssetBytes,
								this.signal,
								this.fetchImpl
							)
						: this.signal
							? readBuffer(assetUrl, undefined, this.maxAssetBytes, this.signal)
							: readBuffer(assetUrl, undefined, this.maxAssetBytes)
				).then((buffer) => {
					this.signal?.throwIfAborted();
					this.memfs.addFile(printscanLongDoublePath, buffer);
				});
				this.printscanLongDoubleReady = pending;
				void pending.catch(() => {
					if (this.printscanLongDoubleReady === pending)
						this.printscanLongDoubleReady = undefined;
				});
			}
			await this.printscanLongDoubleReady;
		}
		return this.memfs.hasFile(printscanLongDoublePath) ? ['-lc-printscan-long-double'] : [];
	}

	hostLog(message: string) {
		if (!this.log) return;
		const yellowArrow = `${yellow}>${normal} `;
		this.stdout(`${yellowArrow}${message}`);
	}

	beginTrace(debug: boolean) {
		this.debug = debug;
		this.traceStartedAt = Date.now();
	}

	trace(message: string) {
		if (!this.debug || !this.log) return;
		const elapsed = Date.now() - this.traceStartedAt;
		this.stdout(`\x1b[2m[debug +${elapsed}ms] ${message}\x1b[0m\n`);
	}

	async hostLogAsync(message: string, promise: Promise<any>) {
		const start = +new Date();
		this.hostLog(`${message}...`);
		const result = await promise;
		const end = +new Date();
		if (this.log) this.stdout(' done.');
		if (this.showTiming) this.stdout(` ${green}(${end - start}ms)${normal}\n`);
		if (this.log) this.stdout('\n');
		return result;
	}

	async getModule(
		name: string,
		progress?: ProgressSink,
		signal: AbortSignal | undefined = this.signal
	) {
		if (this.moduleCache[name]) return this.moduleCache[name];
		const existingLoad = this.moduleLoads[name];
		if (existingLoad) return await existingLoad;

		const pending = this.hostLogAsync(
			`Fetching and compiling ${name}`,
			this.fetchImpl
				? compile(name, progress, signal, this.maxAssetBytes, this.fetchImpl)
				: compile(name, progress, signal, this.maxAssetBytes)
		).then(
			(module) => {
				this.moduleCache[name] = module;
				delete this.moduleLoads[name];
				return module;
			},
			(error) => {
				delete this.moduleLoads[name];
				throw error;
			}
		);
		this.moduleLoads[name] = pending;
		return await pending;
	}

	addWorkspaceDirectories(path: string, addedDirectories = new Set<string>(), target = this.memfs) {
		const parts = normalizeWorkspacePath(path).split('/').slice(0, -1);
		let directory = '';
		for (const part of parts) {
			directory = directory ? `${directory}/${part}` : part;
			if (!addedDirectories.has(directory)) {
				target.addDirectory(directory);
				addedDirectories.add(directory);
			}
		}
	}

	addWorkspaceFiles(files: { path: string; content: string }[] = [], activePath = '') {
		const addedDirectories = new Set<string>();
		const normalizedActivePath = normalizeWorkspacePath(activePath);
		for (const file of files) {
			const safePath = normalizeWorkspacePath(file.path);
			if (!safePath || safePath === normalizedActivePath) continue;
			if (safePath.startsWith('include/') || safePath.startsWith('lib/clang/'))
				this.workspaceOverridesSystemHeaders = true;
			this.addWorkspaceDirectories(safePath, addedDirectories);
			this.memfs.addFile(safePath, sourceEncoder.encode(validatedSource(file.content)));
		}
	}

	async compile(options: any) {
		const input = normalizeWorkspacePath(options.input || 'main.cc') || 'main.cc';
		let source = options.code;
		const obj = options.obj;
		const language: ClangSourceLanguage | 'OBJCXX' =
			options.language === 'C' || options.language === 'OBJC' || options.language === 'OBJCXX'
				? options.language
				: 'CPP';
		const cpp = language === 'CPP' || language === 'OBJCXX';
		const objectiveC = language === 'OBJC' || language === 'OBJCXX';
		const compileArgs = options.compileArgs ?? options.args ?? [];
		const { languageArg, standardArg } = resolveClangLanguageArgs(language, options);
		const debugMode = resolveDebugMode(options);
		const traceDebug = debugMode === 'trace';
		const lldbDebug = debugMode === 'lldb';
		if (lldbDebug) {
			for (const argument of compileArgs) {
				if (typeof argument !== 'string') {
					throw new TypeError('LLDB compile arguments must be strings');
				}
				if (
					lldbForbiddenCompileArgs.has(argument) ||
					lldbForbiddenCompileArgPrefixes.some((prefix) => argument.startsWith(prefix))
				) {
					throw new Error(
						`LLDB compile argument ${JSON.stringify(argument)} cannot change the WAMR debug target profile`
					);
				}
			}
		}
		const opt = debugMode === 'none' ? options.opt || '2' : '0';
		if (traceDebug) {
			const lines = source.split('\n');
			let parsingBlockComment = false;
			const analysisLines = lines.map((line: string) => {
				const masked = maskDebugSyntax(line, parsingBlockComment);
				parsingBlockComment = masked.inBlockComment;
				return masked.line;
			});
			const expectsUnbracedBody = (normalized: string) => {
				if (/^(?:do|else)$/.test(normalized)) return true;
				if (!/^(?:else\s+)?(?:if|for|while)\s*\(/.test(normalized)) return false;
				const openIndex = normalized.indexOf('(');
				let parenDepth = 0;
				for (let index = openIndex; index < normalized.length; index += 1) {
					if (normalized[index] === '(') parenDepth += 1;
					if (normalized[index] === ')') {
						parenDepth -= 1;
						if (parenDepth === 0) return normalized.slice(index + 1).trim() === '';
					}
				}
				return false;
			};
			const unsafeStandaloneInstrumentationLines = new Set<number>();
			let nextSignificantLineIsUnbracedBody = false;
			let unbracedBodyContinues = false;
			for (let index = 0; index < analysisLines.length; index += 1) {
				const normalized = analysisLines[index].trim();
				if (!normalized) continue;
				const continuingUnbracedBody = unbracedBodyContinues;
				let suppressStandaloneInstrumentation = continuingUnbracedBody;
				if (continuingUnbracedBody && normalized.includes(';')) {
					unbracedBodyContinues = false;
				}
				if (nextSignificantLineIsUnbracedBody) {
					nextSignificantLineIsUnbracedBody = false;
					if (normalized !== '{') {
						suppressStandaloneInstrumentation = true;
						if (
							!normalized.includes(';') &&
							!normalized.includes('{') &&
							!expectsUnbracedBody(normalized)
						) {
							unbracedBodyContinues = true;
						}
					}
				}
				if (/^while\s*\(.*\)\s*;$/.test(normalized)) {
					suppressStandaloneInstrumentation = true;
				}
				if (suppressStandaloneInstrumentation) {
					unsafeStandaloneInstrumentationLines.add(index);
				}
				if (expectsUnbracedBody(normalized)) {
					nextSignificantLineIsUnbracedBody = true;
				}
			}
			let braceDepth = 0;
			let functionDepth = 0;
			let currentFunctionId = 0;
			let nextFunctionId = 1;
			let nextVariableSlot = 1;
			let currentFunctionVariables = new Map<
				string,
				{ slot: number; kind: 'number' | 'bool'; fromLine: number; toLine: number }
			>();
			let globalVariables = new Map<
				string,
				{ slot: number; kind: 'number' | 'bool'; fromLine: number; toLine: number }
			>();
			let currentFunctionContainers = new Map<
				string,
				{
					slot: number;
					container: 'vector' | 'set' | 'map';
					fromLine: number;
					toLine: number;
				}
			>();
			let pendingFunctionHeader:
				| {
						functionName: string;
						parameters: string;
				  }
				| undefined;
			const debugStructTypes = new Map<
				string,
				{ fields: DebugStructFieldMetadata[]; size: number }
			>();
			let structName = '';
			let structFields: Array<{ name: string; kind: DebugArrayElementKind }> = [];
			let structInBlockComment = false;
			for (const rawLine of lines) {
				let structLine = rawLine;
				if (structInBlockComment) {
					const commentEnd = structLine.indexOf('*/');
					if (commentEnd === -1) continue;
					structLine = structLine.slice(commentEnd + 2);
					structInBlockComment = false;
				}
				const commentStart = structLine.indexOf('/*');
				if (commentStart !== -1) {
					const commentEnd = structLine.indexOf('*/', commentStart + 2);
					if (commentEnd === -1) {
						structInBlockComment = true;
						structLine = structLine.slice(0, commentStart);
					} else {
						structLine =
							structLine.slice(0, commentStart) + structLine.slice(commentEnd + 2);
					}
				}
				const lineComment = structLine.indexOf('//');
				if (lineComment !== -1) structLine = structLine.slice(0, lineComment);
				const normalizedStructLine = structLine.trim();
				if (!structName) {
					const structMatch = normalizedStructLine.match(
						/^struct\s+([A-Za-z_]\w*)\s*\{$/
					);
					if (structMatch?.[1]) {
						structName = structMatch[1];
						structFields = [];
					}
					continue;
				}
				if (normalizedStructLine === '};') {
					let structOffset = 0;
					let structAlignment = 1;
					const resolvedFields: DebugStructFieldMetadata[] = [];
					for (const field of structFields) {
						const fieldSize =
							field.kind === 'double'
								? 8
								: field.kind === 'bool' || field.kind === 'char'
									? 1
									: 4;
						if (structOffset % fieldSize !== 0) {
							structOffset += fieldSize - (structOffset % fieldSize);
						}
						resolvedFields.push({
							name: field.name,
							kind: field.kind,
							offset: structOffset
						});
						structOffset += fieldSize;
						structAlignment = Math.max(structAlignment, fieldSize);
					}
					if (structOffset % structAlignment !== 0) {
						structOffset += structAlignment - (structOffset % structAlignment);
					}
					debugStructTypes.set(structName, {
						fields: resolvedFields,
						size: Math.max(structOffset, 1)
					});
					structName = '';
					structFields = [];
					continue;
				}
				const structFieldMatch = normalizedStructLine.match(
					/^(?:const\s+)?(?:(?:unsigned|signed)\s+)?(?:(?:short|long long|long)\s+)?(int|float|double|bool|char)\s+(.+);$/
				);
				if (!structFieldMatch) continue;
				for (const declaration of structFieldMatch[2].split(',')) {
					const declarator = declaration.split('=')[0]?.trim() || '';
					if (!declarator || /[*&\[]/.test(declarator)) continue;
					const name = declarator.match(/([A-Za-z_]\w*)\s*$/)?.[1];
					if (!name) continue;
					structFields.push({
						name,
						kind: structFieldMatch[1] as DebugArrayElementKind
					});
				}
			}
			this.debugVariableMetadata = {};
			this.debugGlobalMetadata = [];
			this.debugFunctionMetadata = {};
			const globalInitialization: string[] = [];
			const debugLinkage = cpp ? 'extern "C" ' : '';
			const debugDeclarations = [
				`${debugLinkage}__attribute__((import_module("env"), import_name("__wasm_idle_debug_enter"))) void __wasm_idle_debug_enter(int functionId, int line);`,
				`${debugLinkage}__attribute__((import_module("env"), import_name("__wasm_idle_debug_leave"))) void __wasm_idle_debug_leave(int functionId);`,
				`${debugLinkage}__attribute__((import_module("env"), import_name("__wasm_idle_debug_value_num"))) void __wasm_idle_debug_value_num(int functionId, int slot, double value);`,
				`${debugLinkage}__attribute__((import_module("env"), import_name("__wasm_idle_debug_value_bool"))) void __wasm_idle_debug_value_bool(int functionId, int slot, int value);`,
				`${debugLinkage}__attribute__((import_module("env"), import_name("__wasm_idle_debug_value_addr"))) void __wasm_idle_debug_value_addr(int functionId, int slot, int value);`,
				`${debugLinkage}__attribute__((import_module("env"), import_name("__wasm_idle_debug_value_text"))) void __wasm_idle_debug_value_text(int functionId, int slot, const char* ptr, int len);`,
				`${debugLinkage}__attribute__((import_module("env"), import_name("__wasm_idle_debug_line"))) void __wasm_idle_debug_line(int functionId, int line);`
			];
			const instrumented =
				cpp
					? [
							'#include <cstdio>',
							'#include <iostream>',
							'#include <map>',
							'#include <set>',
							'#include <string>',
							'#include <type_traits>',
							'#include <vector>',
							...debugDeclarations,
							'template <typename T>',
							'static inline std::string __wasm_idle_debug_format_value(const T& value) {',
							'    if constexpr (std::is_same_v<T, bool>) return value ? "true" : "false";',
							`    else if constexpr (std::is_same_v<T, char>) return std::string("'") + value + "'";`,
							'    else if constexpr (std::is_same_v<T, signed char> || std::is_same_v<T, unsigned char>) return std::to_string((int)value);',
							'    else if constexpr (std::is_integral_v<T> || std::is_floating_point_v<T>) return std::to_string(value);',
							'    else return "?";',
							'}',
							'template <typename T>',
							'static inline void __wasm_idle_debug_emit_vector(int functionId, int slot, const std::vector<T>& values) {',
							'    std::string text = "[";',
							'    int count = 0;',
							'    for (const auto& value : values) {',
							'        if (count > 0) text += ", ";',
							'        if (count >= 8) { text += "..."; break; }',
							'        text += __wasm_idle_debug_format_value(value);',
							'        count += 1;',
							'    }',
							'    text += "]";',
							'    __wasm_idle_debug_value_text(functionId, slot, text.c_str(), (int)text.size());',
							'}',
							'template <typename T>',
							'static inline void __wasm_idle_debug_emit_set(int functionId, int slot, const std::set<T>& values) {',
							'    std::string text = "{";',
							'    int count = 0;',
							'    for (const auto& value : values) {',
							'        if (count > 0) text += ", ";',
							'        if (count >= 8) { text += "..."; break; }',
							'        text += __wasm_idle_debug_format_value(value);',
							'        count += 1;',
							'    }',
							'    text += "}";',
							'    __wasm_idle_debug_value_text(functionId, slot, text.c_str(), (int)text.size());',
							'}',
							'template <typename K, typename V>',
							'static inline void __wasm_idle_debug_emit_map(int functionId, int slot, const std::map<K, V>& values) {',
							'    std::string text = "{";',
							'    int count = 0;',
							'    for (const auto& entry : values) {',
							'        if (count > 0) text += ", ";',
							'        if (count >= 8) { text += "..."; break; }',
							'        text += __wasm_idle_debug_format_value(entry.first);',
							'        text += ": ";',
							'        text += __wasm_idle_debug_format_value(entry.second);',
							'        count += 1;',
							'    }',
							'    text += "}";',
							'    __wasm_idle_debug_value_text(functionId, slot, text.c_str(), (int)text.size());',
							'}'
						]
					: ['#include <stdio.h>', ...debugDeclarations];
			// A directive belongs on its own logical line. Leave continued macros alone.
			let nextLine = 1;
			let needsLocation = true;
			for (let index = 0; index < lines.length; index += 1) {
				const line = lines[index];
				const indent = line.match(/^\s*/)?.[0] || '';
				let rewrittenLine = line;
				const analysisLine = analysisLines[index];
				const normalized = analysisLine.trim();
				const suppressStandaloneInstrumentation =
					unsafeStandaloneInstrumentationLines.has(index);
				const inFunctionBody = functionDepth > 0 && braceDepth >= functionDepth;
				const isTopLevelDeclarationContext =
					functionDepth === 0 &&
					braceDepth === 0 &&
					!normalized.includes('(') &&
					!normalized.startsWith('#');
				const controlHeaderWithoutInlineBlock =
					/^(while|if|for)\s*\(/.test(normalized) && !normalized.includes('{');
				const leadingInstrumentation: string[] = [];
				const trailingInstrumentation: string[] = [];
				const declaredContainerNames = new Set<string>();
				const globalDeclarationMatch =
					isTopLevelDeclarationContext &&
					normalized.match(
						/^(?:const\s+)?(?:(?:unsigned|signed)\s+)?(?:(?:short|long long|long)\s+)?(int|float|double|bool|char)\s+(.+);$/
					);
				if (globalDeclarationMatch) {
					const kind = globalDeclarationMatch[1] === 'bool' ? 'bool' : 'number';
					const declarations: string[] = [];
					let declarationBuffer = '';
					let declarationBraceDepth = 0;
					for (const character of globalDeclarationMatch[2]) {
						if (character === ',' && declarationBraceDepth === 0) {
							if (declarationBuffer.trim())
								declarations.push(declarationBuffer.trim());
							declarationBuffer = '';
							continue;
						}
						if (character === '{') declarationBraceDepth += 1;
						if (character === '}')
							declarationBraceDepth = Math.max(0, declarationBraceDepth - 1);
						declarationBuffer += character;
					}
					if (declarationBuffer.trim()) declarations.push(declarationBuffer.trim());
					for (const declaration of declarations) {
						const [left] = declaration.split('=');
						const declarator = left?.trim() || '';
						if (/[*&\[]/.test(declarator)) continue;
						const name = declarator.match(/([A-Za-z_]\w*)\s*$/)?.[1];
						if (!name) continue;
						const slot = nextVariableSlot++;
						globalVariables.set(name, {
							slot,
							kind,
							fromLine: index + 1,
							toLine: Number.MAX_SAFE_INTEGER
						});
						this.debugGlobalMetadata = [
							...this.debugGlobalMetadata,
							{
								slot,
								name,
								kind,
								fromLine: index + 1,
								toLine: Number.MAX_SAFE_INTEGER
							}
						];
						globalInitialization.push(
							`${kind === 'bool' ? '__wasm_idle_debug_value_bool' : '__wasm_idle_debug_value_num'}(0, ${slot}, ${name});`
						);
					}
				}
				const globalStructArrayMatch =
					isTopLevelDeclarationContext &&
					normalized.match(
						/^(?:const\s+)?([A-Za-z_]\w*)\s+([A-Za-z_]\w*)\s*\[(\d+)\]\s*(?:=.*)?;$/
					);
				if (globalStructArrayMatch) {
					const structType = debugStructTypes.get(globalStructArrayMatch[1]);
					if (structType) {
						const slot = nextVariableSlot++;
						this.debugGlobalMetadata = [
							...this.debugGlobalMetadata,
							{
								slot,
								name: globalStructArrayMatch[2],
								kind: 'array',
								length: Number(globalStructArrayMatch[3]),
								dimensions: [Number(globalStructArrayMatch[3])],
								structFields: structType.fields,
								structSize: structType.size,
								fromLine: index + 1,
								toLine: Number.MAX_SAFE_INTEGER
							}
						];
						globalInitialization.push(
							`__wasm_idle_debug_value_addr(0, ${slot}, (int)((unsigned long long)(${globalStructArrayMatch[2]})));`
						);
					}
				}
				if (
					inFunctionBody &&
					!suppressStandaloneInstrumentation &&
					normalized &&
					!normalized.startsWith('#') &&
					normalized !== '{' &&
					normalized !== '}' &&
					!normalized.startsWith('else') &&
					!normalized.startsWith('case ') &&
					normalized !== 'case' &&
					!normalized.startsWith('default') &&
					!normalized.startsWith('catch') &&
					!/^(public|private|protected)\s*:/.test(normalized) &&
					!normalized.endsWith(':') &&
					!normalized.includes(' else ')
				) {
					leadingInstrumentation.push(
						`${indent}__wasm_idle_debug_line(${currentFunctionId}, ${index + 1});`
					);
					const declarationMatch = normalized.match(
						/^(?:const\s+)?(?:(?:unsigned|signed)\s+)?(?:(?:short|long long|long)\s+)?(int|float|double|bool|char)\s+(.+);$/
					);
					const containerDeclarationMatch = normalized.match(
						/^(?:const\s+)?(?:(?:std::)?(vector|set|map))\s*<(.+)>\s+([A-Za-z_]\w*)\s*(?:=.*)?;$/
					);
					if (containerDeclarationMatch && currentFunctionId) {
						const slot = nextVariableSlot++;
						const container = containerDeclarationMatch[1] as 'vector' | 'set' | 'map';
						const name = containerDeclarationMatch[3];
						declaredContainerNames.add(name);
						currentFunctionContainers.set(name, {
							slot,
							container,
							fromLine: index + 1,
							toLine: Number.MAX_SAFE_INTEGER
						});
						this.debugVariableMetadata[currentFunctionId] = [
							...(this.debugVariableMetadata[currentFunctionId] || []),
							{
								slot,
								name,
								kind: 'text',
								fromLine: index + 1,
								toLine: Number.MAX_SAFE_INTEGER
							}
						];
						trailingInstrumentation.push(
							`${indent}__wasm_idle_debug_emit_${container}(${currentFunctionId}, ${slot}, ${name});`
						);
					}
					if (declarationMatch && currentFunctionId) {
						const kind = declarationMatch[1] === 'bool' ? 'bool' : 'number';
						const declarations: string[] = [];
						let declarationBuffer = '';
						let declarationParenDepth = 0;
						let declarationBraceDepth = 0;
						for (const character of declarationMatch[2]) {
							if (
								character === ',' &&
								declarationParenDepth === 0 &&
								declarationBraceDepth === 0
							) {
								if (declarationBuffer.trim())
									declarations.push(declarationBuffer.trim());
								declarationBuffer = '';
								continue;
							}
							if (character === '(') declarationParenDepth += 1;
							if (character === ')')
								declarationParenDepth = Math.max(0, declarationParenDepth - 1);
							if (character === '{') declarationBraceDepth += 1;
							if (character === '}')
								declarationBraceDepth = Math.max(0, declarationBraceDepth - 1);
							declarationBuffer += character;
						}
						if (declarationBuffer.trim()) declarations.push(declarationBuffer.trim());
						for (const declaration of declarations) {
							const [left] = declaration.split('=');
							const declarator = left?.trim() || '';
							const arrayDimensions: number[] = [];
							for (const match of declarator.matchAll(/\[(\d+)\]/g)) {
								arrayDimensions.push(Number(match[1]));
							}
							const arrayName = declarator.match(/([A-Za-z_]\w*)\s*(?=\[\d+\])/);
							if (arrayDimensions.length && arrayName) {
								const slot = nextVariableSlot++;
								this.debugVariableMetadata[currentFunctionId] = [
									...(this.debugVariableMetadata[currentFunctionId] || []),
									{
										slot,
										name: arrayName[1],
										kind: 'array',
										elementKind: declarationMatch[1] as DebugArrayElementKind,
										length: arrayDimensions[0],
										dimensions: arrayDimensions,
										fromLine: index + 1,
										toLine: Number.MAX_SAFE_INTEGER
									}
								];
								trailingInstrumentation.push(
									`${indent}__wasm_idle_debug_value_addr(${currentFunctionId}, ${slot}, (int)((unsigned long long)(${arrayName[1]})));`
								);
								continue;
							}
							if (/[*&]/.test(declarator)) continue;
							const name = declarator.match(/([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?$/)?.[1];
							if (!name) continue;
							if (!currentFunctionVariables.has(name)) {
								const slot = nextVariableSlot++;
								currentFunctionVariables.set(name, {
									slot,
									kind,
									fromLine: index + 1,
									toLine: Number.MAX_SAFE_INTEGER
								});
								this.debugVariableMetadata[currentFunctionId] = [
									...(this.debugVariableMetadata[currentFunctionId] || []),
									{
										slot,
										name,
										kind,
										fromLine: index + 1,
										toLine: Number.MAX_SAFE_INTEGER
									}
								];
							}
							if (declaration.includes('=')) {
								const variable = currentFunctionVariables.get(name);
								if (variable) {
									trailingInstrumentation.push(
										`${indent}${variable.kind === 'bool' ? '__wasm_idle_debug_value_bool' : '__wasm_idle_debug_value_num'}(${currentFunctionId}, ${variable.slot}, ${name});`
									);
								}
							}
						}
					}
					const forDeclarationMatch = normalized.match(
						/^for\s*\(\s*(?:const\s+)?(?:(?:unsigned|signed)\s+)?(?:(?:short|long long|long)\s+)?(int|float|double|bool|char)\s+([A-Za-z_]\w*)\s*=/
					);
					if (forDeclarationMatch && currentFunctionId) {
						const kind = forDeclarationMatch[1] === 'bool' ? 'bool' : 'number';
						const name = forDeclarationMatch[2];
						if (!currentFunctionVariables.has(name)) {
							const slot = nextVariableSlot++;
							currentFunctionVariables.set(name, {
								slot,
								kind,
								fromLine: index + 1,
								toLine: Number.MAX_SAFE_INTEGER
							});
							this.debugVariableMetadata[currentFunctionId] = [
								...(this.debugVariableMetadata[currentFunctionId] || []),
								{
									slot,
									name,
									kind,
									fromLine: index + 1,
									toLine: Number.MAX_SAFE_INTEGER
								}
							];
						}
					}
					if (!controlHeaderWithoutInlineBlock) {
						for (const [name, container] of currentFunctionContainers) {
							if (declaredContainerNames.has(name)) continue;
							const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
							if (!new RegExp(`\\b${escapedName}\\b`).test(normalized)) continue;
							trailingInstrumentation.push(
								`${indent}__wasm_idle_debug_emit_${container.container}(${currentFunctionId}, ${container.slot}, ${name});`
							);
						}
						for (const [name, variable] of currentFunctionVariables) {
							const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
							if (normalized.startsWith('for') && variable.toLine === index + 1)
								continue;
							if (
								new RegExp(`(?:^|[^\\w])(?:\\+\\+|--)\\s*${escapedName}\\b`).test(
									normalized
								) ||
								new RegExp(
									`\\b${escapedName}\\s*(?:(?:<<|>>|[+\\-*/%&|^])?=|\\+\\+|--)`
								).test(normalized) ||
								new RegExp(`&\\s*${escapedName}\\b`).test(normalized) ||
								new RegExp(
									`\\b(?:cin|std::cin)\\b[^;]*>>\\s*${escapedName}\\b`
								).test(normalized)
							) {
								trailingInstrumentation.push(
									`${indent}${variable.kind === 'bool' ? '__wasm_idle_debug_value_bool' : '__wasm_idle_debug_value_num'}(${currentFunctionId}, ${variable.slot}, ${name});`
								);
							}
						}
						for (const [name, variable] of globalVariables) {
							if (
								currentFunctionVariables.has(name) ||
								currentFunctionContainers.has(name)
							)
								continue;
							const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
							if (
								new RegExp(`(?:^|[^\\w])(?:\\+\\+|--)\\s*${escapedName}\\b`).test(
									normalized
								) ||
								new RegExp(
									`\\b${escapedName}\\s*(?:(?:<<|>>|[+\\-*/%&|^])?=|\\+\\+|--)`
								).test(normalized) ||
								new RegExp(`&\\s*${escapedName}\\b`).test(normalized) ||
								new RegExp(
									`\\b(?:cin|std::cin)\\b[^;]*>>\\s*${escapedName}\\b`
								).test(normalized)
							) {
								trailingInstrumentation.push(
									`${indent}${variable.kind === 'bool' ? '__wasm_idle_debug_value_bool' : '__wasm_idle_debug_value_num'}(0, ${variable.slot}, ${name});`
								);
							}
						}
					}
					if (/^return\b/.test(normalized))
						leadingInstrumentation.push(
							`${indent}__wasm_idle_debug_leave(${currentFunctionId});`
						);
				}
				if (functionDepth > 0 && braceDepth === functionDepth && normalized === '}') {
					leadingInstrumentation.push(
						`${indent}__wasm_idle_debug_leave(${currentFunctionId});`
					);
				}
				if (
					inFunctionBody &&
					currentFunctionId &&
					(/^(while|if)\s*\(/.test(normalized) || /^for\s*\(/.test(normalized))
				) {
					const keywordMatch = normalized.match(/^(while|if|for)\b/);
					const keyword = keywordMatch?.[1];
					const keywordIndex = line.indexOf(keyword || '');
					const openIndex = keywordIndex >= 0 ? line.indexOf('(', keywordIndex) : -1;
					if (openIndex >= 0) {
						let closeIndex = -1;
						let parenDepth = 0;
						for (let cursor = openIndex; cursor < line.length; cursor += 1) {
							const character = line[cursor];
							if (character === '(') parenDepth += 1;
							if (character === ')') {
								parenDepth -= 1;
								if (parenDepth === 0) {
									closeIndex = cursor;
									break;
								}
							}
							for (const [name, variable] of globalVariables) {
								if (
									currentFunctionVariables.has(name) ||
									currentFunctionContainers.has(name)
								)
									continue;
								const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
								if (
									!controlHeaderWithoutInlineBlock &&
									(new RegExp(
										`(?:^|[^\\w])(?:\\+\\+|--)\\s*${escapedName}\\b`
									).test(normalized) ||
										new RegExp(
											`\\b${escapedName}\\s*(?:(?:<<|>>|[+\\-*/%&|^])?=|\\+\\+|--)`
										).test(normalized) ||
										new RegExp(`&\\s*${escapedName}\\b`).test(normalized))
								) {
									trailingInstrumentation.push(
										`${indent}${variable.kind === 'bool' ? '__wasm_idle_debug_value_bool' : '__wasm_idle_debug_value_num'}(0, ${variable.slot}, ${name});`
									);
								}
							}
						}
						if (closeIndex > openIndex) {
							const conditionSource = line.slice(openIndex + 1, closeIndex);
							if (keyword === 'for') {
								const segments: string[] = [];
								let segmentBuffer = '';
								let segmentDepth = 0;
								for (const character of conditionSource) {
									if (character === ';' && segmentDepth === 0) {
										segments.push(segmentBuffer);
										segmentBuffer = '';
										continue;
									}
									if (character === '(') segmentDepth += 1;
									if (character === ')')
										segmentDepth = Math.max(0, segmentDepth - 1);
									segmentBuffer += character;
								}
								segments.push(segmentBuffer);
								if (segments.length === 3 && segments[1]?.trim()) {
									const initSource = segments[0].trim();
									const updateSource = segments[2].trim();
									const initHooks: string[] = [];
									const conditionHooks: string[] = [];
									const updateHooks: string[] = [];
									const initLooksLikeDeclaration =
										/^(?:const\s+)?(?:(?:unsigned|signed)\s+)?(?:(?:short|long long|long)\s+)?(?:int|float|double|bool|char)\b/.test(
											initSource
										);
									for (const [name, variable] of currentFunctionVariables) {
										const escapedName = name.replace(
											/[.*+?^${}()|[\]\\]/g,
											'\\$&'
										);
										const mutationPattern = new RegExp(
											`(?:^|[^\\w])(?:\\+\\+|--)\\s*${escapedName}\\b|\\b${escapedName}\\s*(?:(?:<<|>>|[+\\-*/%&|^])?=|\\+\\+|--)`
										);
										if (
											!initLooksLikeDeclaration &&
											mutationPattern.test(initSource)
										) {
											initHooks.push(
												`${variable.kind === 'bool' ? '__wasm_idle_debug_value_bool' : '__wasm_idle_debug_value_num'}(${currentFunctionId}, ${variable.slot}, ${name})`
											);
										}
										if (
											initLooksLikeDeclaration &&
											mutationPattern.test(initSource)
										) {
											conditionHooks.push(
												`${variable.kind === 'bool' ? '__wasm_idle_debug_value_bool' : '__wasm_idle_debug_value_num'}(${currentFunctionId}, ${variable.slot}, ${name})`
											);
										}
										if (mutationPattern.test(updateSource)) {
											updateHooks.push(
												`${variable.kind === 'bool' ? '__wasm_idle_debug_value_bool' : '__wasm_idle_debug_value_num'}(${currentFunctionId}, ${variable.slot}, ${name})`
											);
										}
									}
									const instrumentedInit =
										initHooks.length && initSource
											? `(${initSource}, ${initHooks.join(', ')})`
											: segments[0];
									const instrumentedUpdate =
										updateHooks.length && updateSource
											? `(${updateSource}, ${updateHooks.join(', ')})`
											: segments[2];
									rewrittenLine =
										line.slice(0, openIndex + 1) +
										`${instrumentedInit}; (${conditionHooks.length ? `${conditionHooks.join(', ')}, ` : ''}__wasm_idle_debug_line(${currentFunctionId}, ${index + 1}), (${segments[1].trim()})); ${instrumentedUpdate}` +
										line.slice(closeIndex);
								}
							} else {
								const conditionMutationHooks: string[] = [];
								if (controlHeaderWithoutInlineBlock) {
									for (const [name, variable] of currentFunctionVariables) {
										const escapedName = name.replace(
											/[.*+?^${}()|[\]\\]/g,
											'\\$&'
										);
										const mutationPattern = new RegExp(
											`(?:^|[^\\w])(?:\\+\\+|--)\\s*${escapedName}\\b|\\b${escapedName}\\s*(?:(?:<<|>>|[+\\-*/%&|^])?=|\\+\\+|--)`
										);
										if (mutationPattern.test(conditionSource)) {
											conditionMutationHooks.push(
												`${variable.kind === 'bool' ? '__wasm_idle_debug_value_bool' : '__wasm_idle_debug_value_num'}(${currentFunctionId}, ${variable.slot}, ${name})`
											);
										}
									}
									for (const [name, variable] of globalVariables) {
										if (
											currentFunctionVariables.has(name) ||
											currentFunctionContainers.has(name)
										)
											continue;
										const escapedName = name.replace(
											/[.*+?^${}()|[\]\\]/g,
											'\\$&'
										);
										const mutationPattern = new RegExp(
											`(?:^|[^\\w])(?:\\+\\+|--)\\s*${escapedName}\\b|\\b${escapedName}\\s*(?:(?:<<|>>|[+\\-*/%&|^])?=|\\+\\+|--)`
										);
										if (mutationPattern.test(conditionSource)) {
											conditionMutationHooks.push(
												`${variable.kind === 'bool' ? '__wasm_idle_debug_value_bool' : '__wasm_idle_debug_value_num'}(0, ${variable.slot}, ${name})`
											);
										}
									}
								}
								const instrumentedCondition = conditionMutationHooks.length
									? `((${conditionSource.trim()}) ? (${conditionMutationHooks.join(', ')}, 1) : (${conditionMutationHooks.join(', ')}, 0))`
									: `(${conditionSource.trim()})`;
								rewrittenLine =
									line.slice(0, openIndex + 1) +
									`(__wasm_idle_debug_line(${currentFunctionId}, ${index + 1}), ${instrumentedCondition})` +
									line.slice(closeIndex);
							}
						}
					}
				}
				instrumented.push(...leadingInstrumentation);
				if ((needsLocation || leadingInstrumentation.length) && !/\\\r?$/.test(lines[index - 1] ?? '')) {
					instrumented.push('#line ' + nextLine);
				}
				const directive = normalized.match(/^#\s*(?:line\s+)?(\d+)\b/);
				nextLine = directive ? Number(directive[1]) : nextLine + 1;
				instrumented.push(rewrittenLine);
				const endOfSourceLine = instrumented.length;
				instrumented.push(...trailingInstrumentation);
				const startsInlineFunctionBody =
					functionDepth === 0 &&
					normalized.includes('(') &&
					normalized.includes(')') &&
					normalized.includes('{') &&
					(analysisLine.match(/{/g) || []).length >
						(analysisLine.match(/}/g) || []).length &&
					!/^(if|for|while|switch|catch)\b/.test(normalized) &&
					!/^(class|struct|namespace|enum|union)\b/.test(normalized);
				const startsPendingFunctionBody =
					functionDepth === 0 && !!pendingFunctionHeader && normalized === '{';
				braceDepth += (analysisLine.match(/{/g) || []).length;
				braceDepth -= (analysisLine.match(/}/g) || []).length;
				if (startsInlineFunctionBody || startsPendingFunctionBody) {
					functionDepth = braceDepth;
					currentFunctionId = nextFunctionId++;
					let functionName = 'anonymous';
					const objectiveCMethod =
						objectiveC && startsInlineFunctionBody
							? normalized.match(/^([-+])\s*\([^)]*\)\s*([A-Za-z_]\w*)/)
							: null;
					if (startsInlineFunctionBody) {
						const beforeParen = normalized.slice(0, normalized.indexOf('(')).trim();
						functionName = beforeParen.split(/\s+/).pop() || functionName;
						if (objectiveCMethod) {
							functionName = `${objectiveCMethod[1]}${objectiveCMethod[2]}`;
						}
					} else if (pendingFunctionHeader) {
						functionName = pendingFunctionHeader.functionName || functionName;
					}
					this.debugFunctionMetadata[currentFunctionId] = functionName;
					nextVariableSlot = 1;
					currentFunctionVariables = new Map();
					currentFunctionContainers = new Map();
					instrumented.push(
						`${indent}    __wasm_idle_debug_enter(${currentFunctionId}, ${index + 1});`
					);
					if (functionName === 'main') {
						if (cpp) {
							instrumented.push(`${indent}    std::cout.setf(std::ios::unitbuf);`);
							instrumented.push(`${indent}    std::cerr.setf(std::ios::unitbuf);`);
						}
						const nullPointer = cpp ? 'nullptr' : 'NULL';
						instrumented.push(
							`${indent}    setvbuf(stdout, ${nullPointer}, _IONBF, 0);`
						);
						instrumented.push(
							`${indent}    setvbuf(stderr, ${nullPointer}, _IONBF, 0);`
						);
					}
					const parameterSource = startsInlineFunctionBody
						? objectiveCMethod
							? ''
							: normalized.slice(
									normalized.indexOf('(') + 1,
									normalized.lastIndexOf(')')
								)
						: pendingFunctionHeader?.parameters || '';
					for (const parameter of parameterSource
						.split(',')
						.map((value: string) => value.trim())
						.filter(Boolean)) {
						const cleaned = parameter.split('=')[0]?.trim() || '';
						const containerParameterMatch = cleaned.match(
							/^(?:const\s+)?(?:(?:std::)?(vector|set|map)\s*<.+>)\s*&?\s*([A-Za-z_]\w*)\s*$/
						);
						if (containerParameterMatch) {
							const slot = nextVariableSlot++;
							const container = containerParameterMatch[1] as
								'vector' | 'set' | 'map';
							const name = containerParameterMatch[2];
							currentFunctionContainers.set(name, {
								slot,
								container,
								fromLine: index + 1,
								toLine: Number.MAX_SAFE_INTEGER
							});
							this.debugVariableMetadata[currentFunctionId] = [
								...(this.debugVariableMetadata[currentFunctionId] || []),
								{
									slot,
									name,
									kind: 'text',
									fromLine: index + 1,
									toLine: Number.MAX_SAFE_INTEGER
								}
							];
							instrumented.push(
								`${indent}    __wasm_idle_debug_emit_${container}(${currentFunctionId}, ${slot}, ${name});`
							);
							continue;
						}
						const parameterArrayDimensions: number[] = [];
						for (const match of cleaned.matchAll(/\[(\d+)\]/g)) {
							parameterArrayDimensions.push(Number(match[1]));
						}
						const parameterArrayName = cleaned.match(/([A-Za-z_]\w*)\s*(?=\[\d+\])/);
						if (
							parameterArrayDimensions.length &&
							parameterArrayName &&
							/\b(int|float|double|bool|char)\b/.test(cleaned)
						) {
							const slot = nextVariableSlot++;
							this.debugVariableMetadata[currentFunctionId] = [
								...(this.debugVariableMetadata[currentFunctionId] || []),
								{
									slot,
									name: parameterArrayName[1],
									kind: 'array',
									elementKind: (cleaned.match(
										/\b(int|float|double|bool|char)\b/
									)?.[1] || 'int') as DebugArrayElementKind,
									length: parameterArrayDimensions[0],
									dimensions: parameterArrayDimensions,
									fromLine: index + 1,
									toLine: Number.MAX_SAFE_INTEGER
								}
							];
							instrumented.push(
								`${indent}    __wasm_idle_debug_value_addr(${currentFunctionId}, ${slot}, (int)((unsigned long long)(${parameterArrayName[1]})));`
							);
							continue;
						}
						if (/[*&\[]/.test(cleaned)) continue;
						const nameMatch = cleaned.match(/([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*$/);
						if (!nameMatch) continue;
						const name = nameMatch[1];
						const kind = /\bbool\b/.test(cleaned)
							? 'bool'
							: /\b(?:int|float|double|char|short|long)\b/.test(cleaned)
								? 'number'
								: '';
						if (!kind) continue;
						const slot = nextVariableSlot++;
						currentFunctionVariables.set(name, {
							slot,
							kind,
							fromLine: index + 1,
							toLine: Number.MAX_SAFE_INTEGER
						});
						this.debugVariableMetadata[currentFunctionId] = [
							...(this.debugVariableMetadata[currentFunctionId] || []),
							{
								slot,
								name,
								kind,
								fromLine: index + 1,
								toLine: Number.MAX_SAFE_INTEGER
							}
						];
						instrumented.push(
							`${indent}    ${kind === 'bool' ? '__wasm_idle_debug_value_bool' : '__wasm_idle_debug_value_num'}(${currentFunctionId}, ${slot}, ${name});`
						);
					}
					pendingFunctionHeader = undefined;
				} else if (
					functionDepth === 0 &&
					normalized.includes('(') &&
					normalized.includes(')') &&
					!normalized.includes('{') &&
					!normalized.endsWith(';') &&
					!/^(if|for|while|switch|catch)\b/.test(normalized) &&
					!/^(class|struct|namespace|enum|union)\b/.test(normalized)
				) {
					const beforeParen = normalized.slice(0, normalized.indexOf('(')).trim();
					pendingFunctionHeader = {
						functionName: beforeParen.split(/\s+/).pop() || 'anonymous',
						parameters: normalized.slice(
							normalized.indexOf('(') + 1,
							normalized.lastIndexOf(')')
						)
					};
				} else if (normalized && normalized !== '{') {
					pendingFunctionHeader = undefined;
				}
				needsLocation = instrumented.length > endOfSourceLine;
				if (functionDepth > 0 && braceDepth < functionDepth) {
					functionDepth = 0;
					currentFunctionId = 0;
					currentFunctionVariables = new Map();
					currentFunctionContainers = new Map();
				}
			}
			if (globalInitialization.length) {
				if (cpp) {
					instrumented.push('struct __wasm_idle_debug_globals_init {');
					instrumented.push('    __wasm_idle_debug_globals_init() {');
					instrumented.push(...globalInitialization.map((line) => `        ${line}`));
					instrumented.push('    }');
					instrumented.push('} __wasm_idle_debug_globals_init_instance;');
				} else {
					instrumented.push(
						'__attribute__((constructor)) static void __wasm_idle_debug_globals_init(void) {'
					);
					instrumented.push(...globalInitialization.map((line) => `    ${line}`));
					instrumented.push('}');
				}
			}
			source = instrumented.join('\n');
		} else {
			this.debugVariableMetadata = {};
			this.debugGlobalMetadata = [];
			this.debugFunctionMetadata = {};
		}
		if (typeof options.transformSource === 'function') {
			source = options.transformSource(source);
		}
		const code = validatedSource(source);

		const needsCppSysroot = language !== 'C' || hasUnknownLanguageOverride(compileArgs);
		await (needsCppSysroot ? this.ensureCppSysroot() : this.ready);
		if (input.startsWith('include/') || input.startsWith('lib/clang/'))
			this.workspaceOverridesSystemHeaders = true;
		if (!options.sourceAlreadyMounted) {
			this.addWorkspaceFiles(options.workspaceFiles, input);
			this.addWorkspaceDirectories(input);
			this.memfs.addFile(input, sourceEncoder.encode(code));
		}
		this.memfs.addFile(obj, new Uint8Array(0));
		const clang = await this.getModule(this.assetUrls.clang);
		const clangResourceDir = this.compilerConfig?.resourceDir || defaultClangResourceDir;
		const includeArgs = clangSystemIncludePaths(language, '', clangResourceDir).flatMap(
			(path) => ['-internal-isystem', path]
		);
		const cc1Args = (
			action: string,
			output: string,
			languageType: string,
			source: string,
			includePch: string[] = []
		) => [
			'-cc1',
			'-triple',
			CLANG_WASI_TARGET,
			action,
			'-disable-free',
			'-isysroot',
			'/',
			'-resource-dir',
			clangResourceDir,
			// WAMR's qualified LLDB profile excludes SIMD. Normal and trace runs
			// execute through the browser's native WebAssembly SIMD implementation.
			...(this.simdCompatibility && !lldbDebug ? clangSimdFrontendArgs() : []),
			...clangCppHeaderArgs(language),
			...includeArgs,
			...(objectiveC ? ['-I.'] : []),
			'-ferror-limit',
			'19',
			'-fcolor-diagnostics',
			...(lldbDebug ? [] : ['-O' + opt]),
			'-o',
			output,
			standardArg,
			'-x',
			languageType,
			...(objectiveC ? OBJECTIVE_C_RUNTIME_FLAGS : []),
			...includePch,
			source,
			...compileArgs,
			...(lldbDebug
				? [
						'-O0',
						'-debug-info-kind=standalone',
						'-dwarf-version=4',
						'-debugger-tuning=gdb',
						'-fdebug-compilation-dir=/workspace'
					]
				: [])
		];
		const precompiledHeaderPlan =
			language === 'CPP' &&
			!traceDebug &&
			typeof options.transformSource !== 'function' &&
			startsWithStdcppInclude(source) &&
			precompiledHeaderArgsEligible(compileArgs) &&
			!this.workspaceOverridesSystemHeaders
				? await (async () => {
						const args = cc1Args(
							'-emit-pch',
							`/${PRECOMPILED_HEADER_PATH}`,
							'c++-header',
							STDCPP_HEADER_PATH
						);
						const fingerprint = await this.getPrecompiledHeaderFingerprint();
						if (!fingerprint) return undefined;
						const key = JSON.stringify({
							format: 'clang-pch-v2',
							args,
							...fingerprint
						});
						const cache = createRuntimeGeneratedAssetCacheBackend(
							resolveRuntimeAssetCacheOptions(
								this.persistentCache,
								options.persistentCache
							)
						);
						return { key, args, cache };
					})()
				: undefined;
		if (precompiledHeaderPlan) this.precompiledHeaderPlan = precompiledHeaderPlan;
		if (options.planPrecompiledHeaderOnly) return null;
		let precompiledHeader: BrowserClangPrecompiledHeader | undefined =
			options.precompiledHeader;
		if (precompiledHeaderPlan && precompiledHeader?.key !== precompiledHeaderPlan.key) {
			const bytes = await precompiledHeaderPlan.cache
				.read(precompiledHeaderPlan.key, this.signal)
				.catch(() => undefined);
			this.signal?.throwIfAborted();
			if (bytes?.byteLength) precompiledHeader = { key: precompiledHeaderPlan.key, bytes };
		}
		if (precompiledHeaderPlan && precompiledHeader?.key === precompiledHeaderPlan.key) {
			if (this.mountedPrecompiledHeaderKey !== precompiledHeader.key) {
				this.addWorkspaceDirectories(PRECOMPILED_HEADER_PATH);
				this.memfs.addFile(PRECOMPILED_HEADER_PATH, precompiledHeader.bytes);
				this.mountedPrecompiledHeaderKey = precompiledHeader.key;
			}
			this.trace(`compile ${input} -> ${obj} with ${PRECOMPILED_HEADER_PATH}`);
			const output: string[] = [];
			let bufferedOutputBytes = 0;
			const outputEncoder = new TextEncoder();
			const stdout = this.memfs.stdout;
			this.memfs.stdout = (chunk) => {
				if (!chunk) return;
				const bytes = bufferedOutputBytes + outputEncoder.encode(chunk).byteLength;
				options.onBufferedOutput?.(bytes);
				bufferedOutputBytes = bytes;
				output.push(chunk);
			};
			let rejected = false;
			try {
				const result = await this.run(
					clang,
					true,
					'clang',
					...cc1Args('-emit-obj', obj, languageArg, input, [
						'-include-pch',
						`/${PRECOMPILED_HEADER_PATH}`
					])
				);
				this.usedPrecompiledHeader = true;
				return result;
			} catch (error) {
				rejected = precompiledHeaderErrorPattern.test(output.join(''));
				if (!rejected) {
					if (Uint8Array.from(this.memfs.getFileContents(obj)).length > 0) {
						// Same close-time stream recovery as the textual compile below.
						this.usedPrecompiledHeader = true;
						return null;
					}
					throw error;
				}
				// Fall back to the textual header below and let the caller rebuild the header.
				await precompiledHeaderPlan.cache
					.remove(precompiledHeaderPlan.key, this.signal)
					.catch(() => undefined);
				this.trace(`precompiled header rejected; compiling ${input} without it`);
				this.memfs.addFile(obj, new Uint8Array(0));
			} finally {
				this.memfs.stdout = stdout;
				if (!rejected) for (const chunk of output) stdout(chunk);
			}
		}
		// A local AST pass can deserialize system headers instead of dumping their entire AST.
		const compilerArgs = cc1Args(options.emitOperatorPreamble ? '-emit-pch' : '-emit-obj', obj, languageArg, input);
		this.trace(`compile ${input} -> ${obj}`);
		try {
			return await this.run(clang, true, 'clang', ...compilerArgs);
		} catch (error) {
			const artifact = Uint8Array.from(this.memfs.getFileContents(obj));
			if (artifact.length > 0) {
				// The WASI-hosted LLVM stream can report a close-time error after writing a valid
				// object; keep the current build moving only when this run produced the object.
				this.trace(`recover ${obj} after clang output stream exit`);
				return null;
			}
			throw error;
		}
	}

	/** Lower frontend-owned LLVM bitcode and link its WASI entry point without a C CRT. */
	async compileBitcodeArtifact(
		bitcode: Uint8Array | readonly Uint8Array[],
		options: BrowserClangBitcodeCompileOptions = {}
	): Promise<Uint8Array> {
		if (bitcodeCompilations.has(this)) {
			throw new Error(
				'Concurrent LLVM bitcode compilation on one Clang runtime is unsupported'
			);
		}
		bitcodeCompilations.add(this);
		try {
			const inputs = bitcode instanceof Uint8Array ? [bitcode] : [...bitcode];
			if (
				!inputs.length ||
				inputs.some((input) => !(input instanceof Uint8Array) || !input.byteLength)
			) {
				throw new TypeError('At least one nonempty LLVM bitcode module is required');
			}
			const memoryLimit = resolveWasmMemoryLimit(options.maxWasmMemoryBytes);
			const stackSizeBytes =
				options.stackSizeBytes === undefined ? 1024 * 1024 : options.stackSizeBytes;
			if (
				!Number.isSafeInteger(stackSizeBytes) ||
				stackSizeBytes <= 0 ||
				stackSizeBytes >= 2 ** 32 ||
				stackSizeBytes % 16 !== 0
			) {
				throw new TypeError(
					'Clang Wasm stack size must be a positive wasm32 byte count aligned to 16 bytes'
				);
			}
			if (memoryLimit !== undefined && stackSizeBytes > memoryLimit) {
				throw new RangeError('Clang Wasm stack size exceeds the Wasm memory limit');
			}
			await this.ready;
			const clang = await this.getModule(this.assetUrls.clang);
			const directory = `${internalBuildRoot}/bitcode`;
			this.memfs.addDirectory(internalBuildRoot);
			this.memfs.addDirectory(directory);
			const objects: string[] = [];
			for (const [index, input] of inputs.entries()) {
				const source = `${directory}/${index}.bc`;
				const object = `${directory}/${index}.o`;
				this.memfs.addFile(source, new Uint8Array(input));
				// Clear previous outputs before every stage so a failed command cannot publish stale bytes.
				this.memfs.addFile(object, new Uint8Array());
				await this.run(
					clang,
					this.log,
					'clang',
					'-cc1',
					'-triple',
					'wasm32-unknown-wasip1',
					'-emit-obj',
					'-x',
					'ir',
					'-O0',
					source,
					'-o',
					object
				);
				if (!this.memfs.getFileContents(object).byteLength) {
					throw new Error('Clang did not emit an object from LLVM bitcode');
				}
				objects.push(object);
			}
			const output = `${directory}/output.wasm`;
			this.memfs.addFile(output, new Uint8Array());
			const lld = await this.getModule(this.assetUrls.lld);
			const runtimeLibDir =
				this.compilerConfig?.compilerRuntimeLibDir || defaultCompilerRuntimeLibDir;
			await this.run(
				lld,
				this.log,
				'wasm-ld',
				'--export-dynamic',
				'-z',
				`stack-size=${stackSizeBytes}`,
				...objects,
				'-Llib/wasm32-wasi',
				'-lc',
				'-lm',
				`-L${runtimeLibDir}`,
				'-lclang_rt.builtins-wasm32',
				...(memoryLimit === undefined ? [] : [`--max-memory=${memoryLimit}`]),
				'-o',
				output
			);
			const bytes = Uint8Array.from(this.memfs.getFileContents(output));
			if (!bytes.byteLength)
				throw new Error('LLD did not emit a WASI module from LLVM bitcode');
			return bytes;
		} finally {
			bitcodeCompilations.delete(this);
		}
	}

	async link(
		obj: string | readonly string[],
		wasm: string,
		debugModeOrLegacyDebug: BrowserClangDebugMode | boolean = 'none',
		language: ClangSourceLanguage = 'CPP'
	) {
		const objects = typeof obj === 'string' ? [obj] : [...obj];
		if (
			objects.length === 0 ||
			objects.some((object) => typeof object !== 'string' || object.length === 0)
		) {
			throw new TypeError('At least one nonempty object file is required for linking');
		}
		const debugMode =
			typeof debugModeOrLegacyDebug === 'boolean'
				? resolveDebugMode({ debug: debugModeOrLegacyDebug })
				: resolveDebugMode({ debugMode: debugModeOrLegacyDebug });
		const stackSize = 1024 * 1024;
		const libdir = 'lib/wasm32-wasi';
		const compilerRuntimeLibDir =
			this.compilerConfig?.compilerRuntimeLibDir || defaultCompilerRuntimeLibDir;
		const crt1 = `${libdir}/crt1.o`;
		await (language === 'C' ? this.ready : this.ensureCppSysroot());
		const longDoubleLinkArgs = await this.prepareLongDoubleLinkArgs();
		const lld = await this.getModule(this.assetUrls.lld);
		this.trace(`link ${objects.join(', ')} -> ${wasm}`);
		return await this.run(
			lld,
			this.log,
			'wasm-ld',
			'--export-dynamic', // TODO required?
			...(debugMode === 'trace' ? ['--allow-undefined'] : []),
			'-z',
			`stack-size=${stackSize}`,
			`-L${libdir}/noeh`,
			`-L${libdir}`,
			crt1,
			...objects,
			// This archive replaces libc's trapping printf/scanf implementations.
			// It must precede libc so its full long double definitions win.
			...longDoubleLinkArgs,
			'-lc',
			// Keep the legacy C++ default for direct link() callers. compileLink()
			// selects C only after checking every translation unit and language override.
			...(language === 'C' ? [] : ['-lc++', '-lc++abi']),
			'-lm',
			`-L${compilerRuntimeLibDir}`,
			'-lclang_rt.builtins-wasm32',
			'-o',
			wasm
		);
	}

	async run(module: WebAssembly.Module, out: boolean, ...args: string[]) {
		return this.runWithOptions(module, out, args);
	}

	async runWithOptions(
		module: WebAssembly.Module,
		out: boolean,
		args: string[],
		environ: Record<string, string> = {},
		extraImports?: WebAssembly.Imports,
		instanceRef?: { current: WebAssembly.Instance | null }
	) {
		// Only a linked guest gets the source snapshot. Compiler and linker processes
		// still exchange their intermediate files through the toolchain filesystem.
		const files = module === this.wasm ? this.guestFiles : undefined;
		const fs = files ? this.memfs.createGuest() : this.memfs;
		if (files) {
			await fs.ready;
			const directories = new Set<string>();
			for (const { path, content } of files) {
				this.addWorkspaceDirectories(path, directories, fs);
				fs.addFile(path, sourceEncoder.encode(content));
			}
		}
		fs.out = out;
		this.hostLog(`${args.join(' ')}\n`);
		this.trace(`run ${args.join(' ')}`);
		const start = +new Date();
		const app = new App(module, fs, args[0], ...args.slice(1), {
			signal: this.signal,
			extraImports,
			suspendDebug: module === this.wasm && !!this.debugCommands,
			stdinAsync: module === this.wasm ? this.stdinAsync : undefined,
			instanceRef
		});
		app.environ = { ...app.environ, ...environ };
		app.trace = (message) => this.trace(message);
		app.isTraceEnabled = () => this.debug && this.log;
		app.debugSession = {
			commands: this.debugCommands,
			buffer: this.debugBuffer,
			interruptBuffer: this.debugInterruptBuffer,
			watchBuffer: this.debugWatchBuffer,
			watchResultBuffer: this.debugWatchResultBuffer,
			breakpoints: new Set(this.debugBreakpoints),
			breakpointVersion: 0,
			pauseOnEntry: this.debugPauseOnEntry,
			stepArmed: this.debugPauseOnEntry,
			nextLineArmed: false,
			stepOutArmed: false,
			callDepth: 0,
			stepOutDepth: 0,
			currentFunctionId: 0,
			currentLine: 0,
			resumeSkipActive: false,
			resumeSkipFunctionId: 0,
			resumeSkipLine: 0,
			nextLineFunctionId: 0,
			nextLineLine: 0,
			variableMetadata: this.debugVariableMetadata,
			globalVariableMetadata: this.debugGlobalMetadata,
			functionMetadata: this.debugFunctionMetadata,
			frames: [],
			globalValues: new Map(),
			onPause: (event) => this.onDebugEvent?.(event)
		};
		const instantiate = +new Date();
		const stillRunning = await app.run();
		const end = +new Date();
		if (this.log) this.stdout('\n');
		if (this.showTiming)
			this.stdout(`${green}(${start - instantiate}ms/${end - instantiate}ms)${normal}\n`);
		return stillRunning ? app : null;
	}

	async compileLink(code: string, options: BrowserClangRuntimeRunOptions = {}) {
		const {
			language = 'CPP',
			fileName,
			activePath,
			workspaceFiles = [],
			args = [],
			compileArgs = args,
			debugMode: requestedDebugMode,
			debug,
			breakpoints = [],
			pauseOnEntry = false,
			cppVersion,
			cVersion,
			debugBuffer,
			interruptBuffer,
			watchBuffer,
			watchResultBuffer,
			precompiledHeader
		} = options;
		const debugMode = resolveDebugMode({ debugMode: requestedDebugMode, debug });
		const normalizeRequestedPath =
			debugMode === 'lldb' ? normalizeDwarfWorkspacePath : normalizeWorkspacePath;
		const normalizedWorkspaceFiles = workspaceFiles.map((file) => ({
			...file,
			path: normalizeRequestedPath(file.path)
		}));
		const requestedInput =
			normalizeRequestedPath(activePath || '') ||
			normalizeRequestedPath(fileName || '') ||
			undefined;
		const { input, obj, wasm } = resolveBuildArtifactNames(language, requestedInput);
		const workspaceByPath = new Map<string, { path: string; content: string }>();
		for (const file of normalizedWorkspaceFiles) {
			if (!file.path) continue;
			if (file.path === internalBuildRoot || file.path.startsWith(`${internalBuildRoot}/`)) {
				throw new Error(
					`Workspace path uses reserved build namespace ${JSON.stringify(internalBuildRoot)}`
				);
			}
			workspaceByPath.set(file.path, file);
		}
		if (input === internalBuildRoot || input.startsWith(`${internalBuildRoot}/`)) {
			throw new Error(
				`Active source path uses reserved build namespace ${JSON.stringify(internalBuildRoot)}`
			);
		}
		workspaceByPath.set(input, { path: input, content: code });
		const workspaceSnapshot = [...workspaceByPath.values()].sort((left, right) =>
			left.path < right.path ? -1 : left.path > right.path ? 1 : 0
		);
		const { units: translationUnits, cOnly } = clangWorkspaceBuildSources(
			workspaceSnapshot,
			input,
			language,
			compileArgs
		);
		const linkProfile: [] | ['C'] = cOnly ? ['C'] : [];
		const traceDebug = debugMode === 'trace';
		if (traceDebug && translationUnits.length > 1) {
			throw new Error('Trace debug mode does not support multiple C/C++ translation units');
		}
		this.beginTrace(traceDebug);
		this.debugBreakpoints = new Set(traceDebug ? breakpoints : []);
		this.debugPauseOnEntry = traceDebug && pauseOnEntry;
		this.debugCommands = traceDebug ? options.debugCommands : undefined;
		this.debugBuffer = debugBuffer;
		this.debugInterruptBuffer = interruptBuffer;
		this.debugWatchBuffer = watchBuffer;
		this.debugWatchResultBuffer = watchResultBuffer;
		this.guestFiles = workspaceSnapshot;
		this.lastArtifactPath = wasm;
		const buildKey = JSON.stringify({
			code,
			input,
			wasm,
			language,
			compileArgs,
			workspaceFiles: workspaceSnapshot,
			cppVersion,
			cVersion,
			debugMode
		});
		if (this.lastBuildKey === buildKey) {
			this.trace(`reuse ${wasm}`);
			return this.wasm;
		}

		this.precompiledHeaderPlan = undefined;
		this.usedPrecompiledHeader = false;

		// Linking cannot start before source compilation completes. Start the linker download and
		// Wasm compilation now so that its cold-start cost overlaps Clang's source compilation.
		// getModule() keeps the in-flight promise, so link() later reuses this exact load.
		void this.getModule(this.assetUrls.lld).catch(() => undefined);

		if (translationUnits.length === 1) {
			await this.compile({
				input,
				code,
				obj,
				language: translationUnits[0].language,
				compileArgs,
				workspaceFiles: normalizedWorkspaceFiles,
				cppVersion,
				cVersion,
				debugMode,
				precompiledHeader,
				persistentCache: options.persistentCache
			});
			await this.link(obj, wasm, debugMode, ...linkProfile);
		} else {
			await this.ready;
			this.addWorkspaceFiles(workspaceSnapshot);
			this.memfs.addDirectory(internalBuildRoot);
			this.memfs.addDirectory(`${internalBuildRoot}/objects`);
			const objects: string[] = [];
			for (const [index, unit] of translationUnits.entries()) {
				const unitObject = `${internalBuildRoot}/objects/${index.toString().padStart(4, '0')}.o`;
				objects.push(unitObject);
				await this.compile({
					input: unit.path,
					code: unit.content,
					obj: unitObject,
					language: unit.language,
					compileArgs,
					workspaceFiles: [],
					cppVersion,
					cVersion,
					debugMode,
					precompiledHeader,
					persistentCache: options.persistentCache,
					sourceAlreadyMounted: true
				});
			}
			await this.link(objects, wasm, debugMode, ...linkProfile);
		}

		this.lastBuildKey = buildKey;
		const wasmBytes = Uint8Array.from(this.memfs.getFileContents(wasm));
		return (this.wasm = await this.hostLogAsync(
			`Compiling ${wasm}`,
			WebAssembly.compile(wasmBytes)
		));
	}

	/**
	 * Build the precompiled <bits/stdc++.h> planned by the last compile. Returns undefined when
	 * that compile could not use one or Clang could not build it.
	 */
	async buildPrecompiledHeader(): Promise<BrowserClangPrecompiledHeader | undefined> {
		const plan = this.precompiledHeaderPlan;
		if (!plan) return undefined;
		await this.ensureCppSysroot();
		this.addWorkspaceDirectories(PRECOMPILED_HEADER_PATH);
		this.memfs.addFile(PRECOMPILED_HEADER_PATH, new Uint8Array(0));
		this.mountedPrecompiledHeaderKey = '';
		const clang = await this.getModule(this.assetUrls.clang);
		this.trace(`precompile ${STDCPP_HEADER_PATH} -> ${PRECOMPILED_HEADER_PATH}`);
		try {
			await this.run(clang, false, 'clang', ...plan.args);
		} catch {
			// The WASI LLVM stream can fail at close after a complete write; keep nonempty output.
		}
		const bytes = Uint8Array.from(this.memfs.getFileContents(PRECOMPILED_HEADER_PATH));
		if (bytes.length === 0) return undefined;
		this.mountedPrecompiledHeaderKey = plan.key;
		await plan.cache?.write(plan.key, bytes, this.signal).catch(() => false);
		this.signal?.throwIfAborted();
		return { key: plan.key, bytes };
	}

	/**
	 * Build the precompiled <bits/stdc++.h> that compileLink() would use for this source without
	 * compiling it, for hosts that prepare the header in another runtime instance.
	 */
	async buildPrecompiledHeaderFor(
		code: string,
		options: BrowserClangRuntimeRunOptions = {}
	): Promise<BrowserClangPrecompiledHeader | undefined> {
		const { language = 'CPP', fileName, activePath, args = [], compileArgs = args } = options;
		const debugMode = resolveDebugMode(options);
		const normalizeRequestedPath =
			debugMode === 'lldb' ? normalizeDwarfWorkspacePath : normalizeWorkspacePath;
		const requestedInput =
			normalizeRequestedPath(activePath || '') ||
			normalizeRequestedPath(fileName || '') ||
			undefined;
		const { input, obj } = resolveBuildArtifactNames(language, requestedInput);
		this.precompiledHeaderPlan = undefined;
		await this.compile({
			input,
			code,
			obj,
			language,
			compileArgs,
			cppVersion: options.cppVersion,
			cVersion: options.cVersion,
			debugMode,
			planPrecompiledHeaderOnly: true,
			persistentCache: options.persistentCache
		});
		return this.buildPrecompiledHeader();
	}

	async compileArtifact(
		code: string,
		options: BrowserClangRuntimeRunOptions = {}
	): Promise<BrowserClangArtifact> {
		const debugMode = resolveDebugMode(options);
		const wasm = await this.compileLink(code, options);
		const bytes = Uint8Array.from(this.memfs.getFileContents(this.lastArtifactPath));
		const language = options.language || 'CPP';
		const request: BrowserClangCompileRequest = {
			code,
			language,
			fileName: options.fileName,
			activePath: options.activePath,
			workspaceFiles: options.workspaceFiles,
			compileArgs: options.compileArgs,
			cppVersion: options.cppVersion,
			cVersion: options.cVersion,
			debugMode
		};
		return {
			bytes,
			wasm,
			target: 'wasm32-wasi',
			format: 'wasi-core-wasm',
			fileName: this.lastArtifactPath,
			language,
			...(debugMode === 'trace'
				? {
						debugMetadata: {
							variableMetadata: this.debugVariableMetadata,
							globalVariableMetadata: this.debugGlobalMetadata,
							functionMetadata: this.debugFunctionMetadata
						}
					}
				: {}),
			...(debugMode === 'lldb'
				? {
						debug: await createDwarfDebugDescriptor(
							request,
							bytes,
							this.compilerConfig?.provenance
						)
					}
				: {})
		};
	}

	async compileLinkRun(code: string, options: BrowserClangRuntimeRunOptions = {}) {
		const {
			language = 'CPP',
			fileName,
			activePath,
			workspaceFiles = [],
			args = [],
			compileArgs = args,
			programArgs = [],
			breakpoints = [],
			pauseOnEntry = false,
			...buildOptions
		} = options;
		const debugMode = resolveDebugMode(options);
		if (debugMode === 'lldb') {
			throw new Error(
				'compileLinkRun() cannot execute LLDB artifacts in the browser WebAssembly engine. ' +
					'Use compileArtifact() and @wasm-idle/llvm-core/debug instead.'
			);
		}
		this.debug = debugMode === 'trace';
		const requestedInput =
			normalizeWorkspacePath(activePath || '') ||
			normalizeWorkspacePath(fileName || '') ||
			undefined;
		const { wasm } = resolveBuildArtifactNames(language, requestedInput);
		return await this.run(
			await this.compileLink(code, {
				...buildOptions,
				language,
				fileName,
				activePath,
				workspaceFiles,
				compileArgs,
				debugMode,
				breakpoints,
				pauseOnEntry
			}),
			true,
			wasm,
			...programArgs
		);
	}
}

export async function createClangCompiler(options: BrowserClangRuntimeOptions) {
	const compiler = new Clang(options);
	await compiler.ready;
	return compiler;
}

export async function preloadBrowserClangRuntime(
	options: Pick<BrowserClangRuntimeOptions, 'runtimeBaseUrl' | 'progress' | 'manifest'>
) {
	return createClangCompiler(options);
}

export { Clang };

export default Clang;
