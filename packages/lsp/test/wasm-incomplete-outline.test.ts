import { expect, it } from 'vitest';
import { createWasmWorkerService } from '../src/wasm/service.js';

it('returns an empty outline while a module is incomplete', async () => {
	const document = {
		uri: 'file:///workspace/main.wasm',
		languageId: 'wasm',
		version: 1,
		text: '0x0061736d0100000001'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createWasmWorkerService();
	expect(await service.documentSymbols?.(document, context)).toEqual([]);
	expect(await service.diagnostics?.(document, context)).toHaveLength(1);
});
