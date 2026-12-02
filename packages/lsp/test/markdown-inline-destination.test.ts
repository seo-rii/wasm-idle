import { expect, it } from 'vitest';
import { createDocumentWorkerService } from '../src/document/service.js';

it('mark the parsed Markdown link destination in diagnostics', async () => {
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
	for (const prefix of [
		'Literal \\[sample](#lost) then ',
		'![image](#lost) ',
		'> ' + String.fromCharCode(96) + 'x](#lost)' + String.fromCharCode(96) + ' '
	]) {
		document.text = prefix + '[real](#lost)';
		const start = document.text.lastIndexOf('#lost');
		expect((await service.diagnostics?.(document, context))?.map((d) => d.range)).toEqual([
			{ start: { line: 0, character: start }, end: { line: 0, character: start + 5 } }
		]);
	}
});
