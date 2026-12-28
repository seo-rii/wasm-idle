import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
	runBrowserPreparationScripts,
	startBrowserPreviewServer
} from './browser-preview-server.mjs';
import { supportMatrixRows } from './support-matrix.mjs';
import {
	ALL_BROWSER_FAMILIES,
	browserFamilyForLanguage,
	runtimeBrowserRegistry
} from './runtime-browser-registry.mjs';
import {
	prepareBrowserTestAssets,
	verifyBrowserTestAssets
} from './prepare-browser-test-assets.mjs';

const COMPRESSED_ASSET_TEST_FILE =
	'src/lib/playground/compressed-runtime-assets.playwright.test.ts';
const DEBUG_TEST_FILE = 'src/lib/playground/debug.playwright.test.ts';
const CPP_STANDARDS_TEST_FILE = 'src/lib/playground/cpp-standards.playwright.test.ts';
const LONG_DOUBLE_TEST_FILE = 'src/lib/playground/long-double.playwright.test.ts';
const COMPILER_OPTIONS_TEST_FILE = 'src/routes/compiler-options.playwright.test.ts';
const PYTHON_TEST_FILE = 'src/lib/playground/python.playwright.test.ts';
const PYTHON_DEBUG_TEST_FILE = 'src/lib/playground/python-debug.playwright.test.ts';
const PYTHON_PERFORMANCE_TEST_FILE = 'src/lib/playground/python-performance.playwright.test.ts';
const WORKSPACE_TEST_FILES = [
	'src/routes/workspace-archive.playwright.test.ts',
	'src/routes/workspace-import.playwright.test.ts',
	'src/routes/workspace-storage.playwright.test.ts',
	'src/routes/workspace-identity.playwright.test.ts',
	'src/routes/workspace-share-paths.playwright.test.ts',
	'src/routes/workspace-banners.playwright.test.ts',
	'src/routes/workspace-whitespace-paths.playwright.test.ts',
	'src/routes/workspace-cpp.playwright.test.ts',
	'src/routes/debugger-toolbar-layout.playwright.test.ts',
	'src/routes/container-sidebar.playwright.test.ts',
	'src/routes/container-shell-eof.playwright.test.ts'
];
const WORKSPACE_BROWSER_ENV = {
	WASM_IDLE_RUN_REAL_BROWSER_WORKSPACE_ARCHIVE: '1',
	WASM_IDLE_RUN_REAL_BROWSER_WORKSPACE_REGRESSIONS: '1',
	WASM_IDLE_RUN_CONTAINER_WEBSITE_BROWSER: '1'
};
const DEBUG_REGRESSION_ENV = {
	WASM_IDLE_RUN_REAL_BROWSER_DEBUG: '1',
	WASM_IDLE_REQUIRE_LLDB_DEBUG: '1',
	WASM_IDLE_DEBUG_BROWSER_LANGUAGES: 'C',
	WASM_IDLE_DEBUG_BROWSER_CASES: 'c-deep-stack,c-array-pagination,c-recursive-frames'
};
const LSP_TEST_FILE = 'src/routes/monaco-lsp.playwright.test.ts';
const DEFAULT_PREVIEW_ORIGIN = 'http://127.0.0.1:4573';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATIC_WORKER_TEST_FILE = 'src/lib/playground/static-worker-runtimes.playwright.test.ts';
const SHARED_STDIN_BROWSER_TEST_ENVIRONMENT = 'WASM_IDLE_RUN_REAL_BROWSER_STDIN_SHARED_ONLY';
const LLVM_BROWSER_TEST_ENVIRONMENTS = new Set([
	'WASM_IDLE_RUN_REAL_BROWSER_CLANG_STDIN',
	'WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC',
	'WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVECXX',
	'WASM_IDLE_RUN_REAL_BROWSER_FORTRAN',
	'WASM_IDLE_RUN_REAL_BROWSER_COBOL',
	'WASM_IDLE_RUN_REAL_BROWSER_V',
	'WASM_IDLE_RUN_REAL_BROWSER_BLOOD'
]);

const BROWSER_TEST_ASSET_ENVIRONMENTS = {
	clang: [
		'WASM_IDLE_RUN_REAL_BROWSER_COMPILER_OPTIONS',
		...LLVM_BROWSER_TEST_ENVIRONMENTS,
		'WASM_IDLE_RUN_REAL_BROWSER_DEBUG',
		'WASM_IDLE_RUN_REAL_BROWSER_CPP_STANDARDS',
		'WASM_IDLE_RUN_REAL_BROWSER_LONG_DOUBLE',
		'WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC_LONG_DOUBLE',
		'WASM_IDLE_RUN_REAL_BROWSER_WORKSPACE_ARCHIVE'
	],
	clangd: ['WASM_IDLE_RUN_REAL_BROWSER_LSP'],
	ocaml: ['WASM_IDLE_RUN_REAL_BROWSER_OCAML', 'WASM_IDLE_RUN_REAL_BROWSER_LSP'],
	c3: ['WASM_IDLE_RUN_REAL_BROWSER_C3'],
	lfortran: ['WASM_IDLE_RUN_REAL_BROWSER_LFORTRAN'],
	lean4: ['WASM_IDLE_RUN_REAL_BROWSER_LEAN4'],
	commonlisp: ['WASM_IDLE_RUN_REAL_BROWSER_COMMONLISP'],
	picat: ['WASM_IDLE_RUN_REAL_BROWSER_PICAT'],
	minizinc: ['WASM_IDLE_RUN_REAL_BROWSER_MINIZINC'],
	// MoonBit's required suite verifies policy denial and must not fetch its compiler.
	parigp: ['WASM_IDLE_RUN_REAL_BROWSER_PARIGP'],
	dart: ['WASM_IDLE_RUN_REAL_BROWSER_DART'],
	scala: ['WASM_IDLE_RUN_REAL_BROWSER_SCALA']
};

/** @param {{ env: Record<string, string> }} plan */
export function browserTestAssetGroups(plan) {
	if (plan.env.WASM_IDLE_RUN_REAL_BROWSER_COMPRESSED_ASSETS === '1') return ['all'];
	// Every editor boot imports the pinned container SDK, including non-LLVM suites.
	return [
		'container',
		...Object.entries(BROWSER_TEST_ASSET_ENVIRONMENTS)
			.filter(([, environments]) => environments.some((key) => plan.env[key] === '1'))
			.map(([group]) => group)
	];
}

/**
 * @typedef {'stdin' | 'llvm' | 'workers' | 'specialized' | 'compressed-assets' | 'workspace'} BrowserTestShard
 */

/** @type {BrowserTestShard[]} */
export const ALL_LANGUAGE_BROWSER_TEST_SHARDS = [
	'stdin',
	'llvm',
	'workers',
	'specialized',
	'compressed-assets',
	'workspace'
];

/** @param {typeof import('./support-matrix.mjs').supportMatrixRows[number]} row */
export function browserTestShardForRow(row) {
	if (!row.browserTest) return null;
	if (row.browserTest.env === 'WASM_IDLE_RUN_REAL_BROWSER_STDIN') return 'stdin';
	if (LLVM_BROWSER_TEST_ENVIRONMENTS.has(row.browserTest.env)) return 'llvm';
	if (row.browserTest.file === STATIC_WORKER_TEST_FILE) return 'workers';
	return 'specialized';
}

/** @param {string} shard @returns {BrowserTestShard} */
function parseBrowserTestShard(shard) {
	if (!ALL_LANGUAGE_BROWSER_TEST_SHARDS.includes(/** @type {BrowserTestShard} */ (shard))) {
		throw new Error(`Unknown browser test shard: ${shard}`);
	}
	return /** @type {BrowserTestShard} */ (shard);
}

/**
 * @param {{
 *   includeCompressedAssets?: boolean;
 *   includeLspFull?: boolean;
 *   shard?: BrowserTestShard;
 *   family?: import('./runtime-browser-registry.mjs').BrowserFamily;
 * }} options
 * @returns {{ env: Record<string, string>; testFiles: string[] }}
 */
export function createAllLanguageBrowserTestPlan({
	includeCompressedAssets = false,
	includeLspFull = false,
	shard,
	family
} = {}) {
	if (family) {
		if (!ALL_BROWSER_FAMILIES.includes(family))
			throw new Error(`Unknown runtime browser family: ${family}`);
		const rowsByLanguage = new Map(
			supportMatrixRows.flatMap((row) => row.ids.map((id) => [id, row]))
		);
		for (const { languages } of runtimeBrowserRegistry) {
			for (const language of languages) {
				if (!rowsByLanguage.get(language)?.browserTest)
					throw new Error(`Missing required browser test for ${language}`);
			}
		}
		/** @type {Record<string, string>} */
		const env = {};
		const testFiles = new Set();
		for (const row of supportMatrixRows) {
			if (!row.ids.some((id) => browserFamilyForLanguage(id) === family)) continue;
			// Python and .NET have focused suites below, in addition to the full
			// shared-stdin coverage used by the scheduled matrix.
			if (family === 'python' || family === 'dotnet') continue;
			if (!row.browserTest)
				throw new Error(`Missing required browser test for ${row.language}`);
			testFiles.add(row.browserTest.file);
			env[
				row.browserTest.env === 'WASM_IDLE_RUN_REAL_BROWSER_STDIN'
					? SHARED_STDIN_BROWSER_TEST_ENVIRONMENT
					: row.browserTest.env
			] = '1';
		}
		/** @type {Partial<Record<import('./runtime-browser-registry.mjs').BrowserFamily, { env: Record<string, string>; testFiles: string[] }>>} */
		const additionalCoverage = {
			workspace: { env: { ...WORKSPACE_BROWSER_ENV }, testFiles: [...WORKSPACE_TEST_FILES] },
			python: {
				env: {
					WASM_IDLE_RUN_REAL_BROWSER_PYTHON: '1',
					WASM_IDLE_RUN_REAL_BROWSER_PYTHON_DEBUG: '1'
				},
				testFiles: [PYTHON_TEST_FILE, PYTHON_DEBUG_TEST_FILE, PYTHON_PERFORMANCE_TEST_FILE]
			},
			debug: { env: { ...DEBUG_REGRESSION_ENV }, testFiles: [DEBUG_TEST_FILE] },
			dotnet: {
				env: {
					WASM_IDLE_RUN_REAL_BROWSER_DOTNET: '1',
					WASM_IDLE_RUN_REAL_BROWSER_DOTNET_SWITCH: '1',
					WASM_IDLE_RUN_REAL_BROWSER_DOTNET_RECOVERY: '1'
				},
				testFiles: [
					'src/lib/playground/stdin.playwright.test.ts',
					'src/lib/playground/dotnet-switch.playwright.test.ts',
					'src/lib/playground/runtime-recovery.playwright.test.ts'
				]
			},
			nim: {
				env: { WASM_IDLE_RUN_REAL_BROWSER_NIM_RECOVERY: '1' },
				testFiles: ['src/lib/playground/runtime-recovery.playwright.test.ts']
			},
			clang: {
				env: {
					WASM_IDLE_RUN_REAL_BROWSER_COMPILER_OPTIONS: '1',
					WASM_IDLE_RUN_REAL_BROWSER_CPP_STANDARDS: '1',
					WASM_IDLE_RUN_REAL_BROWSER_LONG_DOUBLE: '1',
					WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC_LONG_DOUBLE: '1'
				},
				testFiles: [
					CPP_STANDARDS_TEST_FILE,
					LONG_DOUBLE_TEST_FILE,
					COMPILER_OPTIONS_TEST_FILE
				]
			}
		};
		const additional = additionalCoverage[family];
		if (additional) {
			Object.assign(env, additional.env);
			for (const file of additional.testFiles) testFiles.add(file);
		}
		return { env, testFiles: [...testFiles] };
	}
	if (shard) parseBrowserTestShard(shard);
	/** @type {Set<string>} */
	const testFiles = new Set();
	/** @type {Record<string, string>} */
	const env = {};
	if (!shard || shard === 'workspace') {
		for (const file of WORKSPACE_TEST_FILES) testFiles.add(file);
		Object.assign(env, WORKSPACE_BROWSER_ENV);
	}

	for (const row of supportMatrixRows) {
		if (!row.browserTest) continue;
		if (shard && browserTestShardForRow(row) !== shard) continue;
		testFiles.add(row.browserTest.file);
		if (shard === 'stdin' && row.browserTest.env === 'WASM_IDLE_RUN_REAL_BROWSER_STDIN') {
			env[SHARED_STDIN_BROWSER_TEST_ENVIRONMENT] = '1';
		} else {
			env[row.browserTest.env] = '1';
		}
	}
	if (!shard || shard === 'llvm') {
		testFiles.add(DEBUG_TEST_FILE);
		testFiles.add(CPP_STANDARDS_TEST_FILE);
		testFiles.add(LONG_DOUBLE_TEST_FILE);
		testFiles.add(COMPILER_OPTIONS_TEST_FILE);
		env.WASM_IDLE_RUN_REAL_BROWSER_COMPILER_OPTIONS = '1';
		env.WASM_IDLE_RUN_REAL_BROWSER_CPP_STANDARDS = '1';
		env.WASM_IDLE_RUN_REAL_BROWSER_LONG_DOUBLE = '1';
		env.WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC_LONG_DOUBLE = '1';
		Object.assign(env, DEBUG_REGRESSION_ENV);
	}
	if (!shard || shard === 'stdin') {
		testFiles.add('src/lib/playground/runtime-recovery.playwright.test.ts');
		testFiles.add('src/lib/playground/dotnet-switch.playwright.test.ts');
		env.WASM_IDLE_RUN_REAL_BROWSER_DOTNET_RECOVERY = '1';
		env.WASM_IDLE_RUN_REAL_BROWSER_DOTNET_SWITCH = '1';
	}
	if (!shard || shard === 'workers') {
		testFiles.add('src/lib/playground/runtime-recovery.playwright.test.ts');
		env.WASM_IDLE_RUN_REAL_BROWSER_NIM_RECOVERY = '1';
	}
	if (!shard || shard === 'specialized') {
		testFiles.add(PYTHON_TEST_FILE);
		testFiles.add(PYTHON_DEBUG_TEST_FILE);
		testFiles.add(PYTHON_PERFORMANCE_TEST_FILE);
		env.WASM_IDLE_RUN_REAL_BROWSER_PYTHON = '1';
		env.WASM_IDLE_RUN_REAL_BROWSER_PYTHON_DEBUG = '1';
	}

	if (includeCompressedAssets || shard === 'compressed-assets') {
		testFiles.add(COMPRESSED_ASSET_TEST_FILE);
		env.WASM_IDLE_RUN_REAL_BROWSER_COMPRESSED_ASSETS = '1';
	}
	if (includeLspFull) {
		testFiles.add(LSP_TEST_FILE);
		env.WASM_IDLE_RUN_REAL_BROWSER_LSP = '1';
	}

	return { env, testFiles: [...testFiles] };
}

/**
 * @param {{ env: Record<string, string>; testFiles: string[] }} plan
 * @param {string} browserUrl
 * @param {NodeJS.ProcessEnv} baseEnv
 */
export function createVitestChildInvocation(plan, browserUrl, baseEnv = process.env) {
	/** @type {NodeJS.ProcessEnv} */
	const childEnv = {
		...baseEnv
	};
	for (const key of Object.keys(childEnv)) {
		if (key.startsWith('VITEST') || key.startsWith('WASM_IDLE_RUN_REAL_BROWSER_')) {
			delete childEnv[key];
		}
	}
	Object.assign(childEnv, plan.env, {
		WASM_IDLE_REQUIRE_BROWSER_TESTS: '1',
		WASM_IDLE_BROWSER_URL: browserUrl,
		WASM_IDLE_BROWSER_SERVER_MODE: 'preview',
		WASM_IDLE_REUSE_LOCAL_PREVIEW: '1'
	});
	delete childEnv.NODE_ENV;
	if (plan.env.WASM_IDLE_RUN_REAL_BROWSER_LSP === '1') {
		delete childEnv.WASM_IDLE_LSP_BROWSER_GROUPS;
		delete childEnv.WASM_IDLE_LSP_BROWSER_LANGUAGES;
	}

	return {
		command: 'pnpm',
		args: [
			'exec',
			'vitest',
			'run',
			'--no-file-parallelism',
			'--maxWorkers=1',
			...plan.testFiles
		],
		env: childEnv
	};
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {import('node:child_process').SpawnOptions} options
 * @param {typeof spawn} spawnProcess
 */
async function runChildProcess(command, args, options, spawnProcess) {
	const child = spawnProcess(command, args, options);
	return await new Promise((resolve, reject) => {
		child.once('error', reject);
		child.once('exit', (code, signal) => {
			if (code !== null) {
				resolve(code);
				return;
			}
			reject(new Error(`Vitest exited from signal ${signal || 'unknown'}`));
		});
	});
}

/** @param {string} origin @param {boolean} isolated */
async function startDedicatedPreviewServer(origin, isolated) {
	const previousReuseValue = process.env.WASM_IDLE_REUSE_LOCAL_PREVIEW;
	delete process.env.WASM_IDLE_REUSE_LOCAL_PREVIEW;
	try {
		return await startBrowserPreviewServer({ origin, serverMode: 'preview', isolated });
	} finally {
		if (previousReuseValue === undefined) {
			delete process.env.WASM_IDLE_REUSE_LOCAL_PREVIEW;
		} else {
			process.env.WASM_IDLE_REUSE_LOCAL_PREVIEW = previousReuseValue;
		}
	}
}

/**
 * @param {{
 *   includeCompressedAssets?: boolean;
 *   includeLspFull?: boolean;
 *   origin?: string;
 *   shard?: BrowserTestShard;
 *   family?: import('./runtime-browser-registry.mjs').BrowserFamily;
 *   useBuild?: boolean;
 * }} options
 * @param {{
 *   prepare?: typeof runBrowserPreparationScripts;
 *   spawnProcess?: typeof spawn;
 *   startPreview?: typeof startDedicatedPreviewServer;
 *   prepareAssets?: typeof prepareBrowserTestAssets;
 *   verifyAssets?: typeof verifyBrowserTestAssets;
 * }} dependencies
 */
export async function runAllLanguageBrowserTests(
	{
		includeCompressedAssets = false,
		includeLspFull = false,
		origin = DEFAULT_PREVIEW_ORIGIN,
		shard,
		family,
		useBuild = false
	} = {},
	{
		prepare = runBrowserPreparationScripts,
		spawnProcess = spawn,
		startPreview = startDedicatedPreviewServer,
		prepareAssets = prepareBrowserTestAssets,
		verifyAssets = verifyBrowserTestAssets
	} = {}
) {
	const plan = createAllLanguageBrowserTestPlan({
		includeCompressedAssets,
		includeLspFull,
		shard,
		family
	});
	const assetGroups = browserTestAssetGroups(plan);
	if (!useBuild && assetGroups.length > 0) {
		await prepareAssets({ groups: assetGroups });
	}

	if (!useBuild)
		await prepare(
			[
				...(plan.env.WASM_IDLE_RUN_REAL_BROWSER_DEBUG === '1'
					? ['prepare:wasm-debug-release']
					: []),
				'build:preview',
				'compress:build-runtimes'
			],
			{ timeoutMs: 900_000 }
		);
	if (assetGroups.length > 0) {
		await verifyAssets({ groups: assetGroups, staticDir: path.join(REPO_ROOT, 'build') });
	}
	const previewServer = await startPreview(origin, true);
	let ordinaryPreview;
	try {
		const invocation = createVitestChildInvocation(plan, previewServer.browserUrl);
		// These suites also exercise the normal deployment without COOP/COEP. Both
		// origins serve the same release bytes, including compressed runtime assets.
		if (
			['D', 'TINYGO', 'LEAN4', 'DOTNET_SWITCH', 'DOTNET_RECOVERY', 'NIM_RECOVERY'].some(
				(id) => plan.env[`WASM_IDLE_RUN_REAL_BROWSER_${id}`] === '1'
			)
		) {
			ordinaryPreview = await startPreview(origin, false);
			invocation.env.WASM_IDLE_ORDINARY_BROWSER_URL = ordinaryPreview.browserUrl;
		}
		return await runChildProcess(
			invocation.command,
			invocation.args,
			{ cwd: REPO_ROOT, env: invocation.env, stdio: 'inherit' },
			spawnProcess
		);
	} finally {
		await Promise.all([ordinaryPreview?.close(), previewServer.close()]);
	}
}

/** @param {string[]} args */
export function parseAllLanguageBrowserTestArgs(args) {
	/** @type {{
	 *   includeCompressedAssets: boolean;
	 *   includeLspFull: boolean;
	 *   shard?: BrowserTestShard;
	 *   family?: import('./runtime-browser-registry.mjs').BrowserFamily;
	 *   useBuild?: boolean;
	 * }} */
	const options = {
		includeCompressedAssets: false,
		includeLspFull: false,
		shard: undefined
	};

	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === '--include-compressed-assets') {
			options.includeCompressedAssets = true;
		} else if (arg === '--include-lsp-full') {
			options.includeLspFull = true;
		} else if (arg === '--shard') {
			const shard = args[index + 1];
			if (!shard || shard.startsWith('--')) throw new Error('Missing value for --shard');
			options.shard = parseBrowserTestShard(shard);
			index += 1;
		} else if (arg.startsWith('--shard=')) {
			options.shard = parseBrowserTestShard(arg.slice('--shard='.length));
		} else if (arg === '--use-build') {
			options.useBuild = true;
		} else if (arg.startsWith('--family=')) {
			const family = arg.slice('--family='.length);
			const parsedFamily =
				/** @type {import('./runtime-browser-registry.mjs').BrowserFamily} */ (family);
			if (!ALL_BROWSER_FAMILIES.includes(parsedFamily))
				throw new Error(`Unknown runtime browser family: ${family}`);
			options.family = parsedFamily;
		} else {
			throw new Error(`Unknown option: ${arg}`);
		}
	}
	if (
		options.family &&
		(options.shard || options.includeLspFull || options.includeCompressedAssets)
	)
		throw new Error('--family cannot be combined with shard or full-matrix options');
	return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		process.exitCode = await runAllLanguageBrowserTests(
			parseAllLanguageBrowserTestArgs(process.argv.slice(2))
		);
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	}
}
