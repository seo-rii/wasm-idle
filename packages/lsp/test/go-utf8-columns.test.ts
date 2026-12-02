import { expect, it } from 'vitest';
import { createGoWorkerService } from '../src/go/service.js';

it('maps compiler byte columns into UTF-16 selections', async () => {
	const text = 'package main\nvar a = "한글"; var _ = missing';
	const uri = 'file:///workspace/main.go';
	const document = { uri, text, languageId: 'go', version: 1 };
	const context = {
		documents: new Map([[uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createGoWorkerService();
	const diagnostic = {
		lineNumber: 2,
		columnNumber: 27,
		endColumnNumber: 34,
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
		{ range: { start: { line: 1, character: 22 }, end: { line: 1, character: 29 } } }
	]);
});
