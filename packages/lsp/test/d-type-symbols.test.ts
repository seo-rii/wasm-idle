import { expect, it } from 'vitest';
import { createDWorkerService } from '../src/d/service.js';

it('keeps D aggregate types distinguishable in the outline', async () => {
	const document = {
		uri: 'file:///workspace/main.d',
		version: 1,
		languageId: 'd',
		text: 'enum Color { red, blue }\nstruct Point { int x; }\ninterface Shape {}\nclass Circle {}\nunion Value { int i; }'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createDWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{ name: 'Color', kind: 10 },
		{ name: 'Point', kind: 23 },
		{ name: 'Shape', kind: 11 },
		{ name: 'Circle', kind: 5 },
		{ name: 'Value', kind: 23 }
	]);
});
