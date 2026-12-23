import {
	positionAt,
	uriToPath,
	type LspDiagnostic,
	type LspDocument,
	type LspDocumentContext,
	type LspPosition,
	type WorkerLanguageService
} from '../lsp.js';
import { createLanguageToolWorker, importLanguageToolModule } from '../runtime-module.js';
import type { DuckDBBundles } from '../types.js';

export type SqlLanguageServerDialect = 'sql' | 'sqlite' | 'duckdb';
type SqlWorkspaceFile = { path: string; content: string; encoding?: 'base64' };

export interface SqlWorkerOptions {
	dialect?: SqlLanguageServerDialect;
	moduleUrl?: string;
	wasmUrl?: string;
	duckdbBundles?: DuckDBBundles;
	workspaceFiles?: readonly SqlWorkspaceFile[];
}

interface SqlJsDatabase {
	exec(code: string): unknown;
	iterateStatements?(code: string): Iterable<{
		step(): boolean;
		getColumnNames?(): string[];
	}> & { getRemainingSQL(): string };
	close(): void;
}

interface SqlJsStatic {
	Database: new () => SqlJsDatabase;
}

interface SqliteRuntimeModule {
	default?: (options: { locateFile(file: string): string }) => Promise<SqlJsStatic>;
	sqliteWasmUrl?: string;
}

interface DuckDBSelectedBundle {
	mainModule: string;
	mainWorker: string | null;
	pthreadWorker: string | null;
}

interface DuckDBConnection {
	query(code: string): Promise<unknown>;
	prepare?(code: string): Promise<{ close(): Promise<void> }>;
	close(): Promise<void>;
}

interface DuckDBDatabase {
	instantiate(mainModule: string, pthreadWorker: string | null): Promise<void>;
	reset(): Promise<void>;
	dropFiles(): Promise<unknown>;
	registerFileText(name: string, text: string): Promise<void>;
	registerFileBuffer(name: string, bytes: Uint8Array): Promise<void>;
	connect(): Promise<DuckDBConnection>;
	terminate(): Promise<void>;
}

interface DuckDBRuntimeNamespace {
	selectBundle(bundles: DuckDBBundles): Promise<DuckDBSelectedBundle>;
	VoidLogger: new () => unknown;
	AsyncDuckDB: new (logger: unknown, worker: Worker) => DuckDBDatabase;
}

interface DuckDBRuntimeModule {
	duckdb?: DuckDBRuntimeNamespace;
	bundles?: DuckDBBundles;
}

export interface SqlEngineDiagnostic {
	message: string;
	statementOffset?: number;
	setupFile?: string;
	lineNumber?: number;
	columnNumber?: number;
	severity?: 'error' | 'warning' | 'info';
}

export interface SqlEngine {
	validate(
		code: string,
		fileName: string,
		setupFiles?: readonly SqlWorkspaceFile[],
		workspaceFiles?: readonly SqlWorkspaceFile[]
	): Promise<SqlEngineDiagnostic[]> | SqlEngineDiagnostic[];
	dispose?: () => void | Promise<void>;
}

export type LoadSqlEngine = (options: SqlWorkerOptions) => Promise<SqlEngine>;

const SQL_KEYWORDS = [
	'SELECT',
	'FROM',
	'WHERE',
	'INSERT',
	'INTO',
	'VALUES',
	'UPDATE',
	'DELETE',
	'CREATE',
	'TABLE',
	'VIEW',
	'INDEX',
	'ALTER',
	'DROP',
	'JOIN',
	'LEFT',
	'RIGHT',
	'INNER',
	'OUTER',
	'ON',
	'GROUP BY',
	'ORDER BY',
	'HAVING',
	'LIMIT',
	'OFFSET',
	'WITH',
	'UNION',
	'EXPLAIN',
	'PRAGMA'
] as const;

const SQL_FUNCTIONS = [
	'count',
	'sum',
	'avg',
	'min',
	'max',
	'coalesce',
	'nullif',
	'lower',
	'upper',
	'length',
	'substr',
	'round',
	'date',
	'datetime',
	'strftime'
] as const;

const SQL_HOVER: Record<string, string> = {
	select: 'Reads rows from one or more relations.',
	from: 'Chooses the relation or subquery used by a SELECT statement.',
	where: 'Filters rows before grouping or projection.',
	join: 'Combines rows from two relations.',
	'group by': 'Groups result rows before aggregate functions are evaluated.',
	'order by': 'Sorts result rows.',
	limit: 'Caps the number of rows returned by a query.',
	create: 'Creates a database object such as a table, view, or index.',
	insert: 'Adds rows to a table.',
	update: 'Changes rows in a table.',
	delete: 'Removes rows from a table.',
	count: 'Returns the number of input rows.',
	coalesce: 'Returns the first non-null argument.',
	strftime: 'Formats a date or time value.'
};

const wordAt = (text: string, position: LspPosition) => {
	const line = text.split('\n')[position.line] || '';
	const words = /\b(?:group\s+by\b|order\s+by\b|[a-z_][a-z0-9_]*)/giu;
	for (const match of line.matchAll(words)) {
		if (match.index <= position.character && position.character < match.index + match[0].length)
			return match[0].toLowerCase().replace(/\s+/gu, ' ');
	}
	return '';
};

const severityFor = (severity: SqlEngineDiagnostic['severity']): 1 | 2 | 3 =>
	severity === 'warning' ? 2 : severity === 'info' ? 3 : 1;

const positionForSqlError = (text: string, diagnostic: SqlEngineDiagnostic) => {
	if (diagnostic.lineNumber) {
		const line = Math.max(0, diagnostic.lineNumber - 1);
		const character = Math.max(0, (diagnostic.columnNumber || 1) - 1);
		return { line, character };
	}
	const token = diagnostic.message.match(/near "([^"]+)"/u)?.[1];
	const start = diagnostic.statementOffset ?? 0;
	if (token) {
		// Match whole tokens so quoted values, identifiers and comments cannot supply a keyword.
		const tokens =
			/--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*(?:'|$)|"(?:""|[^"])*(?:"|$)|\x60(?:\x60\x60|[^\x60])*(?:\x60|$)|\[[^\]]*(?:\]|$)|[\p{L}\p{N}_$]+|[^\s]/gu;
		tokens.lastIndex = start;
		for (const match of text.matchAll(tokens)) {
			if (match[0].toLowerCase() === token.toLowerCase())
				return positionAt(text, match.index);
		}
	}
	return positionAt(text, start);
};

const diagnosticFor = (text: string, diagnostic: SqlEngineDiagnostic): LspDiagnostic => {
	const start = diagnostic.setupFile
		? { line: 0, character: 0 }
		: positionForSqlError(text, diagnostic);
	return {
		range: {
			start,
			end: diagnostic.setupFile ? start : { line: start.line, character: start.character + 1 }
		},
		severity: severityFor(diagnostic.severity),
		source: 'sql',
		message: diagnostic.setupFile
			? 'Workspace setup (' + diagnostic.setupFile + '): ' + diagnostic.message
			: diagnostic.message
	};
};

function duckDbDiagnostic(error: unknown, text: string): SqlEngineDiagnostic {
	const message = error instanceof Error ? error.message : String(error);
	// DuckDB-Wasm sometimes prefixes its structured error with "Parser Error: ".
	const start = message.indexOf('{');
	if (start < 0) return { message };
	try {
		const info = JSON.parse(message.slice(start));
		if (typeof info?.exception_message !== 'string') return { message };
		const detail = { message: info.exception_type + ' Error: ' + info.exception_message };
		const offset = Number(info.position);
		if (info.position == null || !Number.isSafeInteger(offset) || offset < 0) return detail;
		// The native offset counts UTF-8 bytes. LSP counts UTF-16 code units.
		const bytes = new TextEncoder().encode(text);
		if (offset > bytes.length) return detail;
		const prefix = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
			bytes.subarray(0, offset)
		);
		const { line, character } = positionAt(text, prefix.length);
		return { ...detail, lineNumber: line + 1, columnNumber: character + 1 };
	} catch {
		return { message };
	}
}

async function loadSqlJsEngine(options: SqlWorkerOptions): Promise<SqlEngine> {
	if (options.dialect === 'duckdb') {
		if (!options.moduleUrl) {
			throw new Error('DuckDB language server requires a runtime module URL');
		}
		const runtime = await importLanguageToolModule<DuckDBRuntimeModule>(options.moduleUrl);
		const duckdb = runtime.duckdb;
		if (!duckdb || typeof duckdb.selectBundle !== 'function') {
			throw new Error('DuckDB runtime module does not export the duckdb namespace');
		}
		const bundles = options.duckdbBundles || runtime.bundles;
		if (!bundles || Object.keys(bundles).length === 0) {
			throw new Error('DuckDB language server requires externally hosted bundle URLs');
		}
		const bundle = await duckdb.selectBundle(bundles);
		if (!bundle.mainWorker) {
			throw new Error('DuckDB selected bundle does not include a browser worker');
		}
		// DuckDB downloads its engine in a nested Worker, which cannot reach the cache.
		const cached = await createLanguageToolWorker(bundle.mainWorker, [bundle.mainModule]);
		const workerUrl =
			cached?.url ??
			URL.createObjectURL(
				new Blob([`importScripts(${JSON.stringify(bundle.mainWorker)});`], {
					type: 'text/javascript'
				})
			);
		const revokeWorkerUrl = () => (cached ? cached.dispose() : URL.revokeObjectURL(workerUrl));
		let worker: Worker | undefined;
		let db: DuckDBDatabase;
		try {
			worker = new Worker(workerUrl);
			db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
			await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
		} catch (error) {
			revokeWorkerUrl();
			worker?.terminate();
			throw error;
		}

		return {
			async validate(code, _fileName, setupFiles = [], workspaceFiles = []) {
				if (!code.trim()) return [];
				let connection: Awaited<ReturnType<typeof db.connect>> | null = null;
				let setupFile: string | undefined;
				try {
					await db.reset();
					// Native database reset leaves the worker's virtual file registrations intact.
					await db.dropFiles();
					for (const file of workspaceFiles) {
						setupFile = file.path;
						if (file.encoding === 'base64') {
							const bytes = Uint8Array.from(atob(file.content), (c) =>
								c.charCodeAt(0)
							);
							await db.registerFileBuffer(file.path, bytes);
						} else {
							await db.registerFileText(file.path, file.content);
						}
					}
					setupFile = undefined;
					connection = await db.connect();
					// Older external bundles can still report ordinary text diagnostics.
					await connection.query('SET errors_as_json = true').catch(() => {});
					for (const file of setupFiles) {
						setupFile = file.path;
						await connection.query(file.content);
					}
					setupFile = undefined;
					// Let DuckDB bind a single query without materializing its result.
					// Older external bundles or SQL scripts require query().
					if (connection.prepare && !code.trimEnd().replace(/;$/u, '').includes(';')) {
						const prepared = await connection.prepare(code);
						await prepared.close();
					} else {
						await connection.query(code);
					}
					return [];
				} catch (error) {
					return [{ ...duckDbDiagnostic(error, code), setupFile, severity: 'error' }];
				} finally {
					await connection?.close().catch(() => {});
				}
			},
			async dispose() {
				try {
					await db.terminate();
				} finally {
					revokeWorkerUrl();
				}
			}
		};
	}

	if (!options.moduleUrl) {
		throw new Error('SQLite language server requires a runtime module URL');
	}
	const runtime = await importLanguageToolModule<SqliteRuntimeModule>(options.moduleUrl);
	if (typeof runtime.default !== 'function') {
		throw new Error('SQLite runtime module does not export initSqlJs as default');
	}
	const wasmUrl = options.wasmUrl || runtime.sqliteWasmUrl;
	if (!wasmUrl) {
		throw new Error('SQLite language server requires an externally hosted WASM URL');
	}
	const SQL = await runtime.default({
		locateFile(file) {
			return file.endsWith('.wasm') ? wasmUrl : file;
		}
	});

	return {
		validate(code, _fileName, setupFiles = []) {
			if (!code.trim()) return [];
			const db = new SQL.Database();
			const deadline = performance.now() + 200;
			const validate = (
				source: string,
				setupFile?: string
			): SqlEngineDiagnostic | undefined => {
				const statements = db.iterateStatements?.(source);
				if (!statements) {
					// Old external bundles expose only exec().
					try {
						db.exec(source);
					} catch (error) {
						return {
							message: error instanceof Error ? error.message : String(error),
							setupFile
						};
					}
					return;
				}
				try {
					for (const statement of statements) {
						// Preparing resolves names and syntax. Execute statements with no
						// result set (including DDL needed by subsequent statements). The
						// budget applies between statements, not inside a synchronous call.
						if (performance.now() >= deadline) return;
						try {
							if (!statement.getColumnNames?.().length) statement.step();
						} catch (error) {
							return {
								message: error instanceof Error ? error.message : String(error),
								setupFile
							};
						}
					}
				} catch (error) {
					return {
						message: error instanceof Error ? error.message : String(error),
						setupFile,
						statementOffset: source.length - statements.getRemainingSQL().length
					};
				}
			};
			try {
				for (const file of setupFiles) {
					const error = validate(file.content, file.path);
					if (error) return [error];
					if (performance.now() >= deadline) return [];
				}
				const error = validate(code);
				return error ? [error] : [];
			} finally {
				db.close();
			}
		}
	};
}

export function createSqlWorkerService(
	loadEngine: LoadSqlEngine = loadSqlJsEngine
): WorkerLanguageService {
	let engine: SqlEngine | null = null;
	let dialect: SqlLanguageServerDialect = 'sqlite';
	let workspace: readonly SqlWorkspaceFile[] = [];
	let pending: Promise<unknown> = Promise.resolve();
	let cached: { key: string; result: Promise<LspDiagnostic[]> } | undefined;

	return {
		name: 'wasm-idle-sql-lsp',
		workspaceDiagnostics: true,
		diagnosticScheduling: 'latest-only',
		diagnosticDelay: 250,
		capabilities: {
			completionProvider: { triggerCharacters: [' ', '.'] },
			hoverProvider: true
		},
		async initialize(options, context) {
			const config = (options || {}) as SqlWorkerOptions;
			dialect = config.dialect || dialect;
			workspace = config.workspaceFiles?.map((file) => ({ ...file })) ?? [];
			cached = undefined;
			context.reportProgress(
				dialect === 'duckdb'
					? 'load-duckdb-language-service'
					: 'load-sqlite-language-service'
			);
			engine = await loadEngine(config);
		},
		async diagnostics(document: LspDocument, context: LspDocumentContext) {
			const current = engine;
			if (!current) return [];
			const { uri, text } = document;
			const root = uri.startsWith('file:///workspace/')
				? 'file:///workspace/'
				: uri.slice(0, uri.lastIndexOf('/') + 1);
			const rootPath = uriToPath(root);
			const active = uriToPath(uri).slice(rootPath.length);
			// The configured workspace is immutable for the lifetime of this engine.
			// Check the smaller open-document overlay before decoding binary files.
			const key = JSON.stringify([
				dialect,
				uri,
				text,
				Array.from(context.documents.values(), (open) => [open.uri, open.text])
			]);
			if (cached?.key === key) return cached.result;
			const files = new Map(workspace.map((file) => [file.path, file]));
			for (const open of context.documents.values()) {
				if (open.uri.startsWith(root)) {
					const path = uriToPath(open.uri).slice(rootPath.length);
					files.set(path, { path, content: open.text });
				}
			}
			files.set(active, { path: active, content: text });
			const workspaceFiles = dialect === 'duckdb' ? [...files.values()] : undefined;
			files.delete(active);
			const setupFiles: { path: string; content: string }[] = [];
			for (const file of files.values()) {
				const databasePath = dialect === 'duckdb' && /\.duckdb$/iu.test(file.path);
				if (!databasePath && !/\.sql$/iu.test(file.path)) continue;
				if (file.encoding !== 'base64') {
					setupFiles.push({ path: file.path, content: file.content });
					continue;
				}
				try {
					const bytes = Uint8Array.from(atob(file.content), (c) => c.charCodeAt(0));
					if (databasePath && bytes.includes(0)) continue;
					const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
					setupFiles.push({ path: file.path, content });
				} catch (error) {
					if (databasePath) continue;
					return [
						diagnosticFor(text, {
							message: error instanceof Error ? error.message : String(error),
							setupFile: file.path,
							severity: 'error'
						})
					];
				}
			}
			if (dialect === 'duckdb')
				setupFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
			const result = pending.then(async () => {
				const diagnostics = await current.validate(
					text,
					active.split('/').pop() || 'main.sql',
					setupFiles,
					workspaceFiles
				);
				return diagnostics.map((diagnostic) => diagnosticFor(text, diagnostic));
			});
			cached = { key, result };
			pending = result.catch(() => {
				if (cached?.result === result) cached = undefined;
			});
			return result;
		},
		completion() {
			return {
				isIncomplete: false,
				items: [
					...SQL_KEYWORDS.map((label) => ({
						label,
						kind: 14,
						detail: `${dialect.toUpperCase()} keyword`
					})),
					...SQL_FUNCTIONS.map((label) => ({
						label,
						kind: 3,
						detail: SQL_HOVER[label] || `${dialect.toUpperCase()} function`
					}))
				]
			};
		},
		hover(document, position) {
			const word = wordAt(document.text, position);
			const description = SQL_HOVER[word];
			if (typeof description !== 'string') return null;
			return {
				contents: {
					kind: 'markdown',
					value: `\`${word.toUpperCase()}\`\n\n${description}`
				}
			};
		},
		async dispose() {
			const current = engine;
			engine = null;
			cached = undefined;
			await pending;
			await current?.dispose?.();
		}
	};
}
