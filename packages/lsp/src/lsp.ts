import { isProgressValue, nextFallbackProgress, progressRatio } from './progress.js';
import {
	configureWorkerLanguageToolPersistentAssets,
	type LanguageToolPersistentOptions
} from './persistent-assets.js';

export interface LspPosition {
	line: number;
	character: number;
}

export interface LspRange {
	start: LspPosition;
	end: LspPosition;
}

export interface LspDiagnostic {
	range: LspRange;
	severity?: 1 | 2 | 3 | 4;
	code?: string | number;
	source?: string;
	message: string;
}

export interface LspTextEdit {
	range: LspRange;
	newText: string;
}

export interface LspDocument {
	uri: string;
	languageId: string;
	version: number;
	text: string;
}

export interface LspDocumentContext {
	/** Project root supplied by the LSP client during initialization. */
	rootUri?: string;
	documents: ReadonlyMap<string, LspDocument>;
	publishDiagnostics: (uri: string, diagnostics: LspDiagnostic[]) => void;
	reportProgress: (stage: string, loaded?: number, total?: number) => void;
}

export interface WorkerLanguageService {
	name: string;
	version?: string;
	diagnosticDelay?: number;
	/** Open document diagnostics can depend on other documents in the project. */
	workspaceDiagnostics?: boolean;
	/** Serializes expensive diagnostics and coalesces waiting versions per document. */
	diagnosticScheduling?: 'latest-only';
	capabilities?: Record<string, unknown>;
	initialize?: (options: unknown, context: LspDocumentContext) => void | Promise<void>;
	diagnostics?: (
		document: LspDocument,
		context: LspDocumentContext
	) => LspDiagnostic[] | Promise<LspDiagnostic[]>;
	/** A project compiler can report diagnostics for sources other than its entry point. */
	diagnosticsByUri?: (
		document: LspDocument,
		context: LspDocumentContext
	) => Promise<ReadonlyMap<string, LspDiagnostic[]>> | ReadonlyMap<string, LspDiagnostic[]>;
	completion?: (
		document: LspDocument,
		position: LspPosition,
		context: LspDocumentContext
	) => unknown | Promise<unknown>;
	hover?: (
		document: LspDocument,
		position: LspPosition,
		context: LspDocumentContext
	) => unknown | Promise<unknown>;
	definition?: (
		document: LspDocument,
		position: LspPosition,
		context: LspDocumentContext
	) => unknown | Promise<unknown>;
	signatureHelp?: (
		document: LspDocument,
		position: LspPosition,
		context: LspDocumentContext
	) => unknown | Promise<unknown>;
	documentSymbols?: (
		document: LspDocument,
		context: LspDocumentContext
	) => unknown | Promise<unknown>;
	formatting?: (
		document: LspDocument,
		options: Record<string, unknown>,
		context: LspDocumentContext
	) => LspTextEdit[] | Promise<LspTextEdit[]>;
	close?: (document: LspDocument, context: LspDocumentContext) => void | Promise<void>;
	dispose?: () => void | Promise<void>;
}

interface WorkerScope {
	addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
	postMessage(message: unknown): void;
}

interface JsonRpcMessage {
	jsonrpc?: string;
	id?: string | number | null;
	method?: string;
	params?: Record<string, any>;
}

interface ContentChange {
	range?: LspRange | null;
	text: string;
}

export function positionAt(text: string, offset: number): LspPosition {
	const bounded = Math.max(0, Math.min(offset, text.length));
	let line = 0;
	let lineStart = 0;
	for (let index = 0; index < bounded; index += 1) {
		const code = text.charCodeAt(index);
		if (code === 13 || code === 10) {
			if (code === 13 && text.charCodeAt(index + 1) === 10) {
				if (index + 1 === bounded) return { line, character: index - lineStart };
				index++;
			}
			line += 1;
			lineStart = index + 1;
		}
	}
	return { line, character: bounded - lineStart };
}

export function offsetAt(text: string, position: LspPosition): number {
	if (position.line < 0) return 0;
	const lineBreaks = /\r\n|[\r\n]/g;
	let line = 0;
	let start = 0;
	while (line < position.line) {
		if (!lineBreaks.exec(text)) return text.length;
		start = lineBreaks.lastIndex;
		line++;
	}
	if (position.character <= 0) return start;
	const end = lineBreaks.exec(text)?.index ?? text.length;
	return Math.min(start + position.character, end);
}

export function applyContentChanges(text: string, changes: ContentChange[]) {
	let next = text;
	for (const change of changes) {
		if (!change.range) {
			next = change.text;
			continue;
		}
		const start = offsetAt(next, change.range.start);
		const end = offsetAt(next, change.range.end);
		next = `${next.slice(0, start)}${change.text}${next.slice(end)}`;
	}
	return next;
}

export function uriToPath(uri: string) {
	try {
		const parsed = new URL(uri);
		return decodeURIComponent(parsed.pathname || uri);
	} catch {
		return uri;
	}
}

export function pathToUri(path: string) {
	const normalized = path.startsWith('/') ? path : `/${path}`;
	return `file://${normalized.split('/').map(encodeURIComponent).join('/')}`;
}

export function fullDocumentRange(text: string): LspRange {
	return {
		start: { line: 0, character: 0 },
		end: positionAt(text, text.length)
	};
}

export function startWorkerLanguageServer(
	service: WorkerLanguageService,
	scope: WorkerScope = globalThis as unknown as WorkerScope
) {
	const documents = new Map<string, LspDocument>();
	const diagnosticVersions = new Map<string, number>();
	let initialized = false;
	let ready = false;
	let shutdown = false;
	let initialization: Promise<void> | undefined;
	let disposal: Promise<void> | undefined;
	let debug = false;
	let fallbackProgress = 0;

	const send = (message: unknown) => scope.postMessage(message);
	const sendProgress = (stage: string, loaded?: number, total?: number) => {
		if (ready || shutdown) return;
		if (isProgressValue(loaded) && isProgressValue(total) && total > 0) {
			fallbackProgress = Math.max(fallbackProgress, progressRatio(loaded, total, 0.95));
			send({ type: 'progress', stage, loaded, total });
			return;
		}
		fallbackProgress = nextFallbackProgress(fallbackProgress, stage, 0.95);
		send({ type: 'progress', stage, loaded: fallbackProgress, total: 1 });
	};
	const respond = (id: string | number | null, result: unknown) =>
		send({ jsonrpc: '2.0', id, result });
	const respondError = (
		id: string | number | null,
		code: number,
		message: string,
		data?: unknown
	) =>
		send({
			jsonrpc: '2.0',
			id,
			error: { code, message, ...(data === undefined ? {} : { data }) }
		});
	const publishDiagnostics = (uri: string, diagnostics: LspDiagnostic[]) =>
		send({
			jsonrpc: '2.0',
			method: 'textDocument/publishDiagnostics',
			params: { uri, diagnostics }
		});
	const context: LspDocumentContext = {
		documents,
		publishDiagnostics,
		reportProgress(stage, loaded, total) {
			sendProgress(stage, loaded, total);
		}
	};

	const diagnosticTimers = new Map<string, ReturnType<typeof setTimeout>>();
	const pendingDiagnostics = new Map<string, { document: LspDocument; version: number }>();
	let diagnosticsActive = false;
	const isCurrentDiagnostic = (document: LspDocument, version: number) =>
		!shutdown &&
		diagnosticVersions.get(document.uri) === version &&
		documents.get(document.uri) === document;

	// Track each entry point's contribution so closing or fixing one entry preserves other errors.
	const projectReports = new Map<string, ReadonlyMap<string, LspDiagnostic[]>>();
	const publishResult = (
		entry: string,
		result: LspDiagnostic[] | ReadonlyMap<string, LspDiagnostic[]>
	) => {
		if (Array.isArray(result)) {
			if (!service.diagnosticsByUri) {
				publishDiagnostics(entry, result);
				return;
			}
			result = result.length ? new Map([[entry, result]]) : new Map();
		}
		const affected = new Set([
			entry,
			...(projectReports.get(entry)?.keys() ?? []),
			...result.keys()
		]);
		if (result.size) projectReports.set(entry, result);
		else projectReports.delete(entry);
		for (const uri of affected) {
			const unique = new Map<string, LspDiagnostic>();
			for (const contribution of projectReports.values()) {
				for (const diagnostic of contribution.get(uri) ?? [])
					unique.set(JSON.stringify(diagnostic), diagnostic);
			}
			publishDiagnostics(uri, [...unique.values()]);
		}
	};
	const runDiagnostics = async (document: LspDocument, version: number) => {
		if (!isCurrentDiagnostic(document, version)) return;
		try {
			const diagnostics = service.diagnosticsByUri
				? await service.diagnosticsByUri(document, context)
				: await service.diagnostics?.(document, context);
			if (isCurrentDiagnostic(document, version))
				publishResult(document.uri, diagnostics || []);
		} catch (error) {
			if (debug)
				console.error(`[wasm-idle:lsp-worker:${service.name}] diagnostics failed`, error);
			if (!isCurrentDiagnostic(document, version)) return;
			publishResult(document.uri, [
				{
					range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
					severity: 1,
					source: service.name,
					message: error instanceof Error ? error.message : String(error)
				}
			]);
		}
	};

	const drainDiagnostics = async () => {
		if (diagnosticsActive) return;
		diagnosticsActive = true;
		try {
			while (!shutdown && pendingDiagnostics.size) {
				const [uri, next] = pendingDiagnostics.entries().next().value!;
				pendingDiagnostics.delete(uri);
				await runDiagnostics(next.document, next.version);
			}
		} finally {
			diagnosticsActive = false;
		}
	};

	const clearDiagnosticWork = () => {
		for (const timer of diagnosticTimers.values()) clearTimeout(timer);
		diagnosticTimers.clear();
		pendingDiagnostics.clear();
	};

	const dispose = () => {
		shutdown = true;
		clearDiagnosticWork();
		projectReports.clear();
		return (disposal ??= Promise.resolve(initialization).then(() => service.dispose?.()));
	};

	const scheduleDiagnostics = (document: LspDocument) => {
		if ((!service.diagnostics && !service.diagnosticsByUri) || shutdown) return;
		const version = (diagnosticVersions.get(document.uri) || 0) + 1;
		diagnosticVersions.set(document.uri, version);
		clearTimeout(diagnosticTimers.get(document.uri));
		// A newer edit must debounce before replacing work whose timer already fired.
		pendingDiagnostics.delete(document.uri);
		diagnosticTimers.set(
			document.uri,
			setTimeout(
				() => {
					diagnosticTimers.delete(document.uri);
					if (!isCurrentDiagnostic(document, version)) return;
					if (service.diagnosticScheduling === 'latest-only') {
						pendingDiagnostics.set(document.uri, { document, version });
						void drainDiagnostics();
					} else {
						void runDiagnostics(document, version);
					}
				},
				Math.max(0, service.diagnosticDelay || 0)
			)
		);
	};

	const getDocument = (params: Record<string, any> | undefined) => {
		const uri = params?.textDocument?.uri;
		return typeof uri === 'string' ? documents.get(uri) : undefined;
	};

	const handleRequest = async (message: JsonRpcMessage) => {
		const id = message.id ?? null;
		const params = message.params || {};
		try {
			if (shutdown && message.method !== 'shutdown') {
				respondError(id, -32600, 'Language server has shut down');
				return;
			}
			switch (message.method) {
				case 'initialize': {
					const rootUri = params.rootUri ?? params.workspaceFolders?.[0]?.uri;
					if (typeof rootUri === 'string') context.rootUri = rootUri;
					respond(id, {
						capabilities: {
							textDocumentSync: {
								openClose: true,
								change: 2,
								save: { includeText: true }
							},
							...(service.capabilities || {})
						},
						serverInfo: {
							name: service.name,
							...(service.version ? { version: service.version } : {})
						}
					});
					return;
				}
				case 'shutdown':
					await dispose();
					respond(id, null);
					return;
			}

			const document = getDocument(params);
			if (!document) {
				switch (message.method) {
					case 'textDocument/completion':
					case 'textDocument/hover':
					case 'textDocument/definition':
					case 'textDocument/signatureHelp':
						respond(id, null);
						return;
					case 'textDocument/documentSymbol':
					case 'textDocument/formatting':
						respond(id, []);
						return;
				}
				respondError(id, -32601, `Method not found: ${message.method}`);
				return;
			}
			const position = params.position as LspPosition;
			switch (message.method) {
				case 'textDocument/completion':
					respond(id, (await service.completion?.(document, position, context)) ?? null);
					return;
				case 'textDocument/hover':
					respond(id, (await service.hover?.(document, position, context)) ?? null);
					return;
				case 'textDocument/definition':
					respond(id, (await service.definition?.(document, position, context)) ?? null);
					return;
				case 'textDocument/signatureHelp':
					respond(
						id,
						(await service.signatureHelp?.(document, position, context)) ?? null
					);
					return;
				case 'textDocument/documentSymbol':
					respond(id, (await service.documentSymbols?.(document, context)) ?? []);
					return;
				case 'textDocument/formatting':
					respond(
						id,
						(await service.formatting?.(document, params.options || {}, context)) ?? []
					);
					return;
				default:
					respondError(id, -32601, `Method not found: ${message.method}`);
			}
		} catch (error) {
			respondError(id, -32603, error instanceof Error ? error.message : String(error));
		}
	};

	const refreshDiagnostics = (changed?: LspDocument) => {
		if (service.workspaceDiagnostics) {
			for (const document of documents.values()) scheduleDiagnostics(document);
		} else if (changed) scheduleDiagnostics(changed);
	};

	const handleNotification = async (message: JsonRpcMessage) => {
		const params = message.params || {};
		if (shutdown) return;
		switch (message.method) {
			case 'initialized':
				return;
			case 'exit':
				await dispose().catch((error) => {
					if (debug) console.error('Language server disposal failed', error);
				});
				return;
			case 'textDocument/didOpen': {
				const textDocument = params.textDocument;
				const document: LspDocument = {
					uri: textDocument.uri,
					languageId: textDocument.languageId || '',
					version: Number(textDocument.version || 0),
					text: textDocument.text || ''
				};
				if (debug) {
					console.debug(
						`[wasm-idle:lsp-worker:${service.name}] didOpen uri=${document.uri} version=${document.version} bytes=${document.text.length}`
					);
				}
				documents.set(document.uri, document);
				refreshDiagnostics(document);
				return;
			}
			case 'textDocument/didChange': {
				const current = getDocument(params);
				const textDocument = params.textDocument || {};
				const uri = textDocument.uri;
				if (!current && typeof uri !== 'string') return;
				const document: LspDocument = {
					...(current || { uri, languageId: '', version: 0, text: '' }),
					version: Number(textDocument.version ?? (current?.version ?? 0) + 1),
					text: applyContentChanges(current?.text || '', params.contentChanges || [])
				};
				if (debug) {
					console.debug(
						`[wasm-idle:lsp-worker:${service.name}] didChange uri=${document.uri} version=${document.version} bytes=${document.text.length}`
					);
				}
				documents.set(document.uri, document);
				refreshDiagnostics(document);
				return;
			}
			case 'textDocument/didSave': {
				const current = getDocument(params);
				if (!current) return;
				const document =
					typeof params.text === 'string' ? { ...current, text: params.text } : current;
				documents.set(document.uri, document);
				refreshDiagnostics(document);
				return;
			}
			case 'textDocument/didClose': {
				const document = getDocument(params);
				if (!document) return;
				documents.delete(document.uri);
				diagnosticVersions.delete(document.uri);
				clearTimeout(diagnosticTimers.get(document.uri));
				diagnosticTimers.delete(document.uri);
				pendingDiagnostics.delete(document.uri);
				publishResult(document.uri, []);
				refreshDiagnostics();
				await service.close?.(document, context);
			}
		}
	};

	scope.addEventListener('message', (event) => {
		const message = event.data as JsonRpcMessage & {
			type?: string;
			options?: unknown;
			persistentAssets?: LanguageToolPersistentOptions;
		};
		if (!message || typeof message !== 'object') return;
		if (message.type === 'init') {
			if (initialized || shutdown) return;
			initialized = true;
			const initOptions = message.options as { debug?: unknown } | null | undefined;
			debug = !!initOptions && typeof initOptions === 'object' && initOptions.debug === true;
			if (debug) {
				console.debug(`[wasm-idle:lsp-worker:${service.name}] init`);
			}
			sendProgress('startup', 0, 1);
			initialization = Promise.resolve()
				.then(() => {
					if (shutdown) return;
					if (message.persistentAssets)
						configureWorkerLanguageToolPersistentAssets(message.persistentAssets);
					return service.initialize?.(message.options, context);
				})
				.then(() => {
					if (shutdown) return;
					sendProgress('ready', 1, 1);
					ready = true;
					send({ type: 'ready' });
				})
				.catch((error) =>
					send({
						type: 'error',
						message: error instanceof Error ? error.message : String(error)
					})
				);
			return;
		}
		if (message.jsonrpc !== '2.0' || !message.method) return;
		if (message.id !== undefined) {
			void handleRequest(message);
		} else {
			void handleNotification(message);
		}
	});
}
