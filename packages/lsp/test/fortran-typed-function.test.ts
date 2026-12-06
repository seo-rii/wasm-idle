import { expect, it } from 'vitest';
import { createFortranWorkerService } from '../src/fortran/service.js';

it('lists a typed function and ignores module procedure references', async () => {
	const document = {
		uri: 'file:///workspace/main.fortran',
		languageId: 'fortran',
		version: 1,
		text: 'module m\ninterface run\nmodule procedure compute\nend interface\ncontains\ninteger function compute()\nend function\nend module'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createFortranWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{ name: 'm' },
		{ name: 'compute' }
	]);
});
