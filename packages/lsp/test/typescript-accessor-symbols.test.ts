import { expect, it } from 'vitest';
import { createTypeScriptWorkerService } from '../src/typescript/service.js';

it('classify TypeScript accessor symbols as properties', async () => {
	const document = {
		uri: 'file:///workspace/main.ts',
		languageId: 'typescript',
		version: 1,
		text: ''
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createTypeScriptWorkerService('typescript', async () => ({}));
	document.text = 'class Sample { get readOnly(){return 1;} set writeOnly(x:number){} }';
	await service.initialize?.({ compilerOptions: { noLib: true } }, context);
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{
			name: 'Sample',
			children: [
				{ name: 'readOnly', kind: 7 },
				{ name: 'writeOnly', kind: 7 }
			]
		}
	]);
});
