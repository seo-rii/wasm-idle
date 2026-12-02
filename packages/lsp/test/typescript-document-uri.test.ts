import { expect, it } from 'vitest';
import { createTypeScriptWorkerService } from '../src/typescript/service.js';

it('returns the URI of the open document for a definition', async () => {
	const document = {
		uri: 'untitled://editor/workspace/main.ts',
		languageId: 'typescript',
		version: 1,
		text: 'enum Color { Red }\nconst x = Color.Red;'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createTypeScriptWorkerService('typescript');
	await service.initialize?.({ libFiles: {}, compilerOptions: { noLib: true } }, context);
	expect(await service.definition?.(document, { line: 1, character: 17 }, context)).toMatchObject(
		[{ uri: document.uri }]
	);
});
