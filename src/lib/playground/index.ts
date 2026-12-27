import type {
	BoundSandbox,
	PlaygroundBinding,
	Sandbox,
	SandboxRuntimeAssets
} from '$lib/playground/sandbox';
import {
	createPlaygroundBinding as createCorePlaygroundBinding,
	isSupportedLanguageId,
	normalizeLanguageId,
	supportedLanguageIds,
	type PlaygroundBindingOptions,
	type CanonicalLanguageId,
	type RuntimeAssetCacheConsumer
} from '@wasm-idle/core';
import { RuntimeAssetCache } from './runtimeAssetCache';

interface SandboxRoute {
	languageId: CanonicalLanguageId;
	load: () => Promise<Sandbox>;
}

const sandboxRoutes = [
	{
		languageId: 'APL',
		load: async () => {
			const { default: Apl } = await import('$lib/playground/apl');
			return new Apl();
		}
	},
	{
		languageId: 'MOONBIT',
		load: async () => {
			const { default: Moonbit } = await import('$lib/playground/moonbit');
			return new Moonbit();
		}
	},
	{
		languageId: 'COQ',
		load: async () => {
			const { default: Coq } = await import('$lib/playground/coq');
			return new Coq();
		}
	},
	{
		languageId: 'SMALLTALK',
		load: async () => {
			const { default: Smalltalk } = await import('$lib/playground/smalltalk');
			return new Smalltalk();
		}
	},
	{
		languageId: 'DART',
		load: async () => {
			const { default: Dart } = await import('$lib/playground/dart');
			return new Dart();
		}
	},
	{
		languageId: 'BC',
		load: async () => {
			const { default: Bc } = await import('$lib/playground/bc');
			return new Bc();
		}
	},
	{
		languageId: 'JQ',
		load: async () => {
			const { default: Jq } = await import('$lib/playground/jq');
			return new Jq();
		}
	},
	{
		languageId: 'UIUA',
		load: async () => {
			const { default: Uiua } = await import('$lib/playground/uiua');
			return new Uiua();
		}
	},
	{
		languageId: 'SED',
		load: async () => {
			const { default: Sed } = await import('$lib/playground/sed');
			return new Sed();
		}
	},
	{
		languageId: 'GRAPHQL',
		load: async () => {
			const { default: Graphql } = await import('$lib/playground/graphql');
			return new Graphql();
		}
	},
	{
		languageId: 'PICAT',
		load: async () => {
			const { default: Picat } = await import('$lib/playground/picat');
			return new Picat();
		}
	},
	{
		languageId: 'RATTLE',
		load: async () => {
			const { default: Rattle } = await import('$lib/playground/rattle');
			return new Rattle();
		}
	},
	{
		languageId: 'BLOOD',
		load: async () => {
			const { default: Blood } = await import('$lib/playground/blood');
			return new Blood();
		}
	},
	{
		languageId: 'MINIZINC',
		load: async () => {
			const { default: MiniZinc } = await import('$lib/playground/minizinc');
			return new MiniZinc();
		}
	},
	{
		languageId: 'PARIGP',
		load: async () => {
			const { default: PariGp } = await import('$lib/playground/parigp');
			return new PariGp();
		}
	},
	{
		languageId: 'WREN',
		load: async () => {
			const [{ default: Wasm }, { WREN_INTERPRETER }] = await Promise.all([
				import('$lib/playground/wasm'),
				import('$lib/playground/wasmWrenVersion')
			]);
			return new Wasm(WREN_INTERPRETER);
		}
	},
	{
		languageId: 'SQUIRREL',
		load: async () => {
			const [{ default: Wasm }, { SQUIRREL_PROFILE }] = await Promise.all([
				import('$lib/playground/wasm'),
				import('$lib/playground/squirrelProfile')
			]);
			return new Wasm(SQUIRREL_PROFILE);
		}
	},
	{
		languageId: 'SCALA',
		load: async () => {
			const { default: Scala } = await import('$lib/playground/scala');
			return new Scala();
		}
	},
	{
		languageId: 'GOLFSCRIPT',
		load: async () => {
			const { default: Golfscript } = await import('$lib/playground/golfscript');
			return new Golfscript();
		}
	},
	{
		languageId: 'APECODE',
		load: async () => {
			const { default: Apecode } = await import('$lib/playground/apecode');
			return new Apecode();
		}
	},
	{
		languageId: 'LOLCODE',
		load: async () => {
			const [{ default: Wasm }, { WASI_INTERPRETERS }] = await Promise.all([
				import('$lib/playground/wasm'),
				import('$lib/playground/wasiInterpreters')
			]);
			return new Wasm(WASI_INTERPRETERS.LOLCODE);
		}
	},
	{
		languageId: 'UHMLANG',
		load: async () => {
			const [{ default: Wasm }, { WASI_INTERPRETERS }] = await Promise.all([
				import('$lib/playground/wasm'),
				import('$lib/playground/wasiInterpreters')
			]);
			return new Wasm(WASI_INTERPRETERS.UHMLANG);
		}
	},
	{
		languageId: 'AHEUI',
		load: async () => {
			const { default: Aheui } = await import('$lib/playground/aheui');
			return new Aheui();
		}
	},
	{
		languageId: 'MALBOLGE',
		load: async () => {
			const [{ default: Wasm }, { WASI_INTERPRETERS }] = await Promise.all([
				import('$lib/playground/wasm'),
				import('$lib/playground/wasiInterpreters')
			]);
			return new Wasm(WASI_INTERPRETERS.MALBOLGE);
		}
	},
	{
		languageId: 'WHITESPACE',
		load: async () => {
			const [{ default: Wasm }, { WASI_INTERPRETERS }] = await Promise.all([
				import('$lib/playground/wasm'),
				import('$lib/playground/wasiInterpreters')
			]);
			return new Wasm(WASI_INTERPRETERS.WHITESPACE);
		}
	},
	{
		languageId: 'BEFUNGE93',
		load: async () => {
			const [{ default: Wasm }, { WASI_INTERPRETERS }] = await Promise.all([
				import('$lib/playground/wasm'),
				import('$lib/playground/wasiInterpreters')
			]);
			return new Wasm(WASI_INTERPRETERS.BEFUNGE93);
		}
	},
	{
		languageId: 'BRAINFUCK',
		load: async () => {
			const [{ default: Wasm }, { WASI_INTERPRETERS }] = await Promise.all([
				import('$lib/playground/wasm'),
				import('$lib/playground/wasiInterpreters')
			]);
			return new Wasm(WASI_INTERPRETERS.BRAINFUCK);
		}
	},
	{
		languageId: 'C3',
		load: async () => {
			const { default: C3 } = await import('$lib/playground/c3');
			return new C3();
		}
	},
	{
		languageId: 'PYTHON3',
		load: async () => {
			const { default: Python } = await import('$lib/playground/python');
			return new Python();
		}
	},
	{
		languageId: 'HY',
		load: async () => {
			const { default: Hy } = await import('$lib/playground/hy');
			return new Hy();
		}
	},
	{
		languageId: 'COCONUT',
		load: async () => {
			const { default: Coconut } = await import('$lib/playground/coconut');
			return new Coconut();
		}
	},
	{
		languageId: 'C',
		load: async () => {
			const { default: Clang } = await import('$lib/playground/clang');
			return new Clang('C');
		}
	},
	{
		languageId: 'CPP',
		load: async () => {
			const { default: Clang } = await import('$lib/playground/clang');
			return new Clang('CPP');
		}
	},
	{
		languageId: 'OBJC',
		load: async () => {
			const { default: ObjectiveC } = await import('$lib/playground/objectivec');
			return new ObjectiveC();
		}
	},
	{
		languageId: 'OBJECTIVECXX',
		load: async () => {
			const { default: ObjectiveC } = await import('$lib/playground/objectivec');
			return new ObjectiveC('OBJECTIVECXX');
		}
	},
	{
		languageId: 'JAVA',
		load: async () => {
			const { default: Java } = await import('$lib/playground/java');
			return new Java();
		}
	},
	{
		languageId: 'RUST',
		load: async () => {
			const { default: Rust } = await import('$lib/playground/rust');
			return new Rust();
		}
	},
	{
		languageId: 'GO',
		load: async () => {
			const { default: Go } = await import('$lib/playground/go');
			return new Go();
		}
	},
	{
		languageId: 'D',
		load: async () => {
			const { default: D } = await import('$lib/playground/d');
			return new D();
		}
	},
	{
		languageId: 'CSHARP',
		load: async () => {
			const { default: Dotnet } = await import('$lib/playground/dotnet');
			return new Dotnet('CSHARP');
		}
	},
	{
		languageId: 'FSHARP',
		load: async () => {
			const { default: Dotnet } = await import('$lib/playground/dotnet');
			return new Dotnet('FSHARP');
		}
	},
	{
		languageId: 'VBNET',
		load: async () => {
			const { default: Dotnet } = await import('$lib/playground/dotnet');
			return new Dotnet('VBNET');
		}
	},
	{
		languageId: 'ELIXIR',
		load: async () => {
			const { default: Elixir } = await import('$lib/playground/elixir');
			return new Elixir();
		}
	},
	{
		languageId: 'ERLANG',
		load: async () => {
			const { default: Elixir } = await import('$lib/playground/elixir');
			return new Elixir('ERLANG');
		}
	},
	{
		languageId: 'PROLOG',
		load: async () => {
			const { default: Prolog } = await import('$lib/playground/prolog');
			return new Prolog();
		}
	},
	{
		languageId: 'GLEAM',
		load: async () => {
			const { default: Gleam } = await import('$lib/playground/gleam');
			return new Gleam();
		}
	},
	{
		languageId: 'VERILOG',
		load: async () => {
			const { default: Verilog } = await import('$lib/playground/verilog');
			return new Verilog();
		}
	},
	{
		languageId: 'GRAIN',
		load: async () => {
			const { default: Grain } = await import('$lib/playground/grain');
			return new Grain();
		}
	},
	{
		languageId: 'PERL',
		load: async () => {
			const { default: Perl } = await import('$lib/playground/perl');
			return new Perl();
		}
	},
	{
		languageId: 'TCL',
		load: async () => {
			const { default: Tcl } = await import('$lib/playground/tcl');
			return new Tcl();
		}
	},
	{
		languageId: 'AWK',
		load: async () => {
			const { default: Awk } = await import('$lib/playground/awk');
			return new Awk();
		}
	},
	{
		languageId: 'PASCAL',
		load: async () => {
			const { default: Pascal } = await import('$lib/playground/pascal');
			return new Pascal();
		}
	},
	{
		languageId: 'CLOJURESCRIPT',
		load: async () => {
			const { default: ClojureScript } = await import('$lib/playground/clojurescript');
			return new ClojureScript();
		}
	},
	{
		languageId: 'PURESCRIPT',
		load: async () => {
			const { default: PureScript } = await import('$lib/playground/purescript');
			return new PureScript();
		}
	},
	{
		languageId: 'RESCRIPT',
		load: async () => {
			const { default: ReScript } = await import('$lib/playground/rescript');
			return new ReScript();
		}
	},
	{
		languageId: 'FORTH',
		load: async () => {
			const { default: Forth } = await import('$lib/playground/forth');
			return new Forth();
		}
	},
	{
		languageId: 'J',
		load: async () => {
			const { default: J } = await import('$lib/playground/j');
			return new J();
		}
	},
	{
		languageId: 'SML',
		load: async () => {
			const { default: Sml } = await import('$lib/playground/sml');
			return new Sml();
		}
	},
	{
		languageId: 'BQN',
		load: async () => {
			const { default: Bqn } = await import('$lib/playground/bqn');
			return new Bqn();
		}
	},
	{
		languageId: 'JANET',
		load: async () => {
			const { default: Janet } = await import('$lib/playground/janet');
			return new Janet();
		}
	},
	{
		languageId: 'JULIA',
		load: async () => {
			const { default: Julia } = await import('$lib/playground/julia');
			return new Julia();
		}
	},
	{
		languageId: 'NIM',
		load: async () => {
			const { default: Nim } = await import('$lib/playground/nim');
			return new Nim();
		}
	},
	{
		languageId: 'BASH',
		load: async () => {
			const { default: Bash } = await import('$lib/playground/bash');
			return new Bash();
		}
	},
	{
		languageId: 'LFORTRAN',
		load: async () => {
			const { default: LFortran } = await import('$lib/playground/lfortran');
			return new LFortran();
		}
	},
	{
		languageId: 'LEAN4',
		load: async () => {
			const { default: Lean4 } = await import('$lib/playground/lean4');
			return new Lean4();
		}
	},
	{
		languageId: 'FORTRAN',
		load: async () => {
			const { default: Fortran } = await import('$lib/playground/fortran');
			return new Fortran();
		}
	},
	{
		languageId: 'COBOL',
		load: async () => {
			const { default: Cobol } = await import('$lib/playground/cobol');
			return new Cobol();
		}
	},
	{
		languageId: 'V',
		load: async () => {
			const { default: VLang } = await import('$lib/playground/v');
			return new VLang();
		}
	},
	{
		languageId: 'TINYGO',
		load: async () => {
			const { default: TinyGo } = await import('$lib/playground/tinygo');
			return new TinyGo();
		}
	},
	{
		languageId: 'OCAML',
		load: async () => {
			const { default: Ocaml } = await import('$lib/playground/ocaml');
			return new Ocaml();
		}
	},
	{
		languageId: 'JAVASCRIPT',
		load: async () => {
			const { default: TypeScriptSandbox } = await import('$lib/playground/typescript');
			return new TypeScriptSandbox('JAVASCRIPT');
		}
	},
	{
		languageId: 'COFFEESCRIPT',
		load: async () => {
			const { default: TypeScriptSandbox } = await import('$lib/playground/typescript');
			return new TypeScriptSandbox('COFFEESCRIPT');
		}
	},
	{
		languageId: 'TYPESCRIPT',
		load: async () => {
			const { default: TypeScriptSandbox } = await import('$lib/playground/typescript');
			return new TypeScriptSandbox('TYPESCRIPT');
		}
	},
	{
		languageId: 'ASSEMBLYSCRIPT',
		load: async () => {
			const { default: AssemblyScript } = await import('$lib/playground/assemblyscript');
			return new AssemblyScript();
		}
	},
	{
		languageId: 'WAT',
		load: async () => {
			const { default: Wat } = await import('$lib/playground/wat');
			return new Wat();
		}
	},
	{
		languageId: 'WASM',
		load: async () => {
			const { default: Wasm } = await import('$lib/playground/wasm');
			return new Wasm();
		}
	},
	{
		languageId: 'LUA',
		load: async () => {
			const { default: Lua } = await import('$lib/playground/lua');
			return new Lua();
		}
	},
	{
		languageId: 'FENNEL',
		load: async () => {
			const { default: Fennel } = await import('$lib/playground/fennel');
			return new Fennel();
		}
	},
	{
		languageId: 'TEAL',
		load: async () => {
			const { default: Teal } = await import('$lib/playground/teal');
			return new Teal();
		}
	},
	{
		languageId: 'ZIG',
		load: async () => {
			const { default: Zig } = await import('$lib/playground/zig');
			return new Zig();
		}
	},
	{
		languageId: 'LISP',
		load: async () => {
			const { default: Lisp } = await import('$lib/playground/lisp');
			return new Lisp();
		}
	},
	{
		languageId: 'COMMONLISP',
		load: async () => {
			const { default: CommonLisp } = await import('$lib/playground/commonlisp');
			return new CommonLisp();
		}
	},
	{
		languageId: 'RUBY',
		load: async () => {
			const { default: Ruby } = await import('$lib/playground/ruby');
			return new Ruby();
		}
	},
	{
		languageId: 'HASKELL',
		load: async () => {
			const { default: Haskell } = await import('$lib/playground/haskell');
			return new Haskell();
		}
	},
	{
		languageId: 'R',
		load: async () => {
			const { default: R } = await import('$lib/playground/r');
			return new R();
		}
	},
	{
		languageId: 'OCTAVE',
		load: async () => {
			const { default: Octave } = await import('$lib/playground/octave');
			return new Octave();
		}
	},
	{
		languageId: 'DUCKDB',
		load: async () => {
			const { default: DuckDB } = await import('$lib/playground/duckdb');
			return new DuckDB();
		}
	},
	{
		languageId: 'SQLITE',
		load: async () => {
			const { default: Sqlite } = await import('$lib/playground/sqlite');
			return new Sqlite();
		}
	},
	{
		languageId: 'POSTGRESQL',
		load: async () => {
			const { default: Postgresql } = await import('$lib/playground/postgresql');
			return new Postgresql();
		}
	},
	{
		languageId: 'PHP',
		load: async () => {
			const { default: Php } = await import('$lib/playground/php');
			return new Php();
		}
	}
] satisfies SandboxRoute[];

const sandboxRouteByLanguage = new Map<CanonicalLanguageId, SandboxRoute>();
for (const route of sandboxRoutes) {
	if (sandboxRouteByLanguage.has(route.languageId)) {
		throw new Error(`Duplicate sandbox route: ${route.languageId}`);
	}
	sandboxRouteByLanguage.set(route.languageId, route);
}
for (const languageId of supportedLanguageIds) {
	if (!sandboxRouteByLanguage.has(languageId)) {
		throw new Error(`Missing sandbox route: ${languageId}`);
	}
}

export const supportedLanguages = [...supportedLanguageIds];

export function createPlaygroundBinding(
	runtimeAssets: SandboxRuntimeAssets,
	options: PlaygroundBindingOptions & { runtimeAssetCache?: RuntimeAssetCache } = {}
): PlaygroundBinding {
	// A container can own a single bounded cache across binding lifetimes. Without it, runtimes that
	// compile their toolchain through a host module service (TinyGo, Nim, LFortran, C3, ...)
	// recompile it for every disposable worker, and each sandbox re-verifies bootstrap bytes.
	const cache = options.runtimeAssetCache ?? new RuntimeAssetCache();
	const binding = createCorePlaygroundBinding(
		runtimeAssets as never,
		(async (language: string) => {
			const sandbox = (await playground(language)) as Sandbox &
				Partial<RuntimeAssetCacheConsumer>;
			try {
				sandbox.setRuntimeAssetCache?.(cache);
			} catch {
				// A sandbox that cannot adopt the shared cache keeps its own.
			}
			return sandbox;
		}) as never,
		options
	) as PlaygroundBinding & { dispose(): Promise<void> };
	if (!options.runtimeAssetCache) {
		const dispose = binding.dispose.bind(binding);
		binding.dispose = () => dispose().finally(() => cache.dispose());
	}
	return binding;
}

async function playground(language: string): Promise<Sandbox>;
async function playground(
	language: string,
	runtimeAssets: SandboxRuntimeAssets,
	options?: PlaygroundBindingOptions
): Promise<BoundSandbox>;
async function playground(
	language: string,
	runtimeAssets?: SandboxRuntimeAssets,
	options: PlaygroundBindingOptions = {}
) {
	const normalizedLanguage = normalizeLanguageId(language);
	if (!isSupportedLanguageId(normalizedLanguage)) {
		throw new Error(`Unsupported language: ${language}`);
	}
	const route = sandboxRouteByLanguage.get(normalizedLanguage);
	if (!route) throw new Error(`Missing sandbox route: ${normalizedLanguage}`);
	return runtimeAssets
		? createPlaygroundBinding(runtimeAssets, options).load(normalizedLanguage)
		: route.load();
}

export default playground;
