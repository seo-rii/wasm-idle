import { expect, it } from 'vitest';
import { createOctaveWorkerService } from '../src/octave/service.js';

it('distinguishes an assignment from a function declaration', async () => {
	const document = {
		uri: 'file:///workspace/main.octave',
		languageId: 'octave',
		version: 1,
		text: 'functionality = 1;\nfunction real()\nendfunction'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createOctaveWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([{ name: 'real' }]);
});
