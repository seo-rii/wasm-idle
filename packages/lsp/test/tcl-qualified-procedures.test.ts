import { expect, it } from 'vitest';
import { createTclWorkerService } from '../src/tcl/service.js';

it('include absolute Tcl procedure names in outlines', async () => {
	const document = { uri: 'file:///workspace/main.tcl', languageId: 'tcl', version: 1, text: '' };
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createTclWorkerService();
	document.text =
		'namespace eval ::Tools {}\nproc ::Tools::greet args {return $args}\nproc ::bye {} {}';
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{
			name: '::Tools::greet',
			selectionRange: { start: { line: 1, character: 5 }, end: { line: 1, character: 19 } }
		},
		{ name: '::bye' }
	]);
});
