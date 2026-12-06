import { expect, it } from 'vitest';
import { createPascalWorkerService } from '../src/pascal/service.js';

it('skips declarations in block comments', async () => {
	const document = {
		uri: 'file:///workspace/main.pascal',
		languageId: 'pascal',
		version: 1,
		text: 'program Demo;\n(* outer { nested }\nprocedure Fake;\n*)\nprocedure RealOne; begin end;'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createPascalWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{ name: 'Demo' },
		{ name: 'RealOne' }
	]);
});
