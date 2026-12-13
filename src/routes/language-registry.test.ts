import { describe, expect, it } from 'vitest';
import { supportedLanguageIds } from '@wasm-idle/core';
import {
	argsHelpLanguages,
	clangdLspLanguages,
	compilerDiagnosticLanguages,
	debugLspLanguages,
	defaultLanguageAliases,
	diagnosticMarkerLanguages,
	dotnetLspLanguages,
	dotnetMonacoLspLanguages,
	editorLanguages,
	editorOnlyLanguages,
	languageLabels,
	lspLanguageOverrides,
	monacoLanguageContributionLoaders,
	normalizeRequestedLanguage,
	searchPlaygroundLanguages,
	playgroundLanguageDescriptors,
	playgroundLanguages,
	runtimeLspCapabilities,
	typescriptLspLanguages
} from './language-registry';

describe('language registry', () => {
	it('restores every canonical project identity independently of the active filename', () => {
		for (const language of playgroundLanguages) {
			expect(normalizeRequestedLanguage(language)).toBe(language);
			expect(normalizeRequestedLanguage(language.toLowerCase())).toBe(language);
		}
	});

	it('finds native language labels and exact aliases before keyboard selection', () => {
		expect(searchPlaygroundLanguages('엄준식')).toEqual(['UHMLANG']);
		expect(searchPlaygroundLanguages('엄준')).toEqual(['UHMLANG']);
		expect(searchPlaygroundLanguages('아희')).toEqual(['AHEUI']);
		expect(searchPlaygroundLanguages('ZZZ')).toEqual([]);
		expect(searchPlaygroundLanguages('')).toEqual(playgroundLanguages);
		expect(searchPlaygroundLanguages('c#')[0]).toBe('CSHARP');
	});

	it('exposes the experimental Scala.js contract without promising an LSP', () => {
		expect(supportedLanguageIds).toContain('SCALA');
		expect(playgroundLanguages).toContain('SCALA');
		expect(languageLabels.SCALA).toBe('Scala 3 — Scala.js (experimental)');
		expect(editorLanguages.SCALA).toBe('scala');
		expect(argsHelpLanguages.has('SCALA')).toBe(true);
		expect(compilerDiagnosticLanguages.has('SCALA')).toBe(true);
		expect(diagnosticMarkerLanguages.has('scala')).toBe(true);
		expect(runtimeLspCapabilities.SCALA).toBeUndefined();
		expect(monacoLanguageContributionLoaders.scala).toBeTypeOf('function');
	});

	it('keeps one complete descriptor for every playground language', () => {
		expect(new Set(playgroundLanguages).size).toBe(playgroundLanguages.length);
		expect(Object.keys(playgroundLanguageDescriptors).sort()).toEqual(
			[...playgroundLanguages].sort()
		);

		for (const language of playgroundLanguages) {
			const descriptor = playgroundLanguageDescriptors[language];
			expect(languageLabels[language]).toBe(descriptor.label);
			expect(editorLanguages[language]).toBe(descriptor.editorLanguage);
		}
	});

	it('connects ReScript to its original typed language server', () => {
		expect(runtimeLspCapabilities.RESCRIPT).toBe('rescript');
		expect(lspLanguageOverrides.RESCRIPT).toBe('rescript');
	});

	it('derives page capability indexes from the language descriptors', () => {
		for (const language of playgroundLanguages) {
			const descriptor = playgroundLanguageDescriptors[language];
			expect(argsHelpLanguages.has(language)).toBe(Boolean(descriptor.supportsArgs));
			expect(compilerDiagnosticLanguages.has(language)).toBe(
				Boolean(descriptor.compilerDiagnostics)
			);
			expect(runtimeLspCapabilities[language]).toBe(descriptor.runtimeLspCapability);
			expect(lspLanguageOverrides[language]).toBe(descriptor.lspLanguageOverride);
		}

		expect([...clangdLspLanguages].sort()).toEqual(['C', 'CPP', 'OBJC', 'OBJECTIVECXX']);
		expect([...dotnetLspLanguages].sort()).toEqual(['CSHARP', 'FSHARP', 'VBNET']);
		expect([...typescriptLspLanguages].sort()).toEqual(['JAVASCRIPT', 'TYPESCRIPT']);
	});

	it('projects every canonical runtime language from the Core registry', () => {
		const projectedRuntimeLanguages = supportedLanguageIds.map((language) =>
			language === 'PYTHON3' ? 'PYTHON' : language
		);

		expect(playgroundLanguages.slice(0, projectedRuntimeLanguages.length)).toEqual(
			projectedRuntimeLanguages
		);
		expect(playgroundLanguages.slice(projectedRuntimeLanguages.length)).toEqual([
			'JSON',
			'YAML',
			'TOML',
			'HTML',
			'CSS',
			'MARKDOWN'
		]);
	});

	it('exposes compatibility languages with their actual implementations and dialects', () => {
		expect(languageLabels.PYTHON).toBe('Python — Pyodide');
		expect(languageLabels.JAVASCRIPT).toBe('JavaScript — Browser');
		expect(languageLabels.LISP).toBe('Scheme — Puppy Scheme');
		expect(languageLabels.OCTAVE).toBe('MATLAB-compatible — GNU Octave');
		expect(languageLabels.DUCKDB).toBe('SQL — DuckDB');
		expect(languageLabels.SQLITE).toBe('SQL — SQLite dialect');
	});

	it('keeps Swift out of the page language registry until runtime readiness is satisfied', () => {
		expect(playgroundLanguages).not.toContain('SWIFT');
		expect('SWIFT' in languageLabels).toBe(false);
		expect('SWIFT' in editorLanguages).toBe(false);
		expect((runtimeLspCapabilities as Record<string, unknown>).SWIFT).toBeUndefined();
		expect(compilerDiagnosticLanguages.has('SWIFT' as never)).toBe(false);
	});

	it('registers Objective-C++ as a dedicated clangd language on the Objective-C toolchain', () => {
		expect(supportedLanguageIds).toContain('OBJECTIVECXX');
		expect(playgroundLanguages).toContain('OBJECTIVECXX');
		expect(languageLabels.OBJECTIVECXX).toBe('Objective-C++');
		expect(editorLanguages.OBJECTIVECXX).toBe(editorLanguages.OBJC);
		expect(argsHelpLanguages.has('OBJECTIVECXX')).toBe(true);
		expect(compilerDiagnosticLanguages.has('OBJECTIVECXX')).toBe(true);
	});

	it('routes Java editor requests to its own language server', () => {
		expect(editorLanguages.JAVA).toBe('java');
		expect(runtimeLspCapabilities.JAVA).toBe('java');
		expect(clangdLspLanguages.has('JAVA')).toBe(false);
		expect(dotnetLspLanguages.has('JAVA')).toBe(false);
		expect(diagnosticMarkerLanguages.has('java')).toBe(true);
	});

	it('registers receipt-verified upstream TinyGo with Go syntax and diagnostics', () => {
		expect(supportedLanguageIds).toContain('TINYGO');
		expect(playgroundLanguages).toContain('TINYGO');
		expect(languageLabels.TINYGO).toBe('TinyGo');
		expect(editorLanguages.TINYGO).toBe('go');
		expect(compilerDiagnosticLanguages.has('TINYGO')).toBe(true);
	});

	it('keeps LSP language routing metadata explicit', () => {
		expect(debugLspLanguages.has('CPP')).toBe(true);
		expect(clangdLspLanguages.has('C')).toBe(true);
		expect(clangdLspLanguages.has('CPP')).toBe(true);
		expect(clangdLspLanguages.has('OBJC')).toBe(true);
		expect(clangdLspLanguages.has('OBJECTIVECXX')).toBe(true);
		expect(dotnetLspLanguages.has('CSHARP')).toBe(true);
		expect(dotnetLspLanguages.has('FSHARP')).toBe(true);
		expect(dotnetLspLanguages.has('VBNET')).toBe(true);
		expect(typescriptLspLanguages.has('JAVASCRIPT')).toBe(true);
		expect(typescriptLspLanguages.has('TYPESCRIPT')).toBe(true);
		expect(lspLanguageOverrides.ASSEMBLYSCRIPT).toBe('assemblyscript');
		expect(lspLanguageOverrides.FENNEL).toBe('fennel');
		expect(lspLanguageOverrides.DUCKDB).toBe('duckdb');
		expect(lspLanguageOverrides.POSTGRESQL).toBe('postgresql');
		expect(lspLanguageOverrides.BASH).toBe('bash');
		expect(lspLanguageOverrides.GRAIN).toBe('grain');
	});

	it('registers Bash with shell syntax and CLI args', () => {
		expect(playgroundLanguages).toContain('BASH');
		expect(languageLabels.BASH).toBe('Bash');
		expect(editorLanguages.BASH).toBe('shell');
		expect(argsHelpLanguages.has('BASH')).toBe(true);
		expect(monacoLanguageContributionLoaders.shell).toBeTypeOf('function');
	});

	it('registers ClojureScript with Clojure syntax and CLI args', () => {
		expect(playgroundLanguages).toContain('CLOJURESCRIPT');
		expect(languageLabels.CLOJURESCRIPT).toBe('ClojureScript');
		expect(editorLanguages.CLOJURESCRIPT).toBe('clojure');
		expect(argsHelpLanguages.has('CLOJURESCRIPT')).toBe(true);
		expect(monacoLanguageContributionLoaders.clojure).toBeTypeOf('function');
	});

	it('registers V with its browser runtime and Go-like editor syntax', () => {
		expect(playgroundLanguages).toContain('V');
		expect(languageLabels.V).toBe('V');
		expect(editorLanguages.V).toBe('go');
		expect(editorOnlyLanguages.has('V')).toBe(false);
		expect(argsHelpLanguages.has('V')).toBe(true);
		expect(diagnosticMarkerLanguages.has('go')).toBe(true);
	});

	it('registers Hy on Pyodide with Clojure-style syntax highlighting', () => {
		expect(playgroundLanguages).toContain('HY');
		expect(languageLabels.HY).toBe('Hy — Pyodide');
		expect(editorLanguages.HY).toBe('clojure');
		expect(argsHelpLanguages.has('HY')).toBe(false);
		expect(monacoLanguageContributionLoaders.clojure).toBeTypeOf('function');
	});

	it('registers Coconut on Pyodide with Python syntax highlighting and compiler diagnostics', () => {
		expect(playgroundLanguages).toContain('COCONUT');
		expect(languageLabels.COCONUT).toBe('Coconut — Pyodide');
		expect(editorLanguages.COCONUT).toBe('python');
		expect(lspLanguageOverrides.COCONUT).toBe('coconut');
		expect(argsHelpLanguages.has('COCONUT')).toBe(false);
		expect(compilerDiagnosticLanguages.has('COCONUT')).toBe(true);
		expect(diagnosticMarkerLanguages.has('python')).toBe(true);
		expect(monacoLanguageContributionLoaders.python).toBeTypeOf('function');
	});

	it('registers COBOL with its browser runtime and editor syntax', () => {
		expect(playgroundLanguages).toContain('COBOL');
		expect(languageLabels.COBOL).toBe('COBOL');
		expect(editorLanguages.COBOL).toBe('cobol');
		expect(editorOnlyLanguages.has('COBOL')).toBe(false);
		expect(argsHelpLanguages.has('COBOL')).toBe(true);
		expect(diagnosticMarkerLanguages.has('cobol')).toBe(true);
	});

	it('keeps runtime-backed LSP capabilities aligned with editor-only languages', () => {
		expect(runtimeLspCapabilities.LEAN4).toBe('lean4');
		expect(editorLanguages.LEAN4).toBe('lean4');
		expect(runtimeLspCapabilities.RUST).toBe('rust');
		expect(runtimeLspCapabilities.GO).toBe('go');
		expect(runtimeLspCapabilities.D).toBe('d');
		expect(runtimeLspCapabilities.TCL).toBe('tcl');
		expect(runtimeLspCapabilities.PASCAL).toBe('pascal');
		expect(runtimeLspCapabilities.ELIXIR).toBe('elixir');
		expect(runtimeLspCapabilities.ERLANG).toBe('erlang');
		expect(runtimeLspCapabilities.SQLITE).toBe('sql');
		expect(runtimeLspCapabilities.POSTGRESQL).toBe('postgresql');
		expect(runtimeLspCapabilities.BASH).toBe('bash');
		expect(runtimeLspCapabilities.COBOL).toBe('cobol');
		expect(runtimeLspCapabilities.NIM).toBe('nim');
		expect(runtimeLspCapabilities.PROLOG).toBe('prolog');
		expect(runtimeLspCapabilities.RUBY).toBe('ruby');
		expect(runtimeLspCapabilities.R).toBe('r');
		expect(runtimeLspCapabilities.OCTAVE).toBe('octave');
		expect(runtimeLspCapabilities.AWK).toBe('awk');
		expect(runtimeLspCapabilities.PERL).toBe('perl');
		expect(runtimeLspCapabilities.WASM).toBe('wasm');
		expect(runtimeLspCapabilities.JANET).toBe('janet');
		expect(runtimeLspCapabilities.LISP).toBe('lisp');
		expect(runtimeLspCapabilities.FORTRAN).toBe('fortran');
		expect(editorOnlyLanguages.has('FORTRAN')).toBe(false);
		expect(editorOnlyLanguages.has('GRAPHQL')).toBe(false);
		expect(editorOnlyLanguages.has('DUCKDB')).toBe(false);
		for (const language of ['JSON', 'YAML', 'TOML', 'HTML', 'CSS', 'MARKDOWN'] as const) {
			expect(editorOnlyLanguages.has(language)).toBe(true);
			expect(runtimeLspCapabilities[language]).toBeUndefined();
		}
	});

	it('keeps Monaco-specific aliases and marker languages centralized', () => {
		expect(dotnetMonacoLspLanguages.csharp).toBe('csharp');
		expect(dotnetMonacoLspLanguages.fsharp).toBe('fsharp');
		expect(dotnetMonacoLspLanguages.vb).toBe('vbnet');
		expect(defaultLanguageAliases.vb).toBe('vbnet');
		expect(defaultLanguageAliases.sql).toBe('sqlite');
		expect(defaultLanguageAliases.nimrod).toBe('nim');
		expect(diagnosticMarkerLanguages.has('cpp')).toBe(true);
		expect(diagnosticMarkerLanguages.has('python')).toBe(true);
		expect(diagnosticMarkerLanguages.has('elixir')).toBe(true);
		for (const language of ['json', 'yaml', 'toml', 'html', 'css', 'markdown']) {
			expect(diagnosticMarkerLanguages.has(language)).toBe(true);
		}
		expect(diagnosticMarkerLanguages.has('awk')).toBe(true);
		expect(diagnosticMarkerLanguages.has('octave')).toBe(true);
		expect(diagnosticMarkerLanguages.has('tcl')).toBe(true);
		expect(diagnosticMarkerLanguages.has('pascal')).toBe(true);
		expect(diagnosticMarkerLanguages.has('wasm')).toBe(true);
		expect(diagnosticMarkerLanguages.has('janet')).toBe(true);
		expect(diagnosticMarkerLanguages.has('julia')).toBe(true);
		expect(diagnosticMarkerLanguages.has('nim')).toBe(true);
		expect(diagnosticMarkerLanguages.has('lisp')).toBe(true);
		expect(diagnosticMarkerLanguages.has('fortran')).toBe(true);
		expect(monacoLanguageContributionLoaders.julia).toBeUndefined();
		expect(monacoLanguageContributionLoaders.nim).toBeUndefined();
	});

	it('keeps compiler diagnostic support visible for compiled languages', () => {
		for (const language of ['D', 'RUST', 'VBNET', 'OCAML', 'ASSEMBLYSCRIPT', 'PHP'] as const) {
			expect(compilerDiagnosticLanguages.has(language)).toBe(true);
		}
	});
});
