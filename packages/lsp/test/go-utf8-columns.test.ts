import { expect, it } from 'vitest';
import { createGoWorkerService } from '../src/go/service.js';

it.each([
	['package main\nvar a = "한글"; var _ = missing', 2, 27, 22],
	['\uFEFFpackage main; var _ = missing', 1, 26, 23]
] as const)(
	'maps compiler byte columns into UTF-16 selections in %s',
	async (text, line, byte, character) => {
		const uri = 'file:///workspace/main.go';
		const document = { uri, text, languageId: 'go', version: 1 };
		const context = {
			documents: new Map([[uri, document]]),
			reportProgress() {},
			publishDiagnostics() {}
		};
		const service = createGoWorkerService();
		const diagnostic = {
			lineNumber: line,
			columnNumber: byte,
			endColumnNumber: byte + 7,
			severity: 'error',
			message: 'undefined: missing'
		};
		const compilerUrl =
			'data:text/javascript,' +
			encodeURIComponent(
				'export function createGoCompiler(){ return {compile:async()=>(' +
					JSON.stringify({ success: false, diagnostics: [diagnostic] }) +
					')} }'
			);
		await service.initialize?.({ compilerUrl }, context);
		expect(await service.diagnostics?.(document, context)).toMatchObject([
			{
				range: {
					start: { line: line - 1, character },
					end: { line: line - 1, character: character + 7 }
				}
			}
		]);
	}
);
