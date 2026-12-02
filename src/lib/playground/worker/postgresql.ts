import { sqlField } from './sqlField';
import type { WorkspaceFile } from '@wasm-idle/core';
import { workspaceFileError } from '$lib/playground/options';
import { importRuntimeModule } from '$lib/playground/runtimeModule';
import type { RuntimeAssetCacheOptions } from '@wasm-idle/core';
import { createModuleAssetFetch } from './moduleAssetCache';

// The runtime loader reads the global fetch at call time; each load installs the cached
// variant over the fetch this Worker started with.
let networkFetch: typeof fetch | undefined;

declare var self: any;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

interface PostgresqlProtocolMessage {
	name: string;
	fields?: unknown[];
	chunk?: Uint8Array;
	binary?: boolean;
	message?: string;
	severity?: string;
	detail?: string;
	hint?: string;
	position?: string;
}

interface PGliteInstance {
	exec(query: string, options?: { blob: Blob; onNotice?: (notice: PostgresqlProtocolMessage) => void }): Promise<unknown>;
	execProtocol(
		message: Uint8Array,
		options?: { throwOnError?: boolean }
	): Promise<{ messages: PostgresqlProtocolMessage[] }>;
	dumpDataDir(compression?: 'none' | 'gzip' | 'auto'): Promise<Blob>;
	close(): Promise<void>;
	_handleBlob(blob?: Blob): Promise<void>;
	_cleanupBlob(): Promise<void>;
}

interface PGliteOptions {
	pgliteWasmModule: WebAssembly.Module;
	initdbWasmModule: WebAssembly.Module;
	fsBundle: Blob;
	loadDataDir?: Blob;
}

interface PGliteConstructor {
	create(options: PGliteOptions): Promise<PGliteInstance>;
}

interface PostgresqlRuntimeModule {
	loadPGlite(): Promise<PGliteConstructor>;
	pgliteWasmUrl: string;
	pgliteInitdbWasmUrl: string;
	pgliteDataUrl: string;
}

interface PostgresqlRuntime {
	PGlite: PGliteConstructor;
	options: PGliteOptions;
	/** Data directory captured right after initdb; every run restores this fresh cluster. */
	snapshot: Blob;
}

let runtimeModuleUrl = '';
let runtimePromise: Promise<PostgresqlRuntime> | null = null;

async function fetchBytes(url: string) {
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`PostgreSQL runtime asset request failed (${response.status}): ${url}`);
	}
	return await response.arrayBuffer();
}

async function loadPostgresql(moduleUrl: string) {
	if (!moduleUrl) throw new Error('PostgreSQL runtime module URL is not configured.');
	if (runtimeModuleUrl !== moduleUrl) {
		runtimeModuleUrl = moduleUrl;
		runtimePromise = null;
	}
	if (runtimePromise) return await runtimePromise;
	const pending = (async () => {
		const runtime = await importRuntimeModule<PostgresqlRuntimeModule>(moduleUrl);
		const [PGlite, pgliteWasmModule, initdbWasmModule, fsBundle] = await Promise.all([
			runtime.loadPGlite(),
			fetchBytes(runtime.pgliteWasmUrl).then((bytes) => WebAssembly.compile(bytes)),
			fetchBytes(runtime.pgliteInitdbWasmUrl).then((bytes) => WebAssembly.compile(bytes)),
			fetchBytes(runtime.pgliteDataUrl).then((bytes) => new Blob([bytes]))
		]);
		const options: PGliteOptions = { pgliteWasmModule, initdbWasmModule, fsBundle };
		const template = await PGlite.create(options);
		try {
			const snapshot = await template.dumpDataDir('none');
			return { PGlite, options, snapshot };
		} finally {
			await template.close().catch(() => {});
		}
	})();
	runtimePromise = pending;
	pending.catch(() => {
		if (runtimePromise === pending) runtimePromise = null;
	});
	return await pending;
}

function normalizeWorkspacePath(path: string) {
	return path
		.replace(/^\/+/, '')
		.split('/')
		.filter((part) => part && part !== '.' && part !== '..' && !part.includes('\0'))
		.join('/');
}

function collectSetupSql(activePath: string, workspaceFiles: WorkspaceFile[]) {
	const setupSql: WorkspaceFile[] = [];
	for (const file of workspaceFiles) {
		if (!file || typeof file.path !== 'string') continue;
		const normalizedPath = normalizeWorkspacePath(file.path);
		if (!normalizedPath || normalizedPath === activePath) continue;
		if (!normalizedPath.toLowerCase().endsWith('.sql')) continue;
		setupSql.push({ path: normalizedPath, content: file.content });
	}
	return setupSql.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
}

/** Frame one simple-query protocol message; the server runs the script exactly as written. */
function simpleQueryMessage(sql: string) {
	const text = encoder.encode(sql);
	const message = new Uint8Array(text.byteLength + 6);
	message[0] = 0x51; // 'Q'
	new DataView(message.buffer).setInt32(1, text.byteLength + 5);
	message.set(text, 5);
	return message;
}

function stringifyCell(value: unknown) {
	if (value == null) return 'NULL';
	return String(value);
}

function lineAndColumn(source: string, position: number) {
	// The server reports a 1-based character (code point) offset into the query text.
	const before = Array.from(source)
		.slice(0, position - 1)
		.join('');
	const lines = before.split(/\r\n|[\r\n]/u);
	return { lineNumber: lines.length, columnNumber: lines[lines.length - 1].length + 1 };
}

function formatServerMessage(message: PostgresqlProtocolMessage) {
	const lines = [`${message.severity || 'ERROR'}:  ${message.message || ''}`];
	if (message.detail) lines.push(`DETAIL:  ${message.detail}`);
	if (message.hint) lines.push(`HINT:  ${message.hint}`);
	return lines.join('\n');
}

/**
 * Converts the backend's protocol replies into terminal text in server order. Rows use the
 * server's own text representation, matching the tab-separated SQLite/DuckDB output.
 */
function renderMessages(messages: PostgresqlProtocolMessage[]) {
	const chunks: string[] = [];
	let error: PostgresqlProtocolMessage | null = null;
	let binaryCopy = false;
	for (const message of messages) {
		switch (message.name) {
			case 'rowDescription':
				chunks.push(
					`${((message.fields || []) as { name: string }[]).map((field) => sqlField(field.name)).join('\t')}\n`
				);
				break;
			case 'dataRow':
				chunks.push(`${(message.fields || []).map(value => sqlField(stringifyCell(value))).join('\t')}\n`);
				break;
			case 'copyOutResponse':
				binaryCopy = Boolean(message.binary);
				if (binaryCopy) chunks.push('\\x');
				break;
			case 'copyDone':
				if (binaryCopy) chunks.push('\n');
				binaryCopy = false;
				break;
			case 'copyData':
				if (message.chunk) {
					chunks.push(binaryCopy
						? Array.from(message.chunk, byte => byte.toString(16).padStart(2, '0')).join('')
						: decoder.decode(message.chunk));
				}
				break;
			case 'notice':
				chunks.push(`${formatServerMessage(message)}\n`);
				break;
			case 'error':
				error = message;
				break;
		}
	}
	return { output: chunks.join(''), error };
}

self.onmessage = async (event: { data: any }) => {
	const {
		load,
		moduleUrl: nextModuleUrl,
		code,
		prepare,
		activePath = 'main.sql',
		workspaceFiles = [],
		stdin,
		log,
		persistentCache
	} = event.data;
	try {
		if (load) {
			if (log) console.log('[wasm-idle:postgresql-worker] load');
			networkFetch ??= globalThis.fetch.bind(globalThis);
			globalThis.fetch = createModuleAssetFetch(
				nextModuleUrl || runtimeModuleUrl,
				'wasm-postgresql',
				persistentCache as RuntimeAssetCacheOptions | undefined,
				networkFetch
			);
			await loadPostgresql(nextModuleUrl || runtimeModuleUrl);
			postMessage({ load: true });
			return;
		}

		const runtime = await loadPostgresql(runtimeModuleUrl);
		if (prepare) {
			postMessage({ results: true });
			return;
		}

		const db = await runtime.PGlite.create({
			...runtime.options,
			loadDataDir: runtime.snapshot
		});
		try {
			const normalizedActivePath = normalizeWorkspacePath(activePath || 'main.sql');
			const input = new Blob([typeof stdin === 'string' ? stdin : '']);
			for (const setup of collectSetupSql(normalizedActivePath, workspaceFiles)) {
				let sql: string | undefined;
				try {
					sql =
						typeof setup.content === 'string'
							? setup.content
							: new TextDecoder('utf-8', { fatal: true }).decode(setup.content);
					await db.exec(sql, {
						blob: input,
						onNotice: notice => postMessage({ output: formatServerMessage(notice) + '\n' })
					});
				} catch (error) {
					const position = Number((error as {position?: unknown} | null)?.position);
					if (sql !== undefined && Number.isSafeInteger(position) && position > 0) {
						postMessage({ diagnostic: {fileName: setup.path, ...lineAndColumn(sql, position), severity: 'error',
							message: error instanceof Error ? error.message : String(error)} });
					}
					throw workspaceFileError(setup.path, error);
				}
			}
			// PGlite exposes caller-provided bytes as the server-side file /dev/blob, so
			// `COPY ... FROM '/dev/blob'` and `pg_read_file('/dev/blob')` read program stdin.
			await db._handleBlob(input);
			postMessage({
				progress: {
					kind: 'ready',
					state: 'running',
					reason: 'started',
					label: 'PostgreSQL query started'
				}
			});
			if (log) {
				console.log(
					`[wasm-idle:postgresql-worker] exec start bytes=${code.length} activePath=${normalizedActivePath}`
				);
			}
			let rendered: ReturnType<typeof renderMessages>;
			try {
				const result = await db.execProtocol(simpleQueryMessage(code), {
					throwOnError: false
				});
				rendered = renderMessages(result.messages);
				// A simple-query response ends in ReadyForQuery. PGlite's UTF-8 decoder
				// can stop mid-row when a script switches the client encoding.
				if (!rendered.error && !result.messages.some((message) => message.name === 'readyForQuery')) {
					throw new Error('Incomplete PostgreSQL response. Use UTF8 for client_encoding so the browser can read every row.');
				}
			} finally {
				await db._cleanupBlob().catch(() => {});
			}
			if (rendered.output) postMessage({ output: rendered.output });
			if (rendered.error) {
				const position = Number(rendered.error.position);
				if (Number.isSafeInteger(position) && position > 0) {
					postMessage({
						diagnostic: {
							fileName: normalizedActivePath,
							...lineAndColumn(code, position),
							severity: 'error',
							message: rendered.error.message || 'PostgreSQL error'
						}
					});
				}
				postMessage({ error: formatServerMessage(rendered.error) });
				return;
			}
			if (log) console.log('[wasm-idle:postgresql-worker] exec settled');
		} finally {
			await db.close().catch(() => {});
		}
		postMessage({ results: true });
	} catch (error: any) {
		if (log) console.error('[wasm-idle:postgresql-worker] failed', error);
		postMessage({ error: error?.message || String(error) });
	}
};
