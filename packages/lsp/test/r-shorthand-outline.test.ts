import { expect, it } from 'vitest';
import { createRWorkerService } from '../src/r/service.js';

it('lists functions declared using either R syntax', async () => {
	const document = {
		uri: 'file:///workspace/main.r',
		version: 1,
		languageId: 'r',
		text: 'twice <- \\(x) x * 2\ncontrol <- function(x) twice(x)\nthird <- \\ (x) x'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createRWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{ name: 'twice' },
		{ name: 'control' },
		{ name: 'third' }
	]);
});
