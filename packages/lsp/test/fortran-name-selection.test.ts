import { expect, it } from 'vitest';
import { createFortranWorkerService } from '../src/fortran/service.js';

it('selects a module name even when it occurs in the keyword', async () => {
	const document = {
		uri: 'file:///workspace/main.fortran',
		languageId: 'fortran',
		version: 1,
		text: '\r\nmodule m'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createFortranWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{
			name: 'm',
			selectionRange: { start: { line: 1, character: 7 }, end: { line: 1, character: 8 } }
		}
	]);
});
