import { expect, it } from 'vitest';
import { createGraphqlWorkerService } from '../src/graphql/service.js';

it.each([undefined, []])(
	'validates schema-only documents with workspace %j',
	async (workspaceFiles) => {
		const service = createGraphqlWorkerService();
		const document = {
			uri: 'file:///workspace/schema.graphql',
			languageId: 'graphql',
			version: 1,
			text: 'input Opt { x: Int }\ntype Query { value: Opt }'
		};
		const context = {
			documents: new Map([[document.uri, document]]),
			reportProgress() {},
			publishDiagnostics() {}
		};
		await service.initialize?.({ workspaceFiles }, context);
		expect(await service.diagnostics?.(document, context)).toMatchObject([
			{ message: expect.stringContaining('Query.value'), range: { start: { line: 1 } } }
		]);
		expect(
			await service.diagnostics?.({ ...document, text: 'type Query { value: Int }' }, context)
		).toEqual([]);
	}
);
