import { expect, it } from 'vitest';
import { createLispWorkerService } from '../src/lisp/service.js';

it('distinguish Scheme value and procedure definitions', async () => {
	const document = {
		uri: 'file:///workspace/main.lisp',
		languageId: 'lisp',
		version: 1,
		text: ''
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createLispWorkerService();
	document.text =
		'(define total 3)\n(define name "Ada")\n(define (square x) (* x x))\n(define twice (lambda (x) (+ x x)))';
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{ name: 'total', kind: 13 },
		{ name: 'name', kind: 13 },
		{ name: 'square', kind: 12 },
		{ name: 'twice', kind: 12 }
	]);
});
