import { expect, it } from 'vitest';
import { createTypeScriptWorkerService } from '../src/typescript/service.js';

it('classifies enum members independently of variables', async () => {
	const document = {
		uri: 'file:///workspace/main.ts',
		languageId: 'typescript',
		version: 1,
		text: 'enum Color { Red }'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createTypeScriptWorkerService('typescript');
	await service.initialize?.({ libFiles: {}, compilerOptions: { noLib: true } }, context);
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{ name: 'Color', kind: 10, children: [{ name: 'Red', kind: 22 }] }
	]);
});
