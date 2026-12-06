import { expect, it } from 'vitest';
import { createPerlWorkerService } from '../src/perl/service.js';

it('selects only the Perl subroutine name after empty lines', async () => {
	const document = {
		uri: 'file:///workspace/main.perl',
		languageId: 'perl',
		version: 1,
		text: '\n\nsub real { }'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createPerlWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{
			name: 'real',
			selectionRange: { start: { line: 2, character: 4 }, end: { line: 2, character: 8 } }
		}
	]);
});
