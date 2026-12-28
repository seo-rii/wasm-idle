import { beforeEach, describe, expect, it, vi } from 'vitest';
import { languageAliasIds, languageAliases, supportedLanguageIds } from '@wasm-idle/core';

const { moduleLoads, sandboxInstances, createMockSandboxClass, MockSandbox } = vi.hoisted(() => {
	const moduleLoads = new Set<string>();
	const sandboxInstances = new Map<string, MockSandbox[]>();

	class MockSandbox {
		language: string;
		loadCalls: any[][] = [];
		runCalls: any[][] = [];
		clearCalls = 0;
		elapse = 0;
		output?: (data: string) => void;
		ondebug?: (event: unknown) => void;
		oncompilerdiagnostic?: (diagnostic: unknown) => void;
		image?: (data: unknown) => void;

		constructor(language: string) {
			this.language = language;
			const existing = sandboxInstances.get(language) || [];
			existing.push(this);
			sandboxInstances.set(language, existing);
		}

		runtimeAssetCaches: unknown[] = [];

		eof() {}

		setRuntimeAssetCache(cache: unknown) {
			this.runtimeAssetCaches.push(cache);
		}

		async load(...args: any[]) {
			this.loadCalls.push(args);
		}

		async run(...args: any[]) {
			this.runCalls.push(args);
			return true;
		}

		terminate() {}

		async clear() {
			this.clearCalls += 1;
		}
	}

	const createMockSandboxClass = (language: string) =>
		class extends MockSandbox {
			constructor() {
				super(language);
			}
		};

	return { moduleLoads, sandboxInstances, createMockSandboxClass, MockSandbox };
});

vi.mock('$lib/playground/apl', () => {
	moduleLoads.add('APL');
	return { default: createMockSandboxClass('APL') };
});

vi.mock('$lib/playground/moonbit', () => {
	moduleLoads.add('MOONBIT');
	return { default: createMockSandboxClass('MOONBIT') };
});

vi.mock('$lib/playground/coq', () => {
	moduleLoads.add('COQ');
	return { default: createMockSandboxClass('COQ') };
});

vi.mock('$lib/playground/smalltalk', () => {
	moduleLoads.add('SMALLTALK');
	return { default: createMockSandboxClass('SMALLTALK') };
});

vi.mock('$lib/playground/sml', () => {
	moduleLoads.add('SML');
	return { default: createMockSandboxClass('SML') };
});

vi.mock('$lib/playground/bc', () => {
	moduleLoads.add('BC');
	return { default: createMockSandboxClass('BC') };
});

vi.mock('$lib/playground/jq', () => {
	moduleLoads.add('JQ');
	return { default: createMockSandboxClass('JQ') };
});

vi.mock('$lib/playground/uiua', () => {
	moduleLoads.add('UIUA');
	return { default: createMockSandboxClass('UIUA') };
});

vi.mock('$lib/playground/picat', () => {
	moduleLoads.add('PICAT');
	return { default: createMockSandboxClass('PICAT') };
});

vi.mock('$lib/playground/rattle', () => {
	moduleLoads.add('RATTLE');
	return { default: createMockSandboxClass('RATTLE') };
});

vi.mock('$lib/playground/blood', () => {
	moduleLoads.add('BLOOD');
	return { default: createMockSandboxClass('BLOOD') };
});

vi.mock('$lib/playground/minizinc', () => {
	moduleLoads.add('MINIZINC');
	return { default: createMockSandboxClass('MINIZINC') };
});

vi.mock('$lib/playground/c3', () => {
	moduleLoads.add('C3');
	return { default: createMockSandboxClass('C3') };
});

vi.mock('$lib/playground/python', () => {
	moduleLoads.add('PYTHON');
	return {
		default: createMockSandboxClass('PYTHON')
	};
});

vi.mock('$lib/playground/objectivec', () => {
	moduleLoads.add('OBJC');
	return {
		default: createMockSandboxClass('OBJC')
	};
});

vi.mock('$lib/playground/dart', () => {
	moduleLoads.add('DART');
	return { default: createMockSandboxClass('DART') };
});

vi.mock('$lib/playground/scala', () => {
	moduleLoads.add('SCALA');
	return { default: createMockSandboxClass('SCALA') };
});

vi.mock('$lib/playground/java', () => {
	moduleLoads.add('JAVA');
	return {
		default: createMockSandboxClass('JAVA')
	};
});

vi.mock('$lib/playground/rust', () => {
	moduleLoads.add('RUST');
	return {
		default: createMockSandboxClass('RUST')
	};
});

vi.mock('$lib/playground/go', () => {
	moduleLoads.add('GO');
	return {
		default: createMockSandboxClass('GO')
	};
});

vi.mock('$lib/playground/d', () => {
	moduleLoads.add('D');
	return {
		default: createMockSandboxClass('D')
	};
});

vi.mock('$lib/playground/haskell', () => {
	moduleLoads.add('HASKELL');
	return {
		default: createMockSandboxClass('HASKELL')
	};
});

vi.mock('$lib/playground/ruby', () => {
	moduleLoads.add('RUBY');
	return {
		default: createMockSandboxClass('RUBY')
	};
});

vi.mock('$lib/playground/r', () => {
	moduleLoads.add('R');
	return {
		default: createMockSandboxClass('R')
	};
});

vi.mock('$lib/playground/octave', () => {
	moduleLoads.add('OCTAVE');
	return {
		default: createMockSandboxClass('OCTAVE')
	};
});

vi.mock('$lib/playground/prolog', () => {
	moduleLoads.add('PROLOG');
	return {
		default: createMockSandboxClass('PROLOG')
	};
});

vi.mock('$lib/playground/gleam', () => {
	moduleLoads.add('GLEAM');
	return {
		default: createMockSandboxClass('GLEAM')
	};
});

vi.mock('$lib/playground/verilog', () => {
	moduleLoads.add('VERILOG');
	return { default: createMockSandboxClass('VERILOG') };
});

vi.mock('$lib/playground/grain', () => {
	moduleLoads.add('GRAIN');
	return { default: createMockSandboxClass('GRAIN') };
});

vi.mock('$lib/playground/perl', () => {
	moduleLoads.add('PERL');
	return {
		default: createMockSandboxClass('PERL')
	};
});

vi.mock('$lib/playground/tcl', () => {
	moduleLoads.add('TCL');
	return {
		default: createMockSandboxClass('TCL')
	};
});

vi.mock('$lib/playground/awk', () => {
	moduleLoads.add('AWK');
	return {
		default: createMockSandboxClass('AWK')
	};
});

vi.mock('$lib/playground/pascal', () => {
	moduleLoads.add('PASCAL');
	return {
		default: createMockSandboxClass('PASCAL')
	};
});

vi.mock('$lib/playground/forth', () => {
	moduleLoads.add('FORTH');
	return {
		default: createMockSandboxClass('FORTH')
	};
});

vi.mock('$lib/playground/j', () => {
	moduleLoads.add('J');
	return {
		default: createMockSandboxClass('J')
	};
});

vi.mock('$lib/playground/bqn', () => {
	moduleLoads.add('BQN');
	return {
		default: createMockSandboxClass('BQN')
	};
});

vi.mock('$lib/playground/janet', () => {
	moduleLoads.add('JANET');
	return {
		default: createMockSandboxClass('JANET')
	};
});

vi.mock('$lib/playground/julia', () => {
	moduleLoads.add('JULIA');
	return {
		default: createMockSandboxClass('JULIA')
	};
});

vi.mock('$lib/playground/nim', () => {
	moduleLoads.add('NIM');
	return {
		default: createMockSandboxClass('NIM')
	};
});

vi.mock('$lib/playground/sed', () => {
	moduleLoads.add('SED');
	return { default: createMockSandboxClass('SED') };
});

vi.mock('$lib/playground/bash', () => {
	moduleLoads.add('BASH');
	return {
		default: createMockSandboxClass('BASH')
	};
});

vi.mock('$lib/playground/hy', () => {
	moduleLoads.add('HY');
	return { default: createMockSandboxClass('HY') };
});

vi.mock('$lib/playground/coconut', () => {
	moduleLoads.add('COCONUT');
	return { default: createMockSandboxClass('COCONUT') };
});

vi.mock('$lib/playground/clojurescript', () => {
	moduleLoads.add('CLOJURESCRIPT');
	return {
		default: createMockSandboxClass('CLOJURESCRIPT')
	};
});

vi.mock('$lib/playground/purescript', () => {
	moduleLoads.add('PURESCRIPT');
	return { default: createMockSandboxClass('PURESCRIPT') };
});

vi.mock('$lib/playground/rescript', () => {
	moduleLoads.add('RESCRIPT');
	return {
		default: createMockSandboxClass('RESCRIPT')
	};
});

vi.mock('$lib/playground/swift', () => {
	moduleLoads.add('SWIFT');
	return {
		default: createMockSandboxClass('SWIFT')
	};
});

vi.mock('$lib/playground/parigp', () => {
	moduleLoads.add('PARIGP');
	return { default: createMockSandboxClass('PARIGP') };
});

vi.mock('$lib/playground/commonlisp', () => {
	moduleLoads.add('COMMONLISP');
	return { default: createMockSandboxClass('COMMONLISP') };
});

vi.mock('$lib/playground/lfortran', () => {
	moduleLoads.add('LFORTRAN');
	return { default: createMockSandboxClass('LFORTRAN') };
});

vi.mock('$lib/playground/lean4', () => {
	moduleLoads.add('LEAN4');
	return { default: createMockSandboxClass('LEAN4') };
});

vi.mock('$lib/playground/fortran', () => {
	moduleLoads.add('FORTRAN');
	return {
		default: createMockSandboxClass('FORTRAN')
	};
});

vi.mock('$lib/playground/cobol', () => {
	moduleLoads.add('COBOL');
	return {
		default: createMockSandboxClass('COBOL')
	};
});

vi.mock('$lib/playground/v', () => {
	moduleLoads.add('V');
	return {
		default: createMockSandboxClass('V')
	};
});

vi.mock('$lib/playground/sqlite', () => {
	moduleLoads.add('SQLITE');
	return {
		default: createMockSandboxClass('SQLITE')
	};
});

vi.mock('$lib/playground/graphql', () => {
	moduleLoads.add('GRAPHQL');
	return { default: createMockSandboxClass('GRAPHQL') };
});

vi.mock('$lib/playground/postgresql', () => {
	moduleLoads.add('POSTGRESQL');
	return {
		default: createMockSandboxClass('POSTGRESQL')
	};
});

vi.mock('$lib/playground/duckdb', () => {
	moduleLoads.add('DUCKDB');
	return {
		default: createMockSandboxClass('DUCKDB')
	};
});

vi.mock('$lib/playground/php', () => {
	moduleLoads.add('PHP');
	return {
		default: createMockSandboxClass('PHP')
	};
});

vi.mock('$lib/playground/dotnet', () => {
	moduleLoads.add('DOTNET');
	return {
		default: class extends MockSandbox {
			constructor(language: string = 'FSHARP') {
				super(language);
			}
		}
	};
});

vi.mock('$lib/playground/elixir', () => {
	moduleLoads.add('ELIXIR');
	return {
		default: class extends MockSandbox {
			constructor(language: string = 'ELIXIR') {
				super(language);
			}
		}
	};
});

vi.mock('$lib/playground/ocaml', () => {
	moduleLoads.add('OCAML');
	return {
		default: createMockSandboxClass('OCAML')
	};
});

vi.mock('$lib/playground/tinygo', () => {
	moduleLoads.add('TINYGO');
	return {
		default: createMockSandboxClass('TINYGO')
	};
});

vi.mock('$lib/playground/typescript', () => {
	moduleLoads.add('TYPESCRIPT');
	return {
		default: class extends MockSandbox {
			constructor(language: string = 'TYPESCRIPT') {
				super(language);
			}
		}
	};
});

vi.mock('$lib/playground/assemblyscript', () => {
	moduleLoads.add('ASSEMBLYSCRIPT');
	return {
		default: createMockSandboxClass('ASSEMBLYSCRIPT')
	};
});

vi.mock('$lib/playground/wat', () => {
	moduleLoads.add('WAT');
	return {
		default: createMockSandboxClass('WAT')
	};
});

vi.mock('$lib/playground/wasm', () => {
	moduleLoads.add('WASM');
	return {
		default: createMockSandboxClass('WASM')
	};
});

vi.mock('$lib/playground/lua', () => {
	moduleLoads.add('LUA');
	return {
		default: createMockSandboxClass('LUA')
	};
});

vi.mock('$lib/playground/fennel', () => {
	moduleLoads.add('FENNEL');
	return {
		default: createMockSandboxClass('FENNEL')
	};
});

vi.mock('$lib/playground/teal', () => {
	moduleLoads.add('TEAL');
	return {
		default: createMockSandboxClass('TEAL')
	};
});

vi.mock('$lib/playground/zig', () => {
	moduleLoads.add('ZIG');
	return {
		default: createMockSandboxClass('ZIG')
	};
});

vi.mock('$lib/playground/lisp', () => {
	moduleLoads.add('LISP');
	return {
		default: createMockSandboxClass('LISP')
	};
});

vi.mock('$lib/playground/clang', () => {
	moduleLoads.add('CLANG');
	return {
		default: class extends createMockSandboxClass('CLANG') {
			constructor(language: 'C' | 'CPP') {
				super();
				this.language = language;
				const entries = sandboxInstances.get(language) || [];
				entries.push(this as unknown as (typeof entries)[number]);
				sandboxInstances.set(language, entries);
			}
		}
	};
});

import playground, { createPlaygroundBinding, supportedLanguages } from './index';
import { RuntimeAssetCache } from './runtimeAssetCache';

const moduleLoadsAfterFactoryImport = new Set(moduleLoads);

const expectedBoundOptions = (options: Record<string, unknown> = {}) =>
	expect.objectContaining({
		...options,
		limits: expect.objectContaining({
			maxAssetBytes: expect.any(Number),
			maxOutputBytes: expect.any(Number),
			maxWorkspaceBytes: expect.any(Number)
		})
	});

describe('playground runtime binding', () => {
	beforeEach(() => {
		moduleLoads.clear();
		sandboxInstances.clear();
	});

	it('does not load language sandbox modules when the playground factory is imported', () => {
		expect([...moduleLoadsAfterFactoryImport]).toEqual([]);
	});

	it('lists static worker languages in the exported supported language registry', () => {
		expect(supportedLanguages).toEqual(
			expect.arrayContaining([
				'FORTH',
				'J',
				'BQN',
				'JANET',
				'JULIA',
				'NIM',
				'BASH',
				'CLOJURESCRIPT',
				'PURESCRIPT',
				'RESCRIPT',
				'LFORTRAN',
				'COMMONLISP',
				'FORTRAN',
				'COBOL',
				'V',
				'DUCKDB',
				'WASM'
			])
		);
	});

	it('keeps Swift unavailable until a verified browser compiler bundle is registered', async () => {
		expect(supportedLanguages).not.toContain('SWIFT');
		await expect(playground('SWIFT')).rejects.toThrow('Unsupported language: SWIFT');
		expect([...moduleLoads]).not.toContain('SWIFT');
	});

	it('routes Bash aliases through the Bash sandbox', async () => {
		const sandbox = await playground('SH');
		expect(sandboxInstances.get('BASH')).toHaveLength(1);
		expect(moduleLoads).toContain('BASH');
	});

	it('routes Common Lisp aliases through the ECL sandbox without touching Scheme', async () => {
		await playground('CL');
		await playground('ECL');
		expect(sandboxInstances.get('COMMONLISP')).toHaveLength(2);
		expect(moduleLoads).toContain('COMMONLISP');
		expect(moduleLoads).not.toContain('LISP');
	});

	it('routes the HYLANG alias through the Hy sandbox', async () => {
		await playground('HYLANG');
		expect(sandboxInstances.get('HY')).toHaveLength(1);
		expect(moduleLoads).toContain('HY');
	});

	it('routes the COCO alias through the Coconut sandbox', async () => {
		await playground('COCO');
		expect(sandboxInstances.get('COCONUT')).toHaveLength(1);
		expect(moduleLoads).toContain('COCONUT');
	});

	it('routes the CLJS alias through the ClojureScript sandbox', async () => {
		const sandbox = await playground('CLJS');
		expect(sandboxInstances.get('CLOJURESCRIPT')).toHaveLength(1);
		expect(moduleLoads).toContain('CLOJURESCRIPT');
	});

	it('routes the MZN alias through the MiniZinc sandbox', async () => {
		await playground('MZN');
		expect(sandboxInstances.get('MINIZINC')).toHaveLength(1);
		expect(moduleLoads).toContain('MINIZINC');
	});

	it('routes the VLANG alias through the V sandbox', async () => {
		const canonical = await playground('V');
		const alias = await playground('VLANG');

		expect(canonical).not.toBe(alias);
		expect(sandboxInstances.get('V')).toHaveLength(2);
		expect(moduleLoads).toContain('V');
	});

	it('routes the RES alias through the ReScript sandbox', async () => {
		await playground('RES');
		expect(sandboxInstances.get('RESCRIPT')).toHaveLength(1);
		expect(moduleLoads).toContain('RESCRIPT');
	});

	it('routes GnuCOBOL aliases through the COBOL sandbox', async () => {
		const implementationAlias = await playground('GNUCOBOL');
		const shortAlias = await playground('COB');
		const alternateAlias = await playground('CBL');

		expect(implementationAlias).not.toBe(shortAlias);
		expect(shortAlias).not.toBe(alternateAlias);
		expect(sandboxInstances.get('COBOL')).toHaveLength(3);
		expect(moduleLoads).toContain('COBOL');
	});

	it('routes Wren requests through the real-WASM sandbox profile', async () => {
		const sandbox = await playground('WREN');
		expect(sandbox).toBeInstanceOf(MockSandbox);
		expect(sandboxInstances.get('WASM')).toHaveLength(1);
	});

	it('loads every canonical language declared by Core', async () => {
		for (const languageId of supportedLanguageIds) {
			const sandbox = await playground(languageId);
			expect(sandbox).toBeInstanceOf(MockSandbox);
		}
	});

	it('routes every Core alias through its canonical sandbox', async () => {
		for (const alias of languageAliasIds) {
			const canonicalId = languageAliases[alias].canonicalId;
			const aliasSandbox = (await playground(alias)) as InstanceType<typeof MockSandbox>;
			const canonicalSandbox = (await playground(canonicalId)) as InstanceType<
				typeof MockSandbox
			>;

			expect({ alias, language: aliasSandbox.language }).toEqual({
				alias,
				language: canonicalSandbox.language
			});
		}
	});

	it('creates isolated sandboxes for repeated canonical language requests', async () => {
		const first = await playground('JAVA');
		const second = await playground('JAVA');
		const firstOutput = vi.fn();
		const secondOutput = vi.fn();

		first.output = firstOutput;
		second.output = secondOutput;
		first.output?.('first');
		second.output?.('second');

		expect(first).not.toBe(second);
		expect(firstOutput).toHaveBeenCalledWith('first');
		expect(firstOutput).not.toHaveBeenCalledWith('second');
		expect(secondOutput).toHaveBeenCalledWith('second');
		expect(secondOutput).not.toHaveBeenCalledWith('first');
		expect(sandboxInstances.get('JAVA')).toHaveLength(2);
	});

	it('normalizes public language IDs before route lookup', async () => {
		const sandbox = await playground('  cpp  ');

		expect((sandbox as InstanceType<typeof MockSandbox>).language).toBe('CPP');
		expect(sandboxInstances.get('CPP')).toHaveLength(1);
	});

	it('rejects prototype-shaped language names through the unsupported-language path', async () => {
		for (const language of ['toString', 'constructor', '__proto__']) {
			await expect(playground(language)).rejects.toThrow(`Unsupported language: ${language}`);
		}
	});

	it('keeps the legacy sandbox load signature when runtime assets are not bound', async () => {
		const sandbox = await playground('PYTHON');
		const progress = { set() {} };

		await sandbox.load('/absproxy/5173', 'print(1)', false, ['-u'], { stdin: '5' }, progress);

		expect(sandboxInstances.get('PYTHON')).toHaveLength(1);
		expect(sandboxInstances.get('PYTHON')?.[0]?.loadCalls).toEqual([
			['/absproxy/5173', 'print(1)', false, ['-u'], { stdin: '5' }, progress]
		]);
	});

	it('binds runtime assets into a fresh playground sandbox', async () => {
		const runtimeAssets = { rootUrl: '/repl' };
		const unbound = await playground('JAVA');
		const sandbox = await playground('JAVA', runtimeAssets);
		const progress = { set() {} };

		await sandbox.load('class Main {}', false, ['one'], { stdin: '7' }, progress);

		expect(sandbox.runtimeAssets).toBe(runtimeAssets);
		expect(sandbox).not.toBe(unbound);
		expect(sandboxInstances.get('JAVA')).toHaveLength(2);
		expect(sandboxInstances.get('JAVA')?.[1]?.loadCalls.at(-1)).toEqual([
			runtimeAssets,
			'class Main {}',
			false,
			['one'],
			expectedBoundOptions({ stdin: '7' }),
			progress
		]);
	});

	it('creates a reusable binding for terminal props and direct playground access', async () => {
		const binding = createPlaygroundBinding('/absproxy/5173');
		const progress = { set() {} };
		const sandbox = await binding.load('RUST');

		await sandbox.load(
			'fn main() {}',
			true,
			['hello'],
			{ rustTargetTriple: 'wasm32-wasip2' },
			progress
		);

		expect(binding.terminalProps.runtimeAssets).toBe('/absproxy/5173');
		expect(binding.terminalProps.playground).toBe(binding);
		expect(sandbox.runtimeAssets).toBe('/absproxy/5173');
		expect(sandboxInstances.get('RUST')).toHaveLength(1);
		expect(sandboxInstances.get('RUST')?.[0]?.loadCalls).toEqual([
			[
				'/absproxy/5173',
				'fn main() {}',
				true,
				['hello'],
				expectedBoundOptions({ rustTargetTriple: 'wasm32-wasip2' }),
				progress
			]
		]);
	});

	it('shares one owner runtime cache across a binding and releases it on dispose', async () => {
		const binding = createPlaygroundBinding('/absproxy/5173');
		await binding.load('RUST');
		await binding.load('PYTHON');
		const [rust] = sandboxInstances.get('RUST')!;
		const [python] = sandboxInstances.get('PYTHON')!;
		expect(rust.runtimeAssetCaches).toHaveLength(1);
		const cache = rust.runtimeAssetCaches[0] as RuntimeAssetCache;
		expect(cache).toBeInstanceOf(RuntimeAssetCache);
		expect(python.runtimeAssetCaches).toEqual([cache]);
		expect(createPlaygroundBinding('/absproxy/5173')).not.toBe(binding);
		cache.set('probe', 1, 1);
		expect(cache.stats().entries).toBe(1);
		await binding.dispose?.();
		expect(cache.stats().entries).toBe(0);
	});

	it('routes TinyGo through the public upstream compiler sandbox', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			tinygo: {
				moduleUrl: '/absproxy/5173/wasm-tinygo/upstream.js?v=test'
			}
		});

		await expect(playground('TINYGO')).resolves.toBeDefined();
		await expect(binding.load('TINYGO')).resolves.toBeDefined();
		expect(sandboxInstances.get('TINYGO')).toHaveLength(2);
	});

	it('routes Go requests through the dedicated Go sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			go: {
				compilerUrl: '/absproxy/5173/wasm-go/index.js?v=test'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('GO');

		await sandbox.load('package main\nfunc main() {}', true, ['demo'], {}, progress);

		expect(sandbox.runtimeAssets).toEqual({
			rootUrl: '/absproxy/5173',
			go: {
				compilerUrl: '/absproxy/5173/wasm-go/index.js?v=test'
			}
		});
		expect(sandboxInstances.get('GO')).toHaveLength(1);
		expect(sandboxInstances.get('GO')?.[0]?.loadCalls).toEqual([
			[
				{
					rootUrl: '/absproxy/5173',
					go: {
						compilerUrl: '/absproxy/5173/wasm-go/index.js?v=test'
					}
				},
				'package main\nfunc main() {}',
				true,
				['demo'],
				expectedBoundOptions(),
				progress
			]
		]);
	});

	it('routes D requests through the dedicated D sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			d: {
				moduleUrl: '/absproxy/5173/wasm-d/index.js?v=test'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('DLANG');

		await sandbox.load('void main() {}', true, ['demo'], {}, progress);

		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			d: {
				moduleUrl: '/absproxy/5173/wasm-d/index.js?v=test'
			}
		};
		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('D')).toHaveLength(1);
		expect(sandboxInstances.get('D')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'void main() {}', true, ['demo'], expectedBoundOptions(), progress]
		]);
		expect((await binding.load('D')).runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('D')).toHaveLength(2);
	});

	it('routes F# requests through the Dotnet sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			dotnet: {
				moduleUrl: '/absproxy/5173/wasm-dotnet/index.js?v=test'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('FSHARP');

		await sandbox.load('printfn "hello"', true, ['demo'], {}, progress);

		expect(sandbox.runtimeAssets).toEqual({
			rootUrl: '/absproxy/5173',
			dotnet: {
				moduleUrl: '/absproxy/5173/wasm-dotnet/index.js?v=test'
			}
		});
		expect(sandboxInstances.get('FSHARP')).toHaveLength(1);
		expect(sandboxInstances.get('FSHARP')?.[0]?.loadCalls).toEqual([
			[
				{
					rootUrl: '/absproxy/5173',
					dotnet: {
						moduleUrl: '/absproxy/5173/wasm-dotnet/index.js?v=test'
					}
				},
				'printfn "hello"',
				true,
				['demo'],
				expectedBoundOptions(),
				progress
			]
		]);
	});

	it('routes C# requests through the Dotnet sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			dotnet: {
				moduleUrl: '/absproxy/5173/wasm-dotnet/index.js?v=test'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('CSHARP');

		await sandbox.load('Console.WriteLine("hello");', true, ['demo'], {}, progress);

		expect(sandbox.runtimeAssets).toEqual({
			rootUrl: '/absproxy/5173',
			dotnet: {
				moduleUrl: '/absproxy/5173/wasm-dotnet/index.js?v=test'
			}
		});
		expect(sandboxInstances.get('CSHARP')).toHaveLength(1);
		expect(sandboxInstances.get('CSHARP')?.[0]?.loadCalls).toEqual([
			[
				{
					rootUrl: '/absproxy/5173',
					dotnet: {
						moduleUrl: '/absproxy/5173/wasm-dotnet/index.js?v=test'
					}
				},
				'Console.WriteLine("hello");',
				true,
				['demo'],
				expectedBoundOptions(),
				progress
			]
		]);
	});

	it('routes VB.NET aliases through the Dotnet sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			dotnet: {
				moduleUrl: '/absproxy/5173/wasm-dotnet/index.js?v=test'
			}
		});
		const progress = { set() {} };
		const code = `Imports System
Module Program
    Sub Main()
        Console.WriteLine("hello")
    End Sub
End Module`;
		const sandbox = await binding.load('VB');

		await sandbox.load(code, true, ['demo'], {}, progress);

		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			dotnet: {
				moduleUrl: '/absproxy/5173/wasm-dotnet/index.js?v=test'
			}
		};
		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('VBNET')).toHaveLength(1);
		expect(sandboxInstances.get('VBNET')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, code, true, ['demo'], expectedBoundOptions(), progress]
		]);
		expect((await binding.load('VBNET')).runtimeAssets).toEqual(runtimeAssets);
		expect((await binding.load('VISUALBASIC')).runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('VBNET')).toHaveLength(3);
	});

	it('routes Elixir requests through the Popcorn-backed sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			elixir: {
				bundleUrl: '/absproxy/5173/wasm-elixir/bundle.avm?v=test'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('ELIXIR');

		await sandbox.load('IO.puts("hello")', true, [], {}, progress);

		expect(sandbox.runtimeAssets).toEqual({
			rootUrl: '/absproxy/5173',
			elixir: {
				bundleUrl: '/absproxy/5173/wasm-elixir/bundle.avm?v=test'
			}
		});
		expect(sandboxInstances.get('ELIXIR')).toHaveLength(1);
		expect(sandboxInstances.get('ELIXIR')?.[0]?.loadCalls).toEqual([
			[
				{
					rootUrl: '/absproxy/5173',
					elixir: {
						bundleUrl: '/absproxy/5173/wasm-elixir/bundle.avm?v=test'
					}
				},
				'IO.puts("hello")',
				true,
				[],
				expectedBoundOptions(),
				progress
			]
		]);
	});

	it('routes Erlang aliases through the Popcorn-backed sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			erlang: {
				bundleUrl: '/absproxy/5173/wasm-elixir/bundle.avm?v=test'
			}
		});
		const progress = { set() {} };
		const code = 'io:format("hello~n").';
		const sandbox = await binding.load('ERLANG');

		await sandbox.load(code, true, [], {}, progress);

		expect(sandbox.runtimeAssets).toEqual({
			rootUrl: '/absproxy/5173',
			erlang: {
				bundleUrl: '/absproxy/5173/wasm-elixir/bundle.avm?v=test'
			}
		});
		expect(sandboxInstances.get('ERLANG')).toHaveLength(1);
		expect(sandboxInstances.get('ERLANG')?.[0]?.loadCalls).toEqual([
			[
				{
					rootUrl: '/absproxy/5173',
					erlang: {
						bundleUrl: '/absproxy/5173/wasm-elixir/bundle.avm?v=test'
					}
				},
				code,
				true,
				[],
				expectedBoundOptions(),
				progress
			]
		]);
		expect((await binding.load('ERL')).runtimeAssets).toEqual({
			rootUrl: '/absproxy/5173',
			erlang: {
				bundleUrl: '/absproxy/5173/wasm-elixir/bundle.avm?v=test'
			}
		});
		expect(sandboxInstances.get('ERLANG')).toHaveLength(2);
	});

	it('routes Prolog aliases through the SWI-Prolog wasm sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			prolog: {
				baseUrl: '/absproxy/5173/wasm-prolog/',
				workerUrl: '/absproxy/5173/wasm-prolog/runner-worker.js?v=test'
			}
		});
		const progress = { set() {} };
		const code = 'main :- writeln(hello).';
		const sandbox = await binding.load('SWIPL');

		await sandbox.load(code, true, [], {}, progress);

		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			prolog: {
				baseUrl: '/absproxy/5173/wasm-prolog/',
				workerUrl: '/absproxy/5173/wasm-prolog/runner-worker.js?v=test'
			}
		};
		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('PROLOG')).toHaveLength(1);
		expect(sandboxInstances.get('PROLOG')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, code, true, [], expectedBoundOptions(), progress]
		]);
		expect((await binding.load('PROLOG')).runtimeAssets).toEqual(runtimeAssets);
		expect((await binding.load('SWI')).runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('PROLOG')).toHaveLength(3);
	});

	it('routes Gleam, Perl, Tcl, AWK, Pascal, Forth, J, BQN, Janet, Julia, and Nim requests through their static worker wasm implementations', async () => {
		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			gleam: {
				baseUrl: '/absproxy/5173/wasm-gleam/',
				workerUrl: '/absproxy/5173/wasm-gleam/runner-worker.js?v=test',
				manifestUrl: '/absproxy/5173/wasm-gleam/source-manifest.v2.json?v=test'
			},
			perl: {
				baseUrl: '/absproxy/5173/wasm-perl/',
				workerUrl: '/absproxy/5173/wasm-perl/runner-worker.js?v=test'
			},
			tcl: {
				baseUrl: '/absproxy/5173/wasm-tcl/',
				workerUrl: '/absproxy/5173/wasm-tcl/runner-worker.js?v=test'
			},
			awk: {
				baseUrl: '/absproxy/5173/wasm-awk/',
				workerUrl: '/absproxy/5173/wasm-awk/runner-worker.js?v=test'
			},
			pascal: {
				baseUrl: '/absproxy/5173/wasm-pascal/',
				workerUrl: '/absproxy/5173/wasm-pascal/runner-worker.js?v=test'
			},
			forth: {
				baseUrl: '/absproxy/5173/wasm-forth/',
				workerUrl: '/absproxy/5173/wasm-forth/runner-worker.js?v=test'
			},
			j: {
				baseUrl: '/absproxy/5173/wasm-j/',
				workerUrl: '/absproxy/5173/wasm-j/runner-worker.js?v=test'
			},
			bqn: {
				baseUrl: '/absproxy/5173/wasm-bqn/',
				workerUrl: '/absproxy/5173/wasm-bqn/runner-worker.js?v=test'
			},
			janet: {
				baseUrl: '/absproxy/5173/wasm-janet/',
				workerUrl: '/absproxy/5173/wasm-janet/runner-worker.js?v=test'
			},
			julia: {
				baseUrl: '/absproxy/5173/wasm-julia/',
				workerUrl: '/absproxy/5173/wasm-julia/runner-worker.js?v=test'
			},
			nim: {
				baseUrl: '/absproxy/5173/wasm-nim/',
				workerUrl: '/absproxy/5173/wasm-nim/runner-worker.js?v=test'
			}
		};
		const binding = createPlaygroundBinding(runtimeAssets);
		const progress = { set() {} };
		const gleam = await binding.load('GLEAM');
		const perl = await binding.load('PERL');
		const tcl = await binding.load('TCLSH');
		const awk = await binding.load('GAWK');
		const pascal = await binding.load('PAS');
		const forth = await binding.load('GFORTH');
		const j = await binding.load('J');
		const bqn = await binding.load('BQN');
		const janet = await binding.load('JANET');
		const julia = await binding.load('JL');
		const nim = await binding.load('NIMROD');

		await gleam.load('pub fn main() { Nil }', true, [], {}, progress);
		await perl.load('print "hello\\n";', true, [], {}, progress);
		await tcl.load('puts "hello"', true, [], {}, progress);
		await awk.load('{ print }', true, [], {}, progress);
		await pascal.load('program main; begin WriteLn(1); end.', true, [], {}, progress);
		await forth.load('KEY EMIT', true, [], {}, progress);
		await j.load('smoutput 1', true, [], {}, progress);
		await bqn.load('1+1', true, [], {}, progress);
		await janet.load('(print "hello")', true, [], {}, progress);
		await julia.load('println("hello")', true, [], {}, progress);
		await nim.load('echo "hello"', true, [], {}, progress);

		expect(gleam.runtimeAssets).toEqual(runtimeAssets);
		expect(perl.runtimeAssets).toEqual(runtimeAssets);
		expect(tcl.runtimeAssets).toEqual(runtimeAssets);
		expect(awk.runtimeAssets).toEqual(runtimeAssets);
		expect(pascal.runtimeAssets).toEqual(runtimeAssets);
		expect(forth.runtimeAssets).toEqual(runtimeAssets);
		expect(j.runtimeAssets).toEqual(runtimeAssets);
		expect(bqn.runtimeAssets).toEqual(runtimeAssets);
		expect(janet.runtimeAssets).toEqual(runtimeAssets);
		expect(julia.runtimeAssets).toEqual(runtimeAssets);
		expect(nim.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('GLEAM')).toHaveLength(1);
		expect(sandboxInstances.get('PERL')).toHaveLength(1);
		expect(sandboxInstances.get('TCL')).toHaveLength(1);
		expect(sandboxInstances.get('AWK')).toHaveLength(1);
		expect(sandboxInstances.get('PASCAL')).toHaveLength(1);
		expect(sandboxInstances.get('FORTH')).toHaveLength(1);
		expect(sandboxInstances.get('J')).toHaveLength(1);
		expect(sandboxInstances.get('BQN')).toHaveLength(1);
		expect(sandboxInstances.get('JANET')).toHaveLength(1);
		expect(sandboxInstances.get('JULIA')).toHaveLength(1);
		expect(sandboxInstances.get('NIM')).toHaveLength(1);
		expect(sandboxInstances.get('GLEAM')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'pub fn main() { Nil }', true, [], expectedBoundOptions(), progress]
		]);
		expect(sandboxInstances.get('PERL')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'print "hello\\n";', true, [], expectedBoundOptions(), progress]
		]);
		expect(sandboxInstances.get('TCL')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'puts "hello"', true, [], expectedBoundOptions(), progress]
		]);
		expect(sandboxInstances.get('AWK')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, '{ print }', true, [], expectedBoundOptions(), progress]
		]);
		expect(sandboxInstances.get('PASCAL')?.[0]?.loadCalls).toEqual([
			[
				runtimeAssets,
				'program main; begin WriteLn(1); end.',
				true,
				[],
				expectedBoundOptions(),
				progress
			]
		]);
		expect(sandboxInstances.get('FORTH')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'KEY EMIT', true, [], expectedBoundOptions(), progress]
		]);
		expect(sandboxInstances.get('J')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'smoutput 1', true, [], expectedBoundOptions(), progress]
		]);
		expect(sandboxInstances.get('BQN')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, '1+1', true, [], expectedBoundOptions(), progress]
		]);
		expect(sandboxInstances.get('JANET')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, '(print "hello")', true, [], expectedBoundOptions(), progress]
		]);
		expect(sandboxInstances.get('JULIA')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'println("hello")', true, [], expectedBoundOptions(), progress]
		]);
		expect(sandboxInstances.get('NIM')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'echo "hello"', true, [], expectedBoundOptions(), progress]
		]);
	});

	it('routes OCaml requests through the dedicated OCaml sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			ocaml: {
				moduleUrl: '/absproxy/5173/wasm-of-js-of-ocaml/browser-native/src/index.js?v=test',
				manifestUrl:
					'/absproxy/5173/wasm-of-js-of-ocaml/browser-native-bundle/browser-native-manifest.v1.json?v=test'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('OCAML');

		await sandbox.load('let () = print_endline "hello"', true, [], {}, progress);

		expect(sandbox.runtimeAssets).toEqual({
			rootUrl: '/absproxy/5173',
			ocaml: {
				moduleUrl: '/absproxy/5173/wasm-of-js-of-ocaml/browser-native/src/index.js?v=test',
				manifestUrl:
					'/absproxy/5173/wasm-of-js-of-ocaml/browser-native-bundle/browser-native-manifest.v1.json?v=test'
			}
		});
		expect(sandboxInstances.get('OCAML')).toHaveLength(1);
		expect(sandboxInstances.get('OCAML')?.[0]?.loadCalls).toEqual([
			[
				{
					rootUrl: '/absproxy/5173',
					ocaml: {
						moduleUrl:
							'/absproxy/5173/wasm-of-js-of-ocaml/browser-native/src/index.js?v=test',
						manifestUrl:
							'/absproxy/5173/wasm-of-js-of-ocaml/browser-native-bundle/browser-native-manifest.v1.json?v=test'
					}
				},
				'let () = print_endline "hello"',
				true,
				[],
				expectedBoundOptions(),
				progress
			]
		]);
	});

	it('routes JavaScript and TypeScript requests through the wasm-typescript sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			typescript: {
				moduleUrl: '/absproxy/5173/wasm-typescript/index.js?v=test'
			}
		});
		const progress = { set() {} };
		const javascriptSandbox = await binding.load('JAVASCRIPT');
		const typescriptSandbox = await binding.load('TYPESCRIPT');

		await javascriptSandbox.load('console.log(1)', true, ['demo'], {}, progress);
		await typescriptSandbox.load('const n: number = 1;', true, ['demo'], {}, progress);

		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			typescript: {
				moduleUrl: '/absproxy/5173/wasm-typescript/index.js?v=test'
			}
		};
		expect(javascriptSandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(typescriptSandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('JAVASCRIPT')).toHaveLength(1);
		expect(sandboxInstances.get('TYPESCRIPT')).toHaveLength(1);
		expect(sandboxInstances.get('JAVASCRIPT')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'console.log(1)', true, ['demo'], expectedBoundOptions(), progress]
		]);
		expect(sandboxInstances.get('TYPESCRIPT')?.[0]?.loadCalls).toEqual([
			[
				runtimeAssets,
				'const n: number = 1;',
				true,
				['demo'],
				expectedBoundOptions(),
				progress
			]
		]);
	});

	it('routes Zig requests through the bundled wasm-zig sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			zig: {
				compilerUrl: '/absproxy/5173/wasm-zig/zig_small.wasm?v=test',
				stdlibUrl: '/absproxy/5173/wasm-zig/std.tar.gz?v=test'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('ZIG');

		await sandbox.load('pub fn main() void {}', true, ['demo'], {}, progress);

		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			zig: {
				compilerUrl: '/absproxy/5173/wasm-zig/zig_small.wasm?v=test',
				stdlibUrl: '/absproxy/5173/wasm-zig/std.tar.gz?v=test'
			}
		};
		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('ZIG')).toHaveLength(1);
		expect(sandboxInstances.get('ZIG')?.[0]?.loadCalls).toEqual([
			[
				runtimeAssets,
				'pub fn main() void {}',
				true,
				['demo'],
				expectedBoundOptions(),
				progress
			]
		]);
	});

	it('routes WAT requests through the wasm-wat sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			wat: {
				moduleUrl: '/absproxy/5173/wasm-wat/index.js?v=test'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('WAT');

		await sandbox.load('(module)', true, ['demo'], {}, progress);

		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			wat: {
				moduleUrl: '/absproxy/5173/wasm-wat/index.js?v=test'
			}
		};
		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('WAT')).toHaveLength(1);
		expect(sandboxInstances.get('WAT')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, '(module)', true, ['demo'], expectedBoundOptions(), progress]
		]);
	});

	it('routes WASM aliases through the binary WebAssembly sandbox implementation', async () => {
		const binding = createPlaygroundBinding('/absproxy/5173');
		const progress = { set() {} };
		const code = 'AGFzbQEAAAABBQFgAAF/AwIBAAcKAQZhbnN3ZXIAAAoGAQQAQSoL';
		const sandbox = await binding.load('WASM32');

		await sandbox.load(code, true, ['demo'], {}, progress);

		expect(sandbox.runtimeAssets).toBe('/absproxy/5173');
		expect(sandboxInstances.get('WASM')).toHaveLength(1);
		expect(sandboxInstances.get('WASM')?.[0]?.loadCalls).toEqual([
			['/absproxy/5173', code, true, ['demo'], expectedBoundOptions(), progress]
		]);
		expect((await binding.load('WASM')).runtimeAssets).toBe('/absproxy/5173');
		expect(sandboxInstances.get('WASM')).toHaveLength(2);
	});

	it('routes Lua requests through the wasm-lua sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			lua: {
				moduleUrl: '/absproxy/5173/wasm-lua/index.js?v=test'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('LUA');

		await sandbox.load('print("hello")', true, ['demo'], {}, progress);

		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			lua: {
				moduleUrl: '/absproxy/5173/wasm-lua/index.js?v=test'
			}
		};
		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('LUA')).toHaveLength(1);
		expect(sandboxInstances.get('LUA')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'print("hello")', true, ['demo'], expectedBoundOptions(), progress]
		]);
	});

	it('routes Fennel and FNL requests through the Fennel sandbox on wasm-lua', async () => {
		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			lua: {
				moduleUrl: '/absproxy/5173/wasm-lua/index.js?v=test'
			},
			fennel: {
				compilerUrl: '/absproxy/5173/wasm-fennel/fennel-1.6.1.lua.gz?v=test'
			}
		};
		const binding = createPlaygroundBinding(runtimeAssets);
		const progress = { set() {} };
		const sandbox = await binding.load('FNL');

		await sandbox.load('(print "hello")', true, ['demo'], {}, progress);

		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('FENNEL')).toHaveLength(1);
		expect(sandboxInstances.get('FENNEL')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, '(print "hello")', true, ['demo'], expectedBoundOptions(), progress]
		]);
	});

	it('routes Teal and TL requests through the Teal sandbox on wasm-lua', async () => {
		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			lua: {
				moduleUrl: '/absproxy/5173/wasm-lua/index.js?v=test'
			},
			teal: {
				compilerUrl: '/absproxy/5173/wasm-teal/tl-0.24.8.lua.gz.bin?v=test'
			}
		};
		const binding = createPlaygroundBinding(runtimeAssets);
		const progress = { set() {} };
		const sandbox = await binding.load('TL');

		await sandbox.load('print("hello")', true, ['demo'], {}, progress);

		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('TEAL')).toHaveLength(1);
		expect(sandboxInstances.get('TEAL')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'print("hello")', true, ['demo'], expectedBoundOptions(), progress]
		]);
	});

	it('routes Lisp and Scheme aliases through the wasm-lisp sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			lisp: {
				moduleUrl: '/absproxy/5173/wasm-lisp/index.js?v=test'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('SCHEME');

		await sandbox.load('(display "hello")', true, ['demo'], {}, progress);

		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			lisp: {
				moduleUrl: '/absproxy/5173/wasm-lisp/index.js?v=test'
			}
		};
		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('LISP')).toHaveLength(1);
		expect(sandboxInstances.get('LISP')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, '(display "hello")', true, ['demo'], expectedBoundOptions(), progress]
		]);
		expect((await binding.load('LISP')).runtimeAssets).toEqual(runtimeAssets);
		expect((await binding.load('SCM')).runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('LISP')).toHaveLength(3);
	});

	it('routes Haskell aliases through the wasm-haskell sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			haskell: {
				moduleUrl: '/absproxy/5173/wasm-haskell/dyld.mjs?v=test',
				rootfsUrl: '/absproxy/5173/wasm-haskell/rootfs.tar.zst?v=test',
				bsdtarUrl: '/absproxy/5173/wasm-haskell/bsdtar.wasm?v=test'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('HS');

		await sandbox.load('main = putStrLn "hello"', true, ['-Wall'], {}, progress);

		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			haskell: {
				moduleUrl: '/absproxy/5173/wasm-haskell/dyld.mjs?v=test',
				rootfsUrl: '/absproxy/5173/wasm-haskell/rootfs.tar.zst?v=test',
				bsdtarUrl: '/absproxy/5173/wasm-haskell/bsdtar.wasm?v=test'
			}
		};
		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('HASKELL')).toHaveLength(1);
		expect(sandboxInstances.get('HASKELL')?.[0]?.loadCalls).toEqual([
			[
				runtimeAssets,
				'main = putStrLn "hello"',
				true,
				['-Wall'],
				expectedBoundOptions(),
				progress
			]
		]);
		expect((await binding.load('HASKELL')).runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('HASKELL')).toHaveLength(2);
	});

	it('routes R requests through the webR sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			r: {
				baseUrl: '/absproxy/5173/webr/test/'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('R');

		await sandbox.load('cat("hello\\n")', true, [], {}, progress);

		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			r: {
				baseUrl: '/absproxy/5173/webr/test/'
			}
		};
		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('R')).toHaveLength(1);
		expect(sandboxInstances.get('R')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'cat("hello\\n")', true, [], expectedBoundOptions(), progress]
		]);
	});

	it('routes Octave aliases through the GNU Octave wasm sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			octave: {
				baseUrl: '/absproxy/5173/wasm-octave/runtime/',
				workerUrl: '/absproxy/5173/wasm-octave/runner-worker.js?v=test',
				manifestUrl: '/absproxy/5173/wasm-octave/runtime/runtime-manifest.v1.json?v=test'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('MATLAB');

		await sandbox.load('disp("hello")', true, [], {}, progress);

		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			octave: {
				baseUrl: '/absproxy/5173/wasm-octave/runtime/',
				workerUrl: '/absproxy/5173/wasm-octave/runner-worker.js?v=test',
				manifestUrl: '/absproxy/5173/wasm-octave/runtime/runtime-manifest.v1.json?v=test'
			}
		};
		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('OCTAVE')).toHaveLength(1);
		expect(sandboxInstances.get('OCTAVE')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'disp("hello")', true, [], expectedBoundOptions(), progress]
		]);
		expect((await binding.load('OCTAVE')).runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('OCTAVE')).toHaveLength(2);
	});

	it('routes SQLite aliases through the SQLite sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173',
			sqlite: {
				wasmUrl: '/absproxy/5173/sqlite/sql-wasm.wasm?v=test'
			}
		});
		const progress = { set() {} };
		const sandbox = await binding.load('SQL');

		await sandbox.load('select 1;', true, [], {}, progress);

		const runtimeAssets = {
			rootUrl: '/absproxy/5173',
			sqlite: {
				wasmUrl: '/absproxy/5173/sqlite/sql-wasm.wasm?v=test'
			}
		};
		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('SQLITE')).toHaveLength(1);
		expect(sandboxInstances.get('SQLITE')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, 'select 1;', true, [], expectedBoundOptions(), progress]
		]);
		expect((await binding.load('SQLITE')).runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('SQLITE')).toHaveLength(2);
	});

	it('routes DuckDB requests through the DuckDB wasm sandbox implementation', async () => {
		const binding = createPlaygroundBinding('/absproxy/5173');
		const progress = { set() {} };
		const code = 'select 42 as answer;';
		const sandbox = await binding.load('DUCKDB');

		await sandbox.load(code, true, [], {}, progress);

		expect(sandbox.runtimeAssets).toBe('/absproxy/5173');
		expect(sandboxInstances.get('DUCKDB')).toHaveLength(1);
		expect(sandboxInstances.get('DUCKDB')?.[0]?.loadCalls).toEqual([
			['/absproxy/5173', code, true, [], expectedBoundOptions(), progress]
		]);
	});

	it('routes PHP requests through the PHP wasm sandbox implementation', async () => {
		const binding = createPlaygroundBinding({
			rootUrl: '/absproxy/5173'
		});
		const progress = { set() {} };
		const sandbox = await binding.load('PHP');

		await sandbox.load('<?php echo "hello\\n";', true, ['7'], {}, progress);

		const runtimeAssets = {
			rootUrl: '/absproxy/5173'
		};
		expect(sandbox.runtimeAssets).toEqual(runtimeAssets);
		expect(sandboxInstances.get('PHP')).toHaveLength(1);
		expect(sandboxInstances.get('PHP')?.[0]?.loadCalls).toEqual([
			[runtimeAssets, '<?php echo "hello\\n";', true, ['7'], expectedBoundOptions(), progress]
		]);
	});
});
