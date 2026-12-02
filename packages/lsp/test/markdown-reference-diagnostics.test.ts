import { expect, it } from 'vitest';
import { createDocumentWorkerService } from '../src/document/service.js';

it('report each broken Markdown reference definition once', async () => {
	const document = {
		uri: 'file:///workspace/main.document',
		languageId: 'document',
		version: 1,
		text: ''
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createDocumentWorkerService();
	await service.initialize?.({ language: 'markdown' }, context);
	document.text = '[one][ref] [two][REF] [inline](#absent)\n\n[ref]: #absent';
	const results = await service.diagnostics?.(document, context);
	expect(results?.map((item) => item.range.start)).toEqual([
		{ line: 2, character: 7 },
		{ line: 0, character: document.text.indexOf('#absent') }
	]);
});
