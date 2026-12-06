import { expect, it } from 'vitest';
import { createJanetWorkerService } from '../src/janet/service.js';

it('preserves dotted Janet function names', async () => {
	const document = {
		uri: 'file:///workspace/main.janet',
		version: 1,
		languageId: 'janet',
		text: '(defn increase.by [x] (+ x 1))'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createJanetWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{ name: 'increase.by' }
	]);
});
