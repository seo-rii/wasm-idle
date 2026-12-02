import { expect, it } from 'vitest';
import { createPrologWorkerService } from '../src/prolog/service.js';

it('shows predicate and operator help in the same rule', async () => {
	const document = {
		uri: 'file:///workspace/main.prolog',
		version: 1,
		languageId: 'prolog',
		text: 'demo :- writeln(ok).'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createPrologWorkerService();
	expect(
		(await service.hover?.(document, { line: 0, character: 10 }, context))?.contents.value
	).toContain('Writes a term');
	expect(
		(await service.hover?.(document, { line: 0, character: 6 }, context))?.contents.value
	).toContain('Introduces a rule');
});
