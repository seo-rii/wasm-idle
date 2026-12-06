import { expect, it } from 'vitest';
import { createBeamWorkerService } from '../src/elixir/service.js';

it('skips declarations inside Elixir documentation strings', async () => {
	const document = {
		uri: 'file:///workspace/main.elixir',
		languageId: 'elixir',
		version: 1,
		text: 'defmodule Show do\n @doc """\n def fake(x)\n """\n def real(x), do: x\nend'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createBeamWorkerService('elixir');
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{ name: 'Show' },
		{ name: 'real', range: { start: { line: 4, character: 0 } } }
	]);
});
