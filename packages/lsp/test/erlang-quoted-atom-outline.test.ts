import { expect, it } from 'vitest';
import { createBeamWorkerService } from '../src/elixir/service.js';

it('lists functions whose names use quoted atoms', async () => {
	const document = {
		uri: 'file:///workspace/main.elixir',
		languageId: 'elixir',
		version: 1,
		text: "-module(example).\n'hello world'() -> ok.\nhello() -> ok."
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createBeamWorkerService('erlang');
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{ name: 'example' },
		{ name: "'hello world'" },
		{ name: 'hello' }
	]);
});
