import { expect, it } from 'vitest';
import { createDocumentWorkerService } from '../src/document/service.js';

it('accepts standalone CR as a YAML line break', async () => {
	const document = {
		uri: 'file:///workspace/main.document',
		languageId: 'document',
		version: 1,
		text: 'a: true\rb: false'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createDocumentWorkerService();
	await service.initialize?.({ language: 'yaml' }, context);
	expect(await service.diagnostics?.(document, context)).toEqual([]);
});
