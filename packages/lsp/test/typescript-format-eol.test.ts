import { expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { createTypeScriptWorkerService } from '../src/typescript/service.js';

it('preserve document line endings in TypeScript formatting', async () => {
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
	await service.initialize?.({ compilerOptions: { noLib: true } }, context);
	for (const eol of ['\r\n', '\n']) {
		document.text = 'if (true) { const a=1;' + eol + 'const b=2; }';
		document.version++;
		const edits = await service.formatting!(
			document,
			{ tabSize: 4, insertSpaces: true },
			context
		);
		const output = TextDocument.applyEdits(
			TextDocument.create(document.uri, 'typescript', document.version, document.text),
			edits
		);
		expect(output.match(/\r\n|[\r\n]/gu)).toEqual([eol, eol, eol]);
	}
});
