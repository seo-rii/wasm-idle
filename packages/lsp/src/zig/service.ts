import {
	ConsoleStdout,
	Directory,
	File,
	OpenFile,
	PreopenDirectory,
	WASI,
	wasi
} from '@bjorn3/browser_wasi_shim';
import { decompressGzip, untar } from '@wasm-idle/llvm-core';
import { fetchBoundedExternalAsset } from '../external-asset.js';
import {
	positionAt,
	uriToPath,
	type LspDiagnostic,
	type LspDocument,
	type LspDocumentContext,
	type LspPosition,
	type WorkerLanguageService
} from '../lsp.js';

export type ZigLanguageServerTargetTriple = 'wasm32-wasi';

export interface ZigWorkerOptions {
	compilerUrl: string;
	stdlibUrl: string;
	targetTriple?: ZigLanguageServerTargetTriple;
	compileArgs?: string[];
}

interface ZigWorkspaceFile {
	path: string;
	content: string;
}

interface ZigCompilerDiagnostic {
	fileName?: string | null;
	lineNumber?: number;
	columnNumber?: number;
	endColumnNumber?: number;
	severity?: 'error' | 'warning' | 'other';
	message?: string;
}

interface ZigCompilerResult {
	success: boolean;
	diagnostics?: ZigCompilerDiagnostic[];
	stdout?: string;
	stderr?: string;
}

interface ZigCompilerHost {
	compile(request: {
		code: string;
		activePath: string;
		workspaceFiles: ZigWorkspaceFile[];
		targetTriple: ZigLanguageServerTargetTriple;
		compileArgs: string[];
		log: boolean;
		onProgress?: (progress: { stage?: string; completed?: number; total?: number }) => void;
	}): Promise<ZigCompilerResult>;
}

interface ZigStdlibArchiveLimits {
	maxExpandedBytes?: number;
	maxFiles?: number;
}

type LoadZigCompilerHost = (
	options: ZigWorkerOptions,
	context: LspDocumentContext
) => Promise<ZigCompilerHost>;

const DEFAULT_ZIG_STDLIB_MAX_EXPANDED_BYTES = 256 * 1024 * 1024;
const DEFAULT_ZIG_STDLIB_MAX_FILES = 32768;
const DEFAULT_ZIP_FILE_BUFFER_BYTES = 64 * 1024;

const ZIG_KEYWORDS = [
	'addrspace',
	'align',
	'allowzero',
	'and',
	'anyframe',
	'anytype',
	'asm',
	'async',
	'await',
	'break',
	'callconv',
	'catch',
	'comptime',
	'const',
	'continue',
	'defer',
	'else',
	'enum',
	'errdefer',
	'error',
	'export',
	'extern',
	'fn',
	'for',
	'if',
	'inline',
	'noalias',
	'noinline',
	'nosuspend',
	'opaque',
	'or',
	'orelse',
	'packed',
	'pub',
	'resume',
	'return',
	'struct',
	'suspend',
	'switch',
	'test',
	'threadlocal',
	'try',
	'union',
	'unreachable',
	'usingnamespace',
	'var',
	'volatile',
	'while'
] as const;

const ZIG_BUILTINS = [
	'@This',
	'@TypeOf',
	'@alignCast',
	'@as',
	'@bitCast',
	'@branchHint',
	'@cImport',
	'@compileError',
	'@compileLog',
	'@embedFile',
	'@enumFromInt',
	'@errorName',
	'@field',
	'@import',
	'@intCast',
	'@intFromEnum',
	'@intFromPtr',
	'@max',
	'@memcpy',
	'@memset',
	'@min',
	'@panic',
	'@ptrCast',
	'@sizeOf',
	'@tagName',
	'@truncate',
	'@typeInfo'
] as const;

const ZIG_TYPES = [
	'bool',
	'void',
	'noreturn',
	'type',
	'anyerror',
	'comptime_int',
	'comptime_float',
	'isize',
	'usize',
	'i8',
	'u8',
	'i16',
	'u16',
	'i32',
	'u32',
	'i64',
	'u64',
	'i128',
	'u128',
	'f16',
	'f32',
	'f64',
	'f80',
	'f128'
] as const;

const ZIG_HOVER: Record<string, string> = {
	const: 'Declares an immutable binding.',
	var: 'Declares a mutable binding.',
	comptime: 'Runs the expression or parameter evaluation at compile time.',
	defer: 'Runs a statement when leaving the current scope.',
	errdefer: 'Runs a statement when leaving the current scope with an error.',
	try: 'Propagates an error union value on failure.',
	catch: 'Handles an error union value.',
	fn: 'Declares a function.',
	struct: 'Declares a struct type.',
	union: 'Declares a union type.',
	enum: 'Declares an enum type.',
	'@import': 'Imports another Zig file or package.',
	'@This': 'Returns the innermost container type.',
	'@TypeOf': 'Returns the compile-time type of an expression.',
	'@as': 'Performs an explicit type coercion.',
	'@sizeOf': 'Returns the ABI size of a type in bytes.'
};

const normalizeWorkspacePath = (value: string, fallback = 'main.zig') => {
	const normalized = value
		.trim()
		.replaceAll('\\', '/')
		.replace(/^\/workspace\//u, '')
		.replace(/^\/+/u, '')
		.split('/')
		.filter((part) => part && part !== '.' && part !== '..')
		.join('/');
	return normalized || fallback;
};

const basename = (value: string) => {
	const normalized = normalizeWorkspacePath(value);
	const slashIndex = normalized.lastIndexOf('/');
	return slashIndex === -1 ? normalized : normalized.slice(slashIndex + 1);
};

const addFileToDirectory = (root: Directory, filePath: string, data: Uint8Array) => {
	const parts = normalizeWorkspacePath(filePath).split('/').filter(Boolean);
	let current = root;
	for (const part of parts.slice(0, -1)) {
		const next = current.contents.get(part);
		if (next instanceof Directory) {
			current = next;
			continue;
		}
		const directory = new Directory(new Map());
		current.contents.set(part, directory);
		current = directory;
	}
	current.contents.set(parts.at(-1) || 'main.zig', new File(data));
};

const diagnosticSeverity = (severity: ZigCompilerDiagnostic['severity']): 1 | 2 | 3 =>
	severity === 'warning' ? 2 : severity === 'other' ? 3 : 1;

const diagnosticFor = (diagnostic: ZigCompilerDiagnostic): LspDiagnostic => {
	const line = Math.max(0, Number(diagnostic.lineNumber || 1) - 1);
	const character = Math.max(0, Number(diagnostic.columnNumber || 1) - 1);
	const endCharacter = Math.max(
		character + 1,
		Number(diagnostic.endColumnNumber || diagnostic.columnNumber || character + 2) - 1
	);
	return {
		range: {
			start: { line, character },
			end: { line, character: endCharacter }
		},
		severity: diagnosticSeverity(diagnostic.severity),
		source: 'zig',
		message: String(diagnostic.message || 'Zig diagnostic')
	};
};

function parseZigDiagnostics(output: string): ZigCompilerDiagnostic[] {
	const diagnostics: ZigCompilerDiagnostic[] = [];
	const pattern = /(?:^|\n)([^:\n]+\.zig):(\d+):(\d+):\s*(error|warning|note):\s*([^\n]+)/gu;
	for (const match of output.matchAll(pattern)) {
		diagnostics.push({
			fileName: match[1],
			lineNumber: Number(match[2]),
			columnNumber: Number(match[3]),
			severity: match[4] === 'warning' ? 'warning' : match[4] === 'note' ? 'other' : 'error',
			message: match[5].trim()
		});
	}
	return diagnostics;
}

async function fetchBytes(
	url: string,
	stage: string,
	reportProgress: LspDocumentContext['reportProgress'],
	maxBytes?: number
) {
	return await fetchBoundedExternalAsset({
		url,
		label: stage,
		maxBytes,
		reportProgress(loaded, total) {
			reportProgress(stage, loaded, total);
		}
	});
}

class ZigStdlibArchiveBudget {
	private declaredBytes = 0;
	private expandedBytes = 0;
	private fileCount = 0;
	private readonly entries = new Map<string, 'directory' | 'file'>();
	private archiveRoot: string | null = null;

	constructor(
		private readonly maxExpandedBytes: number,
		private readonly maxFiles: number
	) {}

	addDirectory(path: string) {
		const normalized = this.normalizePath(path, true);
		const parts = normalized.split('/');
		for (let index = 1; index <= parts.length; index += 1) {
			const directoryPath = parts.slice(0, index).join('/');
			if (this.entries.get(directoryPath) === 'file') {
				throw new Error(`Zig standard library archive path collision: ${normalized}`);
			}
			this.entries.set(directoryPath, 'directory');
		}
	}

	startFile(path: string, declaredBytes?: number) {
		const normalized = this.normalizePath(path, false);
		if (this.entries.has(normalized)) {
			throw new Error(`Zig standard library archive repeats path: ${normalized}`);
		}
		const parts = normalized.split('/');
		for (let index = 1; index < parts.length; index += 1) {
			const parent = parts.slice(0, index).join('/');
			if (this.entries.get(parent) === 'file') {
				throw new Error(`Zig standard library archive path collision: ${normalized}`);
			}
		}
		const nextFileCount = this.fileCount + 1;
		if (nextFileCount > this.maxFiles) {
			throw new Error(`Zig standard library archive exceeds the ${this.maxFiles} file limit`);
		}
		if (
			declaredBytes !== undefined &&
			(!Number.isSafeInteger(declaredBytes) || declaredBytes < 0)
		) {
			throw new Error(`Zig standard library archive has an invalid size for ${normalized}`);
		}
		const nextDeclaredBytes = this.declaredBytes + (declaredBytes ?? 0);
		if (nextDeclaredBytes > this.maxExpandedBytes) {
			throw new Error(
				`Zig standard library archive exceeds the ${this.maxExpandedBytes} byte expanded-size limit`
			);
		}
		for (let index = 1; index < parts.length; index += 1) {
			const parent = parts.slice(0, index).join('/');
			if (!this.entries.has(parent)) this.entries.set(parent, 'directory');
		}
		this.entries.set(normalized, 'file');
		this.fileCount = nextFileCount;
		this.declaredBytes = nextDeclaredBytes;
		return normalized;
	}

	addExpandedBytes(byteLength: number) {
		const nextExpandedBytes = this.expandedBytes + byteLength;
		if (nextExpandedBytes > this.maxExpandedBytes) {
			throw new Error(
				`Zig standard library archive exceeds the ${this.maxExpandedBytes} byte expanded-size limit`
			);
		}
		this.expandedBytes = nextExpandedBytes;
	}

	private normalizePath(path: string, directory: boolean) {
		const candidate = directory ? path.replace(/\/+$/u, '') : path;
		if (
			!candidate ||
			candidate.includes('\\') ||
			candidate.includes('\0') ||
			candidate.startsWith('/') ||
			/%2f|%5c/iu.test(candidate)
		) {
			throw new Error(`Zig standard library archive has an unsafe path: ${path}`);
		}
		const parts = candidate.split('/');
		if (parts.some((part) => !part || part === '.' || part === '..')) {
			throw new Error(`Zig standard library archive has an unsafe path: ${path}`);
		}
		const normalized = parts.join('/');
		if (parts[0] !== 'lib' && parts[0] !== 'std') {
			throw new Error(`Zig standard library archive path is outside lib/ or std/: ${path}`);
		}
		if (this.archiveRoot && this.archiveRoot !== parts[0]) {
			throw new Error('Zig standard library archive must use a single lib/ or std/ root');
		}
		this.archiveRoot = parts[0];
		if (!directory && parts.length === 1) {
			throw new Error(`Zig standard library archive has an unsafe file path: ${path}`);
		}
		return normalized;
	}
}

export async function loadZigLibDirectory(
	source: Uint8Array,
	assetUrl: string,
	limits: ZigStdlibArchiveLimits = {}
) {
	const maxExpandedBytes = limits.maxExpandedBytes ?? DEFAULT_ZIG_STDLIB_MAX_EXPANDED_BYTES;
	const maxFiles = limits.maxFiles ?? DEFAULT_ZIG_STDLIB_MAX_FILES;
	if (!Number.isSafeInteger(maxExpandedBytes) || maxExpandedBytes <= 0) {
		throw new TypeError(
			'Zig standard library maxExpandedBytes must be a positive safe integer'
		);
	}
	if (!Number.isSafeInteger(maxFiles) || maxFiles <= 0) {
		throw new TypeError('Zig standard library maxFiles must be a positive safe integer');
	}
	const root = new Directory(new Map());
	const budget = new ZigStdlibArchiveBudget(maxExpandedBytes, maxFiles);
	if (source.byteLength >= 2 && source[0] === 0x50 && source[1] === 0x4b) {
		const { Unzip, UnzipInflate } = await import('fflate');
		let archiveError: unknown;
		const unzip = new Unzip((file) => {
			const stopFile = (error: unknown) => {
				archiveError ??= error;
				try {
					file.terminate();
				} catch {
					// Preserve the archive validation or decompression error.
				}
			};
			if (archiveError) {
				stopFile(archiveError);
				return;
			}
			if (file.name.endsWith('/')) {
				try {
					budget.addDirectory(file.name);
				} catch (error) {
					stopFile(error);
				}
				return;
			}
			let normalizedPath: string;
			try {
				normalizedPath = budget.startFile(file.name, file.originalSize);
			} catch (error) {
				stopFile(error);
				return;
			}
			let contents = new Uint8Array(
				Math.min(
					maxExpandedBytes,
					file.originalSize ?? DEFAULT_ZIP_FILE_BUFFER_BYTES,
					DEFAULT_ZIP_FILE_BUFFER_BYTES
				)
			);
			let length = 0;
			file.ondata = (error, data, final) => {
				if (error) {
					stopFile(error);
					return;
				}
				if (archiveError) return;
				const nextLength = length + data.byteLength;
				try {
					budget.addExpandedBytes(data.byteLength);
				} catch (budgetError) {
					stopFile(budgetError);
					return;
				}
				if (nextLength > contents.byteLength) {
					const nextCapacity = Math.min(
						maxExpandedBytes,
						Math.max(nextLength, Math.max(1, contents.byteLength * 2))
					);
					const grown = new Uint8Array(nextCapacity);
					grown.set(contents.subarray(0, length));
					contents = grown;
				}
				contents.set(data, length);
				length = nextLength;
				if (!final) return;
				if (file.originalSize !== undefined && length !== file.originalSize) {
					stopFile(
						new Error(
							`Zig standard library archive size mismatch for ${normalizedPath}: expected ${file.originalSize}, received ${length}`
						)
					);
					return;
				}
				addFileToDirectory(root, normalizedPath, contents.slice(0, length));
			};
			file.start();
		});
		unzip.register(UnzipInflate);
		unzip.push(source, true);
		if (archiveError) throw archiveError;
	} else {
		untar(await decompressGzip(source, assetUrl, maxExpandedBytes), {
			addDirectory(directoryPath) {
				budget.addDirectory(directoryPath);
			},
			addFile(filePath, contents) {
				const normalizedPath = budget.startFile(filePath, contents.byteLength);
				budget.addExpandedBytes(contents.byteLength);
				addFileToDirectory(root, normalizedPath, contents);
			}
		});
	}
	const libDirectory = root.contents.get('lib');
	if (libDirectory instanceof Directory) {
		if (!(libDirectory.contents.get('std') instanceof Directory)) {
			throw new Error('Zig library archive must contain lib/std/');
		}
		return libDirectory;
	}
	if (!(root.contents.get('std') instanceof Directory)) {
		throw new Error('Zig standard library archive must contain lib/std/ or std/');
	}
	// Legacy std-only bundles are already a valid /lib tree.
	return root;
}

// std.Io first attempts positional I/O, then switches to streaming on ESPIPE.
// The base shim returns NOTSUP, which Zig reports as an unexpected I/O error.
class ZigStdout extends ConsoleStdout {
	fd_pwrite(_data: Uint8Array, _offset: bigint) {
		return { ret: wasi.ERRNO_SPIPE, nwritten: 0 };
	}

	fd_seek(_offset: bigint, _whence: number) {
		return { ret: wasi.ERRNO_SPIPE, offset: 0n };
	}

	fd_tell() {
		return { ret: wasi.ERRNO_SPIPE, offset: 0n };
	}
}

const instantiateResult = (
	result: WebAssembly.Instance | WebAssembly.WebAssemblyInstantiatedSource
) => (result instanceof WebAssembly.Instance ? result : result.instance);

async function loadDefaultZigCompilerHost(
	options: ZigWorkerOptions,
	context: LspDocumentContext
): Promise<ZigCompilerHost> {
	const [compilerBytes, stdlibBytes] = await Promise.all([
		fetchBytes(options.compilerUrl, 'load-zig-compiler', context.reportProgress),
		fetchBytes(
			options.stdlibUrl,
			'load-zig-stdlib',
			context.reportProgress,
			DEFAULT_ZIG_STDLIB_MAX_EXPANDED_BYTES
		)
	]);
	const [compilerModule, libDirectory] = await Promise.all([
		WebAssembly.compile(compilerBytes),
		loadZigLibDirectory(stdlibBytes, options.stdlibUrl)
	]);

	return {
		async compile(request) {
			const encoder = new TextEncoder();
			const decoder = new TextDecoder();
			const root = new Directory(new Map());
			for (const file of request.workspaceFiles) {
				addFileToDirectory(root, file.path, encoder.encode(file.content));
			}
			addFileToDirectory(root, request.activePath, encoder.encode(request.code));
			let compilerOutput = '';
			const writeOutput = (chunk: Uint8Array) => {
				compilerOutput += decoder.decode(chunk, { stream: true });
			};
			const outputFd = new ZigStdout(writeOutput);
			const errorFd = new ZigStdout(writeOutput);
			const zigWasi = new WASI(
				[
					'zigc.wasm',
					'build-exe',
					request.activePath,
					'-target',
					request.targetTriple,
					'-fno-llvm',
					'-fno-lld',
					'-O',
					'fast',
					'-femit-bin=output.wasm',
					...request.compileArgs
				],
				['ZIG_LOCAL_CACHE_DIR=.zig-cache/local'],
				[
					new OpenFile(new File([])),
					outputFd,
					errorFd,
					new PreopenDirectory('.', root.contents),
					new PreopenDirectory('/lib', libDirectory.contents),
					new PreopenDirectory('/cache', new Map())
				],
				{ debug: false }
			);
			request.onProgress?.({ stage: 'zig-diagnostics' });
			const instance = instantiateResult(
				await WebAssembly.instantiate(compilerModule, {
					wasi_snapshot_preview1: zigWasi.wasiImport
				})
			);
			const exitCode = Number(
				zigWasi.start(
					instance as { exports: { memory: WebAssembly.Memory; _start: () => unknown } }
				) || 0
			);
			compilerOutput += decoder.decode();
			return {
				success: exitCode === 0,
				diagnostics: parseZigDiagnostics(compilerOutput),
				stdout: compilerOutput,
				stderr: compilerOutput
			};
		}
	};
}

const wordAt = (text: string, position: LspPosition) => {
	const line = text.split('\n')[position.line] || '';
	const character = Math.max(0, Math.min(position.character, line.length));
	return (
		(line.slice(0, character).match(/@?[A-Za-z_][A-Za-z0-9_]*$/u)?.[0] || '') +
		(line.slice(character).match(/^[A-Za-z0-9_]*/u)?.[0] || '')
	);
};

export function createZigWorkerService(
	loadCompilerHost: LoadZigCompilerHost = loadDefaultZigCompilerHost
): WorkerLanguageService {
	let compiler: ZigCompilerHost | null = null;
	let targetTriple: ZigLanguageServerTargetTriple = 'wasm32-wasi';
	let compileArgs: string[] = [];
	let lastKey = '';
	let lastDiagnostics: LspDiagnostic[] = [];

	const collectWorkspaceFiles = (document: LspDocument, context: LspDocumentContext) => {
		const activePath = normalizeWorkspacePath(uriToPath(document.uri));
		const files = new Map<string, string>();
		for (const nextDocument of context.documents.values()) {
			const path = normalizeWorkspacePath(uriToPath(nextDocument.uri));
			files.set(path, path === activePath ? document.text : nextDocument.text);
		}
		files.set(activePath, document.text);
		return {
			activePath,
			workspaceFiles: Array.from(files, ([path, content]) => ({ path, content })).sort(
				(a, b) => a.path.localeCompare(b.path)
			)
		};
	};

	const isCurrentDocumentDiagnostic = (diagnostic: ZigCompilerDiagnostic, activePath: string) => {
		if (!diagnostic.fileName) return true;
		const normalized = normalizeWorkspacePath(diagnostic.fileName);
		return normalized === activePath || basename(normalized) === basename(activePath);
	};

	return {
		name: 'wasm-idle-zig-lsp',
		diagnosticDelay: 900,
		capabilities: {
			completionProvider: { triggerCharacters: ['.', '@'] },
			hoverProvider: true
		},
		async initialize(options, context) {
			const config = (options || {}) as ZigWorkerOptions;
			if (!config.compilerUrl || !config.stdlibUrl) {
				throw new Error('Zig language server requires compilerUrl and stdlibUrl');
			}
			targetTriple = config.targetTriple || targetTriple;
			compileArgs = config.compileArgs || [];
			context.reportProgress('load-zig-compiler');
			compiler = await loadCompilerHost(
				{
					...config,
					targetTriple,
					compileArgs
				},
				context
			);
		},
		async diagnostics(document, context) {
			if (!compiler || !document.text.trim()) return [];
			const { activePath, workspaceFiles } = collectWorkspaceFiles(document, context);
			const key = JSON.stringify({ targetTriple, compileArgs, activePath, workspaceFiles });
			if (key === lastKey) return lastDiagnostics;
			context.reportProgress('zig-diagnostics');
			const result = await compiler.compile({
				code: document.text,
				activePath,
				workspaceFiles,
				targetTriple,
				compileArgs,
				log: false,
				onProgress(progress) {
					context.reportProgress(
						progress.stage || 'zig-diagnostics',
						progress.completed,
						progress.total
					);
				}
			});
			const diagnostics = (result.diagnostics || [])
				.filter((diagnostic) => isCurrentDocumentDiagnostic(diagnostic, activePath))
				.map(diagnosticFor);
			lastKey = key;
			lastDiagnostics =
				diagnostics.length || result.success
					? diagnostics
					: [
							{
								range: {
									start: positionAt(document.text, 0),
									end: positionAt(
										document.text,
										Math.min(document.text.length, 1)
									)
								},
								severity: 1,
								source: 'zig',
								message: result.stderr || result.stdout || 'Zig compilation failed'
							}
						];
			return lastDiagnostics;
		},
		completion() {
			return {
				isIncomplete: false,
				items: [
					...ZIG_KEYWORDS.map((label) => ({ label, kind: 14 })),
					...ZIG_TYPES.map((label) => ({ label, kind: 25 })),
					...ZIG_BUILTINS.map((label) => ({
						label,
						kind: 3,
						detail: ZIG_HOVER[label] || 'Zig builtin function'
					}))
				]
			};
		},
		hover(document, position) {
			const word = wordAt(document.text, position);
			const description = ZIG_HOVER[word];
			if (typeof description !== 'string') return null;
			return {
				contents: {
					kind: 'markdown',
					value: `\`${word}\`\n\n${description}`
				}
			};
		}
	};
}
