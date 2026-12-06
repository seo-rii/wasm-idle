import { expect, it } from 'vitest';
import { createTclWorkerService } from '../src/tcl/service.js';

it('lists Tcl procedures that use a bare or quoted argument list', async () => {
	const document = {
		uri: 'file:///workspace/main.tcl',
		languageId: 'tcl',
		version: 1,
		text: 'proc say args {return $args}\nproc add "x y" {expr {$x + $y}}'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createTclWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{ name: 'say' },
		{ name: 'add' }
	]);
});
