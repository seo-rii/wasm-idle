import { expect, it } from 'vitest';
import { createTypeScriptWorkerService } from '../src/typescript/service.js';

it('does not expose a library at nonexistent workspace paths', async () => {
	const document = {
		uri: 'file:///workspace/main.ts',
		languageId: 'typescript',
		version: 1,
		text: '/// <reference path="./missing/lib.fixture.d.ts" />\nconst n = 1;'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createTypeScriptWorkerService('typescript');
	await service.initialize?.(
		{
			libFiles: { 'lib.fixture.d.ts': 'declare var fixture: number;' },
			compilerOptions: { noLib: true }
		},
		context
	);
	expect(await service.diagnostics?.(document, context)).toEqual(
		expect.arrayContaining([expect.objectContaining({ code: 6053 })])
	);
});
