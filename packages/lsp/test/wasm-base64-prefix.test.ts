import { expect, it } from 'vitest';
import { createWasmWorkerService } from '../src/wasm/service.js';

it('honors an explicit base64 encoding', async () => {
	const document = {
		uri: 'file:///workspace/main.wasm',
		languageId: 'wasm',
		version: 1,
		text: 'base64:0061736d01000000'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createWasmWorkerService();
	expect(await service.diagnostics?.(document, context)).toHaveLength(1);
	expect(
		await service.diagnostics?.({ ...document, text: 'base64:AGFzbQEAAAA=' }, context)
	).toEqual([]);
});
