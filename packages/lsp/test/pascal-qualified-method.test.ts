import { expect, it } from 'vitest';
import { createPascalWorkerService } from '../src/pascal/service.js';

it('select qualified Pascal method implementations', async () => {
	const document = {
		uri: 'file:///workspace/main.pascal',
		languageId: 'pascal',
		version: 1,
		text: ''
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createPascalWorkerService();
	document.text = 'procedure TGreeter.Greet;\nbegin end;\nfunction TGreeter.Count: integer;';
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{
			name: 'TGreeter.Greet',
			kind: 12,
			selectionRange: { start: { line: 0, character: 10 }, end: { line: 0, character: 24 } }
		},
		{ name: 'TGreeter.Count', kind: 12 }
	]);
});
