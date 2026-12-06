import { expect, it } from 'vitest';
import { createWasmWorkerService } from '../src/wasm/service.js';

it('recognizes a comment ending at CR', async () => {
	const document = {
		uri: 'file:///workspace/main.wasm',
		languageId: 'wasm',
		version: 1,
		text: '# note\r0x0061736d01000000'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createWasmWorkerService();
	expect(await service.diagnostics?.(document, context)).toEqual([]);
});
