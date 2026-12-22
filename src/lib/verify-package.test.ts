import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	assertFrameworkIndependentModule,
	assertFrameworkIndependentPackage,
	assertInstallBudget,
	scenarios
} from '../../scripts/verify-package.mjs';

const MiB = 1024 * 1024;

describe('published SDK test fixtures', () => {
	it('ships license notices and excludes runtime assets and test fixtures from the npm archive', async () => {
		const packagePath = await mkdtemp(path.join(os.tmpdir(), 'wasm-idle-test-fixture-pack-'));
		try {
			const root = JSON.parse(await readFile('package.json', 'utf8')) as { files: string[] };
			const directory = path.join(packagePath, 'dist/playground/worker');
			await mkdir(directory, { recursive: true });
			await copyFile('LICENSE', path.join(packagePath, 'LICENSE'));
			await mkdir(path.join(packagePath, 'static'));
			const notice = 'static/THIRD_PARTY_NOTICES.md';
			await copyFile(notice, path.join(packagePath, notice));
			await writeFile(path.join(packagePath, 'static', 'unused.wasm'), 'unused');
			await writeFile(
				path.join(packagePath, 'package.json'),
				JSON.stringify({
					name: 'wasm-idle-pack-fixture',
					version: '1.0.0',
					files: root.files
				})
			);
			await writeFile(path.join(directory, 'python.js'), 'export default {};\n');
			for (const name of ['python.runtime.cases.js', 'python.runtime.cases.d.ts']) {
				await writeFile(path.join(directory, name), 'export {};\n');
			}
			const fixturePath = path.join(packagePath, 'dist/test-fixtures');
			await mkdir(fixturePath, { recursive: true });
			await writeFile(path.join(fixturePath, 'historical-runtime-build.json'), '{}\n');
			const output = execFileSync(
				'npm',
				['pack', '--dry-run', '--ignore-scripts', '--json'],
				{
					cwd: packagePath,
					encoding: 'utf8',
					stdio: ['ignore', 'pipe', 'pipe']
				}
			);
			const archives = JSON.parse(output) as { files: { path: string }[] }[];
			expect(archives[0].files.map((file) => file.path).sort()).toEqual([
				'LICENSE',
				'dist/playground/worker/python.js',
				'package.json',
				'static/THIRD_PARTY_NOTICES.md'
			]);
		} finally {
			await rm(packagePath, { recursive: true, force: true });
		}
	});

	it.each(['test', 'spec', 'cases'])(
		'rejects packed %s fixtures even when their contents have no framework imports',
		async (suffix) => {
			const packagePath = await mkdtemp(
				path.join(os.tmpdir(), 'wasm-idle-test-fixture-guard-')
			);
			const files = [`module.${suffix}.js`, `module.${suffix}.d.ts`];
			try {
				for (const file of files)
					await writeFile(path.join(packagePath, file), 'export {};\n');
				await expect(
					assertFrameworkIndependentPackage(packagePath, { name: 'wasm-idle' }, files)
				).rejects.toThrow(`wasm-idle contains test fixtures: ${files.join(', ')}`);
			} finally {
				await rm(packagePath, { recursive: true, force: true });
			}
		}
	);

	it('rejects JSON in test fixture directories before inspecting its contents', async () => {
		const files = [
			'dist/test-fixtures/clang-legacy-runtime-build.json',
			'dist/playground/test-fixtures/program.json'
		];
		await expect(
			assertFrameworkIndependentPackage('/unused-package-path', { name: 'wasm-idle' }, files)
		).rejects.toThrow(`wasm-idle contains test fixtures: ${files.join(', ')}`);
	});
});

describe('published SDK framework independence', () => {
	it.each([
		['module.js', "import { error } from '@sveltejs/kit';"],
		['module.js', "import '@sveltejs/kit/hooks';"],
		['module.js', "export * from '$app/env/public';"],
		['module.js', "export { env } from '$env/dynamic/public';"],
		['module.d.ts', "import type { RequestEvent } from '@sveltejs/kit';"],
		['module.d.ts', "export type { PageProps } from '$app/types';"],
		['module.d.ts', "type Env = typeof import('$env/static/public');"],
		['module.d.mts', "type Event = import('@sveltejs/kit').RequestEvent;"],
		['module.js', "await import(/* lazy environment */ '$app/env/public');"],
		['module.mjs', 'await import(`$app/env/public`);'],
		['module.mjs', "await import(`@sveltejs/${'kit'}/hooks`);"],
		['module.js', "await import('@sveltejs/kit' + '/hooks');"],
		['module.js', "await import('$app/' + moduleName);"],
		['module.js', 'await import(`$env/${moduleName}`);'],
		['module.cjs', "const kit = require('@sveltejs/kit');"],
		['module.cjs', "module.require('$app/env/public');"],
		['module.d.cts', "import Kit = require('@sveltejs/kit');"],
		['module.d.ts', '/// <reference types="@sveltejs/kit" />'],
		['module.js', '/** @type {import("@sveltejs/kit").RequestEvent} */ const event = {};'],
		['module.js', '/** @import { RequestEvent } from "@sveltejs/kit" */']
	])('rejects framework module dependencies in %s: %s', (fileName, source) => {
		expect(() => assertFrameworkIndependentModule(source, fileName)).toThrow(
			`${fileName} contains SvelteKit module dependencies:`
		);
	});

	it('allows Svelte and framework names in comments or ordinary strings', () => {
		expect(() =>
			assertFrameworkIndependentModule(
				[
					"import { writable } from 'svelte/store';",
					"export type { RuntimeSession } from '@wasm-idle/core';",
					"// import { error } from '@sveltejs/kit';",
					"/* export * from '$env/dynamic/public'; */",
					"/** Example: import('$app/env/public') */",
					'const example = "import(\'$app/env/public\')";',
					"const name = '@sveltejs/kit';",
					"export const hint = '$env/static/public';"
				].join('\n'),
				'module.ts'
			)
		).not.toThrow();
	});

	it.each(['dependencies', 'optionalDependencies', 'peerDependencies'])(
		'rejects a SvelteKit %s dependency before inspecting the package files',
		async (field) => {
			await expect(
				assertFrameworkIndependentPackage(
					'/unused-package-path',
					{ name: '@wasm-idle/fixture', [field]: { '@sveltejs/kit': '^3.0.1' } },
					[]
				)
			).rejects.toThrow(`@wasm-idle/fixture declares a SvelteKit dependency in ${field}:`);
		}
	);

	it('rejects a SvelteKit runtime dependency disguised by an npm alias', async () => {
		await expect(
			assertFrameworkIndependentPackage(
				'/unused-package-path',
				{ name: 'wasm-idle', dependencies: { framework: 'npm:@sveltejs/kit@^3.0.1' } },
				[]
			)
		).rejects.toThrow('wasm-idle declares a SvelteKit dependency in dependencies: framework');
	});

	it('allows a build-only SvelteKit dev dependency and ignores files excluded from npm pack', async () => {
		const packagePath = await mkdtemp(path.join(os.tmpdir(), 'wasm-idle-framework-boundary-'));
		try {
			await writeFile(
				path.join(packagePath, 'index.js'),
				"export * from '@wasm-idle/core';\n"
			);
			await writeFile(path.join(packagePath, 'example.ts'), "import '$app/env/public';\n");
			await writeFile(
				path.join(packagePath, 'README.md'),
				"Example: import('$app/env/public')\n"
			);
			const manifest = {
				name: 'wasm-idle',
				devDependencies: { '@sveltejs/kit': '^3.0.1' }
			};
			await expect(
				assertFrameworkIndependentPackage(packagePath, manifest, ['index.js', 'README.md'])
			).resolves.toBeUndefined();
			await expect(
				assertFrameworkIndependentPackage(packagePath, manifest, ['example.ts'])
			).rejects.toThrow('wasm-idle/example.ts contains SvelteKit module dependencies:');
		} finally {
			await rm(packagePath, { recursive: true, force: true });
		}
	});
});

describe('package install budgets', () => {
	it('defines explicit size, file, and package limits for every install scenario', () => {
		expect(
			Object.fromEntries(scenarios.map((scenario) => [scenario.name, scenario.budget]))
		).toEqual({
			'wasm-idle root install': {
				maxBytes: 8214528,
				maxFiles: 988,
				maxPackages: 6
			},
			'@wasm-idle/gcc install': {
				maxBytes: 3037184,
				maxFiles: 216,
				maxPackages: 4
			},
			'@wasm-idle/unkernel install': {
				maxBytes: 2571264,
				maxFiles: 172,
				maxPackages: 3
			},
			'wasm-idle/container install': {
				maxBytes: 8797184,
				maxFiles: 1106,
				maxPackages: 7
			},
			'@wasm-idle/terminal install': {
				maxBytes: 17784832,
				maxFiles: 1370,
				maxPackages: 32
			},
			'@wasm-idle/debug install': {
				maxBytes: 8312832,
				maxFiles: 1207,
				maxPackages: 25
			},
			'@wasm-idle/lsp install': {
				maxBytes: 6132736,
				maxFiles: 1050,
				maxPackages: 10
			},
			'all public packages/adapters aggregate': {
				maxBytes: 44275712,
				maxFiles: 3684,
				maxPackages: 70
			}
		});
	});

	it('accepts measured language core/GCC installs while retaining every size/count limit', () => {
		const scenario = scenarios.find((entry) => entry.name === '@wasm-idle/gcc install')!;
		for (const bytes of [2_860_946, 2_860_229, 2_859_590, 2859601, 2860167, 2859627])
			expect(() =>
				assertInstallBudget(scenario, { bytes, files: 196, packages: 4 })
			).not.toThrow();
		expect(() =>
			assertInstallBudget(scenario, { bytes: 2_869_378, files: 200, packages: 4 })
		).not.toThrow();
		expect(() =>
			assertInstallBudget(scenario, { bytes: 3_016_292, files: 214, packages: 4 })
		).not.toThrow();
		expect(() =>
			assertInstallBudget(scenario, { bytes: 3_027_913, files: 214, packages: 4 })
		).not.toThrow();
		expect(() =>
			assertInstallBudget(scenario, { bytes: 3_036_887, files: 216, packages: 4 })
		).not.toThrow();
		const atLimit = {
			bytes: scenario.budget.maxBytes,
			files: scenario.budget.maxFiles,
			packages: scenario.budget.maxPackages
		};
		for (const field of ['bytes', 'files', 'packages'] as const) {
			expect(() =>
				assertInstallBudget(scenario, { ...atLimit, [field]: atLimit[field] + 1 })
			).toThrow('Install budget exceeded for @wasm-idle/gcc install');
		}
	});

	it('accepts measured language installs and rejects each root and aggregate limit plus one', () => {
		const root = scenarios.find((entry) => entry.name === 'wasm-idle root install')!;
		// Compressed Verilog retains external compiler assets and the measured four-file SDK growth.
		expect(() =>
			assertInstallBudget(root, { bytes: 7_467_371, files: 813, packages: 5 })
		).not.toThrow();
		expect(() =>
			assertInstallBudget(root, { bytes: 7_455_653, files: 813, packages: 5 })
		).not.toThrow();
		expect(() =>
			assertInstallBudget(root, { bytes: 7_462_911, files: 813, packages: 5 })
		).not.toThrow();
		expect(() =>
			assertInstallBudget(root, { bytes: 7461707, files: 813, packages: 5 })
		).not.toThrow();
		expect(() =>
			assertInstallBudget(root, { bytes: 7455731, files: 813, packages: 5 })
		).not.toThrow();
		expect(() =>
			assertInstallBudget(root, { bytes: 7458088, files: 813, packages: 5 })
		).not.toThrow();
		expect(() =>
			assertInstallBudget(root, { bytes: 7_645_519, files: 865, packages: 5 })
		).not.toThrow();
		expect(() =>
			assertInstallBudget(root, { bytes: 7_652_352, files: 865, packages: 5 })
		).not.toThrow();
		expect(() =>
			assertInstallBudget(root, { bytes: 7_651_041, files: 869, packages: 5 })
		).not.toThrow();
		expect(() =>
			assertInstallBudget(root, { bytes: 7_654_830, files: 869, packages: 5 })
		).not.toThrow();
		expect(() =>
			assertInstallBudget(root, { bytes: 7_659_786, files: 873, packages: 5 })
		).not.toThrow();
		const scenario = scenarios.find(
			(entry) => entry.name === 'all public packages/adapters aggregate'
		)!;
		// Actual baseline job 131822775029 and Java 25 job 131823558365, including all adapters.
		for (const measurement of [
			{ bytes: 43044327, files: 3434, packages: 66 },
			{ bytes: 43041970, files: 3434, packages: 66 },
			{ bytes: 43047946, files: 3434, packages: 66 },
			{ bytes: 42_959_390, files: 3_410, packages: 66 },
			{ bytes: 42_991_203, files: 3_412, packages: 66 },
			{ bytes: 43_008_596, files: 3_418, packages: 66 },
			{ bytes: 43_053_610, files: 3_434, packages: 66 },
			{ bytes: 43_041_892, files: 3_434, packages: 66 },
			{ bytes: 43_049_150, files: 3_434, packages: 66 },
			{ bytes: 43_374_893, files: 3_494, packages: 66 },
			{ bytes: 43_401_987, files: 3_494, packages: 66 },
			{ bytes: 43_420_505, files: 3_498, packages: 66 },
			{ bytes: 43_422_093, files: 3_498, packages: 66 },
			{ bytes: 43_424_632, files: 3_498, packages: 66 },
			{ bytes: 43_427_688, files: 3_498, packages: 66 },
			{ bytes: 43_432_728, files: 3_502, packages: 66 },
			{ bytes: 43_441_502, files: 3_502, packages: 66 },
			{ bytes: 44_191_598, files: 3_653, packages: 66 },
			{ bytes: 44_203_219, files: 3_653, packages: 66 },
			{ bytes: 44_212_193, files: 3_655, packages: 66 },
			{ bytes: 44_275_382, files: 3_684, packages: 67 }
		])
			expect(() => assertInstallBudget(scenario, measurement)).not.toThrow();
		for (const entry of [root, scenario]) {
			const atLimit = {
				bytes: entry.budget.maxBytes,
				files: entry.budget.maxFiles,
				packages: entry.budget.maxPackages
			};
			for (const key of ['bytes', 'files', 'packages'] as const) {
				expect(() =>
					assertInstallBudget(entry, { ...atLimit, [key]: atLimit[key] + 1 })
				).toThrow(`Install budget exceeded for ${entry.name}`);
			}
		}
	});

	it('allows measurements exactly at every configured limit', () => {
		for (const scenario of scenarios) {
			expect(() =>
				assertInstallBudget(scenario, {
					bytes: scenario.budget.maxBytes,
					files: scenario.budget.maxFiles,
					packages: scenario.budget.maxPackages
				})
			).not.toThrow();
		}
	});

	it('admits the measured standard module SDK and rejects each GCC limit plus one', () => {
		const scenario = scenarios.find((entry) => entry.name === '@wasm-idle/gcc install')!;
		// Actual GitHub packages job 128326182518; no compiler or BMI assets are included.
		expect(() =>
			assertInstallBudget(scenario, { bytes: 2_855_516, files: 196, packages: 4 })
		).not.toThrow();
		const atLimit = {
			bytes: scenario.budget.maxBytes,
			files: scenario.budget.maxFiles,
			packages: scenario.budget.maxPackages
		};
		for (const key of ['bytes', 'files', 'packages'] as const)
			expect(() =>
				assertInstallBudget(scenario, { ...atLimit, [key]: atLimit[key] + 1 })
			).toThrow('Install budget exceeded for @wasm-idle/gcc install');
	});

	it('reports all exceeded limits and the largest package contributors', () => {
		const scenario = {
			name: 'fixture install',
			budget: { maxBytes: 2 * MiB, maxFiles: 100, maxPackages: 5 }
		};
		const contributors = [
			{ name: 'large-package@1.0.0', bytes: 1.5 * MiB, files: 80 },
			{ name: 'small-package@1.0.0', bytes: 0.75 * MiB, files: 25 }
		];

		expect(() =>
			assertInstallBudget(
				scenario,
				{ bytes: 2.25 * MiB, files: 105, packages: 6 },
				contributors
			)
		).toThrowError(
			expect.objectContaining({
				message: expect.stringMatching(
					/fixture install[\s\S]*size 2\.25 MiB exceeds 2\.00 MiB by 262,144 bytes \(0\.25 MiB\)[\s\S]*file count 105 exceeds 100 by 5[\s\S]*package count 6 exceeds 5 by 1[\s\S]*large-package@1\.0\.0: 1\.50 MiB, 80 files/u
				)
			})
		);
	});

	it('reports a one-byte overflow even when the rounded MiB values are equal', () => {
		const scenario = scenarios[0];
		expect(() =>
			assertInstallBudget(scenario, {
				bytes: scenario.budget.maxBytes + 1,
				files: scenario.budget.maxFiles,
				packages: scenario.budget.maxPackages
			})
		).toThrow('by 1 byte (0.00 MiB)');
	});

	it('keeps heavy optional tooling out of focused installs', () => {
		const byName = new Map(scenarios.map((scenario) => [scenario.name, scenario]));
		expect(byName.get('@wasm-idle/gcc install')?.absentPackageNames).toEqual(
			expect.arrayContaining(['wasm-idle', '@wasm-idle/llvm-core'])
		);
		expect(byName.get('@wasm-idle/gcc install')?.absentPackageNames).not.toContain(
			'@bjorn3/browser_wasi_shim'
		);
		expect(byName.get('@wasm-idle/lsp install')?.packageNames).toContain('@wasm-idle/core');
		expect(byName.get('wasm-idle root install')?.imports).toContain(
			"await import('@wasm-idle/llvm-core/debug');"
		);

		expect(byName.get('wasm-idle root install')?.absentPackageNames).toEqual(
			expect.arrayContaining([
				'@katana-project/asm',
				'@wasm-idle/debug',
				'@wasm-idle/lsp',
				'@xterm/xterm',
				'monaco-editor'
			])
		);
		expect(byName.get('@wasm-idle/terminal install')?.absentPackageNames).toContain(
			'monaco-editor'
		);
		expect(byName.get('@wasm-idle/debug install')?.absentPackageNames).toEqual(
			expect.arrayContaining(['@lezer/rust', '@xterm/xterm', 'monaco-editor'])
		);
		expect(byName.get('@wasm-idle/lsp install')?.absentPackageNames).toEqual(
			expect.arrayContaining(['@xterm/xterm', 'monaco-editor', 'svelte'])
		);
	});
});
