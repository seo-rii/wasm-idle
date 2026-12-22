import { sqlField } from './sqlField';
import { workspaceFileError } from '$lib/playground/options';
import type { ImportLockedRuntimeModuleOptions } from '@wasm-idle/core';
import { importRuntimeModule } from '$lib/playground/runtimeModule';
import { installModuleAssetCache } from './moduleAssetCache';

declare var self: any;

let wasmUrl = '';
let loadedWasmUrl = '';
let runtimeModuleUrl = '';
let sqlPromise: Promise<SqlJsStatic> | null = null;
let moduleCache: ImportLockedRuntimeModuleOptions | undefined;

interface QueryExecResult {
	columns: string[];
	values: unknown[][];
}

interface Database {
	prepare(sql: string): { get(params: number[]): unknown[]; free(): boolean };
	exec(sql: string, params?: undefined, config?: { useBigInt: boolean }): QueryExecResult[];
	iterateStatements(sql: string): IterableIterator<{
		step(): boolean;
		get(params: undefined, options: { useBigInt: boolean }): unknown[];
		getColumnNames(): string[];
	}>;
	close(): void;
}

interface SqlJsStatic {
	Database: new () => Database;
}

interface SqliteRuntimeModule {
	default(options: { locateFile(file: string): string }): Promise<SqlJsStatic>;
	sqliteWasmUrl: string;
}

function locateSqliteWasm(url: string) {
	const maybeProcess =
		typeof process === 'undefined' ? null : (process as unknown as { cwd?: () => string });
	if (url.startsWith('/') && maybeProcess?.cwd) {
		return `${maybeProcess.cwd()}${url}`;
	}
	return url;
}

async function loadSqlite(moduleUrl: string, url: string) {
	if (!moduleUrl) throw new Error('SQLite runtime module URL is not configured.');
	const runtime = await importRuntimeModule<SqliteRuntimeModule>(moduleUrl, moduleCache);
	const nextUrl = url || runtime.sqliteWasmUrl;
	if (runtimeModuleUrl === moduleUrl && loadedWasmUrl === nextUrl && sqlPromise) {
		return await sqlPromise;
	}
	runtimeModuleUrl = moduleUrl;
	loadedWasmUrl = nextUrl;
	sqlPromise = runtime.default({
		locateFile(file) {
			return file.endsWith('.wasm') ? locateSqliteWasm(nextUrl) : file;
		}
	});
	return await sqlPromise;
}

function stringifyCell(value: unknown) {
	if (value == null) return 'NULL';
	if (value instanceof Uint8Array) {
		return `x'${Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('')}'`;
	}
	return String(value);
}

function formatResult(result: QueryExecResult) {
	const lines = [result.columns.map(sqlField).join('\t')];
	for (const row of result.values) {
		lines.push(row.map(value => sqlField(stringifyCell(value))).join('\t'));
	}
	return `${lines.join('\n')}\n`;
}

function normalizeWorkspacePath(path: string) {
	return path
		.replace(/^\/+/, '')
		.split('/')
		.filter((part) => part && part !== '.' && part !== '..' && !part.includes('\0'))
		.join('/');
}

function loadWorkspaceFiles(
	db: Database,
	workspaceFiles: { path: string; content: string | Uint8Array }[],
	activePath: string
) {
	const normalizedActivePath = normalizeWorkspacePath(activePath);
	for (const file of workspaceFiles) {
		const normalizedPath = normalizeWorkspacePath(file.path);
		if (!normalizedPath || !normalizedPath.toLowerCase().endsWith('.sql')) continue;
		if (normalizedPath === normalizedActivePath) continue;
		try {
			const sql = typeof file.content === 'string'
				? file.content
				: new TextDecoder('utf-8', { fatal: true }).decode(file.content);
			db.exec(sql);
		} catch (error) {
			throw workspaceFileError(normalizedPath, error);
		}
	}
}

self.onmessage = async (event: { data: any }) => {
	const {
		load,
		moduleUrl: nextModuleUrl,
		wasmUrl: nextWasmUrl,
		code,
		prepare,
		activePath = 'main.sql',
		workspaceFiles = [],
		log,
		persistentCache
	} = event.data;
	try {
		if (load) {
			const moduleUrl = nextModuleUrl || runtimeModuleUrl;
			wasmUrl = nextWasmUrl || '';
			if (log) {
				console.log(
					`[wasm-idle:sqlite-worker] load moduleUrl=${moduleUrl} wasmUrl=${wasmUrl || 'default'}`
				);
			}
			moduleCache = installModuleAssetCache(moduleUrl, 'wasm-sqlite', persistentCache);
			await loadSqlite(moduleUrl, wasmUrl);
			postMessage({ load: true });
			return;
		}

		const SQL = await loadSqlite(runtimeModuleUrl, wasmUrl);
		if (prepare) {
			postMessage({ results: true });
			return;
		}

		const db = new SQL.Database();
		let realFormatter: ReturnType<Database['prepare']> | undefined;
		const realText = (value: number) => {
			// sql.js returns INTEGER as bigint. Ask SQLite to render its REAL values,
			// including whole-valued doubles and numbers written in exponent notation.
			realFormatter ??= db.prepare('SELECT CAST(CAST(? AS REAL) AS TEXT)');
			return String(realFormatter.get([value])[0]);
		};
		try {
			loadWorkspaceFiles(db, workspaceFiles, activePath);
			postMessage({
				progress: {
					kind: 'ready',
					state: 'running',
					reason: 'started',
					label: 'SQLite query started'
				}
			});
			if (log) {
				console.log(
					`[wasm-idle:sqlite-worker] exec start bytes=${code.length} activePath=${activePath}`
				);
			}
			const statements = db.iterateStatements(code);
			try {
				for (const statement of statements) {
					const values: unknown[][] = [];
					while (statement.step()) {
						const row = statement.get(undefined, { useBigInt: true });
						values.push(row.map(value => typeof value === 'number' ? realText(value) : value));
					}
					const columns = statement.getColumnNames();
					if (columns.length) {
						postMessage({ output: formatResult({ columns, values }) });
					}
				}
			} catch (error) {
				// sql.js releases the SQL buffer when next() reaches the end or fails to prepare.
				try {
					while (!statements.next().done) {
						// Prepare the remaining statements without executing them.
					}
				} catch {
					// Keep the original execution error.
				}
				throw error;
			}
			if (log) {
				console.log('[wasm-idle:sqlite-worker] exec settled');
			}
		} finally {
			realFormatter?.free();
			db.close();
		}
		postMessage({ results: true });
	} catch (error: any) {
		if (log) {
			console.error('[wasm-idle:sqlite-worker] failed', error);
		}
		postMessage({ error: error?.message || String(error) });
	}
};
