import * as ts from 'typescript';
import { decompressGzip } from '@wasm-idle/llvm-core';
import { fetchBoundedExternalAsset } from '../external-asset.js';
import {
	fullDocumentRange,
	offsetAt,
	pathToUri,
	positionAt,
	uriToPath,
	type LspDiagnostic,
	type LspDocument,
	type LspDocumentContext,
	type LspPosition,
	type LspTextEdit,
	type WorkerLanguageService
} from '../lsp.js';

export type TypeScriptLanguage = 'javascript' | 'typescript';

export interface TypeScriptWorkerOptions {
	language: TypeScriptLanguage;
	compilerOptions?: ts.CompilerOptions;
	extraLibs?: Record<string, string>;
	libFiles?: Record<string, string>;
	libUrl?: string;
}

type LoadTypeScriptLibs = () => Promise<Record<string, string>>;

const normalizePath = (value: string) => {
	const normalized = value.replaceAll('\\', '/');
	return normalized.startsWith('/') ? normalized : `/${normalized}`;
};

const displayParts = (parts: readonly ts.SymbolDisplayPart[] | undefined) =>
	ts.displayPartsToString(parts ? [...parts] : undefined);

// LSP positions use UTF-16 offsets and treat a CRLF pair as one break. Scanning
// from line one for each completion/diagnostic is quadratic in a large document.
const lineIndex = new WeakMap<LspDocument, { text: string; starts: number[] }>();
function documentPosition(document: LspDocument, offset: number): LspPosition {
	const { text } = document;
	let index = lineIndex.get(document);
	if (!index || index.text !== text) {
		const starts = [0];
		const breaks = /\r\n|[\r\n]/gu;
		while (breaks.exec(text)) starts.push(breaks.lastIndex);
		lineIndex.set(document, (index = { text, starts }));
	}
	const { starts } = index;
	const bounded = Math.max(0, Math.min(offset, text.length));
	let line = 0;
	let high = starts.length;
	while (line + 1 < high) {
		const middle = Math.floor((line + high) / 2);
		if (starts[middle] <= bounded) line = middle;
		else high = middle;
	}
	const insideCRLF = text[bounded - 1] === '\r' && text[bounded] === '\n';
	return { line, character: bounded - starts[line] - Number(insideCRLF) };
}

const rangeForSpan = (document: LspDocument, span: ts.TextSpan) => ({
	start: documentPosition(document, span.start),
	end: documentPosition(document, span.start + span.length)
});

const preferences: ts.UserPreferences = {
	includeCompletionsForModuleExports: true,
	includeCompletionsWithInsertText: true
};

const diagnosticSeverity = (category: ts.DiagnosticCategory): 1 | 2 | 3 | 4 => {
	switch (category) {
		case ts.DiagnosticCategory.Warning:
			return 2;
		case ts.DiagnosticCategory.Suggestion:
			return 4;
		case ts.DiagnosticCategory.Message:
			return 3;
		default:
			return 1;
	}
};

const scriptElementKindValue = (kind: ts.ScriptElementKind) => String(kind);

const completionKind = (kind: ts.ScriptElementKind) => {
	const kinds = ts.ScriptElementKind;
	if (kind === kinds.keyword) return 14;
	if (kind === kinds.moduleElement || kind === kinds.externalModuleName) return 9;
	if (kind === kinds.classElement) return 7;
	if (kind === kinds.interfaceElement) return 8;
	if (kind === kinds.enumElement) return 13;
	if (kind === kinds.enumMemberElement) return 20;
	if (kind === kinds.memberFunctionElement || scriptElementKindValue(kind) === 'method') return 2;
	if (kind === kinds.functionElement || kind === kinds.localFunctionElement) return 3;
	if (kind === kinds.constructorImplementationElement) return 4;
	if (kind === kinds.memberVariableElement || kind === kinds.memberGetAccessorElement) return 5;
	if (kind === kinds.constElement) return 21;
	if (
		kind === kinds.variableElement ||
		kind === kinds.localVariableElement ||
		kind === kinds.parameterElement
	) {
		return 6;
	}
	if (kind === kinds.typeElement || kind === kinds.typeParameterElement) return 25;
	if (kind === kinds.string) return 1;
	return 6;
};

const symbolKind = (kind: ts.ScriptElementKind) => {
	const kinds = ts.ScriptElementKind;
	if (kind === kinds.moduleElement || kind === kinds.externalModuleName) return 2;
	if (kind === kinds.classElement) return 5;
	if (scriptElementKindValue(kind) === 'method' || kind === kinds.memberFunctionElement) return 6;
	if (kind === kinds.memberGetAccessorElement || kind === kinds.memberSetAccessorElement)
		return 7;
	if (kind === kinds.memberVariableElement) return 8;
	if (kind === kinds.constructorImplementationElement) return 9;
	if (kind === kinds.enumElement) return 10;
	if (kind === kinds.enumMemberElement) return 22;
	if (kind === kinds.interfaceElement) return 11;
	if (kind === kinds.functionElement || kind === kinds.localFunctionElement) return 12;
	if (kind === kinds.constElement) return 14;
	return 13;
};

const scriptKind = (fileName: string) => {
	if (fileName.endsWith('.json')) return ts.ScriptKind.JSON;
	if (fileName.endsWith('.tsx')) return ts.ScriptKind.TSX;
	if (fileName.endsWith('.jsx')) return ts.ScriptKind.JSX;
	if (fileName.endsWith('.js') || fileName.endsWith('.mjs') || fileName.endsWith('.cjs')) {
		return ts.ScriptKind.JS;
	}
	return ts.ScriptKind.TS;
};

async function loadTypeScriptLibsFromUrl(url: string | URL) {
	const compressed = await fetchBoundedExternalAsset({
		url,
		label: 'TypeScript standard libraries'
	});
	const bytes = await decompressGzip(compressed, url);
	return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, string>;
}

export function createTypeScriptWorkerService(
	defaultLanguage: TypeScriptLanguage,
	loadLibs?: LoadTypeScriptLibs
): WorkerLanguageService {
	let language = defaultLanguage;
	let context: LspDocumentContext;
	let languageService: ts.LanguageService;
	let compilerOptions: ts.CompilerOptions;
	let libFiles: Record<string, string> = {};
	let extraLibs: Record<string, string> = {};
	const versions = new WeakMap<LspDocument, number>();
	let nextVersion = 0;

	const documentForFileName = (fileName: string) => {
		const normalized = normalizePath(fileName);
		for (const document of context.documents.values()) {
			if (normalizePath(uriToPath(document.uri)) === normalized) return document;
		}
		return undefined;
	};

	const sourceTextForFileName = (fileName: string) =>
		documentForFileName(fileName)?.text ??
		extraLibs[normalizePath(fileName)] ??
		libFiles[normalizePath(fileName).slice(1)];

	const host: ts.LanguageServiceHost = {
		getCompilationSettings: () => compilerOptions,
		getScriptFileNames: () => [
			...new Set([
				...Array.from(context.documents.values(), (document) =>
					normalizePath(uriToPath(document.uri))
				),
				...Object.keys(extraLibs).map(normalizePath)
			])
		],
		getScriptVersion(fileName) {
			const document = documentForFileName(fileName);
			if (!document) return 'static';
			// LSP document versions can restart at one after a close and reopen.
			let revision = versions.get(document);
			if (revision === undefined) {
				revision = ++nextVersion;
				versions.set(document, revision);
			}
			return revision + ':' + document.version;
		},
		getScriptSnapshot(fileName) {
			const source = sourceTextForFileName(fileName);
			return source === undefined ? undefined : ts.ScriptSnapshot.fromString(source);
		},
		getScriptKind: scriptKind,
		getCurrentDirectory: () => '/workspace',
		getDefaultLibFileName: () => '/lib.es2022.full.d.ts',
		fileExists: (fileName) =>
			!!documentForFileName(fileName) ||
			Object.hasOwn(extraLibs, normalizePath(fileName)) ||
			Object.hasOwn(libFiles, normalizePath(fileName).slice(1)),
		readFile: sourceTextForFileName,
		readDirectory: () => [],
		directoryExists: () => true,
		useCaseSensitiveFileNames: () => true,
		getNewLine: () => '\n'
	};

	const convertDiagnostic = (document: LspDocument, diagnostic: ts.Diagnostic): LspDiagnostic => {
		const start = diagnostic.start ?? 0;
		const length = diagnostic.length ?? 1;
		return {
			range: {
				start: documentPosition(document, start),
				end: documentPosition(document, start + Math.max(length, 1))
			},
			severity: diagnosticSeverity(diagnostic.category),
			code: diagnostic.code,
			source: language === 'typescript' ? 'typescript' : 'javascript',
			message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
		};
	};

	const locationForSpan = (fileName: string, textSpan: ts.TextSpan) => {
		const source = sourceTextForFileName(fileName) ?? '';
		return {
			uri: documentForFileName(fileName)?.uri ?? pathToUri(normalizePath(fileName)),
			range: {
				start: positionAt(source, textSpan.start),
				end: positionAt(source, textSpan.start + textSpan.length)
			}
		};
	};

	return {
		name:
			defaultLanguage === 'typescript'
				? 'wasm-idle-typescript-lsp'
				: 'wasm-idle-javascript-lsp',
		workspaceDiagnostics: true,
		diagnosticScheduling: 'latest-only',
		version: ts.version,
		capabilities: {
			completionProvider: {
				resolveProvider: true,
				triggerCharacters: ['.', '"', "'", '/', '@', '<']
			},
			hoverProvider: true,
			definitionProvider: true,
			signatureHelpProvider: {
				triggerCharacters: ['(', ',', '<']
			},
			documentSymbolProvider: true,
			documentFormattingProvider: true
		},
		async initialize(options, nextContext) {
			const config = (options || {}) as TypeScriptWorkerOptions;
			language = config.language || defaultLanguage;
			context = nextContext;
			context.reportProgress('load-typescript-libs');
			if (config.libFiles) {
				libFiles = config.libFiles;
			} else if (config.libUrl) {
				libFiles = await loadTypeScriptLibsFromUrl(config.libUrl);
			} else if (loadLibs) {
				libFiles = await loadLibs();
			} else {
				throw new Error(
					'TypeScript language server requires an externally hosted standard-library URL'
				);
			}
			extraLibs = Object.fromEntries(
				Object.entries(config.extraLibs || {}).map(([fileName, source]) => [
					normalizePath(fileName),
					source
				])
			);
			compilerOptions = {
				target: ts.ScriptTarget.ES2022,
				module: ts.ModuleKind.ESNext,
				moduleResolution: ts.ModuleResolutionKind.Bundler,
				allowJs: language === 'javascript',
				checkJs: language === 'javascript',
				strict: true,
				noEmit: true,
				allowNonTsExtensions: true,
				lib: ['lib.es2022.full.d.ts'],
				...config.compilerOptions
			};
			languageService = ts.createLanguageService(host, ts.createDocumentRegistry());
		},
		diagnostics(document) {
			const fileName = normalizePath(uriToPath(document.uri));
			return [
				...languageService.getSyntacticDiagnostics(fileName),
				...languageService.getSemanticDiagnostics(fileName),
				...languageService.getSuggestionDiagnostics(fileName)
			].map((diagnostic) => convertDiagnostic(document, diagnostic));
		},
		completion(document, position) {
			const fileName = normalizePath(uriToPath(document.uri));
			const offset = offsetAt(document.text, position);
			const completions = languageService.getCompletionsAtPosition(
				fileName,
				offset,
				preferences
			);
			if (!completions) return null;
			const format = ts.getDefaultFormatCodeSettings(
				document.text.includes('\r\n') ? '\r\n' : '\n'
			);
			const revision = host.getScriptVersion(fileName);
			return {
				isIncomplete: false,
				items: completions.entries.map((entry) => {
					// Clients may commit without resolving. Compute import edits eagerly.
					const details =
						entry.hasAction || entry.source
							? languageService.getCompletionEntryDetails(
									fileName,
									offset,
									entry.name,
									format,
									entry.source,
									preferences,
									entry.data
								)
							: undefined;
					const replacementSpan = entry.replacementSpan ??
						completions.optionalReplacementSpan ?? { start: offset, length: 0 };
					let newText = entry.insertText ?? entry.name;
					const additionalTextEdits: LspTextEdit[] = [];
					const action = details?.codeActions?.find(
						({ changes, commands }) =>
							!commands?.length &&
							changes.every((file) => !file.isNewFile && file.fileName === fileName)
					);
					for (const file of action?.changes ?? []) {
						for (const change of file.textChanges) {
							if (
								!change.span.length &&
								change.span.start === replacementSpan.start
							) {
								newText = change.newText + newText;
							} else {
								additionalTextEdits.push({
									range: rangeForSpan(document, change.span),
									newText: change.newText
								});
							}
						}
					}
					return {
						label: entry.name,
						kind: completionKind(entry.kind),
						sortText: entry.sortText,
						insertText: entry.insertText,
						textEdit: { range: rangeForSpan(document, replacementSpan), newText },
						...(additionalTextEdits.length ? { additionalTextEdits } : {}),
						...(details
							? {
									detail: displayParts(details.displayParts),
									documentation: displayParts(details.documentation)
								}
							: {
									data: {
										uri: document.uri,
										version: document.version,
										revision,
										offset
									}
								})
					};
				})
			};
		},
		resolveCompletion(document, item) {
			const data = item.data as { revision?: string; offset?: number } | undefined;
			const fileName = normalizePath(uriToPath(document.uri));
			if (
				!data ||
				data.revision !== host.getScriptVersion(fileName) ||
				typeof item.label !== 'string' ||
				typeof data.offset !== 'number' ||
				!Number.isSafeInteger(data.offset) ||
				data.offset < 0 ||
				data.offset > document.text.length
			)
				return item;
			const details = languageService.getCompletionEntryDetails(
				fileName,
				data.offset,
				item.label,
				undefined,
				undefined,
				preferences,
				undefined
			);
			return details
				? {
						...item,
						detail: displayParts(details.displayParts),
						documentation: displayParts(details.documentation)
					}
				: item;
		},
		hover(document, position) {
			const fileName = normalizePath(uriToPath(document.uri));
			const info = languageService.getQuickInfoAtPosition(
				fileName,
				offsetAt(document.text, position)
			);
			if (!info) return null;
			return {
				contents: {
					kind: 'markdown',
					value: `\`\`\`${language === 'typescript' ? 'typescript' : 'javascript'}\n${displayParts(info.displayParts)}\n\`\`\`${displayParts(info.documentation) ? `\n\n${displayParts(info.documentation)}` : ''}`
				},
				range: {
					start: documentPosition(document, info.textSpan.start),
					end: documentPosition(document, info.textSpan.start + info.textSpan.length)
				}
			};
		},
		definition(document, position) {
			const fileName = normalizePath(uriToPath(document.uri));
			return (
				languageService
					.getDefinitionAtPosition(fileName, offsetAt(document.text, position))
					?.map((definition) =>
						locationForSpan(definition.fileName, definition.textSpan)
					) || null
			);
		},
		signatureHelp(document, position) {
			const fileName = normalizePath(uriToPath(document.uri));
			const help = languageService.getSignatureHelpItems(
				fileName,
				offsetAt(document.text, position),
				undefined
			);
			if (!help) return null;
			return {
				signatures: help.items.map((item) => ({
					label: `${displayParts(item.prefixDisplayParts)}${item.parameters
						.map((parameter) => displayParts(parameter.displayParts))
						.join(
							displayParts(item.separatorDisplayParts)
						)}${displayParts(item.suffixDisplayParts)}`,
					documentation: displayParts(item.documentation),
					parameters: item.parameters.map((parameter) => ({
						label: displayParts(parameter.displayParts),
						documentation: displayParts(parameter.documentation)
					}))
				})),
				activeSignature: help.selectedItemIndex,
				activeParameter: help.argumentIndex
			};
		},
		documentSymbols(document) {
			const fileName = normalizePath(uriToPath(document.uri));
			const tree = languageService.getNavigationTree(fileName);
			const convert = (item: ts.NavigationTree): any[] =>
				item.childItems?.map((child) => ({
					name: child.text,
					kind: symbolKind(child.kind),
					range: {
						start: documentPosition(
							document,
							child.spans.length
								? Math.min(...child.spans.map((span) => span.start))
								: 0
						),
						end: documentPosition(
							document,
							child.spans.reduce(
								(end, span) => Math.max(end, span.start + span.length),
								0
							)
						)
					},
					selectionRange: {
						start: documentPosition(
							document,
							child.nameSpan?.start || child.spans[0]?.start || 0
						),
						end: documentPosition(
							document,
							(child.nameSpan?.start || child.spans[0]?.start || 0) +
								(child.nameSpan?.length || child.spans[0]?.length || 0)
						)
					},
					children: convert(child)
				})) || [];
			return convert(tree);
		},
		formatting(document, options) {
			const fileName = normalizePath(uriToPath(document.uri));
			return languageService
				.getFormattingEditsForDocument(fileName, {
					indentSize: Number(options.tabSize || 2),
					tabSize: Number(options.tabSize || 2),
					convertTabsToSpaces: options.insertSpaces !== false,
					newLineCharacter: document.text.match(/\r\n|[\r\n]/u)?.[0] ?? '\n',
					semicolons: ts.SemicolonPreference.Insert
				})
				.map((edit) => ({
					range: {
						start: documentPosition(document, edit.span.start),
						end: documentPosition(document, edit.span.start + edit.span.length)
					},
					newText: edit.newText
				}));
		},
		dispose() {
			languageService?.dispose();
		}
	};
}

export function replaceWholeDocument(document: LspDocument, newText: string) {
	return [{ range: fullDocumentRange(document.text), newText }];
}
