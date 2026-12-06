import { expect, it } from 'vitest';
import { createFortranWorkerService } from '../src/fortran/service.js';
import { createRubyWorkerService } from '../src/ruby/service.js';
import { createWatWorkerService } from '../src/wat/service.js';
import { createLuaWorkerService } from '../src/lua/service.js';

it('ignore inherited properties in language hover tables', async () => {
	const document = { uri: 'file:///workspace/main.lua', languageId: 'lua', version: 1, text: '' };
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const service = createLuaWorkerService();
	for (const provider of [
		service,
		createFortranWorkerService(),
		createRubyWorkerService(),
		createWatWorkerService()
	]) {
		for (const name of ['constructor', '__proto__']) {
			document.text = name;
			expect(await provider.hover?.(document, { line: 0, character: 1 }, context)).toBeNull();
		}
	}
	document.text = 'print';
	expect(await service.hover?.(document, { line: 0, character: 2 }, context)).toBeTruthy();
});
