import {
	positionAt,
	type LspDiagnostic,
	type LspDocument,
	type LspPosition,
	type WorkerLanguageService
} from '../lsp.js';
import { runtimeModuleSiblingUrl, withLockedRuntimeWorker } from '@wasm-idle/core';
import { createLanguageToolWorker, importLanguageToolModule } from '../runtime-module.js';

export interface FortranWorkerOptions {
	analyzerUrl?: string;
}

export interface FortranAnalyzerDiagnostic {
	message: string;
	lineNumber?: number;
	columnNumber?: number;
	severity?: 'error' | 'warning' | 'info';
}

export interface FortranAnalyzer {
	analyze(
		code: string,
		fileName: string
	): Promise<FortranAnalyzerDiagnostic[]> | FortranAnalyzerDiagnostic[];
	dispose?: () => void | Promise<void>;
}

export type LoadFortranAnalyzer = (options: FortranWorkerOptions) => Promise<FortranAnalyzer>;

const FORTRAN_KEYWORDS = [
	'program',
	'module',
	'subroutine',
	'function',
	'implicit none',
	'integer',
	'real',
	'complex',
	'logical',
	'character',
	'parameter',
	'allocatable',
	'do',
	'if',
	'then',
	'else',
	'select case',
	'contains',
	'end',
	'use',
	'call',
	'print',
	'read',
	'write'
] as const;

const FORTRAN_HOVER: Record<string, string> = {
	program: 'Defines a main Fortran program unit.',
	module: 'Defines a module containing declarations and procedures.',
	subroutine: 'Defines a procedure called with CALL.',
	function: 'Defines a procedure that returns a value.',
	'implicit none': 'Requires explicit declarations for identifiers.',
	contains: 'Separates a program unit from its internal procedures.',
	allocatable: 'Marks an object whose storage can be allocated dynamically.'
};

async function loadExternalAnalyzer(options: FortranWorkerOptions): Promise<FortranAnalyzer> {
	if (!options.analyzerUrl) {
		throw new Error('Fortran language server requires analyzerUrl');
	}
	const module = await importLanguageToolModule<Record<string, any>>(options.analyzerUrl);
	const factory =
		typeof module.createFortranAnalyzer === 'function'
			? module.createFortranAnalyzer
			: typeof module.default === 'function'
				? module.default
				: null;
	if (!factory) {
		throw new Error(
			'Fortran analyzer module must export createFortranAnalyzer or a default factory'
		);
	}
	// The analyzer runs LFortran in a nested Worker, which cannot reach the cache.
	const analyzerUrl = options.analyzerUrl;
	const [workerUrl, ...assetUrls] = [
		'analyzer-worker.js',
		'lfortran.js',
		'lfortran.wasm',
		'lfortran.data'
	].flatMap((name) => {
		const url = runtimeModuleSiblingUrl(name, analyzerUrl);
		return url ? [url + (/\?[^#]*/u.exec(analyzerUrl)?.[0] ?? '')] : [];
	});
	const worker = workerUrl ? await createLanguageToolWorker(workerUrl, assetUrls) : undefined;
	const analyzer = await withLockedRuntimeWorker<FortranAnalyzer>(
		workerUrl,
		worker,
		async () => await factory()
	);
	if (!worker) return analyzer;
	return {
		analyze: (code, fileName) => analyzer.analyze(code, fileName),
		async dispose() {
			try {
				await analyzer.dispose?.();
			} finally {
				worker.dispose();
			}
		}
	};
}

const wordAt = (text: string, position: LspPosition) => {
	const line = text.split('\n')[position.line] || '';
	const character = Math.max(0, Math.min(position.character, line.length));
	for (const phrase of line.matchAll(/\bimplicit[ \t]+none\b/giu)) {
		if (phrase.index <= character && character < phrase.index + phrase[0].length)
			return 'implicit none';
	}
	return (
		(line.slice(0, character).match(/[A-Za-z_][A-Za-z0-9_]*$/u)?.[0] || '') +
		(line.slice(character).match(/^[A-Za-z0-9_]*/u)?.[0] || '')
	).toLowerCase();
};

const diagnosticFor = (diagnostic: FortranAnalyzerDiagnostic): LspDiagnostic => {
	const line = Math.max(0, Number(diagnostic.lineNumber || 1) - 1);
	const character = Math.max(0, Number(diagnostic.columnNumber || 1) - 1);
	return {
		range: {
			start: { line, character },
			end: { line, character: character + 1 }
		},
		severity: diagnostic.severity === 'warning' ? 2 : diagnostic.severity === 'info' ? 3 : 1,
		source: 'fortran',
		message: diagnostic.message
	};
};

export function createFortranWorkerService(
	loadAnalyzer: LoadFortranAnalyzer = loadExternalAnalyzer
): WorkerLanguageService {
	let analyzer: FortranAnalyzer | null = null;
	let cached: { key: string; diagnostics: Promise<LspDiagnostic[]> } | undefined;

	return {
		name: 'wasm-idle-fortran-lsp',
		diagnosticDelay: 250,
		capabilities: {
			completionProvider: { triggerCharacters: [' ', ':', '%'] },
			hoverProvider: true,
			documentSymbolProvider: true
		},
		async initialize(options, context) {
			const config = (options || {}) as FortranWorkerOptions;
			context.reportProgress('load-fortran-analyzer');
			analyzer = await loadAnalyzer(config);
			cached = undefined;
		},
		async diagnostics(document) {
			if (!analyzer) return [];
			const key = `${document.uri}\n${document.text}`;
			if (cached?.key === key) return cached.diagnostics;
			const diagnostics = Promise.resolve(
				analyzer.analyze(document.text, document.uri.split('/').pop() || 'main.f90')
			).then((result) => result.map(diagnosticFor));
			cached = { key, diagnostics };
			try {
				return await diagnostics;
			} catch (error) {
				if (cached?.diagnostics === diagnostics) cached = undefined;
				throw error;
			}
		},
		completion() {
			return {
				isIncomplete: false,
				items: FORTRAN_KEYWORDS.map((label) => ({
					label,
					kind: 14,
					detail: FORTRAN_HOVER[label] || 'Fortran keyword'
				}))
			};
		},
		hover(document, position) {
			const word = wordAt(document.text, position);
			const description = FORTRAN_HOVER[word];
			if (typeof description !== 'string') return null;
			return {
				contents: {
					kind: 'markdown',
					value: `\`${word}\`\n\n${description}`
				}
			};
		},
		documentSymbols(document: LspDocument) {
			const symbols = [];
			const pattern =
				/^[ \t]*(?:(?:pure|impure|elemental|recursive|module|integer|real|complex|logical|character|double[ \t]+precision|type|class)(?:[ \t]*\([^)\r\n]*\)|\*\d+)?[ \t]+)*(program|module(?![ \t]+procedure\b)|subroutine|function)[ \t]+([A-Za-z_][A-Za-z0-9_]*)/gimu;
			for (const match of document.text.matchAll(pattern)) {
				const offset = match.index || 0;
				const endOffset = offset + match[0].length;
				const end = positionAt(document.text, endOffset);
				symbols.push({
					name: match[2],
					kind: match[1].toLowerCase() === 'module' ? 2 : 12,
					range: { start: positionAt(document.text, offset), end },
					selectionRange: {
						start: positionAt(document.text, endOffset - match[2].length),
						end
					}
				});
			}
			return symbols;
		},
		async dispose() {
			cached = undefined;
			await analyzer?.dispose?.();
			analyzer = null;
		}
	};
}
