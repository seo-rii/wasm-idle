import { expect, it } from 'vitest';
import { createWatWorkerService } from '../src/wat/service.js';

it('apply editor indentation to WABT formatted output', async () => {
	const document = { uri: 'file:///workspace/main.wat', languageId: 'wat', version: 1, text: '' };
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createWatWorkerService();
	await service.initialize?.({}, context);
	document.text = '(module (func (result i32) i32.const 1))';
	const format = (insertSpaces: boolean, tabSize: number) =>
		service.formatting!(document, { insertSpaces, tabSize }, context);
	const defaults = await format(true, 2);
	document.text = defaults[0]!.newText;
	for (const [insertSpaces, tabSize, unit] of [
		[false, 4, '\t'],
		[true, 4, '    ']
	] as const) {
		const edits = await format(insertSpaces, tabSize);
		expect(edits[0]?.newText).toContain('\n' + unit + '(func');
		expect(edits[0]?.newText).toContain('\n' + unit.repeat(2) + 'i32.const');
	}
});
