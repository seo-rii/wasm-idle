import { expect, it } from 'vitest';
import { createOcamlWorkerService } from '../src/ocaml/service.js';

it.each(['bad.ml', 'lib/entry.ml'])(
	'keeps compiler errors in %s off src/entry.ml',
	async (fileName) => {
		const service = createOcamlWorkerService(async () => ({
			compile: async () => ({
				success: false,
				stderr: 'compilation failed',
				diagnostics: [
					{ fileName, lineNumber: 1, columnNumber: 1, message: 'Type mismatch' }
				]
			})
		}));
		const document = {
			uri: 'file:///workspace/src/entry.ml',
			text: 'let x = 1',
			version: 1,
			languageId: 'ocaml'
		};
		const context = {
			documents: new Map([[document.uri, document]]),
			reportProgress() {},
			publishDiagnostics() {}
		};
		await service.initialize?.(
			{ moduleUrl: 'local:compiler', manifestUrl: 'local:manifest' },
			context
		);
		expect(await service.diagnostics?.(document, context)).toEqual([]);
	}
);
