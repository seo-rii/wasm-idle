import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { util as prettierUtil } from 'prettier';

const SUPPORT_MATRIX_START = '## Support matrix';
const SUPPORT_MATRIX_END = '## Monorepo layout';
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');
const requirePackage = createRequire(import.meta.url);

/** @param {string} filePath */
function readJsonFile(filePath) {
	try {
		return JSON.parse(readFileSync(filePath, 'utf8'));
	} catch {
		return null;
	}
}

/** @param {string} relativePath */
function readRepoJson(relativePath) {
	return readJsonFile(path.join(REPO_ROOT, relativePath));
}

const rootPackage = readRepoJson('package.json') || {};
const phpProducerPackage = readRepoJson('producers/wasm-php/package.json') || {};
const producerPackageVersions = {
	...phpProducerPackage.dependencies,
	...phpProducerPackage.devDependencies
};

/**
 * @param {string} packageName
 */
function installedPackageVersion(packageName) {
	try {
		const packageJson = requirePackage(`${packageName}/package.json`);
		if (typeof packageJson.version === 'string') return packageJson.version;
	} catch {
		// Some packages do not export package.json; fall back to the resolved entry point.
	}
	try {
		let directory = path.dirname(requirePackage.resolve(packageName));
		while (directory !== path.dirname(directory)) {
			const packageJson = readJsonFile(path.join(directory, 'package.json'));
			if (packageJson?.name === packageName && typeof packageJson.version === 'string') {
				return packageJson.version;
			}
			directory = path.dirname(directory);
		}
	} catch {
		return '';
	}
	return '';
}

/**
 * @param {string} packageName
 */
function packageVersion(packageName) {
	return (
		producerPackageVersions[packageName] ||
		installedPackageVersion(packageName) ||
		rootPackage.dependencies?.[packageName] ||
		rootPackage.devDependencies?.[packageName] ||
		'unknown'
	);
}

/**
 * @param {string} packageName
 */
function npmPackage(packageName) {
	return `${packageName}@${packageVersion(packageName)}`;
}

/**
 * @param {string} relativePath
 */
function workspacePackage(relativePath) {
	const packageJson = readRepoJson(`${relativePath}/package.json`) || {};
	return `${packageJson.name || relativePath}@${packageJson.version || 'unversioned'}`;
}

/**
 * @param {string} relativePath
 * @param {string} packageName
 */
function workspaceDependency(relativePath, packageName) {
	const packageJson = readRepoJson(`${relativePath}/package.json`) || {};
	const installedPackageJson = readRepoJson(
		`${relativePath}/node_modules/${packageName}/package.json`
	);
	const version =
		installedPackageJson?.version ||
		packageJson.dependencies?.[packageName] ||
		packageJson.devDependencies?.[packageName] ||
		packageVersion(packageName);
	return `${packageName}@${version}`;
}

/**
 * @param {string} relativePath
 * @param {string[]} fieldPath
 */
function manifestValue(relativePath, fieldPath) {
	let value = readRepoJson(relativePath);
	for (const field of fieldPath) {
		if (!value || typeof value !== 'object') return '';
		value = value[field];
	}
	return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/**
 * @param {string} text
 */
function code(text) {
	return `\`${text}\``;
}

/**
 * @param {string[]} values
 */
function codeList(values) {
	return values.map(code).join(', ');
}

/**
 * @typedef {{
 *   file: string;
 *   env: string;
 *   language?: string;
 *   marker?: string;
 * }} BrowserSupportTest
 *
 * @typedef {{
 *   language: string;
 *   ids: string[];
 *   runtime: string;
 *   stdin: string;
 *   editorSupport: string;
 *   debug: string;
 *   browserTest?: BrowserSupportTest;
 * }} SupportMatrixRow
 *
 * @typedef {{
 *   language: string;
 *   candidateIds: string[];
 *   currentEvidence: string;
 *   blocker: string;
 *   requiredFollowUp: string;
 * }} BlockedCandidateRow
 */

/** @type {SupportMatrixRow[]} */
export const supportMatrixRows = [
	{
		language: 'GNU APL',
		ids: ['APL'],
		runtime: 'Original GNU APL 2.0 CLI on WASI',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/apl.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_APL',
			marker: 'runAplConsumer'
		}
	},
	{
		language: 'MoonBit',
		ids: ['MOONBIT'],
		runtime: 'Unavailable: MPSL §14 review; compiler retained',
		stdin: 'Unavailable (local research only)',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/moonbit.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_MOONBIT',
			marker: 'MoonBit service-policy containment in Chromium'
		}
	},
	{
		language: 'Coq',
		ids: ['COQ'],
		runtime: 'Original jsCoq 0.17.1 / Coq 8.17.1 kernel',
		stdin: 'Coq commands at EOF',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/coq.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_COQ',
			marker: 'real Coq browser kernel'
		}
	},
	{
		language: 'Smalltalk (Amber)',
		ids: ['SMALLTALK'],
		runtime: 'Amber 0.32.0 compiler and JavaScript VM',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/smalltalk.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_SMALLTALK',
			marker: 'runSmalltalkConsumer'
		}
	},
	{
		language: 'Dart',
		ids: ['DART'],
		runtime: 'Official Dart 3.14 DDC / WebAssembly compiler',
		stdin: 'Yes',
		editorSupport: 'Monaco Dart syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/dart.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_DART',
			marker: 'official Dart 3.14 compiler'
		}
	},
	{
		language: 'Standard ML',
		ids: ['SML'],
		runtime: 'Original HaMLet 2.0.1 / MLton WASI',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/sml.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_SML',
			marker: 'runSmlConsumer'
		}
	},
	{
		language: 'Verilog',
		ids: ['VERILOG'],
		runtime: 'Icarus Verilog 14.0-devel / WebAssembly',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/verilog.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_VERILOG',
			marker: 'runVerilogConsumer'
		}
	},
	{
		language: 'bc',
		ids: ['BC'],
		runtime: 'Gavin Howard bc 7.0.3 / WASI',
		stdin: 'Yes (read())',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/bc.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_BC',
			marker: 'runBcConsumer'
		}
	},
	{
		language: 'Uiua',
		ids: ['UIUA'],
		runtime: 'Uiua 0.19.1 / WASI',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/uiua.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_UIUA',
			marker: 'runUiuaConsumer'
		}
	},
	{
		language: 'sed',
		ids: ['SED'],
		runtime: 'BusyBox 1.37.0 sed applet on WASI',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/esolangs.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_SED',
			language: 'SED'
		}
	},
	{
		language: 'jq',
		ids: ['JQ'],
		runtime: 'jq 1.8.2 (with Oniguruma) / WASI',
		stdin: 'Yes (JSON input stream)',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/jq.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_JQ',
			marker: 'runJqConsumer'
		}
	},
	{
		language: 'Picat',
		ids: ['PICAT'],
		runtime: 'Official Picat WebAssembly playground VM',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/picat.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_PICAT',
			marker: 'real PICAT browser interpreter'
		}
	},
	{
		language: 'Rattle',
		ids: ['RATTLE'],
		runtime: 'Rattle 3237c14 preview on Roomette Linux/Wasm',
		stdin: 'Yes (JSPI)',
		editorSupport: 'Rust syntax highlighting',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/rattle.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_RATTLE',
			marker: 'real RATTLE browser compiler'
		}
	},
	{
		language: 'Blood',
		ids: ['BLOOD'],
		runtime: 'Blood 0.0.23 (WASI) + LLVM/Clang',
		stdin: 'Yes',
		editorSupport: 'Rust syntax highlighting',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/blood.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_BLOOD',
			marker: 'real BLOOD browser compiler'
		}
	},
	{
		language: 'MiniZinc',
		ids: ['MINIZINC'],
		runtime: 'Official MiniZinc 2.11.0 / minizinc-js Wasm',
		stdin: 'Data file (stdin.dzn/stdin.json)',
		editorSupport: 'plain text + compiler diagnostics',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/minizinc.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_MINIZINC',
			marker: 'real MINIZINC browser compiler'
		}
	},
	{
		language: 'PARI/GP',
		ids: ['PARIGP'],
		runtime: 'Official PARI/GP 2.19.0 Emscripten wasm32',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/parigp.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_PARIGP',
			marker: 'real PARI/GP'
		}
	},
	{
		language: 'Wren',
		ids: ['WREN'],
		runtime: 'Upstream Wren 0.4.0 VM on WASI',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/esolangs.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_WREN',
			language: 'WREN'
		}
	},
	{
		language: 'Squirrel',
		ids: ['SQUIRREL'],
		runtime: 'Squirrel 3.2 VM on WASI',
		stdin: 'Yes',
		editorSupport: 'C++ syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/esolangs.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_SQUIRREL',
			language: 'SQUIRREL'
		}
	},
	{
		language: 'GolfScript',
		ids: ['GOLFSCRIPT'],
		runtime: 'Original GolfScript interpreter on Ruby/WASI',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/esolangs.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_GOLFSCRIPT',
			language: 'GOLFSCRIPT'
		}
	},

	{
		language: 'APECode',
		ids: ['APECODE'],
		runtime: 'Original APECode interpreter on Pyodide',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/esolangs.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_APECODE',
			language: 'APECODE'
		}
	},

	{
		language: 'LOLCODE 1.3',
		ids: ['LOLCODE'],
		runtime: 'Original lci 1.3 interpreter on WASI',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/esolangs.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_LOLCODE',
			language: 'LOLCODE'
		}
	},

	{
		language: 'UHMLANG (엄준식)',
		ids: ['UHMLANG'],
		runtime: 'Original Umjunsik Go interpreter on WASI',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/esolangs.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_UHMLANG',
			language: 'UHMLANG'
		}
	},

	{
		language: 'Aheui',
		ids: ['AHEUI'],
		runtime: 'rpaheui 1.2.5 on Pyodide',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/esolangs.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_AHEUI',
			language: 'AHEUI'
		}
	},

	{
		language: 'Malbolge',
		ids: ['MALBOLGE'],
		runtime: 'Ben Olmstead Malbolge on WASI',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/esolangs.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_MALBOLGE',
			language: 'MALBOLGE'
		}
	},

	{
		language: 'Whitespace',
		ids: ['WHITESPACE'],
		runtime: 'koturn/Whitespace 0.3 on WASI',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/esolangs.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_WHITESPACE',
			language: 'WHITESPACE'
		}
	},

	{
		language: 'C3',
		ids: ['C3'],
		runtime: 'C3 0.8.5_1 + LLVM/lld WASM (byte ABI)',
		stdin: 'Yes',
		editorSupport: 'c3-lsp',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/c3.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_C3',
			marker: 'runC3BrowserProbe'
		}
	},
	{
		language: 'C',
		ids: ['C'],
		runtime: '@wasm-idle/llvm-core / Clang WASI',
		stdin: 'Yes',
		editorSupport: 'clangd',
		debug: 'Trace / LLDB',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_CLANG_STDIN',
			language: 'C'
		}
	},
	{
		language: 'C++',
		ids: ['CPP'],
		runtime: '@wasm-idle/llvm-core / Clang WASI',
		stdin: 'Yes',
		editorSupport: 'clangd',
		debug: 'Trace / LLDB',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_CLANG_STDIN',
			language: 'CPP'
		}
	},
	{
		language: 'Objective-C',
		ids: ['OBJC'],
		runtime: 'GNUstep libobjc2 + @wasm-idle/llvm-core',
		stdin: 'Yes',
		editorSupport: 'clangd',
		debug: 'Trace / LLDB',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVEC',
			language: 'OBJC'
		}
	},
	{
		language: 'Objective-C++',
		ids: ['OBJECTIVECXX'],
		runtime: 'GNUstep libobjc2 + @wasm-idle/llvm-core',
		stdin: 'Yes',
		editorSupport: 'clangd',
		debug: 'Trace / LLDB',
		browserTest: {
			file: 'src/lib/playground/objectivecxx.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_OBJECTIVECXX',
			language: 'OBJECTIVECXX'
		}
	},
	{
		language: 'Python',
		ids: ['PYTHON3'],
		runtime: 'Pyodide',
		stdin: 'Yes',
		editorSupport: 'Python LSP',
		debug: 'Trace',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'PYTHON'
		}
	},
	{
		language: 'Befunge-93',
		ids: ['BEFUNGE93'],
		runtime: 'Chris Pressey Befunge-93 on WASI',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/esolangs.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_BEFUNGE93',
			language: 'BEFUNGE93'
		}
	},
	{
		language: 'Brainfuck',
		ids: ['BRAINFUCK'],
		runtime: 'susam/bfc on WASI',
		stdin: 'Yes',
		editorSupport: 'plain text',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/esolangs.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_BRAINFUCK',
			language: 'BRAINFUCK'
		}
	},
	{
		language: 'Hy',
		ids: ['HY'],
		runtime: 'Hy 1.3.1 on Pyodide',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/hy.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_HY',
			language: 'HY'
		}
	},
	{
		language: 'Coconut',
		ids: ['COCONUT'],
		runtime: 'Coconut 3.3.1 on Pyodide',
		stdin: 'Yes',
		editorSupport: 'syntax + compiler diagnostics',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/coconut.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_COCONUT',
			language: 'COCONUT'
		}
	},
	{
		language: 'Java',
		ids: ['JAVA'],
		runtime: 'TeaVM',
		stdin: 'Yes',
		editorSupport: 'javacs LSP (TeaVM)',
		debug: 'Trace (source)',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'JAVA'
		}
	},
	{
		language: 'Rust',
		ids: ['RUST'],
		runtime: 'wasm-rust / browser rustc',
		stdin: 'Yes',
		editorSupport: 'rustc diagnostics',
		debug: 'Trace / LLDB',
		browserTest: {
			file: 'src/lib/playground/rust.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_RUST',
			marker: 'runRustBrowserProbe'
		}
	},
	{
		language: 'Go',
		ids: ['GO'],
		runtime: 'wasm-go / browser Go compiler',
		stdin: 'Yes',
		editorSupport: 'compiler diagnostics',
		debug: 'Trace',
		browserTest: {
			file: 'src/lib/playground/go.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_GO',
			marker: 'runGoBrowserProbe'
		}
	},
	{
		language: 'D',
		ids: ['D'],
		runtime: 'wasm-d',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/d.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_D',
			language: 'D'
		}
	},
	{
		language: 'C#',
		ids: ['CSHARP'],
		runtime: 'wasm-dotnet',
		stdin: 'Yes',
		editorSupport: 'compiler diagnostics',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'CSHARP'
		}
	},
	{
		language: 'F#',
		ids: ['FSHARP'],
		runtime: 'wasm-dotnet',
		stdin: 'Yes',
		editorSupport: 'compiler diagnostics',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'FSHARP'
		}
	},
	{
		language: 'VB.NET',
		ids: ['VBNET'],
		runtime: 'wasm-dotnet',
		stdin: 'Yes',
		editorSupport: 'compiler diagnostics',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'VBNET'
		}
	},
	{
		language: 'Elixir',
		ids: ['ELIXIR'],
		runtime: 'AtomVM / Popcorn',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'ELIXIR'
		}
	},
	{
		language: 'Erlang',
		ids: ['ERLANG'],
		runtime: 'AtomVM / Popcorn',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/erlang.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_ERLANG',
			language: 'ERLANG'
		}
	},
	{
		language: 'Prolog',
		ids: ['PROLOG'],
		runtime: 'SWI-Prolog WASM worker',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/static-worker-runtimes.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_PROLOG',
			language: 'PROLOG'
		}
	},
	{
		language: 'Scala 3 / Scala.js (experimental)',
		ids: ['SCALA'],
		runtime: 'Real Scala 3 browser compiler + Scala.js linker',
		stdin: 'Interactive or preloaded',
		editorSupport: 'Scala syntax + compiler diagnostics',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/scala.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_SCALA',
			marker: "included: q.playgroundLanguages.includes('SCALA')"
		}
	},
	{
		language: 'Gleam',
		ids: ['GLEAM'],
		runtime: 'Gleam precompiled browser runtime',
		stdin: 'Yes',
		editorSupport: 'compiler diagnostics',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/static-worker-runtimes.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_GLEAM',
			language: 'GLEAM'
		}
	},
	{
		language: 'Grain',
		ids: ['GRAIN'],
		runtime: 'Grain 0.7.2 js_of_ocaml compiler + WASI',
		stdin: 'Yes',
		editorSupport: 'Grain LSP',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/grain.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_GRAIN',
			marker: 'real Grain compiler in Chromium'
		}
	},
	{
		language: 'Perl',
		ids: ['PERL'],
		runtime: 'Perl WASM worker',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/static-worker-runtimes.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_PERL',
			language: 'PERL'
		}
	},
	{
		language: 'Tcl',
		ids: ['TCL'],
		runtime: 'Wacl Tcl WASM worker',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/static-worker-runtimes.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_TCL',
			language: 'TCL'
		}
	},
	{
		language: 'AWK',
		ids: ['AWK'],
		runtime: 'GoAWK WASM worker',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/static-worker-runtimes.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_AWK',
			language: 'AWK'
		}
	},
	{
		language: 'Pascal',
		ids: ['PASCAL'],
		runtime: 'pas2js worker',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/static-worker-runtimes.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_PASCAL',
			language: 'PASCAL'
		}
	},
	{
		language: 'Forth',
		ids: ['FORTH'],
		runtime: 'WAForth WASM worker',
		stdin: 'Yes',
		editorSupport: 'forth-lsp',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/static-worker-runtimes.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_FORTH',
			language: 'FORTH'
		}
	},
	{
		language: 'J',
		ids: ['J'],
		runtime: 'J playground WASM worker',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/static-worker-runtimes.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_J',
			language: 'J'
		}
	},
	{
		language: 'BQN',
		ids: ['BQN'],
		runtime: 'CBQN WASM worker',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/static-worker-runtimes.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_BQN',
			language: 'BQN'
		}
	},
	{
		language: 'Janet',
		ids: ['JANET'],
		runtime: 'Janet VM WASM worker',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/static-worker-runtimes.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_JANET',
			language: 'JANET'
		}
	},
	{
		language: 'Julia',
		ids: ['JULIA'],
		runtime: 'Julia 1.3.0-DEV.560 legacy WASM worker',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/static-worker-runtimes.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_JULIA',
			language: 'JULIA'
		}
	},
	{
		language: 'Nim',
		ids: ['NIM'],
		runtime: 'Nim 2.2.4 WASM + clang/lld WASM',
		stdin: 'Yes',
		editorSupport: 'Nim LSP',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/static-worker-runtimes.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_NIM',
			language: 'NIM'
		}
	},
	{
		language: 'Bash',
		ids: ['BASH'],
		runtime: 'GNU Bash / JSPI or Wasmer WASIX',
		stdin: 'Yes',
		editorSupport: 'Bash LSP',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/bash.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_BASH',
			language: 'BASH'
		}
	},
	{
		language: 'ClojureScript',
		ids: ['CLOJURESCRIPT'],
		runtime: 'cljs.js self-hosted compiler',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/static-worker-runtimes.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_CLOJURESCRIPT',
			language: 'CLOJURESCRIPT'
		}
	},
	{
		language: 'PureScript',
		ids: ['PURESCRIPT'],
		runtime: 'PureScript 0.15.16 (WASI) + QuickJS',
		stdin: 'Yes (Judge)',
		editorSupport: 'Haskell syntax highlighting',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/purescript.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_PURESCRIPT',
			marker: 'real PURESCRIPT browser compiler'
		}
	},
	{
		language: 'ReScript',
		ids: ['RESCRIPT'],
		runtime: 'ReScript 12.3.1 compiler (js_of_ocaml)',
		stdin: 'Yes',
		editorSupport: 'ReScript LSP + types',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/rescript.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_RESCRIPT',
			language: 'RESCRIPT'
		}
	},
	{
		language: 'TinyGo',
		ids: ['TINYGO'],
		runtime: 'wasm-tinygo',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/tinygo.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_TINYGO',
			marker: 'runTinyGoBrowserProbe'
		}
	},
	{
		language: 'OCaml',
		ids: ['OCAML'],
		runtime: 'wasm-of-js-of-ocaml / js_of_ocaml',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/ocaml.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_OCAML',
			marker: 'runOcamlBrowserProbe'
		}
	},
	{
		language: 'CoffeeScript',
		ids: ['COFFEESCRIPT'],
		runtime: 'CoffeeScript 2.7.0 + JavaScript',
		stdin: 'Yes',
		editorSupport: 'syntax + compiler diagnostics',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/coffeescript.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_COFFEESCRIPT',
			marker: 'runCoffeeScriptBrowserProbe'
		}
	},
	{
		language: 'JavaScript',
		ids: ['JAVASCRIPT'],
		runtime: 'wasm-typescript / TypeScript service',
		stdin: 'Yes',
		editorSupport: 'TypeScript LSP',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'JAVASCRIPT'
		}
	},
	{
		language: 'TypeScript',
		ids: ['TYPESCRIPT'],
		runtime: 'wasm-typescript / TypeScript service',
		stdin: 'Yes',
		editorSupport: 'TypeScript LSP',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'TYPESCRIPT'
		}
	},
	{
		language: 'AssemblyScript',
		ids: ['ASSEMBLYSCRIPT'],
		runtime: 'AssemblyScript compiler',
		stdin: 'Yes',
		editorSupport: 'AssemblyScript LSP',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'ASSEMBLYSCRIPT'
		}
	},
	{
		language: 'WAT',
		ids: ['WAT'],
		runtime: 'WABT',
		stdin: 'Yes',
		editorSupport: 'WAT LSP',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'WAT'
		}
	},
	{
		language: 'WASM',
		ids: ['WASM'],
		runtime: 'Browser WebAssembly + WASI shim',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'WASM'
		}
	},
	{
		language: 'Lua',
		ids: ['LUA'],
		runtime: 'Wasmoon',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: 'MobDebug',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'LUA'
		}
	},
	{
		language: 'Fennel',
		ids: ['FENNEL'],
		runtime: 'fennel.lua on Wasmoon',
		stdin: 'Yes',
		editorSupport: 'Fennel LSP',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'FENNEL'
		}
	},
	{
		language: 'Teal',
		ids: ['TEAL'],
		runtime: 'tl.lua on Wasmoon',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/teal.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_TEAL',
			language: 'TEAL'
		}
	},
	{
		language: 'Zig',
		ids: ['ZIG'],
		runtime: 'zig_small.wasm',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: 'LLDB',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'ZIG'
		}
	},
	{
		language: 'Scheme',
		ids: ['LISP'],
		runtime: 'Puppy Scheme / wasm-lisp',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'LISP'
		}
	},
	{
		language: 'Common Lisp',
		ids: ['COMMONLISP'],
		runtime: 'ECL 26.5.5 (Embeddable Common-Lisp) WASM',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/commonlisp.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_COMMONLISP',
			marker: "selectOption('COMMONLISP')"
		}
	},
	{
		language: 'Ruby',
		ids: ['RUBY'],
		runtime: 'CRuby WASI',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: 'TracePoint',
		browserTest: {
			file: 'src/lib/playground/ruby.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_RUBY',
			language: 'RUBY'
		}
	},
	{
		language: 'Haskell',
		ids: ['HASKELL'],
		runtime: 'ghc-in-browser',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'HASKELL'
		}
	},
	{
		language: 'LFortran',
		ids: ['LFORTRAN'],
		runtime: 'LFortran LLVM evaluator (experimental)',
		stdin: 'Yes',
		editorSupport: 'compiler diagnostics',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/lfortran.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_LFORTRAN',
			marker: "selectOption('LFORTRAN')"
		}
	},
	{
		language: 'Lean 4',
		ids: ['LEAN4'],
		runtime: 'Lean 4.34.1 lean --run (Emscripten)',
		stdin: 'Yes',
		editorSupport: 'Lean LSP (Init)',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/lean4.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_LEAN4',
			marker: "selectOption('LEAN4')"
		}
	},
	{
		language: 'Fortran',
		ids: ['FORTRAN'],
		runtime: 'f2c + @wasm-idle/llvm-core',
		stdin: 'Yes',
		editorSupport: 'Fortran LSP',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_FORTRAN',
			language: 'FORTRAN'
		}
	},
	{
		language: 'COBOL',
		ids: ['COBOL'],
		runtime: 'GnuCOBOL 3.2 + @wasm-idle/llvm-core',
		stdin: 'Yes',
		editorSupport: 'SuperBOL OSS LSP',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_COBOL',
			language: 'COBOL'
		}
	},
	{
		language: 'V',
		ids: ['V'],
		runtime: 'V 0.5.2 + @wasm-idle/llvm-core',
		stdin: 'Yes',
		editorSupport: 'v-analyzer LSP',
		debug: 'LLDB',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_V',
			language: 'V'
		}
	},
	{
		language: 'R',
		ids: ['R'],
		runtime: 'WebR',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'R'
		}
	},
	{
		language: 'Octave',
		ids: ['OCTAVE'],
		runtime: 'wasm-octave',
		stdin: 'Yes',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/octave.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_OCTAVE',
			language: 'OCTAVE'
		}
	},
	{
		language: 'DuckDB',
		ids: ['DUCKDB'],
		runtime: 'DuckDB-Wasm',
		stdin: 'Files',
		editorSupport: 'DuckDB LSP',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'DUCKDB'
		}
	},
	{
		language: 'SQLite',
		ids: ['SQLITE'],
		runtime: 'sql.js',
		stdin: 'n/a',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'SQLITE'
		}
	},
	{
		language: 'GraphQL',
		ids: ['GRAPHQL'],
		runtime: 'graphql-js 17.0.2 / browser Worker',
		stdin: 'Buffered JSON; EOF before execution',
		editorSupport: 'GraphQL LSP + execution diagnostics',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/graphql.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_GRAPHQL',
			language: 'GRAPHQL'
		}
	},
	{
		language: 'PostgreSQL',
		ids: ['POSTGRESQL'],
		runtime: 'PostgreSQL 18 / PGlite',
		stdin: 'Files',
		editorSupport: 'syntax',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_POSTGRESQL',
			language: 'POSTGRESQL'
		}
	},
	{
		language: 'PHP',
		ids: ['PHP'],
		runtime: 'PHP 8.4 / php-wasm',
		stdin: 'Yes',
		editorSupport: 'PHPantom LSP',
		debug: '-',
		browserTest: {
			file: 'src/lib/playground/stdin.playwright.test.ts',
			env: 'WASM_IDLE_RUN_REAL_BROWSER_STDIN',
			language: 'PHP'
		}
	}
];

/** @type {BlockedCandidateRow[]} */
export const blockedCandidateRows = [
	{
		language: 'Odin',
		candidateIds: ['ODIN'],
		currentEvidence:
			'[Pinned native WASI baseline](https://github.com/seo-rii/wasm-llvm/pull/2) compiles real multi-file Odin and passes stdin, EOF and nonzero-exit cases; the consumer target probe exercises the production WASM Worker',
		blocker:
			'The compiler-host Emscripten probe fails in upstream gb.h on unsupported OS/CPU definitions and missing sys/sendfile.h; no browser-hosted Odin compiler exists in the bundle',
		requiredFollowUp:
			'[Complete the compiler host port and consumer acceptance](docs/language-ports/odin.md) before registering ODIN; native target execution does not enable source compilation'
	},
	{
		language: 'Modern Fortran',
		candidateIds: ['F90', 'F95'],
		currentEvidence:
			`${code('FORTRAN')} now runs through f2c/libf2c, while ` +
			`${code('static/wasm-fortran')} still packages LFortran analyzer assets`,
		blocker:
			`LFortran WASM/WAT stdin codegen still aborts and the C backend reports ` +
			`${code('visit_FileRead() not implemented')}; f2c covers Fortran 77-style code but is not a full modern Fortran compiler`,
		requiredFollowUp:
			'Package a real browser modern Fortran compiler/runtime with stdin-capable codegen before advertising F90/F95 as first-class runtimes'
	},
	{
		language: 'Crystal',
		candidateIds: ['CRYSTAL'],
		currentEvidence:
			'[Pinned Crystal 1.21.0 producer](https://github.com/seo-rii/wasm-llvm/pull/3) emits a real WASI object; the consumer probe links that target with verified WASI libc and exercises standard input and EOF in the production WASM Worker',
		blocker:
			'Cross-compiling the compiler fails at Crystal::System::Process.prepare_args in the upstream WASI process implementation; no browser-hosted Crystal compiler bundle is available',
		requiredFollowUp:
			'[Implement the compiler host and consumer source-execution contract](docs/language-ports/crystal.md) before registering CRYSTAL; a native object or linked target does not establish browser compilation'
	},
	{
		language: 'Swift',
		candidateIds: ['SWIFT'],
		currentEvidence:
			'Native Swift 6.3.3 and the full Wasm SDK produce a target that passes Chromium stdin/UTF-8/EOF checks through the production WASM worker with preloaded input, shared buffers or JSPI messages on a non-isolated page; browser-hosted swiftc/SwiftPM assets remain unavailable',
		blocker:
			'Target execution evidence does not supply a browser-hosted real Swift compiler or SwiftPM; SWIFT remains unregistered',
		requiredFollowUp:
			'Produce a browser-hosted Swift compiler/SwiftPM bundle and pass source compilation, diagnostics, arguments, and workspace contracts before registering SWIFT'
	}
];

/**
 * @typedef {{
 *   packageBase: string;
 *   execution: string;
 *   customization: string;
 * }} RuntimeDetail
 */

/**
 * @param {string} runtimeKey
 * @param {string} envKey
 */
function staticWorkerCustomizationFor(runtimeKey, envKey = runtimeKey.toUpperCase()) {
	return (
		`${code(`runtimeAssets.${runtimeKey}.baseUrl`)}/${code(`runtimeAssets.${runtimeKey}.workerUrl`)} ` +
		`or ${code(`PUBLIC_WASM_${envKey}_BASE_URL`)}/${code(`PUBLIC_WASM_${envKey}_WORKER_URL`)}; ` +
		`${code('programArgs')}, ${code('activePath')}, ${code('workspaceFiles')}`
	);
}

/** @type {Map<string, RuntimeDetail>} */
const runtimeDetailsByLanguage = new Map([
	[
		'GNU APL',
		{
			packageBase: 'GNU APL 2.0 (GPL-3.0-or-later), wasi-sdk 33.0',
			execution:
				'Runs the original GNU APL parser, array evaluator, traditional functions and workspace engine; each execution has a fresh WASI filesystem',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('programArgs')}, ${code('activePath')}, ${code('workspaceFiles')}; no native processes, sockets, terminal attributes or optional GUI/database libraries`
		}
	],
	[
		'MoonBit',
		{
			packageBase:
				'Official v0.10.19+97801ee1b compiler (MoonBit Public Source License), pinned source d4ada10d; matching core 0.1.20261030 (Apache-2.0, original notices retained)',
			execution:
				'Unavailable by default pending MPSL §14 service-license review; original compiler and 96 core packages retained for explicit loopback-only local research; compiler payload publication is blocked',
			customization:
				'Source editing and saving remain available; localResearchOnly is a technical research option, not license permission; see docs/moonbit.md for the retained FFI, workspace and limit contract'
		}
	],
	[
		'Coq',
		{
			packageBase:
				'Byte-pinned jsCoq 0.17.1 with matching Coq 8.17.1 init/coq-base libraries; complete original source and license records',
			execution:
				'Genuine Coq proofs, tactics, evaluation and diagnostics; whole source and EOF-delimited stdin files processed by original Put/Load in a fresh Worker',
			customization:
				'rootUrl, stdin, activePath and workspace Load files; .coq page alias preserves V .v association; input commands execute at EOF; JavaScript heap is outside the Wasm linear-memory cap; no unbundled plugins, remote libraries or program/compiler arguments'
		}
	],
	[
		'Smalltalk (Amber)',
		{
			packageBase:
				'Original @ambers/lang 0.32.0 and RequireJS 2.3.8 (MIT), pinned offline source archives',
			execution:
				'Original Amber compiler, chunk importer and kernel in a fresh Worker; classes, methods and collections; explicit or streaming UTF-8 stdin and EOF via host objects',
			customization:
				'rootUrl, stdin, programArgs, activePath, text workspace read/file-in; output, workspace and time limits, cancellation; JavaScript heap has no Wasm linear-memory cap; Amber dialect, no native GNU Smalltalk image or OS APIs'
		}
	],
	[
		'Dart',
		{
			packageBase: 'Official Dart SDK 3.14.0 DartPad release (BSD-3-Clause)',
			execution:
				'Compiles unchanged source with the original DDC in a Wasm Worker, executes with the original Dart web SDK in a fresh Worker; IOOverrides supplies UTF-8 standard streams and exit; supports async, program arguments and workspace Dart imports',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('programArgs')}, ${code('activePath')}, ${code('workspaceFiles')}; web language/library semantics, no native filesystem/process/network/FFI, Flutter, DOM or pub dependency downloads`
		}
	],
	[
		'Standard ML',
		{
			packageBase: 'Original HaMLet 2.0.1, MLton 20241230 / WASI build',
			execution:
				'Runs the original Standard ML parser, type checker, evaluator and embedded Basis library in a private WASI filesystem; each run starts fresh',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('programArgs')}, ${code('activePath')}, ${code('workspaceFiles')}; text execution without native processes or networking`
		}
	],
	[
		'Verilog',
		{
			packageBase:
				'Original Icarus Verilog 14.0-devel c7530db / VeriSim ab0ff386 (GPL-2.0-or-later)',
			execution:
				'Original ivlpp, ivl and vvp compile fresh Verilog source then simulate it inside a private Worker; Verilog 2012 profile with the statically linked standard system tasks; UTF-8 and delayed stdin/stdout, original diagnostics and exit codes',
			customization:
				'`runtimeAssets.rootUrl`, `stdin`, `programArgs`, `activePath`, `workspaceFiles`; .v/.sv sources and include/data files, limits and cancellation; plain-text editor, no native VPI plugins or exported VCD artifacts'
		}
	],
	[
		'bc',
		{
			packageBase: 'Original Gavin Howard bc 7.0.3 (BSD-2-Clause), wasi-sdk 33.0 build',
			execution:
				'Runs the original arbitrary-precision POSIX bc with GNU extensions; -q -f loads source separately from read() stdin and exits after the script; original math library via -l',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('programArgs')}, ${code('activePath')}, ${code('workspaceFiles')}; interpreter options/files, execution limits, cancellation and fresh private state`
		}
	],
	[
		'Uiua',
		{
			packageBase: 'Original Uiua 0.19.1 (MIT), Rust wasm32-wasip1 build',
			execution:
				'Runs the upstream compiler/interpreter with source-file input, UTF-8 stdin/stdout and original diagnostics; remaining stack values are printed as in the CLI; each execution starts fresh',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('programArgs')}, ${code('activePath')}, ${code('workspaceFiles')}; text execution without native FFI, networking, subprocesses or media`
		}
	],
	[
		'sed',
		{
			packageBase: 'BusyBox 1.37.0 (GPL-2.0-only), the pinned reviewed container WASI build',
			execution:
				'Runs the original sed applet with -f and the active source file; supports patterns, substitutions, hold space, branching, extended regular expressions and input files; stdin streams to EOF; the upstream WASI profile rejects -i',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('programArgs')}, ${code('activePath')}, ${code('workspaceFiles')}; readonly source snapshots, private per-run filesystem, execution limits and cancellation; prepare compiles the interpreter without executing user source`
		}
	],
	[
		'jq',
		{
			packageBase:
				'Original jqlang jq 1.8.2 release (MIT) with its bundled Oniguruma 6.9.10 and decNumber, Zig 0.17.1 wasm32-wasi build',
			execution:
				'Runs the original jq CLI as jq -f <activePath>; JSON values on stdin stream to the filter as they arrive; original compile/runtime errors and exit codes (3, 5, halt_error); colour off by default via NO_COLOR, -C re-enables it',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('programArgs')}, ${code('activePath')}, ${code('workspaceFiles')}; jq options, --arg/--argjson/--slurpfile/--rawfile, input files and -L module paths from the workspace; execution limits, cancellation and fresh private state`
		}
	],
	[
		'Picat',
		{
			packageBase:
				'Receipt-pinned official picat-lang.org playground snapshot (experimental, based on 3.9#12); exact producer revision unavailable',
			execution:
				'Real Picat VM, CP and SAT in a fresh Worker; unchanged source, line/byte stdin and EOF; entry module must be absent or named user_code',
			customization:
				'runtimeAssets.picat.baseUrl, rootUrl, stdin, activePath and workspace data files; cancellation and bounded Wasm memory; no MIP/SMT, timers, program arguments or ASP pre-transpilation'
		}
	],
	[
		'Rattle',
		{
			packageBase:
				'Unofficial Rattle 3237c14 x86-64 build (Apache-2.0) with Roomette f827406 (MIT). SHA-256 pinned, including the Linux kernel from raw.githubusercontent.com.',
			execution:
				'Experimental local compilation with --unproved and one thread, then native ELF execution inside the same WebAssembly guest. Requires JSPI, up to 836 MiB of Wasm memory and about 68 MiB of downloads. Initial compilation can take several minutes.',
			customization:
				'Use runtimeAssets.rattle.baseUrl, rootUrl, streaming stdin, programArgs and workspaceFiles. See [setup and limitations](docs/language-ports/rattle.md).'
		}
	],
	[
		'Blood',
		{
			packageBase:
				'Official anomalyco/blood 0.0.23 source (MIT) with a small patch, compiled to WASI by the official release. Inputs and outputs are SHA-256 pinned.',
			execution:
				'The upstream compiler emits LLVM IR, then the Clang and LLD of the C/C++ runtime build a WASI program. Needs at least 256 MiB of Wasm memory and downloads about 106 MiB plus Clang and LLD.',
			customization:
				'Use runtimeAssets.blood.baseUrl, runtimeAssets.clang.baseUrl, rootUrl, streaming stdin and workspaceFiles. See [setup and limitations](docs/language-ports/blood.md).'
		}
	],
	[
		'MiniZinc',
		{
			packageBase:
				'Official minizinc@4.6.0 npm release (MPL-2.0): MiniZinc 2.11.0, Gecode 6.6.0, Chuffed 0.14.0, HiGHS 1.16.0 (MIT), COIN-BC 2.10.13 (EPL-2.0); SHA-256 pinned',
			execution:
				'The real MiniZinc driver flattens the model and solves it with a bundled solver in a fresh Worker; solutions stream as printed, UNSATISFIABLE prints =====UNSATISFIABLE=====, model errors give diagnostics and a nonzero exit; single-threaded, bounded Wasm memory and cancellation',
			customization: `${code('runtimeAssets.minizinc.baseUrl')}, ${code('rootUrl')}, ${code('stdin')} (JSON object: stdin.json, other text: stdin.dzn, empty: no file), ${code('programArgs')} (whitelisted driver options such as ${code('--solver')}, ${code('-a')}, ${code('--time-limit')}), ${code('activePath')}, ${code('workspaceFiles')}`
		}
	],
	[
		'PARI/GP',
		{
			packageBase:
				'Official PARI/GP 2.19.0 Emscripten wasm32 (GPL-2.0-or-later), SHA-256 pinned upstream binaries',
			execution:
				'Fresh Worker per run executes unchanged GP source through the upstream gp_embedded multiline reader; streaming stdin, EOF, workspace files, errors and cancellation; bounded Wasm memory; plots, external processes and optional database downloads unavailable',
			customization:
				'runtimeAssets.parigp.baseUrl, runtimeAssets.rootUrl, stdin, activePath, workspaceFiles; no program arguments'
		}
	],
	[
		'Wren',
		{
			packageBase: 'wren-lang/wren 0.4.0 (4a18fc48, MIT), wasi-sdk 33.0 build',
			execution:
				'Runs the unchanged upstream VM with classes, fibers, closures, random/meta and workspace imports; host io.Stdin exposes blocking readLine/readByte and io.Stdout exposes write/print/flush; synchronous host bindings do not provide the libuv CLI scheduler or its OS modules',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}; pinned VM and host receipts, fresh WASI state, timeout/output/workspace limits and cancellation`
		}
	],
	[
		'Squirrel',
		{
			packageBase: 'albertodemichelis/squirrel 3.2 (f92bc298, MIT), wasi-sdk 33.0',
			execution:
				'Original Squirrel VM and standard libraries in a fresh WASI instance; 32-bit integers, 64-bit floats, byte stdin/stdout, workspace dofile and runtime/compiler diagnostics',
			customization:
				'runtimeAssets.rootUrl, stdin, activePath, workspaceFiles; fixed script argv; execution/output/memory limits and cancellation; OS subprocesses unavailable'
		}
	],
	[
		'GolfScript',
		{
			packageBase:
				'darrenks/golfscript cded5425 (upstream MIT notice), original Ruby source on the bundled Ruby/WASI VM',
			execution:
				'Loads the unchanged GolfScript CLI in a fresh Ruby VM; supports stack operations, arrays, blocks, arbitrary integers, Ruby string interpolation and original -q/-n/-r options; reads stdin to EOF, or accepts argument-array input after --, with original implicit final output',
			customization: `${code('runtimeAssets.golfscript.interpreterUrl')}, ${code('runtimeAssets.rootUrl')}, ${code('runtimeAssets.ruby')}, ${code('stdin')}, ${code('programArgs')}, ${code('activePath')}, ${code('workspaceFiles')}; code-pinned original script, readonly source files, execution limits and cancellation; prepare initializes Ruby without running GolfScript source`
		}
	],

	[
		'APECode',
		{
			packageBase:
				'seo-rii/apecode 0.1.0 (c7ae98d3), original pure Python wheel on Pyodide; upstream has no declared standalone license',
			execution:
				'Runs the original parser and state-machine interpreter through run_source; reads numeric test cases to EOF, models rock weights, grippers and built-in states, and writes original result/trace bytes through Python file descriptors; each run creates fresh interpreter state',
			customization: `${code('runtimeAssets.apecode.baseUrl')}, ${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}; code-pinned local wheel; execution timeout, output and workspace limits plus cancellation; prepare loads the interpreter without parsing or running user source`
		}
	],

	[
		'LOLCODE 1.3',
		{
			packageBase: 'justinmeza/lci v1.3 (GPL-3.0-or-later), wasi-sdk 33.0 build',
			execution:
				'Runs the unchanged lci lexer, parser and interpreter for LOLCODE 1.3, including functions, loops, arrays, type casts and Unicode string escapes; GIMMEH reads a line and VISIBLE normally adds a newline; each run starts with fresh state',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}; fixed interpreter argv; prepare compiles the runtime without executing or validating the source`
		}
	],

	[
		'UHMLANG (엄준식)',
		{
			packageBase: 'rycont/umjunsik-lang e973f9d2 (MIT), Go 1.25.3 WASI build',
			execution:
				'Runs the original Go lexer, parser and evaluator with signed 64-bit arithmetic, variables, jumps and conditional statements; numeric stdin is line based and character output writes Unicode code points; each execution starts with fresh state',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}; fixed interpreter argv; prepare compiles the runtime without executing or validating the source`
		}
	],

	[
		'Aheui',
		{
			packageBase:
				'aheui/rpaheui 1.2.5 (BSD-2-Clause) on Pyodide 314.0.7; one receipt-verified pure Python wheel',
			execution:
				'Runs the original rpaheui compiler and interpreter with --no-c --warning-limit=0, 26 stacks, a queue and a port, with Unicode character/integer stdin; normal halt returns its stack value; no handwritten parser or subset executor',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('runtimeAssets.aheui.baseUrl')}, ${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}; fixed interpreter argv; prepare loads the interpreter without executing source`
		}
	],

	[
		'Malbolge',
		{
			packageBase:
				'Original Ben Olmstead interpreter, TryItOnline/malbolge b0869870 (public domain), compiled with WASI SDK 33',
			execution:
				'Runs the original 59049-cell ternary and self-modifying interpreter; source-file input is separate from byte stdin/stdout; EOF stores 59048; requires at least two non-whitespace source bytes',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}; fixed interpreter argv; prepare compiles the runtime without executing or validating the source`
		}
	],

	[
		'Whitespace',
		{
			packageBase: 'koturn/Whitespace 22a57aab (MIT), compiled with WASI SDK 33',
			execution:
				'Runs the upstream Whitespace 0.3 interpreter with a documented divisor-guard correction, copy/slide, heap, labels, calls and signed 32-bit integers; character/numeric stdin and exact stdout; character EOF is -1; source limit 65535 UTF-8 bytes',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}; fixed interpreter argv; prepare compiles the runtime without executing or validating the source`
		}
	],

	[
		'Befunge-93',
		{
			packageBase: 'catseye/Befunge-93 8fe4065c (BSD-3-Clause), compiled with WASI SDK 33',
			execution:
				'Runs the original interpreter with an 80 by 25 wrapping playfield, signed 32-bit stack, string mode and self-modifying p/g instructions; character and integer stdin share the WASI terminal; character EOF is -1',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}; fixed quiet argv; prepare compiles the runtime without executing or validating the source`
		}
	],
	[
		'Brainfuck',
		{
			packageBase: 'susam/bfc b1b92fc (MIT), compiled with WASI SDK 33',
			execution:
				'Runs the pinned upstream interpreter in a browser Worker with a fresh read-only source filesystem; 30000 wrapping 8-bit cells, UTF-8 byte stdin/stdout, EOF sets the cell to zero',
			customization: `${code('runtimeAssets.rootUrl')}, ${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}; fixed interpreter argv; prepare compiles the runtime without executing or validating the source`
		}
	],
	[
		'C',
		{
			packageBase:
				`${workspacePackage('packages/llvm-core')} / Clang 22.1.8 WASI sysroot ` +
				`from the ${code('wasm-llvm')} producer`,
			execution:
				`${code('clang')} for ${code('wasm32-wasi')}; default ${code('-std=gnu11')}; ` +
				`LLDB mode compiles untouched source with embedded DWARF at ${code('-g -O0')} and runs it in WAMR; ` +
				`normal runs still use the browser WASI host; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.clang.baseUrl')}/${code('loader')} or ${code('rootUrl')}; ` +
				`${code('compileArgs')}, ${code('programArgs')}, ${code('cVersion')}, ` +
				`${code('activePath')}, ${code('workspaceFiles')}, ${code('debugMode')}, ` +
				`${code('breakpoints')}, ${code('pauseOnEntry')}`
		}
	],
	[
		'C++',
		{
			packageBase:
				`${workspacePackage('packages/llvm-core')} / Clang 22.1.8 WASI sysroot ` +
				`from the ${code('wasm-llvm')} producer`,
			execution:
				`${code('clang++')} for ${code('wasm32-wasi')}; default ${code('-std=gnu++20')}; ` +
				`LLDB mode compiles untouched source with embedded DWARF at ${code('-g -O0')} and runs it in WAMR; ` +
				`normal runs still use the browser WASI host; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.clang.baseUrl')}/${code('loader')} or ${code('rootUrl')}; ` +
				`${code('compileArgs')}, ${code('programArgs')}, ${code('cppVersion')}, ` +
				`${code('activePath')}, ${code('workspaceFiles')}, ${code('debugMode')}, ` +
				`${code('breakpoints')}, ${code('pauseOnEntry')}`
		}
	],
	[
		'Objective-C',
		{
			packageBase:
				`GNUstep libobjc2 v2.3 assets from the ${code('wasm-llvm')} producer + ` +
				`${workspacePackage('packages/llvm-core')}`,
			execution:
				`${code('clang -x objective-c -fobjc-runtime=gnustep-2.0 -fblocks')} for ` +
				`${code('wasm32-wasi')}; links ${code('libobjc.a')}, ${code('libgnustep-base.a')}, ` +
				`and ${code('libffi.a')} when Foundation is imported; Foundation headers are inlined ` +
				`from ${code('foundation-headers.json')}; includes a constructor wrapper for Objective-C ` +
				`class registration; auto-compiles ${code('.m')}/${code('.mm')}/${code('.c')} workspace files; ` +
				`trace debug instruments active source and uses wasm-idle controls; ` +
				`supports ${code('stdin')} and ${code('programArgs')}; large Objective-C assets may be ` +
				`served as gzip-only ${code('.gz')} files through the service worker or worker fallback`,
			customization:
				`${code('runtimeAssets.objectivec.baseUrl')}/${code('libobjcUrl')}/` +
				`${code('headersUrl')}/${code('libgnustepBaseUrl')}/${code('libgnustepBaseObjectUrl')}/` +
				`${code('foundationHeadersUrl')}/${code('libffiUrl')} ` +
				`or ${code('PUBLIC_WASM_OBJECTIVEC_*')}; ${code('runtimeAssets.clang.baseUrl')}/` +
				`${code('loader')} for the clang toolchain; ${code('activePath')}, ` +
				`${code('workspaceFiles')}, ${code('compileArgs')}, ${code('debug')}, ` +
				`${code('breakpoints')}, ${code('pauseOnEntry')}`
		}
	],
	[
		'Objective-C++',
		{
			packageBase:
				`Same GNUstep libobjc2 v2.3 + libc++ assets as Objective-C from the ${code('wasm-llvm')} ` +
				`producer + ${workspacePackage('packages/llvm-core')}; no extra compiler assets`,
			execution:
				`${code('clang -x objective-c++ -std=gnu++20 -fobjc-runtime=gnustep-2.0 -fblocks')} for ` +
				`${code('wasm32-wasi')} with libc++ headers; active file defaults to ${code('main.mm')}; ` +
				`links ${code('libobjc.a')} (plus GNUstep Base and ${code('libffi.a')} when Foundation is ` +
				`imported); auto-compiles ${code('.mm')}/${code('.m')}/${code('.c')} workspace files; ` +
				`supports ${code('stdin')}, ${code('programArgs')} and active-source trace debugging`,
			customization:
				`Shares ${code('runtimeAssets.objectivec')} and ${code('runtimeAssets.clang')} with ` +
				`Objective-C; ${code('activePath')}, ${code('workspaceFiles')}, ${code('compileArgs')}, ` +
				`${code('programArgs')}`
		}
	],
	[
		'Python',
		{
			packageBase: `static ESM ${code('static/pyodide/pyodide.mjs')} / ${npmPackage('pyodide')}`,
			execution:
				`loads ${code('pyodide.mjs')}, ${code('pyodide.asm.mjs')}, ${code('pyodide.asm.wasm')}, and ` +
				`${code('python_stdlib.zip')} from the configured static asset tree on demand; supports ` +
				`${code('stdin')}, workspace files, and trace debugging`,
			customization:
				`${code('runtimeAssets.python.baseUrl')}/${code('loader')} or ${code('rootUrl')}; ` +
				`${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}, ${code('debug')}, ` +
				`${code('breakpoints')}, ${code('pauseOnEntry')}, ${code('debugPath')}`
		}
	],
	[
		'Java',
		{
			packageBase: `${workspacePackage('runtimes/teavm')} / TeaVM compiler assets; javacs 0.2.38 LSP via TeaVM 0.16.0`,
			execution:
				`${code('compiler.wasm')} compiles Java to browser WASM/JS; ` +
				`supports ${code('stdin')} and ${code('programArgs')}`,
			customization: `${code('runtimeAssets.java.baseUrl')}/${code('loader')} or ${code('rootUrl')}; editor: ${code('runtimeAssets.javaLsp.baseUrl')}/${code('assets')}`
		}
	],
	[
		'Rust',
		{
			packageBase:
				`${workspacePackage('runtimes/wasm-rust')} / ` +
				`${manifestValue('static/wasm-rust/runtime/runtime-manifest.v3.json', ['version'])} + ` +
				`integrated LLVM/LLD 22.1.8 from the ${code('wasm-llvm')} producer; ` +
				`exact rustc/LLVM provenance is recorded for LLDB compatibility`,
			execution:
				`private rustc with cooperative JSPI helpers or the isolated ${code('wasm32-wasip1-threads')} build; ` +
				`default target ${code('wasm32-wasip1')}, selectable ${codeList([
					'wasm32-wasip1',
					'wasm32-wasip2',
					'wasm32-wasip3'
				])}; LLDB mode is currently limited to ${code('wasm32-wasip1')} and emits embedded ` +
				`DWARF with ${code('-C debuginfo=2 -C opt-level=0')}; normal Preview 1/2/3 execution ` +
				`remains unchanged; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.rust.compilerUrl')}, ${code('runtimeAssets.rust.debugModuleUrl')}, or ${code('PUBLIC_WASM_RUST_COMPILER_URL')}; ` +
				`${code('rootUrl')}, ${code('rustTargetTriple')}, ${code('programArgs')}, ${code('debugMode')}; ` +
				`compiler requests accept ${code('edition')}, ${code('crateType')}, ${code('extendedTimeout')}, ${code('log')}, and ${code('onProgress')}; ` +
				`runtime manifest controls compiler memory, timeout, and shared workspace size`
		}
	],
	[
		'Go',
		{
			packageBase:
				`${workspacePackage('runtimes/wasm-go')} / ` +
				manifestValue('static/wasm-go/runtime/runtime-manifest.v1.json', ['goVersion']),
			execution: `default target ${code('wasip1/wasm')}; selectable ${codeList([
				'wasip1/wasm',
				'wasip2/wasm',
				'wasip3/wasm',
				'js/wasm'
			])}; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.go.compilerUrl')} or ${code('PUBLIC_WASM_GO_COMPILER_URL')}; ` +
				`${code('goTarget')}, ${code('programArgs')}`
		}
	],
	[
		'D',
		{
			packageBase:
				`${workspacePackage('runtimes/wasm-d')} / ` +
				manifestValue('static/wasm-d/runtime/runtime-manifest.v1.json', ['version']),
			execution:
				`${code('ldc2 -conf=/toolchain/etc/ldc2.conf -mtriple=wasm32-wasi -c')} then ` +
				`${code('wasm-ld')} to WASI preview1; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.d.moduleUrl')} or ${code('PUBLIC_WASM_D_MODULE_URL')}; ` +
				`${code('activePath')}, ${code('programArgs')}`
		}
	],
	[
		'C#',
		{
			packageBase:
				`${workspacePackage('runtimes/wasm-dotnet')} / .NET 9.0.16 browser-wasm / ` +
				`Roslyn C# 4.14.0`,
			execution:
				`${code('CSharpCompilationOptions(OutputKind.ConsoleApplication)')}; ` +
				`${code('concurrentBuild=false')}; target ${code('browser-wasm')}; ` +
				`single-threaded interpreter ${code('runtime/csharp-single/')} or isolated AOT bundle ${code('runtime/csharp/')}; ` +
				`supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.dotnet.moduleUrl')} or ${code('PUBLIC_WASM_DOTNET_MODULE_URL')}; ` +
				`${code('programArgs')}, LSP on/off`
		}
	],
	[
		'F#',
		{
			packageBase:
				`${workspacePackage('runtimes/wasm-dotnet')} / .NET 9.0.16 browser-wasm / ` +
				`FCS 43.12.204 / FSharp.Core 10.1.204`,
			execution:
				`${code('fsc.exe --target:exe --targetprofile:netcore --noframework --simpleresolution --nowin32manifest --debug- --optimize-')}; ` +
				`single-threaded interpreter ${code('runtime/fsharp-single/')} or isolated AOT bundle ${code('runtime/fsharp/')}; ` +
				`supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.dotnet.moduleUrl')} or ${code('PUBLIC_WASM_DOTNET_MODULE_URL')}; ` +
				`${code('programArgs')}, LSP on/off`
		}
	],
	[
		'VB.NET',
		{
			packageBase:
				`${workspacePackage('runtimes/wasm-dotnet')} / .NET 9.0.16 browser-wasm / ` +
				`Roslyn Visual Basic 4.14.0`,
			execution:
				`${code('VisualBasicCompilationOptions(OutputKind.ConsoleApplication)')}; ` +
				`${code('concurrentBuild=false')}, ${code('OptionStrict=Off')}, ` +
				`${code('OptionInfer=On')}, ${code('OptionExplicit=On')}; target ${code('browser-wasm')}; ` +
				`single-threaded interpreter ${code('runtime/vbnet-single/')} or isolated AOT bundle ${code('runtime/vbnet/')}; ` +
				`supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.dotnet.moduleUrl')} or ${code('PUBLIC_WASM_DOTNET_MODULE_URL')}; ` +
				`${code('programArgs')}, LSP on/off`
		}
	],
	[
		'Elixir',
		{
			packageBase: `wasm-elixir asset bundle / ${npmPackage('@swmansion/popcorn')}`,
			execution: `Popcorn/AtomVM bundle ${code('bundle.avm')}; supports ${code('stdin')}`,
			customization: `${code('runtimeAssets.elixir.bundleUrl')} or ${code('PUBLIC_WASM_ELIXIR_BUNDLE_URL')}`
		}
	],
	[
		'Erlang',
		{
			packageBase: `wasm-elixir asset bundle / ${npmPackage('@swmansion/popcorn')}`,
			execution: `Popcorn/AtomVM bundle ${code('bundle.avm')}; supports ${code('stdin')}`,
			customization:
				`${code('runtimeAssets.erlang.bundleUrl')} or ${code('PUBLIC_WASM_ERLANG_BUNDLE_URL')}; ` +
				`falls back to Elixir bundle URL`
		}
	],
	[
		'Prolog',
		{
			packageBase: `${npmPackage('swipl-wasm')} synced into ${code('static/wasm-prolog')}`,
			execution: `static worker runs SWI-Prolog; supports ${code('stdin')} and ${code('programArgs')}`,
			customization: staticWorkerCustomizationFor('prolog')
		}
	],
	[
		'Scala 3 / Scala.js (experimental)',
		{
			packageBase:
				'pgilliar/scala3-compiler-sjs browser revision 357051c857d4ffd5d1e1bfc9a56f0cbf5943a325; compiler, linker, classpath and runtime IR pinned together',
			execution: `Browser compiler emits Scala.js IR; linker emits JavaScript ES modules for a fresh execution Worker; requires WebAssembly JSPI; root ${code('object Main')} with ${code('main(args: Array[String])')}; interactive stdin through the terminal service worker or preloaded stdin with EOF; Scala.js standard library profile, no JVM-only libraries, macros or arbitrary dependencies`,
			customization: `Program arguments, ${code('workspaceFiles')}, interactive or preloaded ${code('stdin')}; no debugger or language server`
		}
	],
	[
		'Gleam',
		{
			packageBase: `${npmPackage('@live-codes/gleam-precompiled')} static worker`,
			execution: `Gleam worker compiles/runs browser output with source manifest; supports ${code('stdin')}`,
			customization:
				`${code('runtimeAssets.gleam.baseUrl')}/${code('workerUrl')}/${code('manifestUrl')} or ` +
				`${code('PUBLIC_WASM_GLEAM_*')}; ${code('programArgs')}, ${code('workspaceFiles')}`
		}
	],
	[
		'Grain',
		{
			packageBase:
				'grain-lang/grain v0.7.2 release: upstream js_of_ocaml grainc.bc.js + @grain/stdlib 0.7.2 (precompiled .gro)',
			execution: `Verified upstream grainc compiles ${code('.gr')} workspace files to WASI in a fresh browser Worker; stdio-only WASI host with streaming ${code('stdin')}`,
			customization: `${code('runtimeAssets.grain.baseUrl')} or ${code('PUBLIC_WASM_GRAIN_BASE_URL')}; ${code('stdin')}, ${code('programArgs')}, ${code('activePath')}, ${code('workspaceFiles')}; Wasm memory bounded by ${code('limits.maxWasmMemoryBytes')}`
		}
	],
	[
		'Perl',
		{
			packageBase:
				`WebPerl ${manifestValue('static/wasm-perl/runtime-manifest.v1.json', ['version'])} ` +
				`(${manifestValue('static/wasm-perl/runtime-manifest.v1.json', ['package'])})`,
			execution:
				`host-verifies the manifest, stored assets, logical hashes, and profile-bound one-shot runner ` +
				`before executing ${code('emperl')}; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`explicit ${code('runtimeAssets.perl.baseUrl')}/${code('workerUrl')}/${code('manifestUrl')} overrides ` +
				`require one complete profile-and-runner receipt bundle; URL-only ${code('PUBLIC_WASM_PERL_*')} ` +
				`overrides fail closed; ${code('programArgs')}, ${code('activePath')}, ${code('workspaceFiles')}`
		}
	],
	[
		'Tcl',
		{
			packageBase:
				`Wacl Tcl ${manifestValue('static/wasm-tcl/runtime-manifest.v1.json', ['version'])} ` +
				`(${manifestValue('static/wasm-tcl/runtime-manifest.v1.json', ['package'])})`,
			execution:
				`host-verifies the manifest, stored assets, logical hashes, and profile-bound one-shot runner ` +
				`before executing Wacl Tcl; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`bundled mirrors may set ${code('runtimeAssets.tcl.baseUrl')}/${code('workerUrl')}/${code('manifestUrl')} or ` +
				`${code('PUBLIC_WASM_TCL_BASE_URL')}/${code('PUBLIC_WASM_TCL_WORKER_URL')}; custom executable bytes ` +
				`require one complete profile-and-runner receipt bundle; ${code('programArgs')}, ${code('activePath')}, ` +
				`${code('workspaceFiles')}`
		}
	],
	[
		'AWK',
		{
			packageBase:
				`GoAWK ${manifestValue('static/wasm-awk/runtime-manifest.v1.json', ['goawkVersion'])} / ` +
				manifestValue('static/wasm-awk/runtime-manifest.v1.json', ['goVersion']),
			execution: `GoAWK yields its execution goroutine while waiting for terminal bytes, supports delayed input, EOF and ${code('programArgs')}`,
			customization: staticWorkerCustomizationFor('awk', 'AWK')
		}
	],
	[
		'Pascal',
		{
			packageBase:
				`pas2js ${manifestValue('static/wasm-pascal/runtime-manifest.v1.json', ['pas2jsVersion'])} ` +
				`(${manifestValue('static/wasm-pascal/runtime-manifest.v1.json', ['pas2jsCommit'])})`,
			execution: `static worker compiles with pas2js then runs JS; supports ${code('stdin')}`,
			customization: staticWorkerCustomizationFor('pascal')
		}
	],
	[
		'Forth',
		{
			packageBase: `${npmPackage('waforth')} / static worker`,
			execution: `WAForth worker; supports ${code('stdin')} and ${code('programArgs')}`,
			customization: staticWorkerCustomizationFor('forth')
		}
	],
	[
		'J',
		{
			packageBase: `${manifestValue('static/wasm-j/runtime-manifest.v1.json', ['runtime']) || 'jsoftware-j-playground'} static worker`,
			execution: `J playground worker; supports ${code('stdin')} and ${code('programArgs')}`,
			customization: staticWorkerCustomizationFor('j', 'J')
		}
	],
	[
		'BQN',
		{
			packageBase:
				`CBQN static worker / Emscripten ` +
				manifestValue('static/wasm-bqn/runtime-manifest.v1.json', ['build', 'emscripten']),
			execution: `CBQN worker; supports ${code('stdin')} and ${code('programArgs')}`,
			customization: staticWorkerCustomizationFor('bqn', 'BQN')
		}
	],
	[
		'Janet',
		{
			packageBase:
				`Janet ${manifestValue('static/wasm-janet/runtime-manifest.v2.json', ['components', 'janet', 'version'])} / ` +
				`Emscripten ${manifestValue('static/wasm-janet/runtime-manifest.v2.json', [
					'components',
					'emscripten',
					'version'
				])} opaque vendored bundle`,
			execution:
				`host-verifies the manifest, stored assets, logical hashes, and profile-bound one-shot runner ` +
				`before executing the Janet VM; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`explicit ${code('runtimeAssets.janet.baseUrl')}/${code('workerUrl')}/${code('manifestUrl')} overrides ` +
				`require one complete profile-and-runner receipt bundle; URL-only ${code('PUBLIC_WASM_JANET_*')} ` +
				`overrides fail closed; ${code('programArgs')}, ${code('activePath')}, ${code('workspaceFiles')}`
		}
	],
	[
		'Julia',
		{
			packageBase: manifestValue('static/wasm-julia/runtime-manifest.v1.json', ['package']),
			execution:
				`host-verifies the manifest, stored assets, logical hashes, and profile-bound one-shot runner ` +
				`before executing the legacy Julia VM; supports ${code('stdin')} and ${code('activePath')}`,
			customization:
				`explicit ${code('runtimeAssets.julia.baseUrl')}/${code('workerUrl')}/${code('manifestUrl')} overrides ` +
				`require one complete profile-and-runner receipt bundle; URL-only ${code('PUBLIC_WASM_JULIA_*')} ` +
				`overrides fail closed; ${code('activePath')}`
		}
	],
	[
		'Hy',
		{
			packageBase: `Hy 1.3.1 + funcparserlib 1.0.1 pure-Python wheels on ${npmPackage('pyodide')}`,
			execution:
				`receipt-verifies the bundled wheels, unpacks them into Pyodide site-packages, and compiles Hy with ${code('hy.compiler.hy_compile')}; ` +
				`${code('(input)')}/${code('(print)')} share the Python stdin/stdout bridge; no debugger or automatic package loading`,
			customization: `${code('runtimeAssets.hy.baseUrl')} or ${code('PUBLIC_WASM_HY_BASE_URL')} plus the Python runtime assets; ${code('stdin')}, ${code('activePath')}`
		}
	],
	[
		'Coconut',
		{
			packageBase: `Coconut 3.3.1 + pyparsing 2.4.7 pure-Python wheels on ${npmPackage('pyodide')}`,
			execution:
				`receipt-verifies the bundled wheels, unpacks them into Pyodide site-packages, compiles with Coconut's own ${code('coconut.compiler.Compiler')} (${code('--target sys')}), and runs the generated Python like a Python program; ` +
				`compile errors print Coconut's report, become editor diagnostics and exit with status 1; no debugger, program arguments or automatic package loading`,
			customization: `${code('runtimeAssets.coconut.baseUrl')} or ${code('PUBLIC_WASM_COCONUT_BASE_URL')} plus the Python runtime assets; ${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}`
		}
	],
	[
		'C3',
		{
			packageBase: 'wasm-llvm/c3-browser: C3 0.8.5_1 / LLVM 22.1.8',
			execution:
				'Verified c3c and builtin LLD compile real C3 in a fresh browser Worker; UTF-8 env.readByte/env.writeByte ABI and exported main; std::io and WASI unavailable',
			customization: `${code('runtimeAssets.c3.baseUrl')}, ${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}; fixed compiler flags and bounded Wasm memories`
		}
	],
	[
		'Nim',
		{
			packageBase: `Nim 2.2.4 / benagastov Nim-WASM-Compiler with clang/lld WASM`,
			execution:
				`host-verifies the manifest, eight stored assets, logical hashes, and profile-bound one-shot runner ` +
				`before compiling Nim to C and linking with clang/lld WASM in a disposable worker; supports ` +
				`${code('stdin')}, ${code('programArgs')}, and ${code('activePath')}`,
			customization:
				`explicit ${code('runtimeAssets.nim.baseUrl')}/${code('workerUrl')}/${code('manifestUrl')} overrides ` +
				`require one complete profile-and-runner receipt bundle; URL-only ${code('PUBLIC_WASM_NIM_*')} ` +
				`overrides fail closed; ${code('programArgs')}, ${code('activePath')}`
		}
	],
	[
		'Bash',
		{
			packageBase:
				`${workspacePackage('runtimes/wasm-bash')} / GNU Bash 5.3 with a private JSPI build and receipt-pinned ` +
				`${npmPackage('@wasmer/sdk')} profile`,
			execution:
				`ordinary browsers verify the private module factory and GNU Bash Wasm and use JSPI for I/O; ` +
				`the isolated profile verifies the SDK, Wasmer Wasm and WEBc before startup; invokes ` +
				`${code('bash -c <code> <activePath> ...programArgs')} and supports ` +
				`${code('stdin')}, ${code('programArgs')}, ${code('activePath')}, and ${code('workspaceFiles')}`,
			customization:
				`${code('rootUrl')} mirrors reuse the bundled profile; explicit ` +
				`${code('runtimeAssets.bash.baseUrl')}/${code('manifestUrl')}/${code('moduleUrl')}/` +
				`${code('wasmerWasmUrl')}/${code('webcUrl')} overrides require one complete profile; ` +
				`${code('workerUrl')} is rejected; ${code('stdin')}, ${code('programArgs')}, ` +
				`${code('activePath')}, ${code('workspaceFiles')}`
		}
	],
	[
		'ClojureScript',
		{
			packageBase:
				`${workspacePackage('runtimes/wasm-clojurescript')} / ClojureScript ` +
				manifestValue('static/wasm-clojurescript/runtime-manifest.v1.json', [
					'clojureScriptVersion'
				]),
			execution:
				`static worker compiles and evaluates with the official ${code('cljs.js')} self-hosted compiler; ` +
				`supports ${code('stdin')}, ${code('programArgs')}, ${code('activePath')}, and ${code('workspaceFiles')}`,
			customization: staticWorkerCustomizationFor('clojurescript', 'CLOJURESCRIPT')
		}
	],
	[
		'PureScript',
		{
			packageBase:
				'PureScript 0.15.16 built from source for WASI with prelude 6.0.2, effect 4.0.0 and console 6.1.0 from registry package set 77.4.1.',
			execution:
				'Compiles Main.purs and workspace sources locally. QuickJS runs the emitted ES modules and their FFI in an isolated WebAssembly context. Streaming Judge.readLine, readInt and readAll work without shared memory or JSPI.',
			customization:
				'Use runtimeAssets.purescript.baseUrl, rootUrl, stdin, activePath and workspaceFiles. See [usage and rebuild instructions](docs/language-ports/purescript.md).'
		}
	],
	[
		'ReScript',
		{
			packageBase:
				`upstream ReScript ` +
				manifestValue('static/wasm-rescript/runtime-build.json', ['rescriptVersion']) +
				` playground ${code('compiler.js')} + ${code('compiler-builtins/cmij.js')} + ${code('@rescript/runtime@12.3.1')}`,
			execution:
				`static worker compiles ${code('Main.res')} to CommonJS with the official js_of_ocaml ReScript compiler, ` +
				`then runs it against the upstream stdlib runtime; stdin via ${code('fs.readLineSync(0)')}/${code('fs.readFileSync(0)')}; ` +
				`compiler errors/warnings become editor diagnostics; supports ${code('programArgs')}`,
			customization: staticWorkerCustomizationFor('rescript', 'RESCRIPT')
		}
	],
	[
		'TinyGo',
		{
			packageBase: `${workspacePackage('runtimes/wasm-tinygo')} / upstream TinyGo 0.43.0 browser toolchain`,
			execution:
				`receipt-verifies and runs upstream ${code('cmd/go')} plus TinyGo in a disposable capped Worker; ` +
				`targets ${code('wasip1')}; supports ${code('stdin')}, ${code('programArgs')}, ${code('workspaceFiles')}, ` +
				`hosted C++ without exceptions/RTTI, and offline ${code('vendor/modules.txt')}`,
			customization:
				`${code('runtimeAssets.tinygo.moduleUrl')}/${code('assetLoader')}; ` +
				`${code('PUBLIC_WASM_TINYGO_MODULE_URL')}, execution/workspace resource limits, ${code('programArgs')}`
		}
	],
	[
		'OCaml',
		{
			packageBase: `${workspacePackage('runtimes/wasm-of-js-of-ocaml')} / js_of_ocaml + wasm_of_ocaml`,
			execution:
				`default backend ${code('wasm')}; selectable ${codeList(['wasm', 'js'])}; ` +
				`${code('ocamlWasmBinaryenMode')} ${codeList(['fast', 'full'])}; supports ${code('stdin')}; ` +
				'outer module and manifest are size/SHA-256 verified before use',
			customization:
				`${code('runtimeAssets.ocaml.moduleUrl')}/${code('manifestUrl')} plus ` +
				`${code('moduleReceipt')}/${code('manifestReceipt')} for a custom generation, or ` +
				`${code('PUBLIC_WASM_OCAML_*')} for a mirror of the bundled generation; ${code('ocamlBackend')}`
		}
	],
	[
		'CoffeeScript',
		{
			packageBase: `${workspacePackage('runtimes/wasm-typescript')} / ${workspaceDependency('runtimes/wasm-typescript', 'coffeescript')}`,
			execution: `Official CoffeeScript compiler emits JavaScript executed by the existing browser runner; supports ${code('stdin')} and ${code('programArgs')}`,
			customization: `${code('runtimeAssets.typescript.coffeeScriptModuleUrl')} or ${code('rootUrl')}; Node builtin modules share the JavaScript runner's documented browser contract`
		}
	],
	[
		'JavaScript',
		{
			packageBase: `${workspacePackage('runtimes/wasm-typescript')} / ${workspaceDependency(
				'runtimes/wasm-typescript',
				'@swc/wasm-typescript'
			)}`,
			execution: `TypeScript service transpiles JS/TS and runs in browser sandbox; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.typescript.moduleUrl')}/${code('libUrl')} or ` +
				`${code('PUBLIC_WASM_TYPESCRIPT_MODULE_URL')}`
		}
	],
	[
		'TypeScript',
		{
			packageBase: `${workspacePackage('runtimes/wasm-typescript')} / ${workspaceDependency(
				'runtimes/wasm-typescript',
				'@swc/wasm-typescript'
			)}`,
			execution: `TypeScript service transpiles then runs in browser sandbox; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.typescript.moduleUrl')}/${code('libUrl')} or ` +
				`${code('PUBLIC_WASM_TYPESCRIPT_MODULE_URL')}`
		}
	],
	[
		'AssemblyScript',
		{
			packageBase:
				`static ESM ${code('static/wasm-assemblyscript/runtime.mjs')} produced from ` +
				`${npmPackage('assemblyscript')} + ${npmPackage('@assemblyscript/loader')}`,
			execution:
				`${code('asc <activePath> --outFile module.wasm --runtime incremental --bindings raw --optimize --exportRuntime')}; ` +
				`runs the emitted WASM through WASI/browser imports and supports ${code('stdin')}`,
			customization:
				`${code('runtimeAssets.assemblyscript.moduleUrl')} or ` +
				`${code('PUBLIC_WASM_ASSEMBLYSCRIPT_MODULE_URL')} or ${code('rootUrl')}; ` +
				`${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}`
		}
	],
	[
		'WAT',
		{
			packageBase: `${workspacePackage('runtimes/wasm-wat')} / ${workspaceDependency(
				'runtimes/wasm-wat',
				'wabt'
			)}`,
			execution: `WABT parses WAT to WASM then runs through WASI shim; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.wat.moduleUrl')} or ${code('PUBLIC_WASM_WAT_MODULE_URL')}; ` +
				`${code('programArgs')}`
		}
	],
	[
		'WASM',
		{
			packageBase: `Browser WebAssembly + ${npmPackage('@bjorn3/browser_wasi_shim')}`,
			execution: `loads provided WASM bytes and executes with WASI preview1 imports; supports ${code('stdin')} and ${code('programArgs')}`,
			customization: `${code('programArgs')}, ${code('stdin')}, ${code('activePath')}`
		}
	],
	[
		'Lua',
		{
			packageBase: `${workspacePackage('runtimes/wasm-lua')} / ${workspaceDependency(
				'runtimes/wasm-lua',
				'wasmoon'
			)}`,
			execution: `Wasmoon Lua VM; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.lua.moduleUrl')} or ${code('PUBLIC_WASM_LUA_MODULE_URL')}; ` +
				`${code('programArgs')}`
		}
	],
	[
		'Fennel',
		{
			packageBase: `static wasm-fennel ${code('fennel-1.6.1.lua.gz')} (official Fennel 1.6.1) on ${workspacePackage('runtimes/wasm-lua')}`,
			execution: `receipt-verified ${code('fennel.lua')} compiler evaluated by the Wasmoon Lua VM; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.fennel.compilerUrl')} or ${code('PUBLIC_WASM_FENNEL_COMPILER_URL')} plus the Lua module URL; ` +
				`${code('programArgs')}`
		}
	],
	[
		'Teal',
		{
			packageBase: `static wasm-teal ${code('tl-0.24.8.lua.gz.bin')} (official Teal 0.24.8 ${code('tl.lua')}) on ${workspacePackage('runtimes/wasm-lua')}`,
			execution:
				`receipt-verified ${code('tl.lua')} type-checks the program like ${code('tl run')} (syntax and type errors block execution, warnings do not) ` +
				`and its generated Lua 5.4 runs on the Wasmoon Lua VM; supports ${code('stdin')}, ${code('programArgs')} and ${code('require')} of workspace ${code('.tl')} modules`,
			customization:
				`${code('runtimeAssets.teal.compilerUrl')} or ${code('PUBLIC_WASM_TEAL_COMPILER_URL')} plus the Lua module URL; ` +
				`${code('programArgs')}, ${code('workspaceFiles')}`
		}
	],
	[
		'Zig',
		{
			packageBase: `Zig 0.17.0 from wasm-llvm / ${code('zig_small.wasm')} + ${code('std.tar.gz')}`,
			execution:
				`native gzip delivery for the full Zig library archive; default target ${code('wasm32-wasi')}; ` +
				`Zig compile args are appended; supports ` +
				`${code('stdin')}, ${code('compileArgs')}, ${code('programArgs')}; ` +
				`LLDB debug emits LLVM bitcode with source metadata, then uses the pinned browser Clang/LLD and WAMR; ` +
				`debug mode fixes the debug/MVP options and rejects compiler argument overrides`,
			customization:
				`${code('runtimeAssets.zig.compilerUrl')}/${code('stdlibUrl')} or ${code('PUBLIC_WASM_ZIG_*')}; ` +
				`${code('zigTargetTriple')}, ${code('activePath')}, ${code('workspaceFiles')}, ${code('debugMode')}; ` +
				`debug requires receipt-verified URL-based ${code('runtimeAssets.clang')} assets and the LLDB runtime`
		}
	],
	[
		'Scheme',
		{
			packageBase: `${workspacePackage('runtimes/wasm-lisp')} / Puppy Scheme WASM component`,
			execution: `receipt-verified Puppy Scheme compiler/runtime; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.lisp.{moduleUrl,manifestUrl,manifestFingerprint}')} or ${code('PUBLIC_WASM_LISP_{MODULE_URL,MANIFEST_URL,MANIFEST_FINGERPRINT}')}; ` +
				`${code('programArgs')}`
		}
	],
	[
		'Ruby',
		{
			packageBase:
				`receipt-pinned ${code('static/wasm-ruby')} profile produced from ` +
				`${npmPackage('@ruby/3.4-wasm-wasi')} + ${npmPackage('@ruby/wasm-wasi')}`,
			execution:
				`host-verifies the manifest, canonical stored module and gzip bytes, and logical WASM before ` +
				`transferring three owned buffers to a no-fetch CRuby 3.4 worker; supports ` +
				`${code('stdin')}, ${code('programArgs')}, and workspace files`,
			customization:
				`${code('rootUrl')} mirrors reuse the bundled profile; explicit ${code('runtimeAssets.ruby')} ` +
				`overrides require one complete profile and same-origin canonical paths; URL-only ` +
				`${code('PUBLIC_WASM_RUBY_*')} overrides fail closed; ${code('stdin')}, ` +
				`${code('programArgs')}, ${code('workspaceFiles')}`
		}
	],
	[
		'Haskell',
		{
			packageBase: `ghc-in-browser / GHC 9.14.0.20251031 WASI rootfs`,
			execution:
				`loads ${code('dyld.mjs')}, ${code('rootfs.tar.zst')}, ${code('bsdtar.wasm')}; ` +
				`${code('compileArgs')} become GHC args, otherwise legacy ${code('args')} become GHC args`,
			customization:
				`${code('runtimeAssets.haskell.moduleUrl')}/${code('rootfsUrl')}/${code('bsdtarUrl')}; ` +
				`${code('mainSoPath')}, ${code('searchDirs')}, ${code('activePath')}, ${code('workspaceFiles')}`
		}
	],
	[
		'Common Lisp',
		{
			packageBase: `receipt-pinned ${code('wasm-llvm/producer/ecl-browser')} ECL 26.5.5 artifacts downloaded into ${code('static/wasm-commonlisp')}`,
			execution: `real upstream ECL bytecode compiler/interpreter LOADs the active file in a fresh Worker; the terminal service worker or shared ring serves READ-LINE/READ with EOF; unhandled conditions print to stderr and fail the run; recursion deeper than the browser call stack (about 150 levels in a Chromium Worker) fails as a stack-overflow error`,
			customization: `${code('runtimeAssets.commonlisp.baseUrl')} relocates the reviewed bundle; ${code('stdin')}, ${code('activePath')}, workspace files loadable with ${code('LOAD')}, cancellation and Wasm memory limits; no program arguments, native compiler or contrib modules`
		}
	],
	[
		'LFortran',
		{
			packageBase: `receipt-pinned ${code('wasm-llvm/producer/lfortran-browser')} artifacts in ${code('static/wasm-lfortran')}`,
			execution: `real LFortran 0.65.0-97-gab867a23 LLVM evaluator compiles and executes Emscripten side modules in a fresh Worker; the terminal service worker or shared ring supports delayed READ and EOF; experimental Fortran feature coverage`,
			customization: `${code('runtimeAssets.lfortran.baseUrl')} relocates the reviewed bundle; ${code('stdin')}, ${code('activePath')}, workspace data/include files, cancellation and execution limits; no program arguments or multi-file module build orchestration`
		}
	],
	[
		'Lean 4',
		{
			packageBase: `receipt-pinned ${code('wasm-llvm/producer/lean-browser')} release downloaded from its immutable commit into ${code('static/wasm-lean4')}`,
			execution: `real Lean 4.34.1 frontend and IR interpreter (${code('lean --run')}) built for wasm32 Emscripten with private memory and JSPI or with pthreads; imports the pinned wasm32 ${code('Init')} library; supports interactive ${code('getLine')} and EOF`,
			customization: `${code('runtimeAssets.lean4.baseUrl')} relocates the reviewed bundle; ${code('stdin')}, program arguments, ${code('activePath')}, cancellation and execution limits; single-file programs importing ${code('Init')} only (no ${code('Std')}/${code('Lean')} imports or Lake packages)`
		}
	],
	[
		'Fortran',
		{
			packageBase:
				`Netlib f2c 2022-09-09 + ${code('@cowasm/f2c 1.0.0')} libf2c + ` +
				`${workspacePackage('packages/llvm-core')}`,
			execution:
				`runs ${code('f2c.wasm')} in WASI, compiles generated C with the llvm-core Clang host, links ` +
				`${code('libf2c.a')}, then executes the resulting WASI module with ${code('stdin')} and ` +
				`${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.fortran.baseUrl')}/${code('f2cWasmUrl')}/${code('libf2cUrl')}/` +
				`${code('f2cHeaderUrl')}/${code('analyzerUrl')} or ${code('PUBLIC_WASM_FORTRAN_*')}; ` +
				`${code('runtimeAssets.clang.baseUrl')}/${code('loader')} for the C backend; ` +
				`${code('activePath')}, ${code('workspaceFiles')}, ${code('compileArgs')}`
		}
	],
	[
		'COBOL',
		{
			packageBase:
				`GnuCOBOL 3.2 + GMP 6.3.0 assets from the ${code('wasm-llvm')} producer + ` +
				`${workspacePackage('packages/llvm-core')}`,
			execution:
				`native gzip delivery for the frontend Wasm and filesystem tar assets; translates free-format COBOL ` +
				`with the real GnuCOBOL ${code('cobc')} frontend, compiles ` +
				`the generated C with the llvm-core Clang host, links libcob/GMP, and executes the resulting WASI module ` +
				`with ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.cobol.baseUrl')} or ${code('PUBLIC_WASM_COBOL_BASE_URL')}; ` +
				`${code('runtimeAssets.clang.baseUrl')}/${code('loader')} for the C backend; ` +
				`${code('activePath')}, ${code('workspaceFiles')}, ${code('compileArgs')}`
		}
	],
	[
		'V',
		{
			packageBase:
				`V 0.5.2 compiler, vlib and WASI C sysroot assets from the ${code('wasm-llvm')} producer + ` +
				`${workspacePackage('packages/llvm-core')}`,
			execution:
				`native gzip delivery for the compiler Wasm and filesystem tar assets; translates V to C ` +
				`with the real V compiler (built from the upstream ${code('vc')} bootstrap for WASI), compiles ` +
				`the generated C with the llvm-core Clang host, and executes the resulting WASI module ` +
				`with ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.v.baseUrl')} or ${code('PUBLIC_WASM_V_BASE_URL')}; ` +
				`${code('runtimeAssets.clang.baseUrl')}/${code('loader')} for the C backend; ` +
				`${code('activePath')}, ${code('workspaceFiles')}, ${code('compileArgs')}`
		}
	],
	[
		'R',
		{
			packageBase: `versioned static ${code('static/webr/<hash>/webr.js')} / ${npmPackage('webr')}`,
			execution:
				`loads the browser ESM entry ${code('webr.js')} and its WebR runtime files from the configured static asset tree ` +
				`on demand; the bundled profile streams the native R console through JSPI and supports ${code('programArgs')} and workspace files`,
			customization:
				`${code('runtimeAssets.r.baseUrl')} or ${code('PUBLIC_WASM_R_BASE_URL')}; ` +
				`${code('stdin')}, ${code('programArgs')}, ${code('activePath')}, ${code('workspaceFiles')}`
		}
	],
	[
		'Octave',
		{
			packageBase:
				`Octave ${manifestValue('static/wasm-octave/runtime/runtime-manifest.v1.json', ['version'])} ` +
				`(${manifestValue('static/wasm-octave/runtime/runtime-manifest.v1.json', ['package'])})`,
			execution: `Octave CLI Emscripten worker; supports ${code('stdin')} and ${code('programArgs')}`,
			customization:
				`${code('runtimeAssets.octave.baseUrl')}/${code('workerUrl')}/${code('manifestUrl')} or ` +
				`${code('PUBLIC_WASM_OCTAVE_*')}`
		}
	],
	[
		'DuckDB',
		{
			packageBase:
				`${npmPackage('@duckdb/duckdb-wasm')} JavaScript SDK with MVP/EH builds of DuckDB-Wasm ` +
				`using the Apache Arrow #44715 backport`,
			execution:
				`selects the best DuckDB-Wasm MVP/EH bundle on demand and creates a fresh in-memory ` +
				`database per run; ${code('stdin')} is registered as ${code('stdin.txt')} and ` +
				`${code('/dev/stdin')} rather than terminal stdin`,
			customization:
				`${code('runtimeAssets.duckdb.moduleUrl')} or ${code('PUBLIC_WASM_DUCKDB_MODULE_URL')} ` +
				`or ${code('rootUrl')}; ${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}`
		}
	],
	[
		'SQLite',
		{
			packageBase: `static ESM ${code('static/wasm-sqlite/runtime.mjs')} produced from ${npmPackage('sql.js')}`,
			execution:
				`sql.js loads ${code('sql-wasm.wasm')} on demand and executes SQL in a fresh in-memory ` +
				`database; terminal stdin is not applicable`,
			customization:
				`${code('runtimeAssets.sqlite.moduleUrl')}/${code('wasmUrl')} or ` +
				`${code('PUBLIC_WASM_SQLITE_MODULE_URL')}/${code('PUBLIC_WASM_SQLITE_WASM_URL')} or ` +
				`${code('rootUrl')}; ${code('workspaceFiles')}`
		}
	],
	[
		'PostgreSQL',
		{
			packageBase:
				`static ESM ${code('static/wasm-postgresql/runtime.mjs')} produced from ` +
				`${npmPackage('@electric-sql/pglite')}`,
			execution:
				`upstream PostgreSQL compiled to WebAssembly by PGlite; initdb runs once per worker ` +
				`and every run restores a fresh in-memory cluster, sends the script as one simple ` +
				`query, and prints result sets, notices, and ${code('COPY ... TO STDOUT')}; preloaded ` +
				`${code('stdin')} is exposed as the server file ${code('/dev/blob')}`,
			customization:
				`${code('runtimeAssets.postgresql.moduleUrl')} or ` +
				`${code('PUBLIC_WASM_POSTGRESQL_MODULE_URL')} or ${code('rootUrl')}; ` +
				`${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}`
		}
	],
	[
		'GraphQL',
		{
			packageBase: `self-contained static Worker built from ${npmPackage('graphql')}`,
			execution: `the reference parser, schema validator and executor run in a fresh browser Worker; SDL is inline or in ${code('schema.graphql')}; JSON stdin supplies ${code('rootValue')}, ${code('variables')} and ${code('operationName')}; prints one GraphQL JSON result; no remote API or JavaScript resolvers`,
			customization: `${code('runtimeAssets.graphql.workerUrl')}/${code('workerReceipt')} or ${code('rootUrl')}; ${code('stdin')}, ${code('activePath')}, ${code('workspaceFiles')}`
		}
	],
	[
		'PHP',
		{
			packageBase:
				`static ESM ${code('static/wasm-php/runtime.mjs')} prebuilt by the standalone ` +
				`${code('producers/wasm-php')} producer from ` +
				`${npmPackage('@php-wasm/web-8-4')} + ${npmPackage('@php-wasm/universal')}`,
			execution:
				`fixed PHP ${code('8.4')} php-wasm runtime; injects ${code('$argv')}/${code('$argc')} and ` +
				`runs the active workspace script with ${code('php.run')}; supports ${code('stdin')} and ` +
				`${code('programArgs')}; there is no runtime version selector`,
			customization:
				`${code('runtimeAssets.php.moduleUrl')} or ${code('PUBLIC_WASM_PHP_MODULE_URL')} or ` +
				`${code('rootUrl')}; ${code('stdin')}, ${code('programArgs')}, ${code('activePath')}, ` +
				`${code('workspaceFiles')}`
		}
	]
]);

/**
 * @param {string} value
 * @param {number} width
 */
function padCell(value, width) {
	return value + ' '.repeat(Math.max(0, width - prettierUtil.getStringWidth(value)));
}

/**
 * @param {readonly SupportMatrixRow[]} rows
 */
export function renderSupportMatrixTable(rows = supportMatrixRows) {
	const headers = ['Language', 'Browser runtime/compiler', 'Stdin', 'Editor support', 'Debug'];
	const tableRows = rows.map((row) => [
		row.language,
		row.runtime,
		row.stdin,
		row.editorSupport,
		row.debug
	]);
	const widths = headers.map((header, index) =>
		Math.max(
			prettierUtil.getStringWidth(header),
			...tableRows.map((row) => prettierUtil.getStringWidth(row[index]))
		)
	);
	const headerLine = `| ${headers.map((header, index) => padCell(header, widths[index])).join(' | ')} |`;
	const dividerLine = `| ${widths.map((width) => '-'.repeat(width)).join(' | ')} |`;
	return [
		headerLine,
		dividerLine,
		...tableRows.map(
			(row) => `| ${row.map((cell, index) => padCell(cell, widths[index])).join(' | ')} |`
		)
	].join('\n');
}

/**
 * @param {readonly SupportMatrixRow[]} rows
 */
export function renderRuntimeDetailsTable(rows = supportMatrixRows) {
	const headers = [
		'Language / IDs',
		'Package/version base',
		'Execution defaults / flags',
		'Customization'
	];
	const tableRows = rows.map((row) => {
		const detail = runtimeDetailsByLanguage.get(row.language);
		if (!detail) throw new Error(`Missing runtime detail row for ${row.language}`);
		return [
			`${row.language}<br>${codeList(row.ids)}`,
			detail.packageBase,
			detail.execution,
			detail.customization
		];
	});
	const widths = headers.map((header, index) =>
		Math.max(
			prettierUtil.getStringWidth(header),
			...tableRows.map((row) => prettierUtil.getStringWidth(row[index]))
		)
	);
	const headerLine = `| ${headers.map((header, index) => padCell(header, widths[index])).join(' | ')} |`;
	const dividerLine = `| ${widths.map((width) => '-'.repeat(width)).join(' | ')} |`;
	return [
		headerLine,
		dividerLine,
		...tableRows.map(
			(row) => `| ${row.map((cell, index) => padCell(cell, widths[index])).join(' | ')} |`
		)
	].join('\n');
}

/** @param {readonly BlockedCandidateRow[]} rows */
export function renderBlockedCandidatesTable(rows = blockedCandidateRows) {
	const headers = [
		'Candidate',
		'Candidate IDs',
		'Current evidence',
		'Blocker',
		'Required follow-up'
	];
	const tableRows = rows.map((row) => [
		row.language,
		codeList(row.candidateIds),
		row.currentEvidence,
		row.blocker,
		row.requiredFollowUp
	]);
	const widths = headers.map((header, index) =>
		Math.max(
			prettierUtil.getStringWidth(header),
			...tableRows.map((row) => prettierUtil.getStringWidth(row[index]))
		)
	);
	const headerLine = `| ${headers.map((header, index) => padCell(header, widths[index])).join(' | ')} |`;
	const dividerLine = `| ${widths.map((width) => '-'.repeat(width)).join(' | ')} |`;
	return [
		headerLine,
		dividerLine,
		...tableRows.map(
			(row) => `| ${row.map((cell, index) => padCell(cell, widths[index])).join(' | ')} |`
		)
	].join('\n');
}

/**
 * @param {readonly SupportMatrixRow[]} rows
 */
export function renderSupportMatrixSection(rows = supportMatrixRows) {
	return `${SUPPORT_MATRIX_START}

All execution entries run in the browser through real runtime, compiler, or interpreter
implementations. \`Editor support\` lists browser LSP/compiler diagnostics when wired; \`syntax\`
means Monaco syntax highlighting only. C, C++, Objective-C, Objective-C++, V, and
\`wasm32-wasip1\` Rust use LLDB/WAMR. Java uses parser-based source hooks compiled by the real
javac/TeaVM pipeline, with current-frame local values, array inspection and read-only
primitive/String snapshot expressions. Lua uses the pinned
MobDebug engine in its real VM; Ruby uses CRuby TracePoint and Binding without rewriting user
source. Enabled debugger backends run in the page and its Workers without browser extensions.
JavaScript and TypeScript debugging stays disabled. See
[language debugger details](docs/debugger-language-support.md) for verified operations and
remaining producer requirements.

${renderSupportMatrixTable(rows)}

## Browser LLDB debug runtime

Normal execution still compiles and instantiates the user module with the browser WebAssembly
engine and the existing WASI host. C, C++, Objective-C, Objective-C++, V, Zig, and
\`wasm32-wasip1\` Rust debug sessions use a separate, lazy-loaded path:

\`\`\`text
Monaco / debug UI
  ↕ DAP over a MessagePort
LLDB worker (ProcessWasm + DWARF)
  ↕ GDB RSP over a separate MessagePort
WAMR target worker (classic interpreter + source-debug stub)
  ↕
program.wasm + embedded DWARF + WASI
\`\`\`

The compiler writes stable \`/workspace/...\` paths and embedded DWARF at \`-O0\`. The target is loaded
before LLDB attaches; breakpoints and \`configurationDone\` are completed before WAMR starts the
guest. Program output, input, lifecycle control, DAP, and RSP use separate logical streams.
Breakpoints are retained per source path, so switching between C/C++ workspace files does not leak
line numbers into another file and changes made while compilation is in flight are applied when the
debug target connects.
\`@wasm-idle/debug\` remains a code-only UI/adapter package, while
\`@wasm-idle/llvm-core/debug\` owns the browser session and \`wasm-llvm\` owns the pinned LLDB/WAMR
producers and binary manifests.

On JSPI browsers, LLDB and WAMR run in separate ordinary workers. Each native
runtime schedules its own helper instances against private linear memory. DAP, GDB RSP
and target stdin travel over separate message ports. A WAMR interpreter checkpoint lets
the debugger interrupt a compute-bound program. The default page needs no COEP header.
The isolated page also prefers JSPI. Use \`?isolated=1&debugger=shared\` to select the shared-ring debugger.

Debug sessions load the manifest on demand and verify its release receipt before parsing it.
The private profile verifies two module factories and two Wasm modules. The shared profile
also verifies its two pthread worker scripts. Custom runtimes require an explicit manifest
SHA-256. Workers receive the verified executable bytes before launch. For Blob-backed ES modules
and pthread assets, \`script-src\`, \`worker-src\`, and \`connect-src\` must permit \`blob:\`.
Clean Pages builds fetch the exact pinned producer revision and
manifest receipt through the shared release profile before the application build. The deployment
refuses publication when any logical LLDB/WAMR asset is missing or mismatched after re-verifying
raw or compressed logical bytes. If transactional publication cannot safely restore or identify an
owned generation, its \`.wasm-debug.next-*\` and \`.wasm-debug.previous-*\` recovery artifacts are
preserved for operator inspection. Later synchronization and the final Pages verifier fail closed
until those artifacts (or a leftover \`.wasm-debug.sync.lock*\`) are manually inspected and resolved;
they are never silently deleted or published. This build-time preparation does not change lazy browser loading:
clients fetch the debugger payload only when a supported debug session starts. If the LLDB manifest
is absent, invalid, or does not advertise
the required breakpoint/step/stack/local capabilities, the
playground labels that run as a trace fallback and keeps the existing instrumentation debugger
available. LLDB-designated browser fixtures reject trace fallback, while a separate missing-asset
fixture qualifies the pre-session trace alternative. Build and verify both producers
using [\`producer/lldb-browser\`](../wasm-llvm/producer/lldb-browser) and
[\`producer/wamr-browser\`](../wasm-llvm/producer/wamr-browser), then assemble them with the Clang
release:

Stable v1 is release-qualified on 64-bit desktop Chromium on Linux. It supports one active debug
session for \`wasm32-wasi\` Preview 1 C/C++ and \`wasm32-wasip1\` Rust artifacts produced by the
pinned toolchains at \`-O0\` with embedded DWARF. Debug starts a new, single-threaded WAMR classic
interpreter instance; it does not attach to a browser-engine run or preserve that run's live state,
and runtime-specific behavior can differ. Trace fallback is selected only before an LLDB session is
established; an LLDB or WAMR failure ends that session instead of silently changing debugger
semantics.

The legacy shared-ring v2 profile is qualified on 64-bit desktop Chromium on Linux with a
cross-origin-isolated deployment, one active session, pinned C/C++ and \`wasm32-wasip1\` Rust
producer artifacts at \`-O0\` with embedded DWARF, and a new WAMR debug execution rather than an
attachment to an existing browser-engine run. DAP is an internal product protocol boundary; v2
does not claim compatibility with arbitrary third-party DAP clients or arbitrary externally
produced Wasm/DWARF artifacts.

In the shared-ring profile, pause can time out while WAMR is blocked in a
synchronous host call. In particular, a synchronous WAMR stdin read may time out instead of
producing an inspectable pause. After that explicit timeout, **Stop Debug** still performs bounded
Worker cleanup and permits a fresh debug execution; the session never remains indefinitely pending.

Stable v2 adds bounded variable-path watches and a paused-target memory inspector.
Watch fallback accepts identifiers, nested fields, and non-negative indexes without enabling general
expression evaluation. The memory panel can select a variable's DAP \`memoryReference\`, reads at most
256 bytes per request, pages by the selected byte count, renders hexadecimal/ASCII data and unreadable
bytes as \`??\`, and discards a response when the target resumes or the selected frame changes. While
paused, it also accepts 1–256 two-digit hexadecimal bytes for a raw target-memory write and refreshes
the displayed range after a successful write. This edits memory only; it does not provide typed
\`setVariable\` semantics, validate that a value is safe for the guest, or preserve the mutation after
restart. The complete UI write path is qualified in real Chromium with \`wasm32-wasi\` C/C++ and
\`wasm32-wasip1\` Rust programs.
While paused, the same panel can install one session-scoped LLDB data breakpoint over a 1–256 byte
memory range. The browser gate qualifies \`wasm32-wasi\` C write, C++ read/write, and
\`wasm32-wasip1\` Rust read access. Setting a new data breakpoint replaces the previous set, and
**Clear** sends an empty replacement set to the target. Its opaque DAP data ID is never persisted
across restart or a new debug execution. Because WAMR reports a completed memory access, the stopped
source location can be the next executable line after the watched instruction.
If a replacement or clear request times out, is rejected, or returns malformed DAP data, the debug
execution stops and disposes both Workers so the UI cannot continue with an uncertain watchpoint
set; **Restart Debug** then starts a clean execution. A successful but unverified replacement remains
nonfatal and is reported as unverified.
The Chromium qualification includes an indexed one-byte watched subrange that overlaps a four-byte scalar store.
LLDB uses modify semantics for write mode: a write data breakpoint stops when at least one watched byte changes;
a same-value store is reported by WAMR but automatically resumed by LLDB.
Data breakpoints cover scalar classic-interpreter loads and stores only.
Bulk-memory operations and host-side memory writes do not trigger data breakpoints; guest threads
and memories outside the supported linear-memory configuration remain out of scope. Trace fallback
does not advertise or emulate data breakpoints.
The v2 **Restart Debug** action fully disposes the active LLDB and WAMR Workers, waits for the old
execution to settle, and launches a fresh debug execution from the current workspace. It does not
preserve target state or advertise the DAP \`restart\` capability.

Full expression evaluation, conditional/log breakpoints, typed variable mutation through DAP
\`setVariable\`, DAP in-session restart, standalone terminate, optimized-debug guarantees, C++
exception support, STL pretty-printers, \`wasm64\`, guest threads, reverse debugging, SIMD,
multi-module guests, and Rust WASI Preview 2/3 debugging remain outside the supported boundary.

\`\`\`sh
cd ../wasm-llvm
WASM_LLVM_CLANG_ARTIFACT_DIR=/path/to/verified-clang-artifacts \\
WASM_LLVM_LLDB_ARTIFACT_DIR=/path/to/lldb-artifacts \\
WASM_LLVM_WAMR_ARTIFACT_DIR=/path/to/wamr-artifacts \\
pnpm prepare:clang-release

cd ../wasm-idle
WASM_RUST_PRODUCER_OUTPUT_ROOT=/path/to/rust-producer-output \\
pnpm --dir runtimes/wasm-rust build:producer
pnpm sync:wasm-rust
pnpm sync:wasm-debug ../wasm-llvm/out/clang-browser
pnpm test:browser:debug:lldb
\`\`\`

The Clang artifact directory must contain the verified build receipt and its matching raw-input
identities. The producer rejects historical artifacts without that evidence when assembling a new
release. For the already reviewed bundled debugger, use \`pnpm prepare:wasm-debug-release\` in
\`wasm-idle\` to install the immutable release selected by the tracked profile.
The browser command uses the qualified preview path; development-server LLDB qualification is
tracked separately.

The synchronized manifest rejects missing hashes, incompatible Clang/LLDB revisions, and stale
worker sidecars. The strict browser test covers real C, C++, and Rust breakpoint, step, output, and
termination paths and rejects trace fallback or a missing debug asset. The Rust producer build is
required for LLDB metadata; the historical split-runtime build intentionally lacks exact compiler
provenance and is rejected instead of starting a potentially incompatible debugger.

### Runtime details

\`Package/version base\` names the deployed static module or manifest and its producer package,
or the browser-side package/workspace runtime that backs each row. Static ESM entries are page
assets loaded over HTTP on demand, not files embedded in the published npm packages.
\`Execution defaults / flags\` lists the default
targets and flags wasm-idle applies, plus the public per-run options that change execution.
\`Customization\` lists the SDK's explicit \`runtimeAssets\` fields and the matching \`PUBLIC_WASM_*\`
variables understood by this repository's example page. Published packages do not read environment
variables or import SvelteKit modules.

${renderRuntimeDetailsTable(rows)}

### Blocked candidates

These languages are intentionally not part of the execution support matrix yet. They should stay
out of \`supportedLanguages\` until the blocker is resolved with a real browser runtime/compiler and
stdin/stdout coverage.

${renderBlockedCandidatesTable()}
`;
}

/**
 * @param {string} source
 * @param {string} fileName
 * @param {string} exportName
 */
function extractStringArrayFromExportedConst(source, fileName, exportName) {
	const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
	/** @type {Map<string, import('typescript').Expression>} */
	const initializers = new Map();
	const exportedNames = new Set();
	/** @param {import('typescript').Node} node */
	function visit(node) {
		if (ts.isVariableStatement(node)) {
			const exported = node.modifiers?.some(
				(modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword
			);
			for (const declaration of node.declarationList.declarations) {
				if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
				initializers.set(declaration.name.text, declaration.initializer);
				if (exported) exportedNames.add(declaration.name.text);
			}
		}
		ts.forEachChild(node, visit);
	}
	visit(sourceFile);
	if (!exportedNames.has(exportName)) {
		throw new Error(`Could not find exported const ${exportName} in ${fileName}`);
	}

	const seenIdentifiers = new Set();
	let initializer = initializers.get(exportName);
	while (initializer) {
		while (
			ts.isAsExpression(initializer) ||
			ts.isSatisfiesExpression(initializer) ||
			ts.isParenthesizedExpression(initializer)
		) {
			initializer = initializer.expression;
		}
		if (
			ts.isCallExpression(initializer) &&
			ts.isPropertyAccessExpression(initializer.expression) &&
			ts.isIdentifier(initializer.expression.expression) &&
			initializer.expression.expression.text === 'Object' &&
			initializer.expression.name.text === 'freeze' &&
			initializer.arguments.length === 1
		) {
			initializer = initializer.arguments[0];
			continue;
		}
		if (ts.isIdentifier(initializer)) {
			if (seenIdentifiers.has(initializer.text)) {
				throw new Error(`Circular initializer for ${exportName} in ${fileName}`);
			}
			seenIdentifiers.add(initializer.text);
			const referencedInitializer = initializers.get(initializer.text);
			if (!referencedInitializer) break;
			initializer = referencedInitializer;
			continue;
		}
		break;
	}
	if (!initializer || !ts.isArrayLiteralExpression(initializer)) {
		throw new Error(`${exportName} in ${fileName} must resolve to an array of string literals`);
	}
	return initializer.elements.map((element) => {
		if (!ts.isStringLiteral(element)) {
			throw new Error(`${exportName} in ${fileName} must contain string literals only`);
		}
		return element.text;
	});
}

/** @param {string} rootDir */
export async function readSupportedLanguageIds(rootDir = process.cwd()) {
	const filePath = path.join(rootDir, 'packages/core/src/languages.ts');
	const source = await fs.readFile(filePath, 'utf8');
	return extractStringArrayFromExportedConst(source, filePath, 'supportedLanguageIds');
}

/**
 * @param {readonly string[]} actual
 * @param {readonly string[]} expected
 * @param {string} message
 */
function assertSameSet(actual, expected, message) {
	const actualSet = new Set(actual);
	const expectedSet = new Set(expected);
	const missing = expected.filter((value) => !actualSet.has(value));
	const extra = actual.filter((value) => !expectedSet.has(value));
	if (missing.length || extra.length) {
		throw new Error(
			`${message}\nmissing: ${missing.join(', ') || '<none>'}\nextra: ${
				extra.join(', ') || '<none>'
			}`
		);
	}
}

/** @param {string} readme */
function extractReadmeSupportMatrixSection(readme) {
	const startIndex = readme.indexOf(SUPPORT_MATRIX_START);
	const endIndex = readme.indexOf(SUPPORT_MATRIX_END);
	if (startIndex === -1 || endIndex === -1 || endIndex <= startIndex) {
		throw new Error('README support matrix markers were not found');
	}
	return readme.slice(startIndex, endIndex).trimEnd();
}

/**
 * @param {string} readme
 * @param {string} nextSection
 */
function replaceReadmeSupportMatrixSection(readme, nextSection) {
	const startIndex = readme.indexOf(SUPPORT_MATRIX_START);
	const endIndex = readme.indexOf(SUPPORT_MATRIX_END);
	if (startIndex === -1 || endIndex === -1 || endIndex <= startIndex) {
		throw new Error('README support matrix markers were not found');
	}
	return `${readme.slice(0, startIndex)}${nextSection.trimEnd()}\n\n${readme.slice(endIndex)}`;
}

/** @param {string} rootDir */
export async function validateSupportMatrix(rootDir = process.cwd()) {
	const matrixIds = supportMatrixRows.flatMap((row) => row.ids);
	const blockedCandidateIds = blockedCandidateRows.flatMap((row) => row.candidateIds);
	if (new Set(matrixIds).size !== matrixIds.length) {
		throw new Error('support matrix rows contain duplicate language ids');
	}
	for (const blockedId of blockedCandidateIds) {
		if (matrixIds.includes(blockedId)) {
			throw new Error(`${blockedId} is still listed as a blocked candidate`);
		}
	}
	for (const row of supportMatrixRows) {
		if (!runtimeDetailsByLanguage.has(row.language)) {
			throw new Error(`${row.language} must declare runtime detail metadata`);
		}
	}
	for (const language of runtimeDetailsByLanguage.keys()) {
		if (!supportMatrixRows.some((row) => row.language === language)) {
			throw new Error(`${language} runtime detail metadata has no support matrix row`);
		}
	}
	assertSameSet(
		matrixIds,
		await readSupportedLanguageIds(rootDir),
		'support matrix rows must match packages/core/src/languages.ts supportedLanguageIds'
	);

	const readmePath = path.join(rootDir, 'README.md');
	const readme = await fs.readFile(readmePath, 'utf8');
	const actualSection = extractReadmeSupportMatrixSection(readme);
	const expectedSection = renderSupportMatrixSection().trimEnd();
	if (actualSection !== expectedSection) {
		throw new Error('README support matrix is stale. Run `pnpm run support:matrix`.');
	}

	for (const row of supportMatrixRows) {
		if (!row.browserTest) {
			throw new Error(`${row.language} must declare a browser execution test`);
		}
		const testPath = path.join(rootDir, row.browserTest.file);
		const source = await fs.readFile(testPath, 'utf8');
		if (!source.includes(row.browserTest.env)) {
			throw new Error(`${row.language} browser IO test is missing ${row.browserTest.env}`);
		}
		const marker = row.browserTest.language
			? `language: '${row.browserTest.language}'`
			: row.browserTest.marker;
		if (!marker || !source.includes(marker)) {
			throw new Error(`${row.language} browser IO test marker is missing: ${marker}`);
		}
	}
}

export async function writeReadmeSupportMatrix(rootDir = process.cwd()) {
	const readmePath = path.join(rootDir, 'README.md');
	const readme = await fs.readFile(readmePath, 'utf8');
	const nextReadme = replaceReadmeSupportMatrixSection(readme, renderSupportMatrixSection());
	await fs.writeFile(readmePath, nextReadme);
}

const mode = process.argv[2];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	if (mode === 'write') {
		await writeReadmeSupportMatrix();
	} else if (mode === 'check') {
		await validateSupportMatrix();
	} else {
		console.error('Usage: node scripts/support-matrix.mjs <write|check>');
		process.exitCode = 1;
	}
}
