import { expect, it } from 'vitest';
import { createRWorkerService } from '../src/r/service.js';
import { createPrologWorkerService } from '../src/prolog/service.js';
import { createOcamlWorkerService } from '../src/ocaml/service.js';
import { createJanetWorkerService } from '../src/janet/service.js';

it.each([
	['r', createRWorkerService(), 'print(x)'],
	['prolog', createPrologWorkerService(), 'writeln(ok).'],
	['ocaml', createOcamlWorkerService(), 'let x = 3'],
	['janet', createJanetWorkerService(), '(print x)']
] as const)('preserves %s hover after standalone CR', async (languageId, service, token) => {
	const doc = {
		uri: 'file:///workspace/main',
		text: ' ' + String.fromCharCode(13) + token,
		languageId,
		version: 1
	};
	const context = {
		documents: new Map([[doc.uri, doc]]),
		reportProgress() {},
		publishDiagnostics() {}
	};
	const pos = { line: 1, character: 2 };
	const lf = await service.hover?.({ ...doc, text: ' \n' + token }, pos, context);
	expect(lf).toBeTruthy();
	expect(await service.hover?.(doc, pos, context)).toEqual(lf);
});
