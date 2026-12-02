import { expect, it } from 'vitest';
import { createOctaveWorkerService } from '../src/octave/service.js';

it('include Octave classes with declaration attributes', async () => {
	const document = {
		uri: 'file:///workspace/main.octave',
		languageId: 'octave',
		version: 1,
		text: ''
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createOctaveWorkerService();
	document.text =
		'classdef (Sealed = true) Example < handle\nendclassdef\nclassdef Plain\nendclassdef';
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{
			name: 'Example',
			kind: 5,
			selectionRange: { start: { line: 0, character: 25 }, end: { line: 0, character: 32 } }
		},
		{ name: 'Plain' }
	]);
});
