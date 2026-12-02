import { expect, it } from 'vitest';
import { createFortranWorkerService } from '../src/fortran/service.js';

it('resolve Fortran compound keyword hovers', async () => {
	const document = {
		uri: 'file:///workspace/main.fortran',
		languageId: 'fortran',
		version: 1,
		text: ''
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createFortranWorkerService();
	document.text = '  IMPLICIT\t  NoNe';
	for (const character of [2, 6, 13, 16]) {
		expect(await service.hover?.(document, { line: 0, character }, context)).toMatchObject({
			contents: { value: expect.stringContaining('explicit declarations') }
		});
	}
	document.text = 'implicit nonetheless';
	expect(await service.hover?.(document, { line: 0, character: 2 }, context)).toBeNull();
});
