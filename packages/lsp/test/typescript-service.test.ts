import { readFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	applyContentChanges,
	positionAt,
	type LspDocument,
	type LspDocumentContext,
	type LspTextEdit
} from '../src/lsp';
import { createTypeScriptWorkerService } from '../src/typescript/service';

describe('TypeScript worker service', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('checks imported JSON properties using the JSON script kind', async () => {
		const doc: LspDocument = {
			uri: 'file:///workspace/main.ts',
			languageId: 'typescript',
			version: 1,
			text: 'import settings from "./settings.json"; export const port: string = settings.port;'
		};
		const ctx = {
			documents: new Map([[doc.uri, doc]]),
			publishDiagnostics: vi.fn(),
			reportProgress: vi.fn()
		};
		const service = createTypeScriptWorkerService('typescript', async () => ({}));
		await service.initialize?.(
			{
				compilerOptions: {
					noLib: true,
					resolveJsonModule: true,
					allowSyntheticDefaultImports: true
				},
				extraLibs: { '/workspace/settings.json': '{"port":8080}' }
			},
			ctx
		);
		try {
			const diagnostics = await service.diagnostics?.(doc, ctx);
			expect(diagnostics?.map((d) => d.code)).toEqual([2322]);
		} finally {
			await service.dispose?.();
		}
	});

	it.each(['typescript', 'javascript'] as const)(
		'replaces the completion prefix and suffix in %s documents',
		async (language) => {
			const document: LspDocument = {
				uri: `file:///workspace/main.${language === 'typescript' ? 'ts' : 'js'}`,
				languageId: language,
				version: 0,
				text: ''
			};
			const context: LspDocumentContext = {
				documents: new Map([[document.uri, document]]),
				publishDiagnostics: vi.fn(),
				reportProgress: vi.fn()
			};
			const service = createTypeScriptWorkerService(language, async () => ({}));
			await service.initialize?.({ compilerOptions: { noLib: true } }, context);
			try {
				for (const [source, label, expected] of [
					[
						'const alpha = 1;\nconst beta = al|',
						'alpha',
						'const alpha = 1;\nconst beta = alpha'
					],
					[
						'const alpha = 1;\nconst beta = al|pha',
						'alpha',
						'const alpha = 1;\nconst beta = alpha'
					],
					[
						'const item = { value: 1 };\n"😀"; item.va|',
						'value',
						'const item = { value: 1 };\n"😀"; item.value'
					],
					[
						'const item = { "not-valid": 1 };\nitem.|',
						'not-valid',
						'const item = { "not-valid": 1 };\nitem["not-valid"]'
					]
				]) {
					const cursor = source.indexOf('|');
					document.text = source.replace('|', '');
					document.version += 1;
					const completions = (await service.completion?.(
						document,
						positionAt(document.text, cursor),
						context
					)) as {
						items: Array<{ label: string; textEdit: LspTextEdit }>;
					};
					const completion = completions.items.find((item) => item.label === label);
					expect(completion?.textEdit, source).toBeDefined();
					expect(
						applyContentChanges(document.text, [
							{ ...completion!.textEdit, text: completion!.textEdit.newText }
						]),
						source
					).toBe(expected);
				}
			} finally {
				await service.dispose?.();
			}
		}
	);

	it('requires externally hosted standard libraries by default', async () => {
		const reportProgress = vi.fn();
		const context: LspDocumentContext = {
			documents: new Map(),
			publishDiagnostics: vi.fn(),
			reportProgress
		};
		const service = createTypeScriptWorkerService('typescript');

		await expect(service.initialize?.({ language: 'typescript' }, context)).rejects.toThrow(
			'externally hosted standard-library URL'
		);

		expect(reportProgress).toHaveBeenCalledWith('load-typescript-libs');
	});

	it('completes a sibling export and inserts its import using the shipped libraries', async () => {
		const main: LspDocument = {
			uri: 'file:///workspace/main.ts',
			languageId: 'typescript',
			version: 1,
			text: 'export {};\nexport const total = ma'
		};
		const sibling = {
			...main,
			uri: 'file:///workspace/arithmetic.ts',
			text: 'export function makeTotal() { return 42; }'
		};
		const context: LspDocumentContext = {
			documents: new Map([
				[main.uri, main],
				[sibling.uri, sibling]
			]),
			publishDiagnostics: vi.fn(),
			reportProgress: vi.fn()
		};
		const libs = readFileSync(
			new URL('../../../static/lsp/typescript-libs.json.gz', import.meta.url)
		);
		const service = createTypeScriptWorkerService('typescript');
		await service.initialize?.({ libFiles: JSON.parse(gunzipSync(libs).toString()) }, context);
		try {
			const cursor = positionAt(main.text, main.text.length);
			const result = (await service.completion?.(main, cursor, context)) as {
				items: Array<{
					label: string;
					textEdit: LspTextEdit;
					additionalTextEdits?: LspTextEdit[];
				}>;
			};
			expect(result.items.some((item) => item.label === 'Math')).toBe(true);
			const entry = result.items.find((item) => item.label === 'makeTotal')!;
			expect(entry.additionalTextEdits).toHaveLength(1);
			main.text = TextDocument.applyEdits(
				TextDocument.create(main.uri, main.languageId, main.version, main.text),
				[entry.textEdit, ...entry.additionalTextEdits!]
			);
			main.version++;
			expect(main.text).toMatch(/import \{ makeTotal \} from ["']\.\/arithmetic["']/);
			expect(main.text).toContain('total = makeTotal');
			expect(
				(await service.diagnostics?.(main, context))?.filter((d) => d.severity === 1)
			).toEqual([]);
		} finally {
			await service.dispose?.();
		}
	}, 30000);

	it('loads standard libraries from an explicit URL when provided', async () => {
		const libraries = {
			'lib.es2022.full.d.ts': 'declare const console: { log(...args: unknown[]): void };'
		};
		const compressed = gzipSync(JSON.stringify(libraries), { level: 9, mtime: 0 });
		const fetchMock = vi.fn(async (url: string | URL | Request) => {
			expect(String(url)).toBe('/lsp/typescript-libs.json.gz');
			return new Response(compressed, {
				status: 200,
				headers: {
					'content-type': 'application/gzip'
				}
			});
		});
		vi.stubGlobal('fetch', fetchMock);

		const service = createTypeScriptWorkerService('typescript');

		await service.initialize?.(
			{ language: 'typescript', libUrl: '/lsp/typescript-libs.json.gz' },
			{
				documents: new Map(),
				publishDiagnostics: vi.fn(),
				reportProgress: vi.fn()
			}
		);

		expect(fetchMock).toHaveBeenCalledOnce();
		expect(fetchMock).toHaveBeenCalledWith(
			'/lsp/typescript-libs.json.gz',
			expect.objectContaining({
				credentials: 'omit',
				redirect: 'error',
				referrerPolicy: 'no-referrer'
			})
		);
	});

	it('returns TypeScript diagnostics, completions, and hover details from the language service', async () => {
		const invalidDocument: LspDocument = {
			uri: 'file:///workspace/main.ts',
			languageId: 'typescript',
			version: 1,
			text: 'const value: string = ;\n'
		};
		const completionDocument: LspDocument = {
			uri: 'file:///workspace/completion.ts',
			languageId: 'typescript',
			version: 1,
			text: 'const alpha = 1;\nconst beta = al'
		};
		const context: LspDocumentContext = {
			documents: new Map([
				[invalidDocument.uri, invalidDocument],
				[completionDocument.uri, completionDocument]
			]),
			publishDiagnostics: vi.fn(),
			reportProgress: vi.fn()
		};
		const service = createTypeScriptWorkerService('typescript', async () => ({
			'lib.es2022.full.d.ts': ''
		}));

		await service.initialize?.(
			{
				language: 'typescript',
				compilerOptions: {
					noLib: true
				}
			},
			context
		);

		const diagnostics = await service.diagnostics?.(invalidDocument, context);
		const completions = (await service.completion?.(
			completionDocument,
			{ line: 1, character: 15 },
			context
		)) as { items: Array<{ label: string }> };
		const hover = await service.hover?.(completionDocument, { line: 0, character: 7 }, context);

		expect(
			diagnostics?.some((diagnostic) => diagnostic.message.includes('Expression expected'))
		).toBe(true);
		expect(completions.items.some((item) => item.label === 'alpha')).toBe(true);
		expect(hover?.contents.value).toContain('const alpha');
	});

	it('uses checked JavaScript mode for JavaScript documents', async () => {
		const document: LspDocument = {
			uri: 'file:///workspace/main.js',
			languageId: 'javascript',
			version: 1,
			text: 'const amount = 1;\nconst next = amo'
		};
		const context: LspDocumentContext = {
			documents: new Map([[document.uri, document]]),
			publishDiagnostics: vi.fn(),
			reportProgress: vi.fn()
		};
		const service = createTypeScriptWorkerService('javascript', async () => ({
			'lib.es2022.full.d.ts': ''
		}));

		await service.initialize?.(
			{
				language: 'javascript',
				compilerOptions: {
					noLib: true
				}
			},
			context
		);

		const completions = (await service.completion?.(
			document,
			{ line: 1, character: 16 },
			context
		)) as { items: Array<{ label: string }> };

		expect(completions.items.some((item) => item.label === 'amount')).toBe(true);
	});

	it.each(['typescript', 'javascript'] as const)(
		'keeps an emptied %s document available to diagnostics and completion',
		async (language) => {
			const document: LspDocument = {
				uri: `file:///workspace/main.${language === 'typescript' ? 'ts' : 'js'}`,
				languageId: language,
				version: 1,
				text: 'const value = 1;'
			};
			const documents = new Map([[document.uri, document]]);
			const context: LspDocumentContext = {
				documents,
				publishDiagnostics: vi.fn(),
				reportProgress: vi.fn()
			};
			const service = createTypeScriptWorkerService(language, async () => ({}));
			await service.initialize?.({ language, compilerOptions: { noLib: true } }, context);
			try {
				expect(await service.diagnostics?.(document, context)).toEqual([]);
				document.text = '';
				document.version += 1;
				expect(await service.diagnostics?.(document, context)).toEqual([]);
				const completions = (await service.completion?.(
					document,
					{ line: 0, character: 0 },
					context
				)) as { items: Array<{ label: string }> };
				expect(completions.items.some(({ label }) => label === 'const')).toBe(true);
				document.text = 'const restored = 1;';
				document.version += 1;
				expect(await service.diagnostics?.(document, context)).toEqual([]);
				documents.delete(document.uri);
				expect(() => service.diagnostics?.(document, context)).toThrow(
					'Could not find source file'
				);
			} finally {
				await service.dispose?.();
			}
		}
	);

	it('resolves an empty extra library without treating it as a missing import', async () => {
		const document: LspDocument = {
			uri: 'file:///workspace/main.ts',
			languageId: 'typescript',
			version: 1,
			text: 'import {} from "./empty";'
		};
		const context: LspDocumentContext = {
			documents: new Map([[document.uri, document]]),
			publishDiagnostics: vi.fn(),
			reportProgress: vi.fn()
		};
		const service = createTypeScriptWorkerService('typescript', async () => ({}));
		await service.initialize?.(
			{
				compilerOptions: { noLib: true },
				extraLibs: { '/workspace/empty.ts': '' }
			},
			context
		);
		try {
			const diagnostics = await service.diagnostics?.(document, context);
			expect(diagnostics?.map(({ code }) => code)).toEqual([2306]);
			expect(diagnostics?.[0].message).toContain('is not a module');
		} finally {
			await service.dispose?.();
		}
	});
});

it('resolves completion documentation on demand only for the originating revision', async () => {
	const document = {
		uri: 'file:///workspace/index.ts',
		languageId: 'typescript',
		version: 1,
		text: '/** 설명 */\r\nconst alpha = 123;\r\nconst beta = al'
	};
	const context = {
		documents: new Map([[document.uri, document]]),
		reportProgress: vi.fn(),
		publishDiagnostics: vi.fn()
	};
	const service = createTypeScriptWorkerService('typescript', async () => ({}));
	await service.initialize?.({ compilerOptions: { noLib: true } }, context);
	try {
		const list = (await service.completion?.(
			document,
			positionAt(document.text, document.text.length),
			context
		)) as {
			items: Array<Record<string, unknown>>;
		};
		const item = list.items.find(({ label }) => label === 'alpha')!;
		expect(item).toMatchObject({ data: { uri: document.uri, version: 1 } });
		expect(item).not.toHaveProperty('detail');
		expect(await service.resolveCompletion?.(document, item, context)).toMatchObject({
			detail: expect.stringContaining('alpha'),
			documentation: '설명'
		});
		document.version++;
		expect(await service.resolveCompletion?.(document, item, context)).toBe(item);
	} finally {
		service.dispose?.();
	}
});
