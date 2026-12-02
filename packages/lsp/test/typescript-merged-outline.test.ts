import { expect, it } from 'vitest';
import { createTypeScriptWorkerService } from '../src/typescript/service.js';

it('includes both declarations in a merged namespace range', async () => {
	const document = {
		uri: 'file:///workspace/main.ts',
		languageId: 'typescript',
		version: 1,
		text: 'namespace Group { export const A = 1; }\nnamespace Group { export const B = 2; }'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createTypeScriptWorkerService('typescript');
	await service.initialize?.({ libFiles: {}, compilerOptions: { noLib: true } }, context);
	expect(await service.documentSymbols?.(document, context)).toMatchObject([
		{
			name: 'Group',
			range: { start: { line: 0 }, end: { line: 1 } },
			children: [{ name: 'A' }, { name: 'B' }]
		}
	]);
});
