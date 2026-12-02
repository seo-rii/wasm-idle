import { expect, it } from 'vitest';
import { createLispWorkerService } from '../src/lisp/service.js';

it('skips definitions used as quoted data', async () => {
	const document = {
		uri: 'file:///workspace/main.lisp',
		languageId: 'lisp',
		version: 1,
		text: "#| punctuation in comments: ; ' ( #| nested |# |#\n'(\n(define (fake) 1))\n(quote (\n(define (other) 2)))\n(define (real) 2)"
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createLispWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{ name: 'real', range: { start: { line: 5, character: 0 } } }
	]);
});
