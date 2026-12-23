import { readdir, readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

describe('published declaration generation', () => {
	it('uses the package-specific TypeScript configuration', async () => {
		const manifest = JSON.parse(await readFile('package.json', 'utf8')) as {
			scripts?: Record<string, string>;
		};

		expect(manifest.scripts?.['package:root']).toContain(
			'svelte-package --tsconfig ./tsconfig.package.json'
		);
	});

	it('excludes tests and specs from the generated declarations', async () => {
		const packageTsconfig = JSON.parse(await readFile('tsconfig.package.json', 'utf8')) as {
			exclude?: string[];
		};

		expect(packageTsconfig.exclude).toEqual(
			expect.arrayContaining(['src/**/*.test.*', 'src/**/*.spec.*'])
		);
	});

	it('excludes only source maps from Core publishing and preserves its declaration export', async () => {
		const manifest = JSON.parse(await readFile('packages/core/package.json', 'utf8')) as {
			files?: string[];
			exports?: Record<string, { types?: string }>;
		};

		expect(manifest.files).toEqual(['dist', '!dist/**/*.map']);
		expect(manifest.exports?.['.']?.types).toBe('./dist/index.d.ts');
	});

	it('publishes no source maps, because their sources are not published', async () => {
		for (const name of await readdir('packages')) {
			const manifest = JSON.parse(
				await readFile(`packages/${name}/package.json`, 'utf8')
			) as { private?: boolean; files: string[] };
			if (!manifest.private) expect(manifest.files, name).toContain('!dist/**/*.map');
		}
	});
});
