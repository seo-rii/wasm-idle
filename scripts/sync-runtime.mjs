import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_FILE = fileURLToPath(import.meta.url);

/**
 * @typedef {object} RuntimeDefinition
 * @property {string} name
 * @property {string} module
 * @property {string} exportName
 * @property {string} sourceArg
 * @property {string} targetArg
 * @property {boolean} [manual]
 * @property {boolean} [sourceRequired]
 */

/**
 * @typedef {Record<string, unknown> & {
 *   sourceDir?: string,
 *   sourceBrowserDistDir?: string,
 *   targetDir?: string,
 *   targetBrowserDistDir?: string
 * }} RuntimeSyncResult
 */

/** @type {RuntimeDefinition[]} */
export const RUNTIMES = [
	{
		name: 'wasm-apl',
		module: './sync-wasm-apl.mjs',
		exportName: 'syncWasmAplAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-moonbit',
		module: './sync-wasm-moonbit.mjs',
		exportName: 'syncWasmMoonbitAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-smalltalk',
		module: './sync-wasm-smalltalk.mjs',
		exportName: 'syncWasmSmalltalkAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-dart',
		module: './sync-wasm-dart.mjs',
		exportName: 'syncWasmDartAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-sml',
		module: './sync-wasm-sml.mjs',
		exportName: 'syncWasmSmlAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-verilog',
		module: './sync-wasm-verilog.mjs',
		exportName: 'syncWasmVerilogAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-bc',
		module: './sync-wasm-bc.mjs',
		exportName: 'syncWasmBcAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-jq',
		module: './sync-wasm-jq.mjs',
		exportName: 'syncWasmJqAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-uiua',
		module: './sync-wasm-uiua.mjs',
		exportName: 'syncWasmUiuaAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-graphql',
		module: './sync-wasm-graphql.mjs',
		exportName: 'syncWasmGraphqlAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-wren',
		module: './sync-wasm-wren.mjs',
		exportName: 'syncWasmWrenDist',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-teal',
		module: './sync-wasm-teal.mjs',
		exportName: 'syncWasmTealAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-squirrel',
		module: './sync-wasm-squirrel.mjs',
		exportName: 'syncWasmSquirrelAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-clang',
		module: './sync-wasm-clang.mjs',
		exportName: 'syncWasmClangDist',
		sourceArg: 'sourceDir',
		targetArg: 'staticDir'
	},
	{
		name: 'wasm-rust',
		module: './sync-wasm-rust.mjs',
		exportName: 'syncWasmRustDist',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-go',
		module: './sync-wasm-go.mjs',
		exportName: 'syncWasmGoDist',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-d',
		module: './sync-wasm-d.mjs',
		exportName: 'syncWasmDDist',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-typescript',
		module: './sync-wasm-typescript.mjs',
		exportName: 'syncWasmTypeScriptDist',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-wat',
		module: './sync-wasm-wat.mjs',
		exportName: 'syncWasmWatDist',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-lua',
		module: './sync-wasm-lua.mjs',
		exportName: 'syncWasmLuaDist',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-zig',
		module: './sync-wasm-zig.mjs',
		exportName: 'syncWasmZigAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-haskell',
		module: './sync-wasm-haskell.mjs',
		exportName: 'syncWasmHaskellAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-lisp',
		module: './sync-wasm-lisp.mjs',
		exportName: 'syncWasmLispDist',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-ruby',
		module: './sync-wasm-ruby-split.mjs',
		exportName: 'syncWasmRubyProfiles',
		sourceArg: 'nodeModulesDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-teavm',
		module: './sync-wasm-teavm.mjs',
		exportName: 'produceWasmTeaVmAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true,
		sourceRequired: true
	},
	{
		name: 'wasm-dotnet',
		module: './sync-wasm-dotnet.mjs',
		exportName: 'syncWasmDotnetDist',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-tinygo',
		module: './sync-wasm-tinygo.mjs',
		exportName: 'syncWasmTinyGoDist',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-swift',
		module: './sync-wasm-swift.mjs',
		exportName: 'syncWasmSwiftAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-lfortran',
		module: './sync-wasm-lfortran.mjs',
		exportName: 'syncWasmLfortranAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true,
		sourceRequired: true
	},
	{
		name: 'wasm-coq',
		module: './sync-wasm-coq.mjs',
		exportName: 'syncWasmCoqAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-picat',
		module: './sync-wasm-picat.mjs',
		exportName: 'syncWasmPicatAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-rattle',
		module: './sync-wasm-rattle.mjs',
		exportName: 'syncWasmRattleAssets',
		sourceArg: 'sourceTarball',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-blood',
		module: './sync-wasm-blood.mjs',
		exportName: 'syncWasmBloodAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-minizinc',
		module: './sync-wasm-minizinc.mjs',
		exportName: 'syncWasmMiniZincAssets',
		sourceArg: 'sourceTarball',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-parigp',
		module: './sync-wasm-parigp.mjs',
		exportName: 'syncWasmPariGpAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-commonlisp',
		module: './sync-wasm-commonlisp.mjs',
		exportName: 'syncWasmCommonLispAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-fortran',
		module: './sync-wasm-fortran.mjs',
		exportName: 'syncWasmFortranAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true,
		sourceRequired: true
	},
	{
		name: 'wasm-elixir',
		module: './sync-wasm-elixir.mjs',
		exportName: 'syncWasmElixirDist',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'webr',
		module: './sync-webr.mjs',
		exportName: 'syncWebRAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-octave',
		module: './sync-wasm-octave.mjs',
		exportName: 'syncWasmOctaveAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-prolog',
		module: './sync-wasm-prolog.mjs',
		exportName: 'syncWasmPrologAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-gleam',
		module: './sync-wasm-gleam.mjs',
		exportName: 'syncWasmGleamAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-perl',
		module: './sync-wasm-perl.mjs',
		exportName: 'syncWasmPerlAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-tcl',
		module: './sync-wasm-tcl.mjs',
		exportName: 'syncWasmTclAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-awk',
		module: './sync-wasm-awk.mjs',
		exportName: 'syncWasmAwkAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-pascal',
		module: './sync-wasm-pascal.mjs',
		exportName: 'syncWasmPascalAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-forth',
		module: './sync-wasm-forth.mjs',
		exportName: 'syncWasmForthAssets',
		sourceArg: 'sourceFile',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-j',
		module: './sync-wasm-j.mjs',
		exportName: 'syncWasmJAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-bqn',
		module: './sync-wasm-bqn.mjs',
		exportName: 'syncWasmBqnAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-janet',
		module: './sync-wasm-janet.mjs',
		exportName: 'syncWasmJanetAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-julia',
		module: './sync-wasm-julia.mjs',
		exportName: 'syncWasmJuliaAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-nim',
		module: './sync-wasm-nim.mjs',
		exportName: 'syncWasmNimAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-bash',
		module: './sync-wasm-bash.mjs',
		exportName: 'syncWasmBashAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-clojurescript',
		module: './sync-wasm-clojurescript.mjs',
		exportName: 'syncWasmClojureScriptAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-purescript',
		module: './sync-wasm-purescript.mjs',
		exportName: 'syncWasmPureScriptAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir',
		manual: true
	},
	{
		name: 'wasm-rescript',
		module: './sync-wasm-rescript.mjs',
		exportName: 'syncWasmReScriptAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-cobol',
		module: './sync-wasm-cobol.mjs',
		exportName: 'syncWasmCobolAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-v',
		module: './sync-wasm-v.mjs',
		exportName: 'syncWasmVAssets',
		sourceArg: 'sourceDir',
		targetArg: 'targetDir'
	},
	{
		name: 'wasm-of-js-of-ocaml',
		module: './sync-wasm-of-js-of-ocaml.mjs',
		exportName: 'syncWasmOfJsOfOcamlDist',
		sourceArg: 'sourceBrowserDistDir',
		targetArg: 'targetBrowserDistDir'
	}
];

/** @param {RuntimeDefinition} runtime */
export function runtimeListLine(runtime) {
	return `${runtime.name}${runtime.manual ? '\tmanual' : ''}${runtime.sourceRequired ? '\tsource-required' : ''}`;
}

/** @param {{ includeManual?: boolean }} [options] */
export function runtimesForAll({ includeManual = false } = {}) {
	return RUNTIMES.filter(
		(candidate) => !candidate.sourceRequired && (includeManual || !candidate.manual)
	);
}

/** @param {string[]} args */
export function assertRuntimeSyncArgs(args) {
	if (args.length > 2) {
		throw new Error('runtime sync accepts at most sourceDir and targetDir arguments');
	}
	for (const arg of args) {
		if (arg.startsWith('-')) throw new Error(`Unknown option for runtime sync: ${arg}`);
	}
}

/** @param {string[]} args */
export function assertAllRuntimeSyncArgs(args) {
	if (args.length > 0) {
		throw new Error(`Unknown option for all runtime sync: ${args[0]}`);
	}
}

function usage() {
	console.log(`Usage:
  node scripts/sync-runtime.mjs list
  node scripts/sync-runtime.mjs all [--continue] [--include-manual]
  node scripts/sync-runtime.mjs <runtime> [sourceDir] [targetDir]

Runtime names:
  ${RUNTIMES.map((runtime) => `${runtime.name}${runtime.manual ? ' (manual)' : ''}`).join('\n  ')}
`);
}

/** @param {string[]} args @param {string} flag */
function takeFlag(args, flag) {
	const index = args.indexOf(flag);
	if (index === -1) return false;
	args.splice(index, 1);
	return true;
}

/**
 * @param {RuntimeDefinition} runtime
 * @param {string} [sourceDir]
 * @param {string} [targetDir]
 */
async function syncRuntime(runtime, sourceDir, targetDir) {
	if (runtime.sourceRequired && !sourceDir) {
		throw new Error(`${runtime.name} sync requires an explicit sourceDir argument`);
	}
	const moduleUrl = new URL(runtime.module, import.meta.url);
	const syncModule = await import(moduleUrl.href);
	const syncCandidate = syncModule[runtime.exportName];
	if (typeof syncCandidate !== 'function') {
		throw new Error(`${runtime.module} does not export ${runtime.exportName}.`);
	}
	const sync = /** @type {(options: Record<string, string>) => Promise<RuntimeSyncResult>} */ (
		syncCandidate
	);
	/** @type {Record<string, string>} */
	const options = {};
	if (sourceDir) options[runtime.sourceArg] = path.resolve(sourceDir);
	if (targetDir) options[runtime.targetArg] = path.resolve(targetDir);
	const result = await sync(options);
	const source = result.sourceDir || result.sourceBrowserDistDir || sourceDir || '(default)';
	const target = result.targetDir || result.targetBrowserDistDir || targetDir || '(default)';
	console.log(`Synced ${runtime.name} from ${source} to ${target}`);
	return result;
}

async function main() {
	const [command, ...args] = process.argv.slice(2);
	if (!command || command === 'list') {
		for (const runtime of RUNTIMES) {
			console.log(runtimeListLine(runtime));
		}
		return;
	}
	if (command === 'all') {
		const keepGoing = takeFlag(args, '--continue');
		const includeManual = takeFlag(args, '--include-manual');
		assertAllRuntimeSyncArgs(args);
		let failed = false;
		for (const runtime of runtimesForAll({ includeManual })) {
			try {
				await syncRuntime(runtime);
			} catch (error) {
				failed = true;
				console.error(error instanceof Error ? error.message : error);
				if (!keepGoing) {
					process.exitCode = 1;
					return;
				}
			}
		}
		if (failed) process.exitCode = 1;
		return;
	}
	const runtime = RUNTIMES.find((candidate) => candidate.name === command);
	if (!runtime) {
		usage();
		process.exitCode = 1;
		return;
	}
	assertRuntimeSyncArgs(args);
	await syncRuntime(runtime, args[0], args[1]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === THIS_FILE) {
	try {
		await main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	}
}
