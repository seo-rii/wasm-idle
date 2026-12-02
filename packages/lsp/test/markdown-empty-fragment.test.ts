import { expect, it } from 'vitest';
import { createDocumentWorkerService } from '../src/document/service.js';

it('accepts links to the top of the current document', async () => {
	const document = {
		uri: 'file:///workspace/main.document',
		languageId: 'document',
		version: 1,
		text: '[top](#) [invalid](#missing)\n\n# Hello'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createDocumentWorkerService();
	await service.initialize?.({ language: 'markdown' }, context);
	expect(await service.diagnostics?.(document, context)).toMatchObject([
		{ message: expect.stringContaining('#missing') }
	]);
});
