import { expect, it } from 'vitest';
import { createOctaveWorkerService } from '../src/octave/service.js';

it('skips declarations between standalone block comment markers', async () => {
	const document = {
		uri: 'file:///workspace/main.octave',
		languageId: 'octave',
		version: 1,
		text: '%{\nfunction fake()\n%}\n#{\nclassdef Hidden\n#}\nfunction real()\nendfunction'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createOctaveWorkerService();
	expect(await service.documentSymbols?.(document, context)).toMatchObject([{ name: 'real' }]);
});
