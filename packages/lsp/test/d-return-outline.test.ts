import { expect, it } from 'vitest';
import { createDWorkerService } from '../src/d/service.js';

it('does not treat a call following return as a declaration', async () => {
	const document = {
		uri: 'file:///workspace/main.d',
		version: 1,
		languageId: 'd',
		text: 'int add(int x) { return x+1; }\nint caller() {\n    return add(42);\n}'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createDWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{ name: 'add' },
		{ name: 'caller' }
	]);
});
