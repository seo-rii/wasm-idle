import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	compactDeclarations,
	compactPackage,
	minifyModule
} from '../../scripts/compact-package-output.mjs';

describe('minified package modules', () => {
	it('shortens local names, keeps function and class names, and separates statements', async () => {
		const code = await minifyModule(
			[
				'/** Explains the function. */',
				'export function describeError(message) {',
				'    class ReportedError extends Error {}',
				'    const formatMessage = (value) => `[${value}]`;',
				'    const longLocalName = formatMessage(message);',
				'    throw new ReportedError(longLocalName);',
				'}',
				'//# sourceMappingURL=error.js.map'
			].join('\n')
		);
		expect(code).toMatch(/^export function describeError\(\w\)\{/);
		expect(code).toContain('class ReportedError extends Error{}');
		expect(code).toContain('const formatMessage=');
		expect(code).toMatch(/\nconst \w=formatMessage\(\w\)\n/);
		expect(code).toMatch(/\nthrow new ReportedError\(\w\)\}\n$/);
		expect(code).not.toMatch(/longLocalName|Explains|sourceMappingURL/);
	});

	it('keeps what bundlers read: ignored imports, pure calls and Worker URLs', async () => {
		const code = await minifyModule(
			[
				"const specifier = 'node:fs';",
				'export const hidden = () => import(/* @vite-ignore */ specifier);',
				'export const value = /* @__PURE__ */ hidden();',
				"export const worker = () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });"
			].join('\n')
		);
		expect(code).toMatch(/import\(\/\* @vite-ignore \*\/\s?\w\)/);
		expect(code).toMatch(/value=\/\* ?@__PURE__ ?\*\/\s?hidden\(\)/);
		expect(code).toContain(
			'new Worker(new URL("./worker.js",import.meta.url),{type:"module"})'
		);
	});

	it('keeps license notices', async () => {
		const notices = [
			'// Adapted from example/project, revision 1.',
			'// See LICENSE.example.txt.',
			'/*! Copyright Example */'
		];
		const code = await minifyModule(
			`${notices.join('\n')}\n// An ordinary note.\nexport const a = 1;\n`
		);
		for (const notice of notices) expect(code).toContain(notice);
		expect(code).not.toContain('ordinary');
	});
});

describe('compacted declarations', () => {
	it('indents with tabs and keeps documentation, lines and template types', () => {
		expect(
			compactDeclarations(
				[
					'export interface Options {',
					'    /**',
					'     * Sum.',
					'     */',
					'    value: {',
					'        a: 1;',
					'    };',
					'}',
					'export type Name = `a',
					'    ${string}',
					'    b`;',
					'//# sourceMappingURL=options.d.ts.map'
				].join('\n')
			)
		).toBe(
			[
				'export interface Options {',
				'\t/**',
				'\t * Sum.',
				'\t */',
				'\tvalue: {',
				'\t\ta: 1;',
				'\t};',
				'}',
				'export type Name = `a',
				'    ${string}',
				'    b`;',
				''
			].join('\n')
		);
	});
});

it('rewrites modules and declarations only, and reports the saved bytes', async () => {
	const directory = await mkdtemp(path.join(os.tmpdir(), 'wasm-idle-compact-'));
	try {
		const file = (name: string) => path.join(directory, 'dist', name);
		await mkdir(file('nested'), { recursive: true });
		await writeFile(file('nested/a.js'), 'if (1) {\n    a();\n    b();\n}\n');
		await writeFile(file('a.d.ts'), 'interface A {\n    a: 1;\n}\n');
		await writeFile(file('worker.py'), 'if a:\n    b()\n');
		expect(await compactPackage(directory)).toBe(14 + 3);
		expect(await readFile(file('nested/a.js'), 'utf8')).toBe('if(1){a()\nb()}\n');
		expect(await readFile(file('a.d.ts'), 'utf8')).toBe('interface A {\n\ta: 1;\n}\n');
		expect(await readFile(file('worker.py'), 'utf8')).toBe('if a:\n    b()\n');
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
