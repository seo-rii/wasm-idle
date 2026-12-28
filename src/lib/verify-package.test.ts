import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	assertBundlesForBrowser,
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
				maxBytes: 6098944,
				maxFiles: 1024,
				maxPackages: 6
			},
			'@wasm-idle/gcc install': {
				maxBytes: 2520064,
				maxFiles: 228,
				maxPackages: 4
			},
			'@wasm-idle/unkernel install': {
				maxBytes: 2209792,
				maxFiles: 184,
				maxPackages: 3
			},
			'wasm-idle/container install': {
				maxBytes: 6481920,
				maxFiles: 1142,
				maxPackages: 7
			},
			'@wasm-idle/terminal install': {
				maxBytes: 17411072,
				maxFiles: 1370,
				maxPackages: 32
			},
			'@wasm-idle/debug install': {
				maxBytes: 7570432,
				maxFiles: 1165,
				maxPackages: 25
			},
			'@wasm-idle/lsp install': {
				maxBytes: 5128192,
				maxFiles: 1064,
				maxPackages: 10
			},
			'all public packages/adapters aggregate': {
				maxBytes: 40953856,
				maxFiles: 3658,
				maxPackages: 70
			}
		});
	});

	it('accepts measured language core/GCC installs while retaining every size/count limit', () => {
		const scenario = scenarios.find((entry) => entry.name === '@wasm-idle/gcc install')!;
		expect(() =>
			assertInstallBudget(scenario, { bytes: 2_482_796, files: 216, packages: 4 })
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

	it('accepts measured root, unkernel and aggregate installs and rejects each limit plus one', () => {
		const root = scenarios.find((entry) => entry.name === 'wasm-idle root install')!;
		expect(() =>
			assertInstallBudget(root, { bytes: 5_897_092, files: 992, packages: 5 })
		).not.toThrow();
		const unkernel = scenarios.find((entry) => entry.name === '@wasm-idle/unkernel install')!;
		expect(() =>
			assertInstallBudget(unkernel, { bytes: 2_203_916, files: 184, packages: 3 })
		).not.toThrow();
		const scenario = scenarios.find(
			(entry) => entry.name === 'all public packages/adapters aggregate'
		)!;
		expect(() =>
			assertInstallBudget(scenario, { bytes: 40_796_238, files: 3_638, packages: 67 })
		).not.toThrow();
		for (const entry of [root, unkernel, scenario]) {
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
		// No compiler or BMI assets are included.
		expect(() =>
			assertInstallBudget(scenario, { bytes: 2_482_796, files: 216, packages: 4 })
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

	it('keeps WABT optional for every LLVM install', () => {
		const llvm = scenarios.filter((s) => s.packageNames.includes('@wasm-idle/llvm-core'));
		expect(llvm.length).toBeGreaterThan(0);
		for (const scenario of llvm) expect(scenario.absentPackageNames).toContain('wabt');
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

describe('browser bundles of installed packages', () => {
	const bundle = async (files: Record<string, string>) => {
		const directory = await mkdtemp(path.join(os.tmpdir(), 'wasm-idle-browser-bundle-'));
		try {
			const packagePath = path.join(directory, 'node_modules/example');
			await mkdir(path.join(packagePath, 'dist'), { recursive: true });
			await writeFile(
				path.join(packagePath, 'package.json'),
				JSON.stringify({ name: 'example', type: 'module', exports: './dist/index.js' })
			);
			for (const [name, source] of Object.entries(files)) {
				await writeFile(path.join(packagePath, 'dist', name), source);
			}
			await assertBundlesForBrowser(directory, ['example']);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	};
	const startWorker =
		"export const start = () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });";

	it('accepts a package whose Worker is complete', async () => {
		await expect(
			bundle({ 'index.js': startWorker, 'worker.js': 'postMessage(1);' })
		).resolves.toBeUndefined();
	});

	it('rejects a Worker that imports a file outside the package', async () => {
		await expect(
			bundle({
				'index.js': startWorker,
				'worker.js': "import data from '../../../runtimes/data.json'; postMessage(data);"
			})
		).rejects.toThrow('runtimes/data.json');
	});

	it('rejects a URL of a file outside the package', async () => {
		await expect(
			bundle({
				'index.js':
					"export const assets = new URL('../../../runtimes/assets/', import.meta.url).href;"
			})
		).rejects.toThrow('runtimes/assets/');
	});
});
