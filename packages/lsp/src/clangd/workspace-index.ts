import { CLANGD_WORKSPACE_PATH, type ClangdSourceLanguage } from './config.js';
import type { ClangdWorkspaceFile } from './workspace.js';
import type { ClangdCompileCommand } from './compilation-database.js';

export function clangdFileLanguage(
	path: string,
	headerLanguage: ClangdSourceLanguage = 'CPP'
): ClangdSourceLanguage | undefined {
	if (path.endsWith('.h')) return headerLanguage;
	if (/\.c$/u.test(path)) return 'C';
	if (/\.m$/u.test(path)) return 'OBJC';
	if (/\.mm$/u.test(path)) return 'OBJCXX';
	if (/\.(?:C|cc|cpp|cxx|c\+\+|hh|hpp|hxx|ipp|inl|cppm|ixx)$/u.test(path)) return 'CPP';
}

const indexQueries = new Set([
	'workspace/symbol',
	'textDocument/references',
	'textDocument/definition',
	'textDocument/declaration',
	'textDocument/implementation',
	'textDocument/typeDefinition',
	'textDocument/rename',
	'textDocument/prepareCallHierarchy',
	'callHierarchy/incomingCalls',
	'callHierarchy/outgoingCalls',
	'textDocument/prepareTypeHierarchy',
	'typeHierarchy/subtypes',
	'typeHierarchy/supertypes'
]);
const languageIds = { C: 'c', CPP: 'cpp', OBJC: 'objective-c', OBJCXX: 'objective-cpp' };

interface WorkspaceMessage {
	method?: string;
	params?: {
		initializationOptions?: {
			compilationDatabaseChanges?: Record<string, ClangdCompileCommand>;
		};
		textDocument?: { uri: string };
	};
}

function pathForUri(uri?: string) {
	if (!uri) return;
	try {
		const url = new URL(uri);
		if (url.protocol === 'file:') return decodeURIComponent(url.pathname);
	} catch {
		return undefined;
	}
}

// clangd --sync still has its native dynamic FileIndex. Make project files visible to it
// when a query needs the whole project, without opening models in the editor.
export class ClangdWorkspaceIndex {
	private readonly files = new Map<string, { uri: string; languageId: string; text: string }>();
	private readonly ownedByEditor = new Set<string>();
	private readonly openedForIndex = new Set<string>();
	constructor(
		files: readonly ClangdWorkspaceFile[],
		readonly commands: Record<string, ClangdCompileCommand>,
		headerLanguage?: ClangdSourceLanguage
	) {
		for (const file of files) {
			const language = clangdFileLanguage(file.path, headerLanguage);
			if (!language) continue;
			const path = CLANGD_WORKSPACE_PATH + '/' + file.path;
			this.files.set(path, {
				uri: 'file://' + path.split('/').map(encodeURIComponent).join('/'),
				languageId: languageIds[language],
				text: file.content
			});
		}
	}

	forward(message: WorkspaceMessage, send: (value: unknown) => void) {
		const { method, params } = message;
		if (method === 'initialize' && Object.keys(this.commands).length) {
			const init = params?.initializationOptions;
			send({
				...message,
				params: {
					...params,
					initializationOptions: {
						...init,
						compilationDatabaseChanges: {
							...this.commands,
							...init?.compilationDatabaseChanges
						}
					}
				}
			});
			return;
		}
		const path = pathForUri(params?.textDocument?.uri);
		if (method === 'textDocument/didOpen' && path) {
			if (this.openedForIndex.delete(path))
				send({
					jsonrpc: '2.0',
					method: 'textDocument/didClose',
					params: { textDocument: { uri: params?.textDocument?.uri } }
				});
			this.ownedByEditor.add(path);
		} else if (method === 'textDocument/didClose' && path) this.ownedByEditor.delete(path);
		if (method && indexQueries.has(method)) {
			for (const [path, document] of this.files) {
				if (this.ownedByEditor.has(path) || this.openedForIndex.has(path)) continue;
				this.openedForIndex.add(path);
				send({
					jsonrpc: '2.0',
					method: 'textDocument/didOpen',
					params: { textDocument: { ...document, version: 0 } }
				});
			}
		}
		send(message);
	}

	hidesNotification(message: { method?: string; params?: { uri?: string } }) {
		if (
			message.method !== 'textDocument/publishDiagnostics' &&
			message.method !== 'textDocument/clangd.fileStatus'
		)
			return false;
		const path = pathForUri(message.params?.uri);
		return path !== undefined && this.openedForIndex.has(path);
	}
}
