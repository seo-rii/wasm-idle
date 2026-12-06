import { expect, it } from 'vitest';
import { createRWorkerService } from '../src/r/service.js';

it('selects the name of an indented R function', async () => {
	const document = {
		uri: 'file:///workspace/main.r',
		version: 1,
		languageId: 'r',
		text: '\n  total <- function(x) x + 1'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createRWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{
			name: 'total',
			selectionRange: { start: { line: 1, character: 2 }, end: { line: 1, character: 7 } }
		}
	]);
});
