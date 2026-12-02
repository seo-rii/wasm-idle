import { Buffer } from 'buffer';
import { transformSync, type Options as SwcTypeScriptOptions } from '@swc/wasm-typescript';
import { executionParameterNames } from './execution-parameters.js';
import { GuestSyntaxError, parseGuestBody } from './guest-syntax.js';
import { compileCoffeeScript } from './coffeescript-compiler.js';
import { coffeeScriptPosition, type CoffeeScriptSourceMap } from './coffeescript-source-map.js';

export type BrowserTypeScriptLanguage = 'javascript' | 'typescript' | 'coffeescript';
export type BrowserTypeScriptDiagnosticSeverity = 'error' | 'warning' | 'other';

export interface BrowserTypeScriptDiagnostic {
	fileName?: string | null;
	lineNumber: number;
	columnNumber?: number;
	endColumnNumber?: number;
	severity: BrowserTypeScriptDiagnosticSeverity;
	message: string;
}

export interface BrowserTypeScriptCompileRequest {
	code: string;
	language?: BrowserTypeScriptLanguage;
	fileName?: string;
	compilerOptions?: Partial<SwcTypeScriptOptions>;
	log?: boolean;
}

export interface BrowserTypeScriptArtifact {
	javascript: string;
	source: string;
	language: BrowserTypeScriptLanguage;
	fileName: string;
	/** Private loader parameter used by lowered imports when the guest binds require. */
	importRequireParameter?: string;
	isModule?: boolean;
	importPrologueLines?: number;
	coffeeScriptSourceMap?: CoffeeScriptSourceMap;
}

export interface BrowserTypeScriptCompileResult {
	success: boolean;
	artifact?: BrowserTypeScriptArtifact;
	diagnostics: BrowserTypeScriptDiagnostic[];
	stdout: string;
	stderr: string;
}

export interface BrowserTypeScriptCompiler {
	compile(request: BrowserTypeScriptCompileRequest): Promise<BrowserTypeScriptCompileResult>;
}

export type BrowserTypeScriptCompilerFactory = () => Promise<BrowserTypeScriptCompiler>;

export interface BrowserTypeScriptVirtualFile {
	path: string;
	content: string | Uint8Array;
}

export interface BrowserTypeScriptExecutionOptions {
	args?: string[];
	env?: Record<string, string>;
	onReady?: () => void;
	stdin?: () => string | null;
	stdout?: (chunk: string) => void;
	stderr?: (chunk: string) => void;
	files?: BrowserTypeScriptVirtualFile[];
	activePath?: string;
}

export interface BrowserTypeScriptExecutionResult {
	exitCode: number | null;
	stdout: string;
	stderr: string;
}

class ProcessExit extends Error {
	constructor(readonly code: number) {
		super(`Process exited with code ${code}`);
	}
}

function normalizeLanguage(language: BrowserTypeScriptLanguage | undefined, fileName = '') {
	if (language) return language;
	if (/\.(?:coffee|litcoffee)$/iu.test(fileName)) return 'coffeescript';
	return fileName.toLowerCase().endsWith('.ts') ? 'typescript' : 'javascript';
}

function defaultFileName(language: BrowserTypeScriptLanguage) {
	return language === 'coffeescript'
		? 'main.coffee'
		: language === 'typescript'
			? 'main.ts'
			: 'main.js';
}

const NODE_BUILTIN_SPECIFIERS = new Set([
	'buffer',
	'fs',
	'node:buffer',
	'node:fs',
	'node:path',
	'node:process',
	'path',
	'process'
]);

function createDiagnostic(
	message: string,
	fileName: string,
	lineNumber = 1,
	columnNumber?: number
): BrowserTypeScriptDiagnostic {
	const diagnostic: BrowserTypeScriptDiagnostic = {
		fileName,
		lineNumber,
		severity: 'error',
		message
	};
	if (columnNumber !== undefined) diagnostic.columnNumber = columnNumber;
	return diagnostic;
}

function rewriteNodeBuiltinImports(
	code: string,
	fileName: string
): {
	javascript: string;
	diagnostic: BrowserTypeScriptDiagnostic | undefined;
	importRequireParameter?: string;
	isModule?: boolean;
	importPrologueLines?: number;
} {
	// Parse the native async body while accepting the builtin imports that this
	// runner lowers. Source ranges leave comments, strings and templates untouched.
	if (code.startsWith('#!')) code = '//' + code.slice(2);
	const parsed = parseGuestBody(code);
	let javascript = '';
	const imports: string[] = [];
	const requireParameter = parsed.statements.some((node) => node.type === 'ImportDeclaration')
		? executionParameterNames(code, ['require'], parsed)[0]!
		: 'require';
	let offset = 0;
	for (const node of parsed.statements) {
		const start = node.start - parsed.offset;
		const end = node.end - parsed.offset;
		if (node.type === 'ImportDeclaration') {
			const specifier = String(node.source.value);
			if (NODE_BUILTIN_SPECIFIERS.has(specifier)) {
				const requireCall = `${requireParameter}(${JSON.stringify(specifier)})`;
				const statements = node.specifiers.map((binding) => {
					if (binding.type === 'ImportNamespaceSpecifier')
						return `const ${binding.local.name} = ${requireParameter}.namespace(${JSON.stringify(specifier)});`;
					if (binding.type !== 'ImportSpecifier') {
						return `const ${binding.local.name} = ${requireCall};`;
					}
					const imported =
						binding.imported.type === 'Identifier'
							? binding.imported.name
							: binding.imported.value;
					return `const ${binding.local.name} = ${requireParameter}.binding(${JSON.stringify(specifier)}, ${JSON.stringify(imported)});`;
				});
				javascript += code.slice(offset, start);
				imports.push(...(statements.length ? statements : [`${requireCall};`]));
				// Preserve UTF-16 columns and all original line terminators. A statement
				// boundary prevents expressions on either side from joining through ASI.
				javascript += ';' + code.slice(start + 1, end).replace(/[^\r\n\u2028\u2029]/g, ' ');
				offset = end;
				continue;
			}
		}
		if (node.type === 'ImportDeclaration' || node.type.startsWith('Export')) {
			return {
				javascript: code,
				diagnostic: createDiagnostic(
					'Only Node builtin imports are supported in this browser runner. Use require(...) or import from fs/path/process/buffer.',
					fileName,
					node.loc!.start.line - parsed.lineOffset,
					node.loc!.start.column + 1
				)
			};
		}
	}
	javascript += code.slice(offset);
	// Imported modules execute in strict mode, so a hoisted binding prologue
	// may precede the guest's original directives without changing semantics.
	const prologue = imports.length ? imports.join(' ') + '\n' : '';
	javascript = prologue + javascript;
	return {
		javascript,
		diagnostic: undefined,
		...(prologue ? { importPrologueLines: (prologue.match(/\r\n|[\n\r\u2028\u2029]/g) ?? []).length } : {}),
		isModule: imports.length > 0 || /\.m[jt]s$/iu.test(fileName),
		...(requireParameter !== 'require' ? { importRequireParameter: requireParameter } : {})
	};
}

// SWC reports display columns, including tab and wide-character expansion.
// Ask this same compiler how it measures a prefix on the uncommon error path,
// so its Unicode width tables and editor UTF-16 offsets cannot drift apart.
function swcEditorColumns(line: string, columns: number[]): number[] {
	if (/^[\x20-\x7e]*$/u.test(line)) return columns;
	const boundaries = [0];
	for (const character of line) boundaries.push(boundaries[boundaries.length - 1]! + character.length);
	const measured = new Map<number, number>([[0, 0]]);
	const widthAt = (offset: number) => {
		const cached = measured.get(offset);
		if (cached !== undefined) return cached;
		// Neutralize only the block comment delimiters; both have width one.
		const prefix = line.slice(0, offset).replace(/[/*]/gu, 'x');
		try {
			transformSync('/*' + prefix + '*/:', { mode: 'strip-only' });
		} catch (probe) {
			const column = (probe as { startColumn?: number }).startColumn;
			if (typeof column === 'number') {
				const width = column - 4;
				measured.set(offset, width);
				return width;
			}
		}
		return offset;
	};
	return columns.map((column) => {
		let low = 0;
		let high = boundaries.length;
		while (low + 1 < high) {
			const mid = Math.floor((low + high) / 2);
			if (widthAt(boundaries[mid]!) <= column) low = mid;
			else high = mid;
		}
		return boundaries[low]!;
	});
}

function normalizeSwcError(error: unknown, fileName: string, source: string) {
	const diagnostic = error as {
		message?: unknown;
		startLine?: unknown;
		startColumn?: unknown;
		endLine?: unknown;
		endColumn?: unknown;
	} | null;
	const message = typeof diagnostic?.message === 'string' ? diagnostic.message : String(error);
	if (typeof diagnostic?.startLine === 'number' && typeof diagnostic.startColumn === 'number') {
		const columns = [diagnostic.startColumn];
		if (diagnostic.endLine === diagnostic.startLine && typeof diagnostic.endColumn === 'number')
			columns.push(diagnostic.endColumn);
		const line = source.split(/\r\n|[\r\n\u2028\u2029]/u)[diagnostic.startLine - 1];
		const [start, end] = line === undefined ? columns : swcEditorColumns(line, columns);
		const result = createDiagnostic(message, fileName, diagnostic.startLine, start! + 1);
		if (end !== undefined) result.endColumnNumber = end + 1;
		return result;
	}
	if (error instanceof GuestSyntaxError) {
		return createDiagnostic(message, fileName, error.loc.line, error.loc.column + 1);
	}
	const location = (error as { location?: { first_line?: number; first_column?: number } })
		?.location;
	if (location && typeof location.first_line === 'number') {
		return createDiagnostic(
			message,
			fileName,
			location.first_line + 1,
			(location.first_column ?? 0) + 1
		);
	}
	return createDiagnostic(message, fileName);
}

export async function compileTypeScript(
	request: BrowserTypeScriptCompileRequest
): Promise<BrowserTypeScriptCompileResult> {
	const language = normalizeLanguage(request.language, request.fileName);
	const fileName = request.fileName || defaultFileName(language);
	try {
		const coffee = language === 'coffeescript' ? compileCoffeeScript(request.code, fileName) : undefined;
		const stripped =
			language === 'typescript'
				? transformSync(request.code, {
						filename: fileName,
						mode: 'strip-only',
						module: true,
						sourceMap: false,
						...request.compilerOptions,
						transform: {
							noEmptyExport: true,
							...request.compilerOptions?.transform
						}
					}).code
				: (coffee?.js ?? request.code);
		const {
			javascript,
			isModule,
			importPrologueLines,
			importRequireParameter,
			diagnostic: unsupportedModuleSyntax
		} = rewriteNodeBuiltinImports(stripped, fileName);
		const diagnostics = unsupportedModuleSyntax ? [unsupportedModuleSyntax] : [];
		const success = diagnostics.length === 0;
		const result: BrowserTypeScriptCompileResult = {
			success,
			diagnostics,
			stdout: '',
			stderr: success ? '' : diagnostics.map((diagnostic) => diagnostic.message).join('\n')
		};
		if (success) {
			result.artifact = {
				javascript,
				source: request.code,
				...(coffee ? {coffeeScriptSourceMap:coffee.mappings} : {}),
				...(isModule ? { isModule: true } : {}),
				...(importPrologueLines ? { importPrologueLines } : {}),
				...(importRequireParameter ? { importRequireParameter } : {}),
				language,
				fileName
			};
		}
		return result;
	} catch (error) {
		const diagnostics = [normalizeSwcError(error, fileName, request.code)];
		return {
			success: false,
			diagnostics,
			stdout: '',
			stderr: diagnostics.map((diagnostic) => diagnostic.message).join('\n')
		};
	}
}

function requirePathString(value: unknown): asserts value is string {
	if (typeof value !== 'string')
		throw Object.assign(new TypeError('Path must be a string'), { code: 'ERR_INVALID_ARG_TYPE' });
}

function normalizePath(value: string) {
	requirePathString(value);
	const normalized = value;
	const absolute = normalized.startsWith('/');
	const parts: string[] = [];
	for (const part of normalized.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') {
			if (parts.length && parts.at(-1) !== '..') parts.pop();
			else if (!absolute) parts.push('..');
			continue;
		}
		parts.push(part);
	}
	const result = `${absolute ? '/' : ''}${parts.join('/')}` || (absolute ? '/' : '.');
	return result !== '/' && normalized.endsWith('/') ? result + '/' : result;
}

function dirname(value: string) {
	requirePathString(value);
	if (!value) return '.';
	const trimmed = value.replace(/\/+$/u, '');
	const index = trimmed.lastIndexOf('/');
	if (index < 1) return value.startsWith('/') ? '/' : '.';
	if (index === 1 && value.startsWith('//')) return '//';
	return trimmed.slice(0, index);
}

function basename(value: string, suffix?: string) {
	requirePathString(value);
	if (suffix !== undefined) requirePathString(suffix);
	const trimmed = value.replace(/\/+$/u, '');
	if (!trimmed && suffix && value !== suffix) return value;
	const base = trimmed.slice(trimmed.lastIndexOf('/') + 1);
	if (suffix && base.endsWith(suffix) && (base !== suffix || value === suffix))
		return base.slice(0, -suffix.length);
	return base;
}

function extname(value: string) {
	const base = basename(value);
	const index = base.lastIndexOf('.');
	return index <= 0 || base === '..' ? '' : base.slice(index);
}

function resolvePath(...values: string[]) {
	let result = '/';
	for (const value of values) {
		requirePathString(value);
		if (!value) continue;
		if (value.startsWith('/')) result = value;
		else result = `${result}/${value}`;
	}
	return normalizePath(result).replace(/\/$/u, '') || '/';
}

function joinPath(...values: string[]) {
	values.forEach(requirePathString);
	return normalizePath(values.filter(Boolean).join('/'));
}

type EncodingOption<Flag = string> =
	| BufferEncoding
	| {
			encoding?: BufferEncoding | null;
			flag?: Flag;
	  }
	| null
	| undefined;

function resolveEncoding(option: EncodingOption<string | number>): BufferEncoding | null {
	const encoding = typeof option === 'string' ? option : option?.encoding ?? null;
	if (encoding !== null && !Buffer.isEncoding(encoding))
		throw Object.assign(new TypeError('Unknown encoding: ' + encoding), { code: 'ERR_INVALID_ARG_VALUE' });
	return encoding;
}

type FilePath = string | number | URL | Uint8Array;

// Valid UTF-8 never decodes to an unpaired surrogate.
function bytePath(bytes: Uint8Array) {
	let result = '';
	const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
	for (let i = 0; i < bytes.length;) {
		const first = bytes[i]!;
		const length = first < 128 ? 1 : first < 224 ? 2 : first < 240 ? 3 : 4;
		try {
			result += decoder.decode(bytes.subarray(i, i + length));
			i += length;
		} catch {
			result += String.fromCharCode(0xdc00 + first);
			i++;
		}
	}
	return result;
}

function toFileString(value: FilePath) {
	if (value === '') throw makeNodeError('ENOENT', 'open', value);
	if (typeof value === 'number') return String(value);
	if (value instanceof URL) {
		if (value.protocol !== 'file:') throw new TypeError('Expected a file: URL');
		if (value.hostname || /%(?:2f|5c)/iu.test(value.pathname))
			throw new TypeError('Invalid local file URL');
		return decodeURIComponent(value.pathname);
	}
	if (typeof value === 'string') return /[\uD800-\uDFFF]/u.test(value) ? Buffer.from(value).toString('utf8') : value;
	if (ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]')
		return bytePath(value);
	throw Object.assign(new TypeError('Expected a file path string, Buffer, or file URL'), {
		code: 'ERR_INVALID_ARG_TYPE'
	});
}

function makeNodeError(code: string, syscall: string, path: string): Error & { code: string } {
	const error = new Error(`${code}: ${syscall}, '${path}'`) as Error & { code: string };
	const errno: Record<string, number> = {
		ENOENT: -2, EBADF: -9, EEXIST: -17, ENOTDIR: -20, EISDIR: -21, EINVAL: -22
	};
	return Object.assign(error, { code, syscall, path }, errno[code] === undefined ? {} : { errno: errno[code] });
}

function createVirtualFileMap(files: BrowserTypeScriptVirtualFile[] = []) {
	const map = new Map<string, string | Uint8Array>();
	for (const file of files) {
		map.set(resolvePath('/', file.path), file.content);
	}
	return map;
}

function encodeFileResult(value: string | Uint8Array, encoding: BufferEncoding | null) {
	const bytes = typeof value === 'string' ? Buffer.from(value) : Buffer.from(value);
	return encoding ? bytes.toString(encoding) : bytes;
}

interface GuestRuntimeOptions extends BrowserTypeScriptExecutionOptions {
	writeFileOutput(fd: number, bytes: Uint8Array): void;
}

function createFsModule(options: GuestRuntimeOptions) {
	const files = createVirtualFileMap(options.files);
	const directories = new Set(['/']);
	for (const file of files.keys()) {
		let parent = dirname(file);
		while (!directories.has(parent)) {
			directories.add(parent);
			parent = dirname(parent);
		}
	}
	let stdinRemainder = '';
	let stdinReachedEof = false;

	function readStdinChunk() {
		if (!options.stdin || stdinReachedEof) return null;
		const chunk = options.stdin();
		if (chunk == null) {
			stdinReachedEof = true;
			return null;
		}
		return chunk;
	}

	function readAllStdin() {
		let result = stdinRemainder;
		stdinRemainder = '';
		for (;;) {
			const chunk = readStdinChunk();
			if (chunk == null) break;
			result += chunk;
		}
		return result;
	}

	function readStdinLine() {
		for (;;) {
			const newlineIndex = stdinRemainder.indexOf('\n');
			if (newlineIndex !== -1) {
				const rawLine = stdinRemainder.slice(0, newlineIndex);
				stdinRemainder = stdinRemainder.slice(newlineIndex + 1);
				return rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
			}
			const chunk = readStdinChunk();
			if (chunk == null) {
				const line = stdinRemainder;
				stdinRemainder = '';
				return line;
			}
			stdinRemainder += chunk;
		}
	}

	function isStdin(pathLike: FilePath) {
		const path = toFileString(pathLike);
		return pathLike === 0 || path === '/dev/stdin' || path === 'dev/stdin';
	}

	function lookupPath(rawPath: string, syscall: string) {
		if (!rawPath) throw makeNodeError('ENOENT', syscall, rawPath);
		const parts = rawPath.split('/');
		let current = '/';
		for (const part of parts) {
			if (!directories.has(current))
				throw makeNodeError(files.has(current) ? 'ENOTDIR' : 'ENOENT', syscall, rawPath);
			if (part === '..') current = dirname(current);
			else if (part && part !== '.')
				current = current === '/' ? '/' + part : current + '/' + part;
		}
		return current;
	}

	function lookup(pathLike: FilePath) {
		const rawPath = toFileString(pathLike);
		if (isStdin(pathLike)) return readAllStdin();
		if (typeof pathLike === 'number') throw makeNodeError('EBADF', 'read', rawPath);
		const normalized = lookupPath(rawPath, 'open');
		if (files.has(normalized)) return files.get(normalized)!;
		if (directories.has(normalized)) throw makeNodeError('EISDIR', 'read', rawPath);
		throw makeNodeError('ENOENT', 'open', rawPath);
	}

	// These are the open(2) flag values exposed by Node on Linux.
	const openFlags = {
		O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_EXCL: 128,
		O_TRUNC: 512, O_APPEND: 1024, O_DIRECTORY: 65536
	};

	function readFileSync(pathLike: FilePath, encodingOption?: EncodingOption<string | number>) {
		const encoding = resolveEncoding(encodingOption);
		const flag = typeof encodingOption === 'object' ? encodingOption?.flag ?? 'r' : 'r';
		let bits: number;
		if (typeof flag === 'number') {
			if (!Number.isInteger(flag) || flag < -0x80000000 || flag > 0x7fffffff)
				throw Object.assign(new RangeError('File flag must be a signed 32-bit integer'), { code: 'ERR_OUT_OF_RANGE' });
			bits = flag;
		} else {
			if (typeof flag !== 'string' || !/^(?:rs?|sr|wx?|xw|a[xs]?|[xs]a)\+?$/.test(flag))
				throw makeNodeError('ERR_INVALID_ARG_VALUE', 'open', toFileString(pathLike));
			bits = flag.includes('+') ? openFlags.O_RDWR : flag.includes('r') ? openFlags.O_RDONLY : openFlags.O_WRONLY;
			if (flag.includes('w')) bits |= openFlags.O_CREAT | openFlags.O_TRUNC;
			if (flag.includes('a')) bits |= openFlags.O_CREAT | openFlags.O_APPEND;
			if (flag.includes('x')) bits |= openFlags.O_EXCL;
		}
		// An already-open descriptor retains its original access mode.
		if (typeof pathLike !== 'number' && bits !== openFlags.O_RDONLY) {
			const rawPath = toFileString(pathLike);
			const stdin = isStdin(pathLike);
			const path = stdin ? '/dev/stdin' : lookupPath(rawPath, 'open');
			const directory = !stdin && directories.has(path);
			const exists = stdin || directory || files.has(path);
			const access = bits & 3;
			const create = (bits & openFlags.O_CREAT) !== 0;
			if (create && (bits & openFlags.O_DIRECTORY)) throw makeNodeError('EINVAL', 'open', rawPath);
			if (exists && create && (bits & openFlags.O_EXCL)) throw makeNodeError('EEXIST', 'open', rawPath);
			if (!exists && !create) throw makeNodeError('ENOENT', 'open', rawPath);
			if (!directory && (bits & openFlags.O_DIRECTORY)) throw makeNodeError('ENOTDIR', 'open', rawPath);
			if (directory && (create || access || (bits & openFlags.O_TRUNC)))
				throw makeNodeError('EISDIR', 'open', rawPath);
			if (!stdin && (!exists || (bits & openFlags.O_TRUNC))) writeFileSync(pathLike, '');
			if (access === openFlags.O_WRONLY || access === 3) throw makeNodeError('EBADF', 'read', rawPath);
		}
		return encodeFileResult(lookup(pathLike), encoding);
	}

	function readLineSync(pathLike: FilePath = 0) {
		const rawPath = toFileString(pathLike);
		if (!isStdin(pathLike)) {
			throw makeNodeError('EINVAL', 'read', rawPath);
		}
		return readStdinLine();
	}

	function fileBytes(data: string | ArrayBufferView, option?: EncodingOption) {
		const encoding = resolveEncoding(option);
		if (typeof data === 'string') return Buffer.from(data, encoding ?? 'utf8');
		if (!ArrayBuffer.isView(data)) {
			throw Object.assign(
				new TypeError('File data must be a string or an ArrayBuffer view'),
				{
					code: 'ERR_INVALID_ARG_TYPE'
				}
			);
		}
		return Buffer.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
	}

	function writeFileSync(
		pathLike: FilePath,
		data: string | ArrayBufferView,
		encodingOption?: EncodingOption
	) {
		const rawPath = toFileString(pathLike);
		if (typeof pathLike === 'number') {
			if (pathLike !== 1 && pathLike !== 2) throw makeNodeError('EBADF', 'write', rawPath);
			const bytes = fileBytes(data, encodingOption);
			options.writeFileOutput(pathLike, bytes);
			return;
		}
		const path = rawPath;
		const parts = path.split('/').filter(Boolean);
		const name = parts.pop();
		let parent = '/';
		// A component must exist as a directory even when followed by "..".
		for (const part of parts) {
			if (part === '..') parent = dirname(parent);
			else if (part !== '.') parent = parent === '/' ? '/' + part : parent + '/' + part;
			if (!directories.has(parent)) {
				throw makeNodeError(files.has(parent) ? 'ENOTDIR' : 'ENOENT', 'open', rawPath);
			}
		}
		if (!name || name === '.' || name === '..' || path.endsWith('/')) {
			throw makeNodeError('EISDIR', 'open', rawPath);
		}
		const normalized = parent === '/' ? '/' + name : parent + '/' + name;
		if (directories.has(normalized)) throw makeNodeError('EISDIR', 'open', rawPath);
		const flag = typeof encodingOption === 'object' ? (encodingOption?.flag ?? 'w') : 'w';
		const previous = files.get(normalized);
		if (!/^(?:w[x]?|a[xs]?|[x]?[wa]|sa|r[s]?|sr)\+?$/.test(flag)) {
			throw makeNodeError('ERR_INVALID_ARG_VALUE', 'open', rawPath);
		}
		if (previous !== undefined && flag.includes('x'))
			throw makeNodeError('EEXIST', 'open', rawPath);
		if (flag.includes('r') && previous === undefined)
			throw makeNodeError('ENOENT', 'open', rawPath);
		if (flag.includes('r') && !flag.includes('+'))
			throw makeNodeError('EBADF', 'write', rawPath);
		const bytes = fileBytes(data, encodingOption);
		const existing =
			previous === undefined ? undefined : (encodeFileResult(previous, null) as Buffer);
		if (existing && flag.includes('a')) files.set(normalized, Buffer.concat([existing, bytes]));
		else if (existing && flag.includes('r'))
			files.set(normalized, Buffer.concat([bytes, existing.subarray(bytes.length)]));
		else files.set(normalized, bytes);
	}

	function existsSync(pathLike: FilePath) {
		if (typeof pathLike === 'number') return false;
		try {
			if (isStdin(pathLike)) return true;
			const normalized = lookupPath(toFileString(pathLike), 'access');
			return directories.has(normalized) || files.has(normalized);
		} catch {
			return false;
		}
	}

	type StatOptions = { bigint?: boolean; throwIfNoEntry?: boolean };
	function statSync(pathLike: FilePath, options?: StatOptions) {
		if (typeof pathLike === 'number' && pathLike !== 0)
			throw Object.assign(new TypeError('stat requires a file path'), { code: 'ERR_INVALID_ARG_TYPE' });
		const stdin = isStdin(pathLike);
		let path: string;
		try {
			path = stdin ? '/dev/stdin' : lookupPath(toFileString(pathLike), 'stat');
			if (!stdin && !directories.has(path) && !files.has(path))
				throw makeNodeError('ENOENT', 'stat', toFileString(pathLike));
		} catch (error) {
			if (options?.throwIfNoEntry === false && (error as { code?: string }).code === 'ENOENT')
				return undefined;
			throw error;
		}
		const directory = !stdin && directories.has(path);
		const content = files.get(path) ?? '';
		const size = typeof content === 'string' ? Buffer.byteLength(content) : content.byteLength;
		return {
			isFile: () => !directory && !stdin,
			isDirectory: () => directory,
			isSymbolicLink: () => false,
			size: options?.bigint ? BigInt(size) : size
		};
	}

	type DirectoryEncoding = BufferEncoding | 'buffer';
	type DirectoryOptions = DirectoryEncoding | {
		encoding?: DirectoryEncoding | null; withFileTypes?: boolean; recursive?: boolean
	};
	function readdirSync(pathLike: FilePath, options?: DirectoryOptions) {
		const rawPath = toFileString(pathLike);
		if (typeof pathLike === 'number')
			throw Object.assign(new TypeError('Directory paths must be strings or URLs'), {
				code: 'ERR_INVALID_ARG_TYPE'
			});
		const normalized = lookupPath(rawPath, 'scandir');
		const prefix = normalized === '/' ? '/' : `${normalized.replace(/\/$/, '')}/`;
		if (!directories.has(normalized)) {
			throw makeNodeError(files.has(normalized) ? 'ENOTDIR' : 'ENOENT', 'scandir', rawPath);
		}
		const encoding = typeof options === 'string' ? options : options?.encoding ?? 'utf8';
		if (encoding !== 'buffer' && !Buffer.isEncoding(encoding))
			throw makeNodeError('ERR_INVALID_ARG_VALUE', 'scandir', rawPath);
		const recursive = typeof options === 'object' && options?.recursive;
		const typed = typeof options === 'object' && options?.withFileTypes;
		const names = new Set<string>();
		for (const entry of [...directories, ...files.keys()]) {
			if (!entry.startsWith(prefix)) continue;
			const relative = entry.slice(prefix.length);
			if (relative && (recursive || !relative.includes('/'))) names.add(relative);
		}
		return [...names].sort().map((relative) => {
			const directory = directories.has(prefix + relative);
			const rawName = typed ? basename(relative) : relative;
			// Surrogate-escaped bytes originated in non-UTF-8 Buffer filenames.
			const bytes = /[\uDC80-\uDCFF]/u.test(rawName)
				? Buffer.concat(Array.from(rawName, c => {
					const point = c.codePointAt(0)!;
					return point >= 0xdc80 && point <= 0xdcff ? Buffer.from([point - 0xdc00]) : Buffer.from(c);
				}))
				: Buffer.from(rawName);
			const name = encoding === 'buffer' ? bytes : bytes.toString(encoding);
			if (!typed) return name;
			const parent = dirname(relative);
			return {
				name,
				parentPath: parent === '.' ? rawPath : joinPath(rawPath, parent),
				isFile: () => !directory,
				isDirectory: () => directory,
				isSymbolicLink: () => false,
				isBlockDevice: () => false,
				isCharacterDevice: () => false,
				isFIFO: () => false,
				isSocket: () => false
			};
		});
	}

	const promises = {
		stat: async (pathLike: FilePath, options?: StatOptions) => statSync(pathLike, options),
		readFile: async (pathLike: FilePath, encodingOption?: EncodingOption<string | number>) =>
			readFileSync(pathLike, encodingOption),
		writeFile: async (
			pathLike: FilePath,
			data: string | ArrayBufferView,
			encodingOption?: EncodingOption
		) => writeFileSync(pathLike, data, encodingOption),
		readdir: async (pathLike: FilePath, options?: DirectoryOptions) =>
			readdirSync(pathLike, options)
	};

	return {
		constants: {
			...openFlags,
			F_OK: 0,
			R_OK: 4,
			W_OK: 2,
			X_OK: 1
		},
		existsSync,
		promises,
		readFileSync,
		readLineSync,
		readdirSync,
		statSync,
		writeFileSync
	};
}

function inspectValue(value: unknown): string {
	return inspectConsoleValue(value, new Set());
}

function inspectConsoleValue(value: unknown, seen: Set<unknown>): string {
	if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value);
	if (typeof value === 'symbol') return String(value);
	if (value instanceof Map || value instanceof Set) {
		if (seen.has(value)) return '[Circular]';
		seen.add(value);
		const item = (entry: unknown) => typeof entry === 'string'
			? "'" + entry.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'"
			: inspectConsoleValue(entry, seen);
		const entries = value instanceof Map
			? Array.from(value, ([key, val]) => item(key) + ' => ' + item(val))
			: Array.from(value, item);
		seen.delete(value);
		return (value instanceof Map ? 'Map' : 'Set') + '(' + value.size + ') {' +
			(entries.length ? ' ' + entries.join(', ') + ' ' : '') + '}';
	}
	if (typeof value === 'string') return value;
	if (typeof value === 'bigint') return `${value}n`;
	if (value instanceof Error) return value.stack || value.message;
	if (typeof value === 'undefined') return 'undefined';
	try {
		const ancestors: object[] = [];
		return JSON.stringify(value, function (_key, item) {
			if (typeof item === 'bigint') return `${item}n`;
			if (!item || typeof item !== 'object') return item;
			while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop();
			if (ancestors.includes(item)) return '[Circular]';
			ancestors.push(item);
			return item;
		});
	} catch {
		return String(value);
	}
}

let circularJsonMessage: string | undefined;

function formatJson(value: unknown): string {
	try {
		return String(JSON.stringify(value));
	} catch (error) {
		if (!(error instanceof TypeError)) throw error;
		// Engines use different messages for cycles. Compare the native first
		// line so unrelated errors thrown by a guest's toJSON still propagate.
		if (circularJsonMessage === undefined) {
			const cycle: unknown[] = [];
			cycle.push(cycle);
			try {
				JSON.stringify(cycle);
			} catch (nativeError) {
				if (nativeError instanceof TypeError) {
					circularJsonMessage = nativeError.message.split('\n', 1)[0];
				}
			}
		}
		if (error.message.split('\n', 1)[0] === circularJsonMessage) return '[Circular]';
		throw error;
	}
}

function formatConsoleArgs(args: unknown[]) {
	if (!args.length) return '';
	if (args.length === 1 && typeof args[0] === 'string') return args[0];
	if (typeof args[0] !== 'string') return args.map(inspectValue).join(' ');
	let index = 1;
	const first = args[0].replace(/%[csdifoOj%]/g, (match) => {
		if (match === '%%') return '%';
		if (index >= args.length) return match;
		const value = args[index++];
		if (match === '%c') return '';
		if (match === '%d' || match === '%i' || match === '%f') {
			if (match !== '%f' && typeof value === 'bigint') return `${value}n`;
			let number: number;
			if (match === '%i') number = parseInt(String(value));
			else if (match === '%f') number = parseFloat(String(value));
			else number = typeof value === 'symbol' ? NaN : Number(value);
			return Object.is(number, -0) ? '-0' : String(number);
		}
		if (match === '%j') return formatJson(value);
		return inspectValue(value);
	});
	return [first, ...args.slice(index).map(inspectValue)].join(' ');
}

function createConsole(stdout: (chunk: string) => void, stderr: (chunk: string) => void) {
	const writeLine = (write: (chunk: string) => void, args: unknown[]) => {
		write(`${formatConsoleArgs(args)}\n`);
	};
	return {
		log: (...args: unknown[]) => writeLine(stdout, args),
		info: (...args: unknown[]) => writeLine(stdout, args),
		warn: (...args: unknown[]) => writeLine(stderr, args),
		error: (...args: unknown[]) => writeLine(stderr, args)
	};
}

// An exit unwinds guest handlers without entering their catch or finally bodies.
// Wrapping the middle of a continuous optional chain makes later accesses
// unconditional. Keep the native chain (including its argument evaluation).
function hasOptionalReceiver(value: unknown): boolean {
	while (value && typeof value === 'object') {
		const node = value as { type?: string; optional?: boolean; object?: unknown; callee?: unknown };
		if (node.optional) return true;
		if (node.type === 'MemberExpression') value = node.object;
		else if (node.type === 'CallExpression') value = node.callee;
		else break;
	}
	return false;
}

function addExitGuards(code: string) {
	if (!/\bexit\b/u.test(code)) return { code, parameter: '' };
	let parsed: ReturnType<typeof parseGuestBody>;
	try {
		parsed = parseGuestBody(code);
	} catch {
		return { code, parameter: '' };
	} // Native execution still handles supported guest syntax.
	const { statements, offset } = parsed;
	const edits: { at: number; open?: boolean; text: (parameter: string) => string }[] = [];
	const names = new Set<string>();
	const pending: unknown[] = [statements];
	while (pending.length) {
		const value = pending.pop();
		if (!value || typeof value !== 'object') continue;
		const node = value as {
			type?: string;
			name?: string;
			handler?: { body: { start: number } };
			finalizer?: { start: number };
			start: number;
			end: number;
			callee?: {
				type: string;
				start: number;
				end: number;
				object?: { type: string; start: number; end: number };
				name?: string;
				computed?: boolean;
				property?: { type?: string; name?: string; value?: unknown };
			};
			arguments?: { type: string; start: number; end: number }[];
		};
		if (node.type === 'Identifier' && node.name) names.add(node.name);
		if (node.type === 'TryStatement') {
			for (const block of [node.handler?.body, node.finalizer]) {
				if (block) edits.push({ at: block.start + 1 - offset, text: (p) => p + '();' });
			}
		}
		if (node.type === 'AwaitExpression') {
			edits.push({ at: node.start - offset, open: true, text: (p) => p + '.resume(' });
			edits.push({ at: node.end - offset, text: () => ')' });
		}
		if (node.type === 'CallExpression' && node.callee) {
			const callee = node.callee;
			const name =
				callee.type === 'Identifier'
					? callee.name
					: callee.computed
						? callee.property?.value
						: callee.property?.name;
			if (
				typeof name === 'string' &&
				[
					'then',
					'catch',
					'finally',
					'setTimeout',
					'setInterval',
					'queueMicrotask'
				].includes(name)
			) {
				if (
					callee.type === 'MemberExpression' &&
					callee.object &&
					callee.object.type !== 'Super' &&
					callee.property?.type !== 'PrivateIdentifier' &&
					!hasOptionalReceiver(callee.object)
				) {
					edits.push({
						at: callee.object.start - offset,
						open: true,
						text: (p) => p + '.receiver('
					});
					edits.push({
						at: callee.object.end - offset,
						text: () => ',' + JSON.stringify(name) + ')'
					});
				} else if (callee.type === 'Identifier') {
					edits.push({
						at: callee.start - offset,
						open: true,
						text: (p) => p + '.scheduled('
					});
					edits.push({ at: callee.end - offset, text: () => ')' });
				}
			}
		}
		for (const child of Object.values(value)) pending.push(child);
	}
	if (!edits.length) return { code, parameter: '' };
	let parameter = '__wasmCheckExit';
	while (names.has(parameter) || code.includes(parameter)) parameter += '_';
	// Outer wrappers must open first and close last when nodes have identical bounds.
	const ordered = edits
		.map((edit, order) => ({ ...edit, order }))
		.sort(
			(a, b) =>
				b.at - a.at ||
				Number(Boolean(b.open)) - Number(Boolean(a.open)) ||
				(a.open ? b.order - a.order : a.order - b.order)
		);
	for (const edit of ordered) {
		code = code.slice(0, edit.at) + edit.text(parameter) + code.slice(edit.at);
	}
	return { code, parameter };
}

function createRequire(options: GuestRuntimeOptions, requestExit: (code: number) => never) {
	const fsModule = createFsModule(options);
	const pathModule = {
		basename,
		dirname,
		extname,
		join: joinPath,
		normalize: normalizePath,
		resolve: resolvePath,
		sep: '/',
		delimiter: ':'
	};
	let exitCode: number | undefined;
	const processModule = {
		argv: ['node', options.activePath || 'main.js', ...(options.args || [])],
		env: new Proxy(
			{ ...options.env },
			{
				defineProperty(target, key, descriptor) {
					if (!('value' in descriptor) || !descriptor.configurable || !descriptor.enumerable || !descriptor.writable)
						throw Object.assign(new TypeError('Environment variables require configurable, writable, enumerable data properties'),
							{ code: 'ERR_INVALID_OBJECT_DEFINE_PROPERTY' });
					if (typeof key === 'symbol' || typeof descriptor.value === 'symbol')
						throw new TypeError('Cannot convert a Symbol value to a string');
					return Reflect.defineProperty(target, key, { ...descriptor, value: String(descriptor.value) });
				},
				set(target, key, value) {
					if (typeof key === 'symbol' || typeof value === 'symbol')
						throw new TypeError('Cannot convert a Symbol value to a string');
					return Reflect.defineProperty(target, key, {
						value: String(value),
						configurable: true,
						enumerable: true,
						writable: true
					});
				}
			}
		),
		get exitCode(): number | undefined {
			return exitCode;
		},
		set exitCode(value: unknown) {
			if (value == null) {
				exitCode = undefined;
				return;
			}
			const number = typeof value === 'string' && value !== '' ? Number(value) : value;
			if (typeof number !== 'number' || (typeof value === 'string' && Number.isNaN(number))) {
				throw Object.assign(new TypeError('exitCode must be an integer'), {
					code: 'ERR_INVALID_ARG_TYPE'
				});
			}
			if (!Number.isSafeInteger(number)) {
				throw Object.assign(new RangeError('exitCode must be a safe integer'), {
					code: 'ERR_OUT_OF_RANGE'
				});
			}
			exitCode = number | 0;
		},
		exit(code?: number): never {
			if (code != null) processModule.exitCode = code;
			return requestExit(processModule.exitCode ?? 0);
		},
		cwd: () => '/',
		platform: 'browser',
		browser: true
	};
	const bufferModule = { Buffer };
	const modules: Record<string, unknown> = {
		buffer: bufferModule,
		'node:buffer': bufferModule,
		fs: fsModule,
		'node:fs': fsModule,
		path: pathModule,
		'node:path': pathModule,
		process: processModule,
		'node:process': processModule
	};

	const namespaces = new Map<object, Record<string, unknown>>();
	function requireBuiltin(specifier: string) {
		if (Object.hasOwn(modules, specifier)) return modules[specifier] as Record<string, unknown>;
		throw makeNodeError('MODULE_NOT_FOUND', 'require', specifier);
	}
	requireBuiltin.namespace = (specifier: string) => {
		const exports = requireBuiltin(specifier);
		let namespace = namespaces.get(exports);
		if (!namespace) {
			namespace = Object.create(null) as Record<string, unknown>;
			for (const key of Object.keys(exports))
				Object.defineProperty(namespace, key, { enumerable: true, get: () => exports[key] });
			Object.defineProperty(namespace, 'default', { enumerable: true, value: exports });
			Object.defineProperty(namespace, Symbol.toStringTag, { value: 'Module' });
			Object.preventExtensions(namespace);
			namespaces.set(exports, namespace);
		}
		return namespace;
	};
	requireBuiltin.binding = (specifier: string, key: string) => {
		const namespace = requireBuiltin.namespace(specifier);
		if (!Object.hasOwn(namespace, key))
			throw new SyntaxError(`The requested module '${specifier}' does not provide an export named '${key}'`);
		return namespace[key];
	};
	return {
		require: requireBuiltin,
		processModule
	};
}

export async function executeBrowserTypeScriptArtifact(
	artifact: BrowserTypeScriptArtifact,
	options: BrowserTypeScriptExecutionOptions = {}
): Promise<BrowserTypeScriptExecutionResult> {
	const termination: { request?: ProcessExit } = {};
	let signalExit!: () => void;
	const exited = new Promise<void>((resolve) => {
		signalExit = resolve;
	});
	let stdout = '';
	let stderr = '';
	const decoders = {
		stdout: new TextDecoder('utf-8', { ignoreBOM: true }),
		stderr: new TextDecoder('utf-8', { ignoreBOM: true })
	};
	const append = (stream: 'stdout' | 'stderr', text: string) => {
		if (!text || termination.request) return;
		if (stream === 'stdout') stdout += text;
		else stderr += text;
		options[stream]?.(text);
	};
	const writeStdout = (text: string) => append('stdout', decoders.stdout.decode() + text);
	const writeStderr = (text: string) => append('stderr', decoders.stderr.decode() + text);
	const writeFileOutput = (fd: number, bytes: Uint8Array) => {
		if (termination.request) return;
		const stream = fd === 1 ? 'stdout' : 'stderr';
		append(stream, decoders[stream].decode(bytes, { stream: true }));
	};
	const finish = (exitCode: number) => {
		writeStdout('');
		writeStderr('');
		return { exitCode: exitCode & 0xff, stdout, stderr };
	};
	const localConsole = createConsole(writeStdout, writeStderr);
	const checkExit = () => {
		if (termination.request) throw termination.request;
	};
	checkExit.resume = (value: unknown) => {
		checkExit();
		return value;
	};
	const wrapCallback = (value: unknown) => {
		if (typeof value !== 'function') return value;
		function propagate(error: unknown) {
			if (!termination.request || error !== termination.request) throw error;
		}
		return function (this: unknown, ...args: unknown[]) {
			if (termination.request) return;
			try {
				const result = Reflect.apply(value, this, args);
				return result instanceof Promise ? result.catch(propagate) : result;
			} catch (error) {
				propagate(error);
			}
		};
	};
	const callbackCounts = new Map<Function, number>([
		[Promise.prototype.then, 2],
		[Promise.prototype.catch, 1],
		[Promise.prototype.finally, 1],
		[globalThis.setTimeout, 1],
		[globalThis.setInterval, 1],
		[globalThis.queueMicrotask, 1]
	]);
	checkExit.scheduled = (fn: unknown, receiver?: unknown) => {
		if (typeof fn !== 'function') return fn;
		const count = callbackCounts.get(fn) ?? 0;
		return (...args: unknown[]) => {
			for (let index = 0; index < count && index < args.length; index++) {
				args[index] = wrapCallback(args[index]);
			}
			return Reflect.apply(fn, receiver, args);
		};
	};
	checkExit.receiver = (receiver: Record<string, unknown> | null | undefined, name: string) => {
		if (receiver == null) return receiver;
		return { [name]: checkExit.scheduled(receiver[name], receiver) };
	};
	const { require, processModule } = createRequire(
		{
			...options,
			writeFileOutput,
			stdout: writeStdout,
			stderr: writeStderr,
			stdin: () => (termination.request ? null : (options.stdin?.() ?? null))
		},
		(code) => {
			if (!termination.request) {
				writeStdout('');
				writeStderr('');
				termination.request = new ProcessExit(code);
				signalExit();
			}
			throw termination.request;
		}
	);
	const module = { exports: {} };
	const dirnameValue = dirname(options.activePath || artifact.fileName);
	const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
		...args: string[]
	) => (...values: unknown[]) => Promise<unknown>;

	try {
		const injectedParameters = [
			artifact.importRequireParameter ?? 'require',
			'module',
			'exports',
			'process',
			'console',
			'Buffer',
			'__filename',
			'__dirname'
		];
		const guarded = addExitGuards(artifact.javascript);
		if (guarded.parameter) injectedParameters.push(guarded.parameter);
		const body = `${artifact.isModule ? '"use strict";\n' : ''}${guarded.code}\n//# sourceURL=${artifact.fileName}`;
		let execute: (...values: unknown[]) => Promise<unknown>;
		try {
			// Keep the native fast path and grammar for programs whose bindings
			// already work. Only lexical redeclarations need parameter renaming.
			execute = new AsyncFunction(...injectedParameters, body);
		} catch (error) {
			if (!(error instanceof SyntaxError)) throw error;
			execute = new AsyncFunction(
				...executionParameterNames(artifact.javascript, injectedParameters),
				body
			);
		}
		options.onReady?.();
		const execution = execute.call(
			!artifact.isModule && /\.cjs$/iu.test(options.activePath || artifact.fileName) ? module.exports : undefined,
			require,
			module,
			module.exports,
			processModule,
			localConsole,
			Buffer,
			options.activePath || artifact.fileName,
			dirnameValue,
			...(guarded.parameter ? [checkExit] : [])
		);
		await Promise.race([execution, exited]);
		checkExit();
		return finish(processModule.exitCode ?? 0);
	} catch (error) {
		if (termination.request) {
			return finish(termination.request.code);
		}
		const message = error instanceof Error ? error.stack || error.message : String(error);
		const escapedName = artifact.fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const frame = new RegExp('([(@\\s])' + escapedName + ':(\\d+):(\\d+)(?=\\)?$)', 'u');
		const stack = message
			.split('\n')
			.map((line, index) =>
				index === 0
					? line
					: line.replace(
							frame,
							(_match, prefix: string, number: string, column: string) => {
								const generated = Math.max(1, Number(number) - (artifact.isModule ? 3 : 2) - (artifact.importPrologueLines ?? 0));
								const position = artifact.coffeeScriptSourceMap && coffeeScriptPosition(artifact.coffeeScriptSourceMap, generated, Number(column));
								return prefix + artifact.fileName + ':' + (position?.line ?? generated) + ':' + (position?.column ?? column);
							}
						)
			)
			.join('\n');
		writeStderr(`${stack}\n`);
		return finish(1);
	}
}

export async function createTypeScriptCompiler(): Promise<BrowserTypeScriptCompiler> {
	return {
		compile: compileTypeScript
	};
}

const defaultFactory: BrowserTypeScriptCompilerFactory = createTypeScriptCompiler;

export default defaultFactory;
