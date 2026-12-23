import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compactModule, compactPackage } from '../../scripts/compact-package-output.mjs';

describe('compacted package output', () => {
	it('indents code and comments with tabs without moving any line', () => {
		expect(
			compactModule(
				[
					'export function add(a, b) {',
					'    /**',
					'     * Sum.',
					'     */',
					'    return [',
					'        a,',
					'      b',
					'    ];',
					'}',
					'//# sourceMappingURL=add.js.map'
				].join('\n')
			)
		).toBe(
			[
				'export function add(a, b) {',
				'\t/**',
				'\t * Sum.',
				'\t */',
				'\treturn [',
				'\t\ta,',
				'\t  b',
				'\t];',
				'}',
				''
			].join('\n')
		);
	});

	it('keeps white space that belongs to a string or template', () => {
		const source = [
			'export const text = (value) => `first',
			'    second ${value.map((item) => {',
			'    return `',
			'        ${item}',
			'    `;',
			'})}',
			'    third`;',
			"const continued = 'one \\",
			"    two';",
			'//# sourceMappingURL=not-at-the-end.map',
			'    export { continued };',
			''
		].join('\n');
		expect(compactModule(source)).toBe(
			source
				.replace('    return `', '\treturn `')
				.replace('    export { continued }', '\texport { continued }')
		);
	});

	it('keeps template literal types in declarations', () => {
		const source = 'export type Name = `a\n    ${string}\n    b`;\n';
		expect(compactModule(source, 'name.d.ts')).toBe(source);
	});

	it('rewrites modules and declarations only, and reports the saved bytes', async () => {
		const directory = await mkdtemp(path.join(os.tmpdir(), 'wasm-idle-compact-'));
		try {
			const file = (name: string) => path.join(directory, 'dist', name);
			await mkdir(file('nested'), { recursive: true });
			await writeFile(file('nested/a.js'), 'if (1) {\n    a();\n}\n');
			await writeFile(file('a.d.ts'), 'interface A {\n    a: 1;\n}\n');
			await writeFile(file('worker.py'), 'if a:\n    b()\n');
			expect(await compactPackage(directory)).toBe(6);
			expect(await readFile(file('nested/a.js'), 'utf8')).toBe('if (1) {\n\ta();\n}\n');
			expect(await readFile(file('a.d.ts'), 'utf8')).toBe('interface A {\n\ta: 1;\n}\n');
			expect(await readFile(file('worker.py'), 'utf8')).toBe('if a:\n    b()\n');
			expect(await compactPackage(directory)).toBe(0);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
});
