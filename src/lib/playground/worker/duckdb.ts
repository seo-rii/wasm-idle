import { sqlField } from './sqlField';
import type { AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import {
	createLockedRuntimeWorker,
	type ImportLockedRuntimeModuleOptions,
	type WorkspaceFile
} from '@wasm-idle/core';
import { workspaceFileError } from '$lib/playground/options';
import { importRuntimeModule } from '$lib/playground/runtimeModule';

declare var self: any;

const encoder = new TextEncoder();
let dbPromise: Promise<{
	db: any;
	queryDuckDbResult: DuckDbRuntimeModule['queryDuckDbResult'];
}> | null = null;
let runtimeModuleUrl = '';
let moduleCache: ImportLockedRuntimeModuleOptions | undefined;

interface DuckDbRuntimeModule {
	duckdb: any;
	bundles: Record<string, { mainModule: string; mainWorker?: string; pthreadWorker?: string }>;
	queryDuckDbResult?: (
		readResult: () => Promise<Uint8Array>,
		openDisplay: () => Promise<AsyncDuckDBConnection>,
		sessionTimeZone?: () => Promise<string>
	) => Promise<Parameters<typeof formatTable>[0]>;
}

async function prepareDuckDbWorker(moduleUrl: string, workerUrl: string, wasmUrl: string) {
	try {
		return await createLockedRuntimeWorker(workerUrl, [wasmUrl], {
			assetRoot: new URL('./', new URL(moduleUrl, globalThis.location?.href)),
			assetPrefix: 'wasm-duckdb',
			persistentCache: moduleCache?.persistentCache
		});
	} catch {
		return undefined;
	}
}

async function loadDuckDB(moduleUrl: string, log: boolean) {
	if (!moduleUrl) throw new Error('DuckDB runtime module URL is not configured.');
	if (runtimeModuleUrl !== moduleUrl) {
		runtimeModuleUrl = moduleUrl;
		dbPromise = null;
	}
	if (dbPromise) return await dbPromise;
	dbPromise = (async () => {
		const { duckdb, bundles, queryDuckDbResult } =
			await importRuntimeModule<DuckDbRuntimeModule>(moduleUrl, moduleCache);
		const bundle = await duckdb.selectBundle(bundles);
		if (!bundle.mainWorker) {
			throw new Error('DuckDB selected bundle does not include a browser worker');
		}
		// DuckDB downloads its engine in a nested Worker, which cannot reach the cache.
		const cached = await prepareDuckDbWorker(moduleUrl, bundle.mainWorker, bundle.mainModule);
		try {
			const worker = new Worker(cached?.url ?? bundle.mainWorker);
			const db = new duckdb.AsyncDuckDB(
				log ? new duckdb.ConsoleLogger() : new duckdb.VoidLogger(),
				worker
			);
			await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
			return { db, queryDuckDbResult };
		} finally {
			cached?.dispose();
		}
	})();
	return await dbPromise;
}

// Logical type identifiers in the Arrow IPC schema returned by the loaded DuckDB bundle.
const arrowDecimal = 7;
const arrowDate = 8;
const arrowTimestamp = 10;
const nanosPerUnit = [1_000_000_000n, 1_000_000n, 1_000n, 1n];
const nanosPerDay = 86_400_000_000_000n;

interface ArrowFieldType {
	typeId: number;
	scale?: number;
	unit?: number;
	timezone?: string;
}

function formatDecimal(value: unknown, scale: number) {
	// Arrow's decimal vector exposes the exact signed, unscaled integer as a string.
	const integer = String(value);
	if (scale === 0) return integer;
	const negative = integer.startsWith('-');
	const digits = (negative ? integer.slice(1) : integer).padStart(scale + 1, '0');
	return `${negative ? '-' : ''}${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

function calendarDate(day: number) {
	// Gregorian months and leap years repeat every 400 years. Reduce into the JS Date
	// range before extracting UTC components, including for DuckDB's extended years.
	const cycles = Math.floor(day / 146_097);
	const inCycle = new Date((day - cycles * 146_097) * 86_400_000);
	const year = inCycle.getUTCFullYear() + cycles * 400;
	const label = String(year > 0 ? year : 1 - year).padStart(4, '0');
	return { date: label + inCycle.toISOString().slice(4, 10), era: year > 0 ? '' : ' (BC)' };
}

function formatDate(milliseconds: number) {
	const day = Math.round(milliseconds / 86_400_000);
	if (day === 2_147_483_647) return 'infinity';
	if (day === -2_147_483_647) return '-infinity';
	const { date, era } = calendarDate(day);
	return date + era;
}

function formatTimestamp(ticks: bigint, unit: number, timezone?: string) {
	if (ticks === 9_223_372_036_854_775_807n) return 'infinity';
	if (ticks === -9_223_372_036_854_775_807n) return '-infinity';
	const nanos = ticks * nanosPerUnit[unit];
	const time = ((nanos % nanosPerDay) + nanosPerDay) % nanosPerDay;
	const { date, era } = calendarDate(Number((nanos - time) / nanosPerDay));
	const seconds = Number(time / 1_000_000_000n);
	const clock = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
		.map((part) => String(part).padStart(2, '0'))
		.join(':');
	const fraction = String(time % 1_000_000_000n).padStart(9, '0').replace(/0+$/, '');
	return date + era + ' ' + clock + (fraction ? '.' + fraction : '') + (timezone ? '+00' : '');
}

function stringifyCell(value: unknown, type: ArrowFieldType) {
	if (value == null) return 'NULL';
	if (type.typeId === arrowDecimal && type.scale !== undefined)
		return formatDecimal(value, type.scale);
	if (type.typeId === arrowDate && typeof value === 'number') return formatDate(value);
	if (value instanceof Uint8Array) {
		return `x'${Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('')}'`;
	}
	if (Object.is(value, -0)) return '-0.0';
	return String(value);
}

function formatTable(table: {
	numCols: number;
	numRows: number;
	schema: { fields: { name: string; type: ArrowFieldType }[] };
	getChildAt: (column: number) => {
		get: (row: number) => unknown;
		isValid: (row: number) => boolean;
		toArray: () => ArrayLike<bigint>;
	} | null;
}) {
	if (!table.numCols) return '';
	const fields = table.schema.fields;
	const readers = fields.map(({ type }, index) => {
		const vector = table.getChildAt(index);
		if (vector && type.typeId === arrowTimestamp && type.unit !== undefined) {
			// Arrow's get() converts timestamps to floating-point milliseconds.
			const ticks = vector.toArray();
			const unit = type.unit;
			return (row: number) =>
				vector.isValid(row) ? formatTimestamp(ticks[row], unit, type.timezone) : 'NULL';
		}
		return (row: number) => stringifyCell(vector?.get(row), type);
	});
	const lines = [fields.map((field) => sqlField(field.name)).join('\t')];
	for (let row = 0; row < table.numRows; row++) {
		lines.push(readers.map((read) => sqlField(read(row))).join('\t'));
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

function isSqlPath(path: string) {
	const normalized = path.toLowerCase();
	return normalized.endsWith('.sql') || normalized.endsWith('.duckdb');
}

async function registerWorkspaceFiles(
	db: any,
	activePath: string,
	code: string,
	workspaceFiles: WorkspaceFile[],
	stdin: unknown
) {
	const setupSql: { path: string; content: string }[] = [];
	await db.registerFileText(activePath, code);
	let hasStdinFile = activePath === 'stdin.txt';
	for (const file of workspaceFiles) {
		if (!file || typeof file.path !== 'string') continue;
		const normalizedPath = normalizeWorkspacePath(file.path);
		if (!normalizedPath || normalizedPath === activePath) continue;
		const content = file.content;
		if (typeof content === 'string') {
			await db.registerFileText(normalizedPath, content);
			if (isSqlPath(normalizedPath)) {
				setupSql.push({ path: normalizedPath, content });
			}
		} else if (content instanceof Uint8Array) {
			// DuckDB transfers the backing buffer to its worker. Preserve other file views.
			await db.registerFileBuffer(normalizedPath, content.slice());
			if (isSqlPath(normalizedPath)) {
				// .duckdb can also be a native database. Keep binary payloads mounted as files.
				const isDatabasePath = normalizedPath.toLowerCase().endsWith('.duckdb');
				if (isDatabasePath && content.includes(0)) continue;
				let sql: string;
				try {
					sql = new TextDecoder('utf-8', { fatal: true }).decode(content);
				} catch (error) {
					if (isDatabasePath) continue;
					throw workspaceFileError(normalizedPath, error);
				}
				setupSql.push({ path: normalizedPath, content: sql });
			}
		} else {
			continue;
		}
		if (normalizedPath === 'stdin.txt') hasStdinFile = true;
	}
	if (typeof stdin === 'string') {
		if (!hasStdinFile) await db.registerFileText('stdin.txt', stdin);
		await db.registerFileBuffer('/dev/stdin', encoder.encode(stdin));
	}
	return setupSql.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
}

async function statements(db: { tokenize?(text: string): Promise<{ offsets: number[]; types: number[] }> }, code: string) {
	if (!code.includes(';') || !db.tokenize) return [code];
	// DuckDB token offsets are UTF-8 byte offsets, even for non-ASCII SQL.
	const tokens = await db.tokenize(code);
	const bytes = encoder.encode(code);
	const decoder = new TextDecoder();
	const parts: string[] = [];
	let start = 0;
	let hasToken = false;
	for (const [i, at] of tokens.offsets.entries()) {
		if (bytes[at] === 59 && tokens.types[i] === 3) {
			if (hasToken) parts.push(decoder.decode(bytes.subarray(start, at + 1)));
			start = at + 1;
			hasToken = false;
		} else if (tokens.types[i] !== 5) hasToken = true;
	}
	if (hasToken) parts.push(decoder.decode(bytes.subarray(start)));
	return parts.length > 1 ? parts : [code];
}

self.onmessage = async (event: { data: any }) => {
	const {
		load,
		moduleUrl: nextModuleUrl,
		code,
		prepare,
		activePath = 'main.duckdb',
		workspaceFiles = [],
		stdin,
		log,
		persistentCache
	} = event.data;
	try {
		if (load) {
			if (log) {
				console.log('[wasm-idle:duckdb-worker] load');
			}
			moduleCache = { assetPrefix: 'wasm-duckdb', persistentCache };
			await loadDuckDB(nextModuleUrl || runtimeModuleUrl, Boolean(log));
			postMessage({ load: true });
			return;
		}

		const { db, queryDuckDbResult } = await loadDuckDB(runtimeModuleUrl, Boolean(log));
		if (prepare) {
			postMessage({ results: true });
			return;
		}

		// Opening a fresh in-memory DB configures the Wasm Arrow exporter itself.
		if (queryDuckDbResult) await db.open({ arrowLosslessConversion: true });
		else await db.reset();
		await db.dropFiles();
		const normalizedActivePath = normalizeWorkspacePath(activePath || 'main.duckdb');
		const setupSql = await registerWorkspaceFiles(
			db,
			normalizedActivePath,
			code,
			workspaceFiles,
			stdin
		);
		const connection: AsyncDuckDBConnection = await db.connect();
		try {
			if (log) {
				console.log(
					`[wasm-idle:duckdb-worker] exec start bytes=${code.length} activePath=${normalizedActivePath}`
				);
			}
			for (const setup of setupSql) {
				try {
					await connection.query(setup.content);
				} catch (error) {
					throw workspaceFileError(setup.path, error);
				}
			}
			postMessage({
				progress: {
					kind: 'ready',
					state: 'running',
					reason: 'started',
					label: 'DuckDB query started'
				}
			});
			for (const statement of await statements(db, code)) {
				const table = queryDuckDbResult
					? await queryDuckDbResult(
							() => connection.useUnsafe((bindings, id) => bindings.runQuery(id, statement)),
							() => db.connect(),
							async () => String((await connection.query("SELECT current_setting('TimeZone')")).getChildAt(0)?.get(0))
						)
					: await connection.query(statement);
				const output = formatTable(table);
				if (output) postMessage({ output });
			}
			if (log) {
				console.log('[wasm-idle:duckdb-worker] exec settled');
			}
		} finally {
			await connection.close().catch(() => {});
		}
		postMessage({ results: true });
	} catch (error: any) {
		if (log) {
			console.error('[wasm-idle:duckdb-worker] failed', error);
		}
		postMessage({ error: error?.message || String(error) });
	}
};
