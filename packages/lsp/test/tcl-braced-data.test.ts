import { expect, it } from 'vitest';
import { createTclWorkerService } from '../src/tcl/service.js';

it('ignores procedure-looking lines inside braced data', async () => {
	const document = {
		uri: 'file:///workspace/main.tcl',
		languageId: 'tcl',
		version: 1,
		text: 'set sample {\nproc fake {} {}\n}\nnamespace eval a {\nproc real {} {}\n}'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createTclWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([{ name: 'real' }]);
});
