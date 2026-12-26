<script lang="ts">
	import {
		attachMonacoDebugActions,
		attachMonacoDebugHover,
		MonacoDebugView,
		type MonacoDebugHoverOptions
	} from '@wasm-idle/debug/editor';
	import type { DebugLanguageAdapter } from '@wasm-idle/debug/language';
	import type {
		CompilerDiagnostic,
		DebugVariable,
		GoTarget,
		RustTargetTriple
	} from '$lib/playground/options';
	import type MonacoEditorComponent from '@seorii/monaco';
	import type {
		IMonacoInputEvent,
		IMonacoLspProvider,
		IMonacoLspProviderContext,
		IMonacoLspProviderResult,
		IMonacoSetting
	} from '@seorii/monaco';
	import type {
		EditorLanguageServerHandle,
		EditorLanguageServerRuntimeOptions,
		LanguageServerStatus,
		SqlWorkerOptions
	} from '@wasm-idle/lsp';
	import type { HaskellRuntimeAssetReceipts } from '@wasm-idle/core';
	import type { DOuterAssetReceipts } from '$lib/playground/dOuterAssets';
	import type { ElixirRuntimeAssetReceipts } from '$lib/playground/elixirAssets';
	import { WASM_D_OUTER_ASSET_RECEIPTS } from '$lib/playground/wasmDIntegrity';
	import { WASM_ELIXIR_ASSET_RECEIPTS } from '$lib/playground/wasmElixirVersion';
	import { loadVerifiedRustExecutableGraph } from '$lib/playground/rustExecutableGraph';
	import {
		WASM_RUST_EXECUTABLE_GRAPH_PROFILE,
		WASM_RUST_RUNTIME_PROFILE
	} from '$lib/playground/wasmRustVersion';
	import {
		resolveObjectiveCRuntimeAssetConfig,
		type PlaygroundRuntimeAssets
	} from '$lib/playground/assets';
	import type monaco from 'monaco-editor';
	import { onMount, tick, untrack } from 'svelte';
	import { SvelteURL } from 'svelte/reactivity';
	import { createWorkspaceModelUri } from './workspace-model-uri';
	import { createOriginalLineEndings } from './workspace-model-eol';
	import {
		captureModelHistory,
		moveModelHistory,
		restoreModelHistory,
		type ProjectModelHistories
	} from './workspace-model-history';
	import type { DocumentEdit } from './document-metrics';
	import { ProjectLanguageServer } from './project-lsp';
	import { adaptMonacoFullDocumentSync } from './lsp-full-sync';
	import {
		isEditorDefaultSource,
		isLegacyEditorDefaultSource,
		resolveEditorDefaultSource
	} from './editor-defaults';
	import {
		debugViewLanguages,
		defaultLanguageAliases,
		diagnosticMarkerLanguages,
		dotnetMonacoLspLanguages,
		monacoLanguageContributionLoaders,
		type DotnetLspLanguage
	} from './language-registry';

	type MonacoTestGlobal = typeof globalThis & {
		__wasmIdleMonacoApi?: typeof monaco | null;
		__wasmIdleMonacoEditor?: monaco.editor.IStandaloneCodeEditor | null;
		__wasmIdleMonacoLspStatus?: Record<string, LanguageServerStatus> | null;
	};
	type MonacoLspStatusView = {
		label: string;
		state: 'loading' | 'ready' | 'error';
		text: string;
		title: string;
		progressPercent: number | null;
	};
	interface LspRoute {
		languages: readonly string[];
		isEnabled: () => boolean;
		setStatus: (status: LanguageServerStatus) => void;
		load: (
			currentUrl: string,
			signal: AbortSignal,
			onStatus: (status: LanguageServerStatus) => void
		) => Promise<EditorLanguageServerHandle>;
	}
	type PerlLspRuntimeConfig = NonNullable<EditorLanguageServerRuntimeOptions['perl']>;
	type JavaLspRuntimeConfig = Pick<
		NonNullable<EditorLanguageServerRuntimeOptions['java']>,
		'baseUrl' | 'assets'
	>;
	type JanetLspRuntimeConfig = NonNullable<EditorLanguageServerRuntimeOptions['janet']>;
	type PascalLspRuntimeConfig = NonNullable<EditorLanguageServerRuntimeOptions['pascal']>;
	type RubyLspRuntimeConfig = NonNullable<EditorLanguageServerRuntimeOptions['ruby']>;

	const monacoTestHooksEnabled = () => {
		try {
			return new URL(globalThis.location?.href || '').searchParams.get('lsp-test') === '1';
		} catch {
			return false;
		}
	};
	const ocamlKeywords = [
		'and',
		'as',
		'assert',
		'begin',
		'class',
		'constraint',
		'do',
		'done',
		'downto',
		'else',
		'end',
		'exception',
		'external',
		'false',
		'for',
		'fun',
		'function',
		'functor',
		'if',
		'in',
		'include',
		'inherit',
		'initializer',
		'lazy',
		'let',
		'match',
		'method',
		'module',
		'mutable',
		'new',
		'nonrec',
		'object',
		'of',
		'open',
		'or',
		'private',
		'rec',
		'sig',
		'struct',
		'then',
		'to',
		'true',
		'try',
		'type',
		'val',
		'virtual',
		'when',
		'while',
		'with'
	];

	const ocamlOperators = [
		'=',
		'!=',
		'<',
		'>',
		'<=',
		'>=',
		':=',
		'::',
		'@',
		'|',
		'||',
		'&',
		'&&',
		'+',
		'-',
		'*',
		'/',
		'->',
		'<-',
		'=>'
	];

	const ocamlLanguageConfiguration = {
		comments: {
			blockComment: ['(*', '*)']
		},
		brackets: [
			['{', '}'],
			['[', ']'],
			['(', ')']
		],
		autoClosingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' }
		],
		surroundingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const ocamlMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.ocaml',
		keywords: ocamlKeywords,
		operators: ocamlOperators,
		symbols: /[=><!~?:&|+\-*/^%@]+/,
		escapes: /\\(?:[abfnrtv"'\\]|x[0-9A-Fa-f]{2}|[0-9]{3})/,
		tokenizer: {
			root: [
				[/[A-Z][\w']*/, 'type.identifier'],
				[/'[a-z_][\w']*/, 'type.identifier'],
				[/[a-z_][\w']*/, { cases: { '@keywords': 'keyword', '@default': 'identifier' } }],
				[/\(\*/, 'comment', '@comment'],
				[/"/, 'string', '@string'],
				[/'([^'\\]|\\.)'/, 'string'],
				[/0[xX][0-9a-fA-F_]+/, 'number.hex'],
				[/0[oO][0-7_]+/, 'number.octal'],
				[/0[bB][01_]+/, 'number.binary'],
				[/[0-9][\d_]*(\.[\d_]+)?([eE][\-+]?[\d_]+)?/, 'number'],
				[/[{}()[\]]/, '@brackets'],
				[/[;,.]/, 'delimiter'],
				[/@symbols/, { cases: { '@operators': 'operator', '@default': '' } }]
			],
			comment: [
				[/[^(*)]+/, 'comment'],
				[/\(\*/, 'comment', '@push'],
				[/\*\)/, 'comment', '@pop'],
				[/[(*]/, 'comment']
			],
			string: [
				[/[^\\"]+/, 'string'],
				[/@escapes/, 'string.escape'],
				[/\\./, 'string.escape.invalid'],
				[/"/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const fsharpKeywords = [
		'abstract',
		'and',
		'as',
		'assert',
		'base',
		'begin',
		'class',
		'default',
		'delegate',
		'do',
		'done',
		'downcast',
		'downto',
		'elif',
		'else',
		'end',
		'exception',
		'extern',
		'false',
		'finally',
		'for',
		'fun',
		'function',
		'if',
		'in',
		'inherit',
		'inline',
		'interface',
		'internal',
		'lazy',
		'let',
		'match',
		'member',
		'module',
		'mutable',
		'namespace',
		'new',
		'null',
		'of',
		'open',
		'or',
		'override',
		'private',
		'public',
		'rec',
		'return',
		'static',
		'struct',
		'then',
		'to',
		'true',
		'try',
		'type',
		'upcast',
		'use',
		'val',
		'void',
		'when',
		'while',
		'with',
		'yield'
	];

	const fsharpLanguageConfiguration = {
		comments: {
			lineComment: '//',
			blockComment: ['(*', '*)']
		},
		brackets: [
			['{', '}'],
			['[', ']'],
			['(', ')']
		],
		autoClosingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		],
		surroundingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const fsharpMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.fsharp',
		keywords: fsharpKeywords,
		symbols: /[=><!~?:&|+\-*/^%@]+/,
		escapes: /\\(?:[abfnrtv"'\\]|u[0-9A-Fa-f]{4}|[0-9]{3})/,
		tokenizer: {
			root: [
				[/[A-Z][\w']*/, 'type.identifier'],
				[/'[a-z_][\w']*/, 'type.identifier'],
				[/[a-z_][\w']*/, { cases: { '@keywords': 'keyword', '@default': 'identifier' } }],
				[/\/\/.*$/, 'comment'],
				[/\(\*/, 'comment', '@comment'],
				[/@"/, 'string', '@verbatimString'],
				[/"/, 'string', '@string'],
				[/'([^'\\]|\\.)'/, 'string'],
				[/0[xX][0-9a-fA-F_]+/, 'number.hex'],
				[/[0-9][\d_]*(\.[\d_]+)?([eE][\-+]?[\d_]+)?/, 'number'],
				[/[{}()[\]]/, '@brackets'],
				[/[;,.]/, 'delimiter'],
				[/@symbols/, 'operator']
			],
			comment: [
				[/[^(*)]+/, 'comment'],
				[/\(\*/, 'comment', '@push'],
				[/\*\)/, 'comment', '@pop'],
				[/[(*]/, 'comment']
			],
			string: [
				[/[^\\"]+/, 'string'],
				[/@escapes/, 'string.escape'],
				[/\\./, 'string.escape.invalid'],
				[/"/, 'string', '@pop']
			],
			verbatimString: [
				[/[^"]+/, 'string'],
				[/""/, 'string.escape'],
				[/"/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const dLanguageConfiguration = {
		comments: {
			lineComment: '//',
			blockComment: ['/*', '*/']
		},
		brackets: [
			['{', '}'],
			['[', ']'],
			['(', ')']
		],
		autoClosingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		],
		surroundingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const dMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.d',
		keywords: [
			'abstract',
			'alias',
			'align',
			'asm',
			'assert',
			'auto',
			'body',
			'bool',
			'break',
			'byte',
			'case',
			'cast',
			'catch',
			'cdouble',
			'cent',
			'cfloat',
			'char',
			'class',
			'const',
			'continue',
			'creal',
			'debug',
			'default',
			'delegate',
			'delete',
			'deprecated',
			'do',
			'double',
			'else',
			'enum',
			'export',
			'extern',
			'false',
			'final',
			'finally',
			'float',
			'for',
			'foreach',
			'foreach_reverse',
			'function',
			'goto',
			'idouble',
			'if',
			'ifloat',
			'immutable',
			'import',
			'in',
			'inout',
			'int',
			'interface',
			'invariant',
			'ireal',
			'is',
			'lazy',
			'long',
			'macro',
			'mixin',
			'module',
			'new',
			'nothrow',
			'null',
			'out',
			'override',
			'package',
			'pragma',
			'private',
			'protected',
			'public',
			'pure',
			'real',
			'ref',
			'return',
			'scope',
			'shared',
			'short',
			'static',
			'struct',
			'super',
			'switch',
			'synchronized',
			'template',
			'this',
			'throw',
			'true',
			'try',
			'typeid',
			'typeof',
			'ubyte',
			'ucent',
			'uint',
			'ulong',
			'union',
			'unittest',
			'ushort',
			'version',
			'void',
			'wchar',
			'while',
			'with'
		],
		tokenizer: {
			root: [
				[/\/\/.*$/, 'comment'],
				[/\/\+/, 'comment', '@nestedComment'],
				[/\/\*/, 'comment', '@blockComment'],
				[/"/, 'string', '@stringDouble'],
				[/'([^'\\]|\\.)'/, 'string'],
				[/`[^`]*`/, 'string'],
				[/0[xX][0-9a-fA-F_]+/, 'number.hex'],
				[/0[bB][01_]+/, 'number.binary'],
				[/\b\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][\-+]?\d[\d_]*)?\b/, 'number'],
				[/[A-Za-z_]\w*/, { cases: { '@keywords': 'keyword', '@default': 'identifier' } }],
				[/[{}()[\]]/, '@brackets'],
				[/[;,.]/, 'delimiter'],
				[/[=><!~?:&|+\-*/^%@]+/, 'operator']
			],
			blockComment: [
				[/[^*]+/, 'comment'],
				[/\*\//, 'comment', '@pop'],
				[/./, 'comment']
			],
			nestedComment: [
				[/[^/+]+/, 'comment'],
				[/\/\+/, 'comment', '@push'],
				[/\+\//, 'comment', '@pop'],
				[/[+/]/, 'comment']
			],
			stringDouble: [
				[/[^\\"]+/, 'string'],
				[
					/\\(?:[abfnrtv"'\\]|x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8})/,
					'string.escape'
				],
				[/\\./, 'string.escape.invalid'],
				[/"/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const zigLanguageConfiguration = {
		comments: {
			lineComment: '//'
		},
		brackets: [
			['{', '}'],
			['[', ']'],
			['(', ')']
		],
		autoClosingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		],
		surroundingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const zigMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.zig',
		keywords: [
			'addrspace',
			'align',
			'allowzero',
			'and',
			'anyframe',
			'anytype',
			'asm',
			'async',
			'await',
			'break',
			'callconv',
			'catch',
			'comptime',
			'const',
			'continue',
			'defer',
			'else',
			'enum',
			'errdefer',
			'error',
			'export',
			'extern',
			'fn',
			'for',
			'if',
			'inline',
			'linksection',
			'noalias',
			'noinline',
			'nosuspend',
			'opaque',
			'or',
			'orelse',
			'packed',
			'pub',
			'resume',
			'return',
			'struct',
			'suspend',
			'switch',
			'test',
			'threadlocal',
			'try',
			'union',
			'unreachable',
			'usingnamespace',
			'var',
			'volatile',
			'while'
		],
		builtins: [
			'bool',
			'comptime_float',
			'comptime_int',
			'f16',
			'f32',
			'f64',
			'f80',
			'f128',
			'false',
			'isize',
			'null',
			'true',
			'type',
			'undefined',
			'usize',
			'void'
		],
		tokenizer: {
			root: [
				[/\/\/.*$/, 'comment'],
				[/"/, 'string', '@stringDouble'],
				[/'([^'\\]|\\.)'/, 'string'],
				[/@[A-Za-z_]\w*/, 'annotation'],
				[/0[xX][0-9a-fA-F_]+/, 'number.hex'],
				[/0[bB][01_]+/, 'number.binary'],
				[/\b\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][\-+]?\d[\d_]*)?\b/, 'number'],
				[
					/[A-Za-z_]\w*/,
					{
						cases: {
							'@keywords': 'keyword',
							'@builtins': 'type.identifier',
							'@default': 'identifier'
						}
					}
				],
				[/[{}()[\]]/, '@brackets'],
				[/[;,.]/, 'delimiter'],
				[/[=><!~?:&|+\-*/^%@]+/, 'operator']
			],
			stringDouble: [
				[/[^\\"]+/, 'string'],
				[/\\(?:[nrt0"'\\]|x[0-9A-Fa-f]{2}|u\{[0-9A-Fa-f]+\})/, 'string.escape'],
				[/\\./, 'string.escape.invalid'],
				[/"/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const haskellKeywords = [
		'as',
		'case',
		'class',
		'data',
		'default',
		'deriving',
		'do',
		'else',
		'family',
		'forall',
		'foreign',
		'hiding',
		'if',
		'import',
		'in',
		'infix',
		'infixl',
		'infixr',
		'instance',
		'let',
		'module',
		'newtype',
		'of',
		'qualified',
		'then',
		'type',
		'where'
	];

	const haskellLanguageConfiguration = {
		comments: {
			lineComment: '--',
			blockComment: ['{-', '-}']
		},
		brackets: [
			['{', '}'],
			['[', ']'],
			['(', ')']
		],
		autoClosingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		],
		surroundingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const haskellMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.haskell',
		keywords: haskellKeywords,
		symbols: /[=><!~?:&|+\-*/^%@.$]+/,
		escapes: /\\(?:[abfnrtv"'\\&]|x[0-9A-Fa-f]+|o[0-7]+|[0-9]+)/,
		tokenizer: {
			root: [
				[/[A-Z][\w']*/, 'type.identifier'],
				[/[a-z_][\w']*/, { cases: { '@keywords': 'keyword', '@default': 'identifier' } }],
				[/--.*$/, 'comment'],
				[/{-/, 'comment', '@comment'],
				[/"/, 'string', '@string'],
				[/'([^'\\]|\\.)'/, 'string'],
				[/0[xX][0-9a-fA-F_]+/, 'number.hex'],
				[/0[oO][0-7_]+/, 'number.octal'],
				[/0[bB][01_]+/, 'number.binary'],
				[/[0-9][\d_]*(\.[\d_]+)?([eE][\-+]?[\d_]+)?/, 'number'],
				[/[{}()[\]]/, '@brackets'],
				[/[;,.]/, 'delimiter'],
				[/@symbols/, 'operator']
			],
			comment: [
				[/[^-{]+/, 'comment'],
				[/{-/, 'comment', '@push'],
				[/-}/, 'comment', '@pop'],
				[/[-{]/, 'comment']
			],
			string: [
				[/[^\\"]+/, 'string'],
				[/@escapes/, 'string.escape'],
				[/\\./, 'string.escape.invalid'],
				[/"/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const schemeLanguageConfiguration = {
		comments: {
			lineComment: ';'
		},
		brackets: [
			['(', ')'],
			['[', ']'],
			['{', '}']
		],
		autoClosingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: '"', close: '"' }
		],
		surroundingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: '"', close: '"' }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const schemeMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.scheme',
		keywords: [
			'and',
			'begin',
			'case',
			'cond',
			'define',
			'define-library',
			'define-syntax',
			'delay',
			'do',
			'else',
			'if',
			'import',
			'include',
			'lambda',
			'let',
			'let*',
			'letrec',
			'let-syntax',
			'letrec-syntax',
			'or',
			'quasiquote',
			'quote',
			'set!',
			'syntax-rules',
			'unless',
			'unquote',
			'unquote-splicing',
			'when'
		],
		tokenizer: {
			root: [
				[/;.*$/, 'comment'],
				[/"/, 'string', '@string'],
				[/#\\(?:newline|space|tab|.)/, 'string.escape'],
				[/#(?:t|f|true|false)\b/, 'keyword'],
				[/[-+]?(?:\d+\.\d+|\d+)(?:[eE][-+]?\d+)?/, 'number'],
				[/[()[\]{}]/, '@brackets'],
				[/[^\s()[\]{}";]+/, { cases: { '@keywords': 'keyword', '@default': 'identifier' } }]
			],
			string: [
				[/[^\\"]+/, 'string'],
				[/\\./, 'string.escape'],
				[/"/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const janetLanguageConfiguration = {
		comments: {
			lineComment: '#'
		},
		brackets: [
			['(', ')'],
			['[', ']'],
			['{', '}']
		],
		autoClosingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: '"', close: '"' }
		],
		surroundingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: '"', close: '"' }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const janetMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.janet',
		keywords: [
			'break',
			'def',
			'defglobal',
			'defmacro',
			'defn',
			'do',
			'each',
			'eachk',
			'fn',
			'for',
			'if',
			'import',
			'let',
			'loop',
			'macex',
			'quote',
			'try',
			'var',
			'when',
			'while'
		],
		builtins: ['file/read', 'getline', 'print', 'printf', 'scan-number', 'string/trim'],
		tokenizer: {
			root: [
				[/#!.*$/, 'comment'],
				[/#.*$/, 'comment'],
				[/@"/, 'string', '@string'],
				[/"/, 'string', '@string'],
				[/:(?:[^\s()[\]{}";]+)/, 'type.identifier'],
				[/[-+]?(?:\d+\.\d+|\d+)(?:[eE][-+]?\d+)?/, 'number'],
				[/[()[\]{}]/, '@brackets'],
				[
					/[^\s()[\]{}";]+/,
					{
						cases: {
							'@keywords': 'keyword',
							'@builtins': 'predefined',
							'@default': 'identifier'
						}
					}
				]
			],
			string: [
				[/[^\\"]+/, 'string'],
				[/\\./, 'string.escape'],
				[/"/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const juliaLanguageConfiguration = {
		comments: {
			lineComment: '#'
		},
		brackets: [
			['(', ')'],
			['[', ']'],
			['{', '}']
		],
		autoClosingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: '"', close: '"' },
			{ open: '"""', close: '"""' }
		],
		surroundingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: '"', close: '"' }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const juliaMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.julia',
		keywords: [
			'abstract',
			'baremodule',
			'begin',
			'break',
			'catch',
			'const',
			'continue',
			'do',
			'else',
			'elseif',
			'end',
			'export',
			'finally',
			'for',
			'function',
			'global',
			'if',
			'import',
			'let',
			'local',
			'macro',
			'module',
			'mutable',
			'primitive',
			'quote',
			'return',
			'struct',
			'try',
			'type',
			'using',
			'while'
		],
		builtins: [
			'eachline',
			'parse',
			'print',
			'println',
			'read',
			'readline',
			'readlines',
			'stdin'
		],
		tokenizer: {
			root: [
				[/#=.*=#/, 'comment'],
				[/#.*$/, 'comment'],
				[/"""/, 'string', '@tripleString'],
				[/"/, 'string', '@string'],
				[/:(?:[A-Za-z_]\w*)/, 'type.identifier'],
				[/[-+]?(?:\d+\.\d*|\.\d+|\d+)(?:[eEfF][-+]?\d+)?/, 'number'],
				[/[()[\]{}]/, '@brackets'],
				[
					/[A-Za-z_]\w*!?/,
					{
						cases: {
							'@keywords': 'keyword',
							'@builtins': 'predefined',
							'@default': 'identifier'
						}
					}
				]
			],
			string: [
				[/[^\\"]+/, 'string'],
				[/\\./, 'string.escape'],
				[/"/, 'string', '@pop']
			],
			tripleString: [
				[/[^"]+/, 'string'],
				[/"""/, 'string', '@pop'],
				[/"/, 'string']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const nimLanguageConfiguration = {
		comments: {
			lineComment: '#'
		},
		brackets: [
			['(', ')'],
			['[', ']'],
			['{', '}']
		],
		autoClosingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: '"', close: '"' },
			{ open: '"""', close: '"""' }
		],
		surroundingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: '"', close: '"' }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const nimMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.nim',
		keywords: [
			'addr',
			'and',
			'as',
			'asm',
			'bind',
			'block',
			'break',
			'case',
			'cast',
			'concept',
			'const',
			'continue',
			'converter',
			'defer',
			'discard',
			'distinct',
			'do',
			'elif',
			'else',
			'end',
			'enum',
			'except',
			'export',
			'finally',
			'for',
			'from',
			'func',
			'if',
			'import',
			'in',
			'include',
			'interface',
			'is',
			'isnot',
			'iterator',
			'let',
			'macro',
			'method',
			'mixin',
			'not',
			'notin',
			'object',
			'of',
			'or',
			'out',
			'proc',
			'ptr',
			'raise',
			'ref',
			'return',
			'static',
			'template',
			'try',
			'tuple',
			'type',
			'using',
			'var',
			'when',
			'while',
			'xor',
			'yield'
		],
		builtins: ['echo', 'parseInt', 'readAll', 'readLine', 'stdin', 'stdout', 'stderr'],
		tokenizer: {
			root: [
				[/#.*$/, 'comment'],
				[/"""/, 'string', '@tripleString'],
				[/"/, 'string', '@string'],
				[/\b(?:true|false|nil)\b/, 'constant'],
				[/[-+]?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][-+]?\d+)?/, 'number'],
				[/[()[\]{}]/, '@brackets'],
				[
					/[A-Za-z_]\w*\*?/,
					{
						cases: {
							'@keywords': 'keyword',
							'@builtins': 'predefined',
							'@default': 'identifier'
						}
					}
				]
			],
			string: [
				[/[^\\"]+/, 'string'],
				[/\\./, 'string.escape'],
				[/"/, 'string', '@pop']
			],
			tripleString: [
				[/[^"]+/, 'string'],
				[/"""/, 'string', '@pop'],
				[/"/, 'string']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const watLanguageConfiguration = {
		comments: {
			lineComment: ';;'
		},
		brackets: [
			['(', ')'],
			['[', ']']
		],
		autoClosingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '"', close: '"' }
		],
		surroundingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '"', close: '"' }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const watMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.wat',
		keywords: [
			'array',
			'block',
			'br',
			'br_if',
			'call',
			'data',
			'elem',
			'else',
			'end',
			'export',
			'func',
			'global',
			'if',
			'import',
			'local',
			'local.get',
			'local.set',
			'local.tee',
			'memory',
			'module',
			'mut',
			'param',
			'result',
			'return',
			'start',
			'table',
			'then',
			'type'
		],
		tokenizer: {
			root: [
				[/;;.*$/, 'comment'],
				[/\(;/, 'comment', '@comment'],
				[/"/, 'string', '@string'],
				[/\$[A-Za-z0-9_!#$%&'*+\-./:<=>?@\\^`|~]+/, 'variable'],
				[/(?:i32|i64|f32|f64)\.[A-Za-z0-9_.]+/, 'keyword'],
				[/[-+]?(?:0x[0-9A-Fa-f_]+|\d[\d_]*)(?:\.\d[\d_]*)?/, 'number'],
				[/[()[\]]/, '@brackets'],
				[
					/[A-Za-z_][\w.:-]*/,
					{ cases: { '@keywords': 'keyword', '@default': 'identifier' } }
				]
			],
			comment: [
				[/[^(;]+/, 'comment'],
				[/\(;/, 'comment', '@push'],
				[/;\)/, 'comment', '@pop'],
				[/[(;]/, 'comment']
			],
			string: [
				[/[^\\"]+/, 'string'],
				[/\\[0-9A-Fa-f]{2}/, 'string.escape'],
				[/\\./, 'string.escape'],
				[/"/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const wasmLanguageConfiguration = {
		comments: {
			lineComment: '#'
		}
	} satisfies monaco.languages.LanguageConfiguration;

	const wasmMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.wasm',
		tokenizer: {
			root: [
				[/#.*$/, 'comment'],
				[/^data:[^,]+,/, 'keyword'],
				[/^(?:base64|wasm):/i, 'keyword'],
				[/0x[0-9A-Fa-f]+/, 'number.hex'],
				[/[0-9A-Fa-f]{2,}/, 'number.hex'],
				[/[A-Za-z0-9+/=_-]+/, 'string']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const luaLanguageConfiguration = {
		comments: {
			lineComment: '--',
			blockComment: ['--[[', ']]']
		},
		brackets: [
			['{', '}'],
			['[', ']'],
			['(', ')']
		],
		autoClosingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		],
		surroundingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const luaMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.lua',
		keywords: [
			'and',
			'break',
			'do',
			'else',
			'elseif',
			'end',
			'false',
			'for',
			'function',
			'goto',
			'if',
			'in',
			'local',
			'nil',
			'not',
			'or',
			'repeat',
			'return',
			'then',
			'true',
			'until',
			'while'
		],
		builtins: [
			'arg',
			'assert',
			'error',
			'ipairs',
			'io',
			'math',
			'next',
			'os',
			'pairs',
			'pcall',
			'print',
			'select',
			'string',
			'table',
			'tonumber',
			'tostring',
			'type',
			'xpcall'
		],
		tokenizer: {
			root: [
				[/--\[\[/, 'comment', '@comment'],
				[/--.*$/, 'comment'],
				[/"([^"\\]|\\.)*$/, 'string.invalid'],
				[/'([^'\\]|\\.)*$/, 'string.invalid'],
				[/"/, 'string', '@stringDouble'],
				[/'/, 'string', '@stringSingle'],
				[/\b\d+(?:\.\d+)?(?:e[-+]?\d+)?\b/i, 'number'],
				[
					/[A-Za-z_]\w*/,
					{
						cases: {
							'@keywords': 'keyword',
							'@builtins': 'type.identifier',
							'@default': 'identifier'
						}
					}
				],
				[/[{}()[\]]/, '@brackets']
			],
			comment: [
				[/[^\]]+/, 'comment'],
				[/\]\]/, 'comment', '@pop'],
				[/./, 'comment']
			],
			stringDouble: [
				[/[^\\"]+/, 'string'],
				[/\\./, 'string.escape'],
				[/"/, 'string', '@pop']
			],
			stringSingle: [
				[/[^\\']+/, 'string'],
				[/\\./, 'string.escape'],
				[/'/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const octaveLanguageConfiguration = {
		comments: {
			lineComment: '%',
			blockComment: ['%{', '%}']
		},
		brackets: [
			['{', '}'],
			['[', ']'],
			['(', ')']
		],
		autoClosingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		],
		surroundingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const octaveMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.octave',
		keywords: [
			'break',
			'case',
			'catch',
			'classdef',
			'continue',
			'do',
			'else',
			'elseif',
			'end',
			'end_try_catch',
			'end_unwind_protect',
			'endclassdef',
			'endenumeration',
			'endevents',
			'endfor',
			'endfunction',
			'endif',
			'endmethods',
			'endparfor',
			'endproperties',
			'endswitch',
			'endwhile',
			'enumeration',
			'events',
			'for',
			'function',
			'global',
			'if',
			'methods',
			'otherwise',
			'parfor',
			'persistent',
			'properties',
			'return',
			'switch',
			'try',
			'until',
			'unwind_protect',
			'unwind_protect_cleanup',
			'while'
		],
		builtins: [
			'argv',
			'disp',
			'fgetl',
			'fprintf',
			'input',
			'isnan',
			'length',
			'printf',
			'size',
			'stdin',
			'str2double',
			'strtrim'
		],
		tokenizer: {
			root: [
				[/%\{/, 'comment', '@blockComment'],
				[/%.*/, 'comment'],
				[/"([^"\\]|\\.)*$/, 'string.invalid'],
				[/'([^'\\]|\\.)*$/, 'string.invalid'],
				[/"/, 'string', '@stringDouble'],
				[/'/, 'string', '@stringSingle'],
				[/\b\d+(?:\.\d+)?(?:[eE][-+]?\d+)?[ij]?\b/, 'number'],
				[/\b(?:Inf|NaN|true|false)\b/, 'constant'],
				[
					/[A-Za-z_]\w*/,
					{
						cases: {
							'@keywords': 'keyword',
							'@builtins': 'type.identifier',
							'@default': 'identifier'
						}
					}
				],
				[/[{}()[\]]/, '@brackets'],
				[/[;,.]/, 'delimiter'],
				[/[=><!~?:&|+\-*/\\^@]+/, 'operator']
			],
			blockComment: [
				[/%\}/, 'comment', '@pop'],
				[/[^%]+/, 'comment'],
				[/./, 'comment']
			],
			stringDouble: [
				[/[^\\"]+/, 'string'],
				[/\\./, 'string.escape'],
				[/"/, 'string', '@pop']
			],
			stringSingle: [
				[/[^\\']+/, 'string'],
				[/''/, 'string.escape'],
				[/\\./, 'string.escape'],
				[/'/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const erlangLanguageConfiguration = {
		comments: {
			lineComment: '%'
		},
		brackets: [
			['{', '}'],
			['[', ']'],
			['(', ')']
		],
		autoClosingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		],
		surroundingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const erlangMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.erlang',
		keywords: [
			'after',
			'and',
			'andalso',
			'band',
			'begin',
			'bnot',
			'bor',
			'bsl',
			'bsr',
			'bxor',
			'case',
			'catch',
			'cond',
			'div',
			'end',
			'fun',
			'if',
			'let',
			'not',
			'of',
			'or',
			'orelse',
			'query',
			'receive',
			'rem',
			'try',
			'when',
			'xor'
		],
		attributes: ['module', 'export', 'import', 'define', 'include', 'include_lib', 'record'],
		builtins: ['erlang', 'io', 'lists', 'maps', 'string', 'timer'],
		tokenizer: {
			root: [
				[/%.*$/, 'comment'],
				[/"([^"\\]|\\.)*$/, 'string.invalid'],
				[/"/, 'string', '@stringDouble'],
				[/'([^'\\]|\\.)*$/, 'string.invalid'],
				[/'/, 'string', '@quotedAtom'],
				[/\?[A-Za-z_]\w*/, 'variable.predefined'],
				[/-[a-z][A-Za-z0-9_@]*(?=\s*\()/, 'keyword'],
				[/\b\d+#[0-9A-Za-z]+\b/, 'number'],
				[/\b\d+(?:\.\d+)?(?:[eE][-+]?\d+)?\b/, 'number'],
				[
					/[a-z][A-Za-z0-9_@]*/,
					{
						cases: {
							'@keywords': 'keyword',
							'@attributes': 'keyword',
							'@builtins': 'type.identifier',
							'@default': 'identifier'
						}
					}
				],
				[/[A-Z_][A-Za-z0-9_@]*/, 'variable'],
				[/[{}()[\]]/, '@brackets'],
				[/[;,.]/, 'delimiter'],
				[/[=><!:+\-*/\\|&]+/, 'operator']
			],
			stringDouble: [
				[/[^\\"]+/, 'string'],
				[/\\./, 'string.escape'],
				[/"/, 'string', '@pop']
			],
			quotedAtom: [
				[/[^\\']+/, 'string'],
				[/\\./, 'string.escape'],
				[/'/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const prologLanguageConfiguration = {
		comments: {
			lineComment: '%',
			blockComment: ['/*', '*/']
		},
		brackets: [
			['[', ']'],
			['(', ')'],
			['{', '}']
		],
		autoClosingPairs: [
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '{', close: '}' },
			{ open: "'", close: "'" },
			{ open: '"', close: '"' }
		],
		surroundingPairs: [
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '{', close: '}' },
			{ open: "'", close: "'" },
			{ open: '"', close: '"' }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const prologMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.prolog',
		keywords: ['is', 'mod', 'not', 'true', 'fail', 'repeat', 'once'],
		builtins: [
			'format',
			'read',
			'read_line_to_string',
			'read_line_to_codes',
			'use_module',
			'write',
			'writeln'
		],
		tokenizer: {
			root: [
				[/%.*$/, 'comment'],
				[/\/\*/, 'comment', '@comment'],
				[/:-/, 'keyword'],
				[/[A-Z_][A-Za-z0-9_]*/, 'variable'],
				[
					/[a-z][A-Za-z0-9_]*/,
					{
						cases: {
							'@keywords': 'keyword',
							'@builtins': 'type.identifier',
							'@default': 'identifier'
						}
					}
				],
				[/\b\d+(?:\.\d+)?\b/, 'number'],
				[/'/, 'string', '@singleString'],
				[/"/, 'string', '@doubleString'],
				[/[{}()[\]]/, '@brackets'],
				[/[;,.]/, 'delimiter'],
				[/[=><!:+\-*/\\|&]+/, 'operator']
			],
			comment: [
				[/[^*/]+/, 'comment'],
				[/\/\*/, 'comment', '@push'],
				[/\*\//, 'comment', '@pop'],
				[/[*/]/, 'comment']
			],
			singleString: [
				[/[^\\']+/, 'string'],
				[/\\./, 'string.escape'],
				[/'/, 'string', '@pop']
			],
			doubleString: [
				[/[^\\"]+/, 'string'],
				[/\\./, 'string.escape'],
				[/"/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const gleamLanguageConfiguration = {
		comments: {
			lineComment: '//'
		},
		brackets: [
			['{', '}'],
			['[', ']'],
			['(', ')']
		],
		autoClosingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' }
		],
		surroundingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const gleamMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.gleam',
		keywords: [
			'as',
			'assert',
			'case',
			'const',
			'external',
			'fn',
			'if',
			'import',
			'let',
			'opaque',
			'pub',
			'todo',
			'type',
			'use'
		],
		constants: ['True', 'False', 'Nil', 'Ok', 'Error'],
		tokenizer: {
			root: [
				[/\/\/.*$/, 'comment'],
				[/"([^"\\]|\\.)*$/, 'string.invalid'],
				[/"/, 'string', '@string'],
				[/\b\d+(?:\.\d+)?\b/, 'number'],
				[
					/[A-Z][A-Za-z0-9_]*/,
					{ cases: { '@constants': 'constant', '@default': 'type.identifier' } }
				],
				[
					/[a-z_][A-Za-z0-9_]*/,
					{ cases: { '@keywords': 'keyword', '@default': 'identifier' } }
				],
				[/[{}()[\]]/, '@brackets'],
				[/[;,.]/, 'delimiter'],
				[/[=><!:+\-*/\\|&]+/, 'operator']
			],
			string: [
				[/[^\\"]+/, 'string'],
				[/\\./, 'string.escape'],
				[/"/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const awkLanguageConfiguration = {
		comments: {
			lineComment: '#'
		},
		brackets: [
			['{', '}'],
			['[', ']'],
			['(', ')']
		],
		autoClosingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: '/', close: '/' }
		],
		surroundingPairs: [
			{ open: '{', close: '}' },
			{ open: '[', close: ']' },
			{ open: '(', close: ')' },
			{ open: '"', close: '"' },
			{ open: '/', close: '/' }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const awkMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.awk',
		keywords: [
			'BEGIN',
			'END',
			'BEGINFILE',
			'ENDFILE',
			'break',
			'continue',
			'delete',
			'do',
			'else',
			'exit',
			'for',
			'function',
			'if',
			'in',
			'next',
			'nextfile',
			'print',
			'printf',
			'return',
			'while'
		],
		builtins: [
			'atan2',
			'close',
			'cos',
			'exp',
			'fflush',
			'gsub',
			'index',
			'int',
			'length',
			'log',
			'match',
			'rand',
			'sin',
			'split',
			'sprintf',
			'sqrt',
			'srand',
			'sub',
			'substr',
			'system',
			'tolower',
			'toupper'
		],
		variables: [
			'ARGC',
			'ARGV',
			'CONVFMT',
			'ENVIRON',
			'FILENAME',
			'FNR',
			'FS',
			'NF',
			'NR',
			'OFMT',
			'OFS',
			'ORS',
			'RLENGTH',
			'RS',
			'RSTART',
			'SUBSEP'
		],
		tokenizer: {
			root: [
				[/#.*$/, 'comment'],
				[/"([^"\\]|\\.)*$/, 'string.invalid'],
				[/"/, 'string', '@string'],
				[/\/([^\\/]|\\.)+\/[a-zA-Z]*/, 'regexp'],
				[/\$[0-9]+/, 'variable.predefined'],
				[/[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/, 'number'],
				[
					/[A-Za-z_][\w]*/,
					{
						cases: {
							'@keywords': 'keyword',
							'@builtins': 'predefined',
							'@variables': 'variable.predefined',
							'@default': 'identifier'
						}
					}
				],
				[/[{}()[\]]/, '@brackets'],
				[/[;,.]/, 'delimiter'],
				[/[=><!~?:+\-*/%^|&]+/, 'operator']
			],
			string: [
				[/[^\\"]+/, 'string'],
				[/\\./, 'string.escape'],
				[/"/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const forthLanguageConfiguration = {
		comments: {
			lineComment: '\\'
		},
		brackets: [['(', ')']],
		autoClosingPairs: [
			{ open: '(', close: ')' },
			{ open: '"', close: '"' }
		],
		surroundingPairs: [
			{ open: '(', close: ')' },
			{ open: '"', close: '"' }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const forthMonarchTokens = {
		defaultToken: '',
		ignoreCase: true,
		tokenPostfix: '.forth',
		keywords: [
			':',
			';',
			'begin',
			'until',
			'while',
			'repeat',
			'if',
			'else',
			'then',
			'do',
			'loop',
			'constant',
			'variable',
			'create',
			'does>',
			'immediate',
			'recurse'
		],
		builtins: [
			'accept',
			'cr',
			'drop',
			'dup',
			'emit',
			'key',
			'over',
			'refill',
			'rot',
			'swap',
			'tuck',
			'type',
			'words'
		],
		operators: [
			'+',
			'-',
			'*',
			'/',
			'/mod',
			'<',
			'<=',
			'=',
			'<>',
			'>',
			'>=',
			'and',
			'invert',
			'mod',
			'or',
			'xor'
		],
		tokenizer: {
			root: [
				[/\\.*$/, 'comment'],
				[/\([^)]*\)/, 'comment'],
				[/\."/, 'keyword', '@string'],
				[/S"/, 'keyword', '@string'],
				[/[-+]?\d+/, 'number'],
				[
					/[^\s()[\]"\\]+/,
					{
						cases: {
							'@keywords': 'keyword',
							'@builtins': 'type.identifier',
							'@operators': 'operator',
							'@default': 'identifier'
						}
					}
				],
				[/[()[\]]/, '@brackets']
			],
			string: [
				[/[^\\"]+/, 'string'],
				[/\\./, 'string.escape'],
				[/"/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const jLanguageConfiguration = {
		comments: {
			lineComment: 'NB.'
		},
		brackets: [
			['(', ')'],
			['[', ']'],
			['{', '}']
		],
		autoClosingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: "'", close: "'" },
			{ open: '"', close: '"' }
		],
		surroundingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: "'", close: "'" },
			{ open: '"', close: '"' }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const jMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.j',
		keywords: [
			'assert.',
			'break.',
			'case.',
			'catch.',
			'do.',
			'else.',
			'elseif.',
			'end.',
			'for.',
			'if.',
			'return.',
			'select.',
			'throw.',
			'try.',
			'while.'
		],
		builtins: ['cocurrent', 'coinsert', 'coname', 'load', 'require', 'smoutput'],
		tokenizer: {
			root: [
				[/NB\..*$/, 'comment'],
				[/'/, 'string', '@string'],
				[/\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
				[
					/[A-Za-z_][A-Za-z0-9_]*(?:\.)?/,
					{
						cases: {
							'@keywords': 'keyword',
							'@builtins': 'type.identifier',
							'@default': 'identifier'
						}
					}
				],
				[/[(){}[\]]/, '@brackets'],
				[/[=:+\-*/%<>^$~|,;#.?!@&`\\]+/, 'operator']
			],
			string: [
				[/[^']+/, 'string'],
				[/''/, 'string.escape'],
				[/'/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const bqnLanguageConfiguration = {
		comments: {
			lineComment: '#'
		},
		brackets: [
			['(', ')'],
			['[', ']'],
			['{', '}'],
			['⟨', '⟩']
		],
		autoClosingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: '⟨', close: '⟩' },
			{ open: '"', close: '"' }
		],
		surroundingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: '⟨', close: '⟩' },
			{ open: '"', close: '"' }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const bqnMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.bqn',
		builtins: [
			'•BQN',
			'•Fmt',
			'•GetLine',
			'•Out',
			'•ParseFloat',
			'•Repr',
			'•Show',
			'•ToUTF8',
			'•term.OutRaw'
		],
		systemVariables: ['𝕩', '𝕨', '𝕊', '𝕤', '𝔽', '𝔾'],
		tokenizer: {
			root: [
				[/#.*$/, 'comment'],
				[/"([^"\\]|\\.)*$/, 'string.invalid'],
				[/"/, 'string', '@string'],
				[/¯?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
				[
					/•[A-Za-z._][A-Za-z0-9._]*/,
					{
						cases: {
							'@builtins': 'type.identifier',
							'@default': 'predefined'
						}
					}
				],
				[
					/[𝕩𝕨𝕊𝕤𝔽𝔾]/,
					{
						cases: {
							'@systemVariables': 'variable.predefined',
							'@default': 'identifier'
						}
					}
				],
				[/[A-Za-z_][A-Za-z0-9_]*/, 'identifier'],
				[/[(){}[\]⟨⟩]/, '@brackets'],
				[/[⋄,;]/, 'delimiter'],
				[
					/[-+×÷⋆√⌊⌈|¬∧∨<>≠=≤≥≡≢⊣⊢⥊∾≍⋈↑↓↕«»⌽⍉\/⍋⍒⊏⊑⊐⊒∊⍷⊔!˙˜˘¨⌜⁼´˝`∘○⊸⟜⌾⊘◶⎉⚇⍟⎊←↩?:]+/,
					'operator'
				]
			],
			string: [
				[/[^\\"]+/, 'string'],
				[/\\./, 'string.escape'],
				[/"/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const fortranLanguageConfiguration = {
		comments: {
			lineComment: '!'
		},
		brackets: [
			['(', ')'],
			['[', ']']
		],
		autoClosingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		],
		surroundingPairs: [
			{ open: '(', close: ')' },
			{ open: '[', close: ']' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const fortranMonarchTokens = {
		ignoreCase: true,
		keywords: [
			'allocate',
			'call',
			'case',
			'character',
			'contains',
			'deallocate',
			'do',
			'else',
			'elsewhere',
			'end',
			'enddo',
			'endif',
			'function',
			'if',
			'implicit',
			'integer',
			'interface',
			'logical',
			'module',
			'none',
			'parameter',
			'print',
			'program',
			'real',
			'return',
			'select',
			'stop',
			'subroutine',
			'then',
			'type',
			'use',
			'where',
			'while'
		],
		tokenizer: {
			root: [
				[/!.*$/, 'comment'],
				[/"/, 'string', '@doubleQuotedString'],
				[/'/, 'string', '@singleQuotedString'],
				[/\b\d+(?:\.\d+)?(?:[eEdD][+-]?\d+)?\b/, 'number'],
				[
					/[A-Za-z_][A-Za-z0-9_]*/,
					{
						cases: {
							'@keywords': 'keyword',
							'@default': 'identifier'
						}
					}
				],
				[/[()[\]]/, '@brackets'],
				[/[,:;%]/, 'delimiter'],
				[/[=><+\-*/]+/, 'operator']
			],
			doubleQuotedString: [
				[/[^"\n]+/, 'string'],
				[/""/, 'string.escape'],
				[/"/, 'string', '@pop']
			],
			singleQuotedString: [
				[/[^'\n]+/, 'string'],
				[/''/, 'string.escape'],
				[/'/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const cobolLanguageConfiguration = {
		comments: {
			lineComment: '*>'
		},
		autoClosingPairs: [
			{ open: '"', close: '"' },
			{ open: "'", close: "'" },
			{ open: '(', close: ')' }
		],
		surroundingPairs: [
			{ open: '"', close: '"' },
			{ open: "'", close: "'" },
			{ open: '(', close: ')' }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const cobolMonarchTokens = {
		ignoreCase: true,
		keywords: [
			'accept',
			'add',
			'call',
			'compute',
			'configuration',
			'data',
			'display',
			'divide',
			'division',
			'else',
			'end-add',
			'end-if',
			'end-perform',
			'environment',
			'evaluate',
			'function',
			'identification',
			'if',
			'move',
			'multiply',
			'perform',
			'procedure',
			'program-id',
			'section',
			'stop',
			'subtract',
			'then',
			'until',
			'varying',
			'working-storage'
		],
		typeKeywords: [
			'binary',
			'comp',
			'comp-3',
			'occurs',
			'pic',
			'picture',
			'redefines',
			'usage'
		],
		tokenizer: {
			root: [
				[/\*>.*$/, 'comment'],
				[/"/, 'string', '@doubleQuotedString'],
				[/'/, 'string', '@singleQuotedString'],
				[/\b\d+(?:\.\d+)?\b/, 'number'],
				[
					/[A-Za-z][A-Za-z0-9-]*/,
					{
						cases: {
							'@keywords': 'keyword',
							'@typeKeywords': 'type',
							'@default': 'identifier'
						}
					}
				],
				[/[().,:]/, 'delimiter'],
				[/[=><+\-*/]+/, 'operator']
			],
			doubleQuotedString: [
				[/[^"\n]+/, 'string'],
				[/""/, 'string.escape'],
				[/"/, 'string', '@pop']
			],
			singleQuotedString: [
				[/[^'\n]+/, 'string'],
				[/''/, 'string.escape'],
				[/'/, 'string', '@pop']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	const tomlLanguageConfiguration = {
		comments: {
			lineComment: '#'
		},
		brackets: [
			['[', ']'],
			['{', '}']
		],
		autoClosingPairs: [
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		],
		surroundingPairs: [
			{ open: '[', close: ']' },
			{ open: '{', close: '}' },
			{ open: '"', close: '"' },
			{ open: "'", close: "'" }
		]
	} satisfies monaco.languages.LanguageConfiguration;

	const tomlMonarchTokens = {
		defaultToken: '',
		tokenPostfix: '.toml',
		tokenizer: {
			root: [
				[/#.*$/, 'comment'],
				[/^\s*\[[^\]]+\]/, 'type.identifier'],
				[/[A-Za-z0-9_-]+(?=\s*=)/, 'attribute.name'],
				[/"([^"\\]|\\.)*$/, 'string.invalid'],
				[/"([^"\\]|\\.)*"/, 'string'],
				[/'[^']*'/, 'string'],
				[/\b(?:true|false)\b/, 'keyword'],
				[/\b\d{4}-\d{2}-\d{2}(?:[Tt ][0-9:.+-Zz]+)?\b/, 'number'],
				[/[-+]?\b\d+(?:\.\d+)?(?:[eE][-+]?\d+)?\b/, 'number'],
				[/[=,.]/, 'delimiter'],
				[/[\[\]{}]/, '@brackets']
			]
		}
	} satisfies monaco.languages.IMonarchLanguage;

	export const editorValue = () => editor?.getValue() || '';

	let clangdStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let pythonLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let javaLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let dotnetLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let elixirLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let erlangLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let gleamLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let phpLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let forthLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let c3LspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let vLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let dLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let lean4LspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let tclLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let pascalLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let goLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let rustLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let typescriptLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let assemblyScriptLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let watLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let wasmLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let zigLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let luaLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let fennelLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let grainLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let rescriptLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let janetLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let lispLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let ocamlLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let haskellLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let fortranLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let graphqlLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let duckdbLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let nimLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let sqlLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let postgresqlLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let bashLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let cobolLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let prologLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let rubyLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let rLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let octaveLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let awkLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let perlLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let documentLspStatus = $state<LanguageServerStatus>({ state: 'disabled' });
	let model = $state<monaco.editor.ITextModel | undefined>();
	let debugView = $state<MonacoDebugView | null>(null);
	interface Props {
		binary?: boolean;
		compact?: boolean;
		dark?: boolean;
		editor: monaco.editor.IStandaloneCodeEditor | null;
		language: any;
		lspLanguage?: string;
		filePath?: string;
		workspacePaths?: readonly string[];
		onOpenFile?: (path: string) => void;
		projectHistory?: ProjectModelHistories;
		value?: string;
		onChange?: (value: string, edit?: DocumentEdit) => void;
		rustTargetTriple?: RustTargetTriple;
		goTarget?: GoTarget;
		lspEnabled?: boolean;
		javaLspEnabled?: boolean;
		javaLspRuntime?: JavaLspRuntimeConfig;
		javaLspWorkspaceFiles?: ReadonlyArray<{ path: string; content: string }>;
		clangdEnabled?: boolean;
		clangdWorkspaceFiles?: ReadonlyArray<{ path: string; content: string }>;
		clangdBaseUrl?: string;
		clangdRuntimeAssets?: PlaygroundRuntimeAssets;
		clangdCppVersion?: string;
		clangdCVersion?: string;
		diagnosticCompileArgs?: string[];
		clangdSourceLanguage?: 'C' | 'CPP' | 'OBJC' | 'OBJCXX';
		dotnetLspEnabled?: boolean;
		dotnetLspModuleUrl?: string;
		elixirLspEnabled?: boolean;
		elixirLspBundleUrl?: string;
		elixirLspWorkerUrl?: string;
		elixirLspIntegrity?: ElixirRuntimeAssetReceipts;
		erlangLspEnabled?: boolean;
		erlangLspBundleUrl?: string;
		erlangLspWorkerUrl?: string;
		erlangLspIntegrity?: ElixirRuntimeAssetReceipts;
		gleamLspEnabled?: boolean;
		phpLspEnabled?: boolean;
		phpLspWasmUrl?: string;
		forthLspEnabled?: boolean;
		forthLspWasmUrl?: string;
		c3LspEnabled?: boolean;
		c3LspBaseUrl?: string;
		vLspEnabled?: boolean;
		vLspBaseUrl?: string;
		gleamLspBaseUrl?: string;
		gleamLspManifestUrl?: string;
		gleamLspManifestFingerprint?: string;
		dLspEnabled?: boolean;
		dLspModuleUrl?: string;
		dLspManifestUrl?: string;
		dLspIntegrity?: DOuterAssetReceipts;
		lean4LspEnabled?: boolean;
		lean4LspBaseUrl?: string;
		tclLspEnabled?: boolean;
		tclLspBaseUrl?: string;
		tclLspWorkerUrl?: string;
		pascalLspEnabled?: boolean;
		pascalLspRuntime?: PascalLspRuntimeConfig;
		goLspEnabled?: boolean;
		goLspCompilerUrl?: string;
		goLspManifestUrl?: string;
		/** Distribution root of the bundled runtime asset lock, for persistent LSP assets. */
		lspAssetRootUrl?: string;
		rustLspEnabled?: boolean;
		rustLspCompilerUrl?: string;
		typescriptLspLibUrl?: string;
		diagnosticsPaused?: boolean;
		projectLspFiles?: readonly { path: string; content: string }[];
		ocamlBackend?: 'js' | 'wasm';
		ocamlWasmBinaryenMode?: 'fast' | 'full';
		zigLspEnabled?: boolean;
		zigLspCompilerUrl?: string;
		zigLspStdlibUrl?: string;
		luaLspEnabled?: boolean;
		luaLspModuleUrl?: string;
		janetLspEnabled?: boolean;
		janetLspRuntime?: JanetLspRuntimeConfig;
		lispLspEnabled?: boolean;
		lispLspModuleUrl?: string;
		lispLspManifestUrl?: string;
		lispLspManifestFingerprint?: string;
		ocamlLspEnabled?: boolean;
		ocamlLspModuleUrl?: string;
		ocamlLspManifestUrl?: string;
		haskellLspEnabled?: boolean;
		haskellLspModuleUrl?: string;
		haskellLspRootfsUrl?: string;
		haskellLspBsdtarUrl?: string;
		haskellLspIntegrity?: HaskellRuntimeAssetReceipts;
		fortranLspAnalyzerUrl?: string;
		assemblyScriptLspModuleUrl?: string;
		graphqlLspWorkspaceFiles?: ReadonlyArray<{ path: string; content: string }>;
		duckDbLspModuleUrl?: string;
		cobolLspEnabled?: boolean;
		cobolLspBaseUrl?: string;
		cobolLspWorkspaceFiles?: Array<{ path: string; content: string }>;
		nimLspEnabled?: boolean;
		nimLspBaseUrl?: string;
		nimLspWorkspaceFiles?: Array<{ path: string; content: string }>;
		sqlLspEnabled?: boolean;
		sqlLspModuleUrl?: string;
		sqlLspWorkspaceFiles?: SqlWorkerOptions['workspaceFiles'];
		postgresqlLspEnabled?: boolean;
		postgresqlLspModuleUrl?: string;
		bashLspEnabled?: boolean;
		bashLspModuleUrl?: string;
		bashLspFiles?: Readonly<Record<string, string>>;
		prologLspEnabled?: boolean;
		prologLspBaseUrl?: string;
		prologLspWorkerUrl?: string;
		rubyLspEnabled?: boolean;
		rubyLspRuntime?: RubyLspRuntimeConfig;
		rLspEnabled?: boolean;
		rLspBaseUrl?: string;
		octaveLspEnabled?: boolean;
		octaveLspBaseUrl?: string;
		octaveLspWorkerUrl?: string;
		octaveLspManifestUrl?: string;
		awkLspEnabled?: boolean;
		awkLspBaseUrl?: string;
		awkLspWorkerUrl?: string;
		perlLspEnabled?: boolean;
		perlLspRuntime?: PerlLspRuntimeConfig;
		fennelLspBaseUrl?: string;
		pythonLspBaseUrl?: string;
		grainLspBaseUrl?: string;
		grainLspWorkspaceFiles?: ReadonlyArray<{ path: string; content: string }>;
		rescriptLspBaseUrl?: string;
		rescriptLspWorkspaceFiles?: ReadonlyArray<{ path: string; content: string }>;
		breakpoints?: number[];
		debugLocals?: DebugVariable[];
		debugLanguage?: DebugLanguageAdapter | null;
		compilerDiagnostics?: CompilerDiagnostic[];
		pausedLine?: number | null;
		operatorRange?: { start: number; end: number } | null;
		lspStatus?: MonacoLspStatusView | null;
		onCursorLineChange?: (line: number | null) => void;
		onRunToCursor?: (line: number | null) => void;
		onAddWatch?: (expression: string) => void;
		onEditBreakpoint?: (line: number) => void;
		debugHoverOptions?: MonacoDebugHoverOptions;
		debugHoverEnabled?: boolean;
		debugStopKey?: string | number | null;
		onBreakpointsChange?: (lines: number[]) => void;
	}

	let {
		binary = false,
		compact = false,
		dark = false,
		editor = $bindable(),
		language,
		lspLanguage,
		filePath,
		workspacePaths,
		onOpenFile,
		projectHistory,
		value,
		onChange,
		rustTargetTriple = 'wasm32-wasip1',
		goTarget = 'wasip1/wasm',
		lspEnabled = false,
		javaLspEnabled = false,
		javaLspRuntime,
		javaLspWorkspaceFiles = [],
		clangdEnabled = false,
		clangdWorkspaceFiles = [],
		clangdBaseUrl,
		clangdRuntimeAssets,
		clangdCppVersion,
		clangdCVersion,
		diagnosticCompileArgs = [],
		clangdSourceLanguage,
		dotnetLspEnabled = false,
		dotnetLspModuleUrl,
		elixirLspEnabled = false,
		elixirLspBundleUrl,
		elixirLspWorkerUrl,
		elixirLspIntegrity = WASM_ELIXIR_ASSET_RECEIPTS,
		erlangLspEnabled = false,
		erlangLspBundleUrl,
		erlangLspWorkerUrl,
		erlangLspIntegrity = WASM_ELIXIR_ASSET_RECEIPTS,
		gleamLspEnabled = false,
		phpLspEnabled = false,
		phpLspWasmUrl,
		forthLspEnabled = false,
		forthLspWasmUrl,
		c3LspEnabled = false,
		c3LspBaseUrl,
		vLspEnabled = false,
		vLspBaseUrl,
		gleamLspBaseUrl,
		gleamLspManifestUrl,
		gleamLspManifestFingerprint,
		dLspEnabled = false,
		dLspModuleUrl,
		dLspManifestUrl,
		dLspIntegrity = WASM_D_OUTER_ASSET_RECEIPTS,
		lean4LspEnabled = false,
		lean4LspBaseUrl,
		tclLspEnabled = false,
		tclLspBaseUrl,
		tclLspWorkerUrl,
		pascalLspEnabled = false,
		pascalLspRuntime,
		goLspEnabled = false,
		goLspCompilerUrl,
		goLspManifestUrl,
		lspAssetRootUrl,
		rustLspEnabled = false,
		rustLspCompilerUrl,
		typescriptLspLibUrl,
		diagnosticsPaused = false,
		projectLspFiles = [],
		ocamlBackend = 'js',
		ocamlWasmBinaryenMode = 'fast',
		zigLspEnabled = false,
		zigLspCompilerUrl,
		zigLspStdlibUrl,
		luaLspEnabled = false,
		luaLspModuleUrl,
		janetLspEnabled = false,
		janetLspRuntime,
		lispLspEnabled = false,
		lispLspModuleUrl,
		lispLspManifestUrl,
		lispLspManifestFingerprint,
		ocamlLspEnabled = false,
		ocamlLspModuleUrl,
		ocamlLspManifestUrl,
		haskellLspEnabled = false,
		haskellLspModuleUrl,
		haskellLspRootfsUrl,
		haskellLspBsdtarUrl,
		haskellLspIntegrity,
		fortranLspAnalyzerUrl,
		assemblyScriptLspModuleUrl,
		graphqlLspWorkspaceFiles,
		duckDbLspModuleUrl,
		cobolLspEnabled = false,
		cobolLspBaseUrl,
		cobolLspWorkspaceFiles,
		nimLspEnabled = false,
		nimLspBaseUrl,
		nimLspWorkspaceFiles,
		sqlLspEnabled = false,
		sqlLspModuleUrl,
		sqlLspWorkspaceFiles = [],
		postgresqlLspEnabled = false,
		postgresqlLspModuleUrl,
		bashLspEnabled = false,
		bashLspModuleUrl,
		bashLspFiles,
		prologLspEnabled = false,
		prologLspBaseUrl,
		prologLspWorkerUrl,
		rubyLspEnabled = false,
		rubyLspRuntime,
		rLspEnabled = false,
		rLspBaseUrl,
		octaveLspEnabled = false,
		octaveLspBaseUrl,
		octaveLspWorkerUrl,
		octaveLspManifestUrl,
		awkLspEnabled = false,
		awkLspBaseUrl,
		awkLspWorkerUrl,
		perlLspEnabled = false,
		perlLspRuntime,
		fennelLspBaseUrl,
		pythonLspBaseUrl,
		grainLspBaseUrl,
		grainLspWorkspaceFiles = [],
		rescriptLspBaseUrl,
		rescriptLspWorkspaceFiles = [],
		breakpoints = [],
		debugLocals = [],
		debugLanguage = null,
		compilerDiagnostics = [],
		pausedLine = null,
		operatorRange = null,
		lspStatus = $bindable<MonacoLspStatusView | null>(null),
		onCursorLineChange,
		onRunToCursor,
		onAddWatch,
		onEditBreakpoint,
		debugHoverOptions,
		debugHoverEnabled = false,
		debugStopKey = null,
		onBreakpointsChange
	}: Props = $props();
	let Monaco = $state<typeof monaco | null>(null);
	let MonacoEditor = $state<typeof MonacoEditorComponent | null>(null);
	let applyingValue = false;
	let debugActionBindings: { dispose(): void } | null = null;
	let debugHoverBinding = $state<ReturnType<typeof attachMonacoDebugHover> | null>(null);
	const dotnetLspLanguage = $derived<DotnetLspLanguage | null>(
		dotnetMonacoLspLanguages[language] ?? null
	);
	const defaultLanguage = $derived(
		lspLanguage === 'duckdb' ? 'duckdb' : (defaultLanguageAliases[language] ?? language)
	);
	const activeLspLanguage = $derived(lspLanguage || language);
	const defaultValue = $derived(
		resolveEditorDefaultSource(
			defaultLanguage as
				| 'c'
				| 'cpp'
				| 'python'
				| 'java'
				| 'go'
				| 'd'
				| 'csharp'
				| 'fsharp'
				| 'vbnet'
				| 'elixir'
				| 'erlang'
				| 'prolog'
				| 'gleam'
				| 'perl'
				| 'tcl'
				| 'awk'
				| 'pascal'
				| 'forth'
				| 'j'
				| 'bqn'
				| 'lean4'
				| 'janet'
				| 'ocaml'
				| 'javascript'
				| 'typescript'
				| 'assemblyscript'
				| 'wat'
				| 'wasm'
				| 'lua'
				| 'zig'
				| 'lisp'
				| 'ruby'
				| 'haskell'
				| 'r'
				| 'octave'
				| 'fortran'
				| 'graphql'
				| 'duckdb'
				| 'sqlite'
				| 'postgresql'
				| 'php'
				| 'json'
				| 'yaml'
				| 'toml'
				| 'html'
				| 'css'
				| 'markdown'
				| 'rescript'
				| 'rust',
			rustTargetTriple
		)
	);
	const normalizedFilePath = $derived(
		(filePath || `main.${language || 'txt'}`).replace(/^\/+/, '') || 'main.txt'
	);
	const editorSetting = $derived<IMonacoSetting>({
		automaticLayout: true,
		readOnly: binary,
		readOnlyMessage: { value: 'Binary files are read-only.' },
		fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
		fontSize: compact ? 13 : 14,
		lineHeight: compact ? 20 : 22,
		lineNumbersMinChars: compact ? 3 : 4,
		renderLineHighlight: 'all',
		overviewRulerBorder: false,
		hideCursorInOverviewRuler: true,
		minimap: { enabled: false },
		occurrencesHighlight: 'off',
		glyphMargin: debugViewLanguages.has(language) || !!debugLanguage,
		padding: compact ? { top: 10, bottom: 10 } : { top: 14, bottom: 14 },
		scrollbar: {
			horizontalScrollbarSize: compact ? 8 : 12,
			verticalScrollbarSize: compact ? 8 : 12
		},
		wordWrap: compact ? 'on' : 'off'
	});
	// Plain arrays must cross the worker structured-clone boundary.
	let settledDiagnosticArgs = $state.raw<string[]>(untrack(() => [...diagnosticCompileArgs]));
	$effect(() => {
		const next = [...diagnosticCompileArgs];
		const timeout = setTimeout(() => (settledDiagnosticArgs = next), 300);
		return () => clearTimeout(timeout);
	});
	const lspConnectionKey = $derived(
		[
			language,
			normalizedFilePath,
			javaLspEnabled ? JSON.stringify(javaLspRuntime) : '',
			javaLspEnabled ? JSON.stringify(javaLspWorkspaceFiles) : '',
			clangdEnabled ? clangdBaseUrl || '' : '',
			clangdEnabled ? JSON.stringify(clangdWorkspaceFiles) : '',
			clangdCppVersion || '',
			clangdCVersion || '',
			clangdSourceLanguage || '',
			clangdEnabled || haskellLspEnabled || zigLspEnabled
				? JSON.stringify(settledDiagnosticArgs)
				: '',
			dotnetLspEnabled ? dotnetLspModuleUrl || '' : '',
			elixirLspEnabled ? elixirLspBundleUrl || '' : '',
			elixirLspEnabled ? elixirLspWorkerUrl || '' : '',
			elixirLspEnabled ? JSON.stringify(elixirLspIntegrity) : '',
			erlangLspEnabled ? erlangLspBundleUrl || '' : '',
			erlangLspEnabled ? erlangLspWorkerUrl || '' : '',
			erlangLspEnabled ? JSON.stringify(erlangLspIntegrity) : '',
			gleamLspEnabled ? gleamLspBaseUrl || '' : '',
			phpLspEnabled ? phpLspWasmUrl || '' : '',
			forthLspEnabled ? forthLspWasmUrl || '' : '',
			c3LspEnabled ? c3LspBaseUrl || '' : '',
			vLspEnabled ? vLspBaseUrl || '' : '',
			gleamLspEnabled ? gleamLspManifestUrl || '' : '',
			gleamLspEnabled ? gleamLspManifestFingerprint || '' : '',
			dLspEnabled ? dLspModuleUrl || '' : '',
			dLspEnabled ? dLspManifestUrl || '' : '',
			dLspEnabled ? dLspIntegrity['index.js'].sha256 : '',
			dLspEnabled ? dLspIntegrity['runtime/runtime-manifest.v1.json'].sha256 : '',
			lean4LspEnabled ? lean4LspBaseUrl || '' : '',
			tclLspEnabled ? tclLspBaseUrl || '' : '',
			tclLspEnabled ? tclLspWorkerUrl || '' : '',
			pascalLspEnabled ? JSON.stringify(pascalLspRuntime) : '',
			goLspEnabled ? goLspCompilerUrl || '' : '',
			goLspEnabled ? goLspManifestUrl || '' : '',
			lspAssetRootUrl || '',
			goTarget,
			rustLspEnabled ? rustLspCompilerUrl || '' : '',
			rustTargetTriple,
			zigLspEnabled ? zigLspCompilerUrl || '' : '',
			zigLspEnabled ? zigLspStdlibUrl || '' : '',
			luaLspEnabled ? luaLspModuleUrl || '' : '',
			janetLspEnabled ? JSON.stringify(janetLspRuntime) : '',
			lispLspEnabled ? lispLspModuleUrl || '' : '',
			lispLspEnabled ? lispLspManifestUrl || '' : '',
			lispLspEnabled ? lispLspManifestFingerprint || '' : '',
			ocamlLspEnabled ? ocamlLspModuleUrl || '' : '',
			ocamlLspEnabled ? ocamlLspManifestUrl || '' : '',
			haskellLspEnabled ? haskellLspModuleUrl || '' : '',
			haskellLspEnabled ? haskellLspRootfsUrl || '' : '',
			haskellLspEnabled ? haskellLspBsdtarUrl || '' : '',
			haskellLspEnabled ? JSON.stringify(haskellLspIntegrity) : '',
			fortranLspAnalyzerUrl || '',
			assemblyScriptLspModuleUrl || '',
			activeLspLanguage === 'graphql' ? JSON.stringify(graphqlLspWorkspaceFiles) : '',
			duckDbLspModuleUrl || '',
			cobolLspEnabled ? cobolLspBaseUrl || '' : '',
			cobolLspEnabled ? JSON.stringify(cobolLspWorkspaceFiles) : '',
			nimLspEnabled ? nimLspBaseUrl || '' : '',
			nimLspEnabled ? JSON.stringify(nimLspWorkspaceFiles) : '',
			sqlLspEnabled ? sqlLspModuleUrl || '' : '',
			sqlLspEnabled || activeLspLanguage === 'duckdb'
				? JSON.stringify(sqlLspWorkspaceFiles)
				: '',
			postgresqlLspEnabled ? postgresqlLspModuleUrl || '' : '',
			bashLspEnabled ? bashLspModuleUrl || '' : '',
			bashLspEnabled ? JSON.stringify(bashLspFiles) : '',
			prologLspEnabled ? prologLspBaseUrl || '' : '',
			prologLspEnabled ? prologLspWorkerUrl || '' : '',
			rubyLspEnabled ? JSON.stringify(rubyLspRuntime) : '',
			rLspEnabled ? rLspBaseUrl || '' : '',
			octaveLspEnabled ? octaveLspBaseUrl || '' : '',
			octaveLspEnabled ? octaveLspWorkerUrl || '' : '',
			octaveLspEnabled ? octaveLspManifestUrl || '' : '',
			awkLspEnabled ? awkLspBaseUrl || '' : '',
			awkLspEnabled ? awkLspWorkerUrl || '' : '',
			perlLspEnabled ? JSON.stringify(perlLspRuntime) : '',
			pythonLspBaseUrl || '',
			fennelLspBaseUrl || '',
			grainLspBaseUrl || '',
			activeLspLanguage === 'grain' ? JSON.stringify(grainLspWorkspaceFiles) : '',
			rescriptLspBaseUrl || '',
			activeLspLanguage === 'rescript' ? JSON.stringify(rescriptLspWorkspaceFiles) : '',
			activeLspLanguage,
			lspEnabled ? 'lsp-on' : 'lsp-off',
			typescriptLspLibUrl || '',
			ocamlLspEnabled ? ocamlBackend : '',
			ocamlLspEnabled ? ocamlWasmBinaryenMode : '',
			JSON.stringify(projectLspFiles)
		].join('\n')
	);
	const activeLspStatusView = $derived.by<MonacoLspStatusView | null>(() => {
		if (!lspEnabled) return null;
		let label = '';
		let status: LanguageServerStatus | null = null;
		switch (activeLspLanguage) {
			case 'java':
				label = 'Java LSP';
				status = javaLspStatus;
				break;
			case 'c':
				label = 'C LSP';
				status = clangdStatus;
				break;
			case 'cpp':
				label = 'C++ LSP';
				status = clangdStatus;
				break;
			case 'objective-c':
				label = 'Objective-C LSP';
				status = clangdStatus;
				break;
			case 'python':
				label = 'Python LSP';
				status = pythonLspStatus;
				break;
			case 'csharp':
				label = 'C# LSP';
				status = dotnetLspStatus;
				break;
			case 'fsharp':
				label = 'F# LSP';
				status = dotnetLspStatus;
				break;
			case 'vb':
				label = 'VB.NET LSP';
				status = dotnetLspStatus;
				break;
			case 'elixir':
				label = 'Elixir LSP';
				status = elixirLspStatus;
				break;
			case 'erlang':
				label = 'Erlang LSP';
				status = erlangLspStatus;
				break;
			case 'gleam':
				label = 'Gleam LSP';
				status = gleamLspStatus;
				break;
			case 'php':
				label = 'PHP LSP';
				status = phpLspStatus;
				break;
			case 'forth':
				label = 'Forth LSP';
				status = forthLspStatus;
				break;
			case 'c3':
				label = 'C3 LSP';
				status = c3LspStatus;
				break;
			case 'v':
				label = 'V LSP';
				status = vLspStatus;
				break;
			case 'd':
				label = 'D LSP';
				status = dLspStatus;
				break;
			case 'lean4':
				label = 'Lean 4 LSP';
				status = lean4LspStatus;
				break;
			case 'tcl':
				label = 'Tcl LSP';
				status = tclLspStatus;
				break;
			case 'pascal':
				label = 'Pascal LSP';
				status = pascalLspStatus;
				break;
			case 'go':
				label = 'Go LSP';
				status = goLspStatus;
				break;
			case 'rust':
				label = 'Rust LSP';
				status = rustLspStatus;
				break;
			case 'typescript':
				label = 'TypeScript LSP';
				status = typescriptLspStatus;
				break;
			case 'javascript':
				label = 'JavaScript LSP';
				status = typescriptLspStatus;
				break;
			case 'assemblyscript':
				label = 'AssemblyScript LSP';
				status = assemblyScriptLspStatus;
				break;
			case 'wat':
				label = 'WAT LSP';
				status = watLspStatus;
				break;
			case 'wasm':
				label = 'WASM LSP';
				status = wasmLspStatus;
				break;
			case 'zig':
				label = 'Zig LSP';
				status = zigLspStatus;
				break;
			case 'grain':
				label = 'Grain LSP';
				status = grainLspStatus;
				break;
			case 'rescript':
				label = 'ReScript LSP';
				status = rescriptLspStatus;
				break;
			case 'lua':
				label = 'Lua LSP';
				status = luaLspStatus;
				break;
			case 'fennel':
				label = 'Fennel LSP';
				status = fennelLspStatus;
				break;
			case 'janet':
				label = 'Janet LSP';
				status = janetLspStatus;
				break;
			case 'lisp':
				label = 'Scheme LSP';
				status = lispLspStatus;
				break;
			case 'ocaml':
				label = 'OCaml LSP';
				status = ocamlLspStatus;
				break;
			case 'haskell':
				label = 'Haskell LSP';
				status = haskellLspStatus;
				break;
			case 'fortran':
				label = 'Fortran LSP';
				status = fortranLspStatus;
				break;
			case 'graphql':
				label = 'GraphQL LSP';
				status = graphqlLspStatus;
				break;
			case 'duckdb':
				label = 'DuckDB LSP';
				status = duckdbLspStatus;
				break;
			case 'nim':
				label = 'Nim LSP';
				status = nimLspStatus;
				break;
			case 'sql':
				label = 'SQL LSP';
				status = sqlLspStatus;
				break;
			case 'postgresql':
				label = 'PostgreSQL LSP';
				status = postgresqlLspStatus;
				break;
			case 'bash':
				label = 'Bash LSP';
				status = bashLspStatus;
				break;
			case 'cobol':
				label = 'COBOL LSP';
				status = cobolLspStatus;
				break;
			case 'prolog':
				label = 'Prolog LSP';
				status = prologLspStatus;
				break;
			case 'ruby':
				label = 'Ruby LSP';
				status = rubyLspStatus;
				break;
			case 'r':
				label = 'R LSP';
				status = rLspStatus;
				break;
			case 'octave':
				label = 'Octave LSP';
				status = octaveLspStatus;
				break;
			case 'awk':
				label = 'AWK LSP';
				status = awkLspStatus;
				break;
			case 'perl':
				label = 'Perl LSP';
				status = perlLspStatus;
				break;
			case 'json':
				label = 'JSON LSP';
				status = documentLspStatus;
				break;
			case 'yaml':
				label = 'YAML LSP';
				status = documentLspStatus;
				break;
			case 'toml':
				label = 'TOML LSP';
				status = documentLspStatus;
				break;
			case 'html':
				label = 'HTML LSP';
				status = documentLspStatus;
				break;
			case 'css':
				label = 'CSS LSP';
				status = documentLspStatus;
				break;
			case 'markdown':
				label = 'Markdown LSP';
				status = documentLspStatus;
				break;
		}
		if (!status || status.state === 'disabled') return null;
		if (status.state === 'loading') {
			const pieces = ['loading'];
			const titlePieces = [`${label} loading`];
			let progressPercent: number | null = null;
			if (status.stage) pieces.push(status.stage.replace(/[-_]+/gu, ' '));
			if (
				typeof status.loaded === 'number' &&
				Number.isFinite(status.loaded) &&
				typeof status.total === 'number' &&
				Number.isFinite(status.total) &&
				status.total > 0
			) {
				const fraction = Math.max(0, Math.min(status.loaded / status.total, 1));
				progressPercent = Math.round(fraction * 100);
				pieces.push(`${progressPercent}%`);
				titlePieces.push(`${progressPercent}%`);
				if (status.total !== 1) titlePieces.push(`${status.loaded}/${status.total}`);
			}
			if (status.stage) {
				titlePieces.push(status.stage.replace(/[-_]+/gu, ' '));
			}
			const text = `${label} ${pieces.join(' ')}`;
			return {
				label,
				state: 'loading',
				text,
				title: titlePieces.join(' - '),
				progressPercent
			};
		}
		if (status.state === 'ready') {
			const text = `${label} ready${status === clangdStatus && clangdRequestDelay ? ` · ${clangdRequestDelay.replace('textDocument/', '')} delayed` : ''}`;
			return { label, state: 'ready', text, title: text, progressPercent: null };
		}
		const text = `${label} failed`;
		return {
			label,
			state: 'error',
			text,
			title: `${text}: ${status.message}`,
			progressPercent: null
		};
	});
	let clangdRequestDelay = $state<string | null>(null);
	const lspRoutes: LspRoute[] = [
		{
			languages: ['java'],
			isEnabled: () => javaLspEnabled && !!javaLspRuntime?.baseUrl,
			setStatus: (status) => (javaLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getJavaLanguageServer } = await import('@wasm-idle/lsp/java');
				const monacoApi = Monaco;
				if (!monacoApi) throw new Error('Java LSP requires the Monaco URI factory');
				const currentModel = model && !model.isDisposed() ? model : undefined;
				const activeUri =
					currentModel?.uri ?? createWorkspaceModelUri(monacoApi.Uri, normalizedFilePath);
				const initialFiles = Object.fromEntries([
					...javaLspWorkspaceFiles.map((file) => [
						createWorkspaceModelUri(monacoApi.Uri, file.path).toString(true),
						file.content
					]),
					[activeUri.toString(true), currentModel?.getValue() ?? value ?? '']
				]);
				return await getJavaLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					java: {
						...javaLspRuntime,
						initialFiles
					},
					onStatus
				});
			}
		},
		{
			languages: ['php'],
			isEnabled: () => phpLspEnabled && !!phpLspWasmUrl,
			setStatus: (status) => (phpLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getPhpLanguageServer } = await import('@wasm-idle/lsp/php');
				return await getPhpLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					php: { wasmUrl: phpLspWasmUrl },
					onStatus
				});
			}
		},
		{
			languages: ['fennel'],
			isEnabled: () => !!fennelLspBaseUrl,
			setStatus: (status) => (fennelLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getFennelLanguageServer } = await import('@wasm-idle/lsp/fennel');
				return getFennelLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					fennel: { baseUrl: fennelLspBaseUrl },
					onStatus
				});
			}
		},
		{
			languages: ['forth'],
			isEnabled: () => forthLspEnabled && !!forthLspWasmUrl,
			setStatus: (status) => (forthLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getForthLanguageServer } = await import('@wasm-idle/lsp/forth');
				return await getForthLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					forth: { wasmUrl: forthLspWasmUrl },
					onStatus
				});
			}
		},
		{
			languages: ['grain'],
			isEnabled: () => !!grainLspBaseUrl,
			setStatus: (status) => (grainLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getGrainLanguageServer } = await import('@wasm-idle/lsp/grain');
				return getGrainLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					grain: { baseUrl: grainLspBaseUrl, workspaceFiles: grainLspWorkspaceFiles },
					onStatus
				});
			}
		},
		{
			languages: ['c3'],
			isEnabled: () => c3LspEnabled && !!c3LspBaseUrl,
			setStatus: (status) => (c3LspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getC3LanguageServer } = await import('@wasm-idle/lsp/c3');
				return await getC3LanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					c3: { baseUrl: c3LspBaseUrl },
					onStatus
				});
			}
		},
		{
			languages: ['rescript'],
			isEnabled: () => !!rescriptLspBaseUrl,
			setStatus: (status) => (rescriptLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getReScriptLanguageServer } = await import('@wasm-idle/lsp/rescript');
				return getReScriptLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					rescript: {
						baseUrl: rescriptLspBaseUrl,
						workspaceFiles: [
							...rescriptLspWorkspaceFiles,
							{ path: normalizedFilePath, content: model?.getValue() ?? value ?? '' }
						]
					},
					onStatus
				});
			}
		},
		{
			languages: ['v'],
			isEnabled: () => vLspEnabled && !!vLspBaseUrl,
			setStatus: (status) => (vLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getVLanguageServer } = await import('@wasm-idle/lsp/v');
				return await getVLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					v: { baseUrl: vLspBaseUrl },
					onStatus
				});
			}
		},
		{
			languages: ['lean4'],
			isEnabled: () => lean4LspEnabled,
			setStatus: (status) => (lean4LspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getLean4LanguageServer } = await import('@wasm-idle/lsp/lean4');
				return getLean4LanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					lean4: { baseUrl: lean4LspBaseUrl },
					onStatus
				});
			}
		},
		{
			languages: ['c', 'cpp', 'objective-c'],
			isEnabled: () => clangdEnabled && !!clangdBaseUrl,
			setStatus: (status) => (clangdStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getCppLanguageServer } = await import('@wasm-idle/lsp/clangd');
				const handle = await getCppLanguageServer({
					cpp: { baseUrl: clangdBaseUrl || '' },
					bundledPrivateProfile: Boolean(
						lspAssetRootUrl &&
						clangdBaseUrl &&
						new URL(clangdBaseUrl, currentUrl).href ===
							new URL('clangd/', lspAssetRootUrl).href
					),
					workspaceFiles: clangdWorkspaceFiles,
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					compileProfile: {
						cppVersion: clangdCppVersion,
						cVersion: clangdCVersion,
						compileArgs: settledDiagnosticArgs,
						sourceLanguage: clangdSourceLanguage
					},
					...(activeLspLanguage === 'objective-c'
						? {
								objectiveC: resolveObjectiveCRuntimeAssetConfig(
									clangdRuntimeAssets,
									currentUrl
								)
							}
						: {}),
					onRequestDelay: (method) => {
						if (!signal.aborted) clangdRequestDelay = method;
					},
					onStatus
				});
				if (monacoTestHooksEnabled())
					Reflect.set(globalThis, '__wasmIdleClangdTrace', handle.getDiagnosticTrace);
				handle.syncFile?.(normalizedFilePath);
				const cursorSubscription = editor?.onDidChangeCursorPosition(() =>
					handle.cancelEditorRequests()
				);
				return {
					...handle,
					dispose: () => {
						cursorSubscription?.dispose();
						handle.dispose();
					}
				};
			}
		},
		{
			languages: ['python'],
			isEnabled: () => true,
			setStatus: (status) => (pythonLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getPythonLanguageServer } = await import('@wasm-idle/lsp/python');
				return await getPythonLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					...(pythonLspBaseUrl ? { python: { baseUrl: pythonLspBaseUrl } } : {}),
					onStatus
				});
			}
		},
		{
			languages: ['csharp', 'fsharp', 'vb'],
			isEnabled: () => dotnetLspEnabled && !!dotnetLspModuleUrl && !!dotnetLspLanguage,
			setStatus: (status) => (dotnetLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const activeDotnetLanguage = dotnetLspLanguage;
				if (!activeDotnetLanguage)
					throw new Error(`Unsupported .NET LSP language: ${language}`);
				const {
					getCSharpLanguageServer,
					getFSharpLanguageServer,
					getVisualBasicLanguageServer
				} = await import('@wasm-idle/lsp/dotnet');
				const load = {
					csharp: getCSharpLanguageServer,
					fsharp: getFSharpLanguageServer,
					vbnet: getVisualBasicLanguageServer
				}[activeDotnetLanguage];
				return await load({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					dotnet: { moduleUrl: dotnetLspModuleUrl || '' },
					onStatus
				});
			}
		},
		{
			languages: ['elixir'],
			isEnabled: () => elixirLspEnabled && !!elixirLspBundleUrl && !!elixirLspWorkerUrl,
			setStatus: (status) => (elixirLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getElixirLanguageServer } = await import('@wasm-idle/lsp/elixir');
				return await getElixirLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					elixir: {
						bundleUrl: elixirLspBundleUrl || '',
						workerUrl: elixirLspWorkerUrl || '',
						integrity: elixirLspIntegrity
					},
					onStatus
				});
			}
		},
		{
			languages: ['erlang'],
			isEnabled: () => erlangLspEnabled && !!erlangLspBundleUrl && !!erlangLspWorkerUrl,
			setStatus: (status) => (erlangLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getErlangLanguageServer } = await import('@wasm-idle/lsp/erlang');
				return await getErlangLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					erlang: {
						bundleUrl: erlangLspBundleUrl || '',
						workerUrl: erlangLspWorkerUrl || '',
						integrity: erlangLspIntegrity
					},
					onStatus
				});
			}
		},
		{
			languages: ['gleam'],
			isEnabled: () => gleamLspEnabled && !!gleamLspBaseUrl,
			setStatus: (status) => (gleamLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getGleamLanguageServer } = await import('@wasm-idle/lsp/gleam');
				return await getGleamLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					gleam: {
						baseUrl: gleamLspBaseUrl || '',
						manifestUrl: gleamLspManifestUrl,
						manifestFingerprint: gleamLspManifestFingerprint
					},
					onStatus
				});
			}
		},
		{
			languages: ['d'],
			isEnabled: () => dLspEnabled && !!dLspModuleUrl,
			setStatus: (status) => (dLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getDLanguageServer } = await import('@wasm-idle/lsp/d');
				const moduleUrl = new URL(dLspModuleUrl || '', currentUrl);
				const manifestUrl = dLspManifestUrl
					? new SvelteURL(dLspManifestUrl, currentUrl)
					: new SvelteURL('runtime/runtime-manifest.v1.json', moduleUrl);
				if (!dLspManifestUrl) manifestUrl.search = moduleUrl.search;
				return await getDLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					d: {
						moduleUrl: moduleUrl.href,
						manifestUrl: manifestUrl.href,
						integrity: dLspIntegrity
					},
					onStatus
				});
			}
		},
		{
			languages: ['tcl'],
			isEnabled: () => tclLspEnabled && !!tclLspBaseUrl && !!tclLspWorkerUrl,
			setStatus: (status) => (tclLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getTclLanguageServer } = await import('@wasm-idle/lsp/tcl');
				return await getTclLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					tcl: {
						baseUrl: tclLspBaseUrl || '',
						workerUrl: tclLspWorkerUrl || ''
					},
					onStatus
				});
			}
		},
		{
			languages: ['pascal'],
			isEnabled: () => pascalLspEnabled && !!pascalLspRuntime,
			setStatus: (status) => (pascalLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const runtime = pascalLspRuntime;
				if (!runtime) throw new Error('Pascal LSP runtime assets are unavailable');
				const { getPascalLanguageServer } = await import('@wasm-idle/lsp/pascal');
				return await getPascalLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					pascal: runtime,
					onStatus
				});
			}
		},
		{
			languages: ['go'],
			isEnabled: () => goLspEnabled && !!goLspCompilerUrl,
			setStatus: (status) => (goLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getGoLanguageServer } = await import('@wasm-idle/lsp/go');
				return await getGoLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					go: {
						compilerUrl: goLspCompilerUrl || '',
						runtimeManifestUrl: goLspManifestUrl,
						target: goTarget
					},
					onStatus
				});
			}
		},
		{
			languages: ['rust'],
			isEnabled: () => rustLspEnabled && !!rustLspCompilerUrl,
			setStatus: (status) => (rustLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const graph = await loadVerifiedRustExecutableGraph({
					moduleUrl: rustLspCompilerUrl || '',
					currentUrl,
					profile: WASM_RUST_EXECUTABLE_GRAPH_PROFILE,
					runtimeProfile: WASM_RUST_RUNTIME_PROFILE,
					signal
				});
				try {
					const { getRustLanguageServer } = await import('@wasm-idle/lsp/rust');
					const handle = await getRustLanguageServer({
						currentUrl,
						rootUrl: lspAssetRootUrl,
						signal,
						rust: {
							compilerUrl: graph.entryUrl,
							expectedNetworkModuleUrls: graph.expectedNetworkModuleUrls,
							verifiedModuleUrls: graph.networkModuleUrls,
							graphFingerprint: WASM_RUST_EXECUTABLE_GRAPH_PROFILE.fingerprint,
							runtimeProfile: graph.runtimeProfile,
							targetTriple: rustTargetTriple
						},
						onStatus
					});
					let disposed = false;
					return {
						...handle,
						dispose() {
							if (disposed) return;
							disposed = true;
							try {
								handle.dispose();
							} finally {
								graph.dispose();
							}
						}
					};
				} catch (error) {
					graph.dispose();
					throw error;
				}
			}
		},
		{
			languages: ['typescript', 'javascript'],
			isEnabled: () => true,
			setStatus: (status) => (typescriptLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getJavaScriptLanguageServer, getTypeScriptLanguageServer } =
					await import('@wasm-idle/lsp/typescript/client');
				const config = {
					libUrl: typescriptLspLibUrl
				};
				const options = {
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					onStatus
				};
				return activeLspLanguage === 'javascript'
					? getJavaScriptLanguageServer({ ...options, javascript: config })
					: getTypeScriptLanguageServer({ ...options, typescript: config });
			}
		},
		{
			languages: ['assemblyscript'],
			isEnabled: () => true,
			setStatus: (status) => (assemblyScriptLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getAssemblyScriptLanguageServer } =
					await import('@wasm-idle/lsp/assemblyscript');
				return await getAssemblyScriptLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					assemblyscript: { moduleUrl: assemblyScriptLspModuleUrl || '' },
					onStatus
				});
			}
		},
		{
			languages: ['wat'],
			isEnabled: () => true,
			setStatus: (status) => (watLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getWatLanguageServer } = await import('@wasm-idle/lsp/wat/client');
				return await getWatLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					onStatus
				});
			}
		},
		{
			languages: ['wasm'],
			isEnabled: () => true,
			setStatus: (status) => (wasmLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getWasmLanguageServer } = await import('@wasm-idle/lsp/wasm');
				return await getWasmLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					onStatus
				});
			}
		},
		{
			languages: ['zig'],
			isEnabled: () => zigLspEnabled && !!zigLspCompilerUrl && !!zigLspStdlibUrl,
			setStatus: (status) => (zigLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getZigLanguageServer } = await import('@wasm-idle/lsp/zig');
				return await getZigLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					zig: {
						compilerUrl: zigLspCompilerUrl || '',
						stdlibUrl: zigLspStdlibUrl || '',
						compileArgs: settledDiagnosticArgs
					},
					onStatus
				});
			}
		},
		{
			languages: ['lua'],
			isEnabled: () => luaLspEnabled && !!luaLspModuleUrl,
			setStatus: (status) => (luaLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getLuaLanguageServer } = await import('@wasm-idle/lsp/lua');
				return await getLuaLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					lua: {
						moduleUrl: luaLspModuleUrl || ''
					},
					onStatus
				});
			}
		},
		{
			languages: ['janet'],
			isEnabled: () => janetLspEnabled && !!janetLspRuntime,
			setStatus: (status) => (janetLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const runtime = janetLspRuntime;
				if (!runtime) throw new Error('Janet LSP runtime assets are unavailable');
				const { getJanetLanguageServer } = await import('@wasm-idle/lsp/janet');
				return await getJanetLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					janet: runtime,
					onStatus
				});
			}
		},
		{
			languages: ['lisp'],
			isEnabled: () =>
				lispLspEnabled &&
				!!lispLspModuleUrl &&
				!!lispLspManifestUrl &&
				!!lispLspManifestFingerprint,
			setStatus: (status) => (lispLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getLispLanguageServer } = await import('@wasm-idle/lsp/lisp');
				return await getLispLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					lisp: {
						moduleUrl: lispLspModuleUrl || '',
						manifestUrl: lispLspManifestUrl || '',
						manifestFingerprint: lispLspManifestFingerprint || ''
					},
					onStatus
				});
			}
		},
		{
			languages: ['ocaml'],
			isEnabled: () => ocamlLspEnabled && !!ocamlLspModuleUrl && !!ocamlLspManifestUrl,
			setStatus: (status) => (ocamlLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getOcamlLanguageServer } = await import('@wasm-idle/lsp/ocaml');
				return await getOcamlLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					ocaml: {
						moduleUrl: ocamlLspModuleUrl || '',
						manifestUrl: ocamlLspManifestUrl || '',
						target: ocamlBackend,
						wasmBinaryenMode: ocamlWasmBinaryenMode
					},
					onStatus
				});
			}
		},
		{
			languages: ['haskell'],
			isEnabled: () =>
				haskellLspEnabled &&
				!!haskellLspModuleUrl &&
				!!haskellLspRootfsUrl &&
				!!haskellLspBsdtarUrl,
			setStatus: (status) => (haskellLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getHaskellLanguageServer } = await import('@wasm-idle/lsp/haskell');
				return await getHaskellLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					haskell: {
						moduleUrl: haskellLspModuleUrl || '',
						rootfsUrl: haskellLspRootfsUrl || '',
						bsdtarUrl: haskellLspBsdtarUrl || '',
						integrity: haskellLspIntegrity,
						ghcArgs: settledDiagnosticArgs.join(' ')
					},
					onStatus
				});
			}
		},
		{
			languages: ['fortran'],
			isEnabled: () => !!fortranLspAnalyzerUrl,
			setStatus: (status) => (fortranLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getFortranLanguageServer } = await import('@wasm-idle/lsp/fortran');
				return await getFortranLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					fortran: {
						analyzerUrl: fortranLspAnalyzerUrl
					},
					onStatus
				});
			}
		},
		{
			languages: ['graphql'],
			isEnabled: () => true,
			setStatus: (status) => (graphqlLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getGraphqlLanguageServer } = await import('@wasm-idle/lsp/graphql');
				return await getGraphqlLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					graphql: {
						workspaceRootUri: 'file:///workspace',
						workspaceFiles: $state.snapshot(graphqlLspWorkspaceFiles)
					},
					onStatus
				});
			}
		},
		{
			languages: ['duckdb'],
			isEnabled: () => true,
			setStatus: (status) => (duckdbLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getDuckDbLanguageServer } = await import('@wasm-idle/lsp/sql');
				return await getDuckDbLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					sql: {
						dialect: 'duckdb',
						moduleUrl: duckDbLspModuleUrl || '',
						workspaceFiles: $state.snapshot(sqlLspWorkspaceFiles)
					},
					onStatus
				});
			}
		},
		{
			languages: ['sql'],
			isEnabled: () => sqlLspEnabled && !!sqlLspModuleUrl,
			setStatus: (status) => (sqlLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getSqlLanguageServer } = await import('@wasm-idle/lsp/sql');
				return await getSqlLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					sql: {
						dialect: 'sqlite',
						moduleUrl: sqlLspModuleUrl || '',
						workspaceFiles: $state.snapshot(sqlLspWorkspaceFiles)
					},
					onStatus
				});
			}
		},
		{
			languages: ['postgresql', 'pgsql', 'postgres'],
			isEnabled: () => postgresqlLspEnabled && !!postgresqlLspModuleUrl,
			setStatus: (status) => (postgresqlLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getPostgresqlLanguageServer } = await import('@wasm-idle/lsp/postgresql');
				return await getPostgresqlLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					postgresql: { moduleUrl: postgresqlLspModuleUrl },
					onStatus
				});
			}
		},
		{
			languages: ['bash', 'shell', 'sh'],
			isEnabled: () => bashLspEnabled && !!bashLspModuleUrl,
			setStatus: (status) => (bashLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getBashLanguageServer } = await import('@wasm-idle/lsp/bash');
				return await getBashLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					bash: { moduleUrl: bashLspModuleUrl, files: $state.snapshot(bashLspFiles) },
					onStatus
				});
			}
		},
		{
			languages: ['cobol', 'cob', 'cbl'],
			isEnabled: () => cobolLspEnabled && !!cobolLspBaseUrl,
			setStatus: (status) => (cobolLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getCobolLanguageServer } = await import('@wasm-idle/lsp/cobol');
				return await getCobolLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					cobol: {
						baseUrl: cobolLspBaseUrl,
						workspaceFiles: $state.snapshot(cobolLspWorkspaceFiles)
					},
					onStatus
				});
			}
		},
		{
			languages: ['nim'],
			isEnabled: () => nimLspEnabled && !!nimLspBaseUrl,
			setStatus: (status) => (nimLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getNimLanguageServer } = await import('@wasm-idle/lsp/nim');
				return await getNimLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					nim: {
						baseUrl: nimLspBaseUrl,
						bundledPrivateProfile: Boolean(
							lspAssetRootUrl &&
							nimLspBaseUrl &&
							new URL(nimLspBaseUrl, currentUrl).href ===
								new URL('wasm-nim-lsp/', lspAssetRootUrl).href
						),
						workspaceFiles: $state.snapshot(nimLspWorkspaceFiles),
						autoSave: true
					},
					onStatus
				});
			}
		},
		{
			languages: ['prolog'],
			isEnabled: () => prologLspEnabled && !!prologLspBaseUrl && !!prologLspWorkerUrl,
			setStatus: (status) => (prologLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getPrologLanguageServer } = await import('@wasm-idle/lsp/prolog');
				return await getPrologLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					prolog: {
						baseUrl: prologLspBaseUrl || '',
						workerUrl: prologLspWorkerUrl || ''
					},
					onStatus
				});
			}
		},
		{
			languages: ['ruby'],
			isEnabled: () => rubyLspEnabled && !!rubyLspRuntime,
			setStatus: (status) => (rubyLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getRubyLanguageServer } = await import('@wasm-idle/lsp/ruby');
				const runtime = rubyLspRuntime;
				if (!runtime) throw new Error('Ruby LSP runtime assets are not configured');
				return await getRubyLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					ruby: runtime,
					onStatus
				});
			}
		},
		{
			languages: ['r'],
			isEnabled: () => rLspEnabled && !!rLspBaseUrl,
			setStatus: (status) => (rLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getRLanguageServer } = await import('@wasm-idle/lsp/r');
				return await getRLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					r: {
						baseUrl: rLspBaseUrl || ''
					},
					onStatus
				});
			}
		},
		{
			languages: ['octave'],
			isEnabled: () =>
				octaveLspEnabled &&
				!!octaveLspBaseUrl &&
				!!octaveLspWorkerUrl &&
				!!octaveLspManifestUrl,
			setStatus: (status) => (octaveLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getOctaveLanguageServer } = await import('@wasm-idle/lsp/octave');
				return await getOctaveLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					octave: {
						baseUrl: octaveLspBaseUrl || '',
						workerUrl: octaveLspWorkerUrl || '',
						manifestUrl: octaveLspManifestUrl || ''
					},
					onStatus
				});
			}
		},
		{
			languages: ['awk'],
			isEnabled: () => awkLspEnabled && !!awkLspBaseUrl && !!awkLspWorkerUrl,
			setStatus: (status) => (awkLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const { getAwkLanguageServer } = await import('@wasm-idle/lsp/awk');
				return await getAwkLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					awk: {
						baseUrl: awkLspBaseUrl || '',
						workerUrl: awkLspWorkerUrl || ''
					},
					onStatus
				});
			}
		},
		{
			languages: ['perl'],
			isEnabled: () => perlLspEnabled && !!perlLspRuntime,
			setStatus: (status) => (perlLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const runtime = perlLspRuntime;
				if (!runtime) throw new Error('Perl LSP runtime configuration is unavailable');
				const { getPerlLanguageServer } = await import('@wasm-idle/lsp/perl');
				return await getPerlLanguageServer({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					perl: runtime,
					onStatus
				});
			}
		},
		{
			languages: ['json', 'yaml', 'toml', 'html', 'css', 'markdown'],
			isEnabled: () => true,
			setStatus: (status) => (documentLspStatus = status),
			load: async (currentUrl, signal, onStatus) => {
				const {
					getCssLanguageServer,
					getHtmlLanguageServer,
					getJsonLanguageServer,
					getMarkdownLanguageServer,
					getTomlLanguageServer,
					getYamlLanguageServer
				} = await import('@wasm-idle/lsp/document/client');
				const load = {
					json: getJsonLanguageServer,
					yaml: getYamlLanguageServer,
					toml: getTomlLanguageServer,
					html: getHtmlLanguageServer,
					css: getCssLanguageServer,
					markdown: getMarkdownLanguageServer
				}[activeLspLanguage as 'json' | 'yaml' | 'toml' | 'html' | 'css' | 'markdown'];
				if (!load)
					throw new Error(`Unsupported document LSP language: ${activeLspLanguage}`);
				return await load({
					currentUrl,
					rootUrl: lspAssetRootUrl,
					signal,
					onStatus
				});
			}
		}
	];

	$effect(() => {
		const monacoApi = Monaco;
		const activeModel = model;
		if (!monacoApi || !activeModel || !lspEnabled || typescriptLspStatus.state !== 'ready')
			return;
		const defaults =
			activeLspLanguage === 'typescript'
				? monacoApi.typescript.typescriptDefaults
				: activeLspLanguage === 'javascript'
					? monacoApi.typescript.javascriptDefaults
					: undefined;
		if (!defaults) return;
		const previousMode = defaults.modeConfiguration;
		const mode = { ...previousMode, definitions: false };
		const previous = defaults.getDiagnosticsOptions();
		const options = {
			...previous,
			noSyntaxValidation: true,
			noSemanticValidation: true,
			noSuggestionDiagnostics: true
		};
		// The project language server owns definitions while ready; the built-in provider
		// sees only visited models and can return the import statement as a second target.
		defaults.setModeConfiguration(mode);
		defaults.setDiagnosticsOptions(options);
		return () => {
			if (defaults.modeConfiguration === mode) defaults.setModeConfiguration(previousMode);
			if (!activeModel.isDisposed()) monacoApi.editor.setModelMarkers(activeModel, 'lsp', []);
			if (defaults.getDiagnosticsOptions() === options)
				defaults.setDiagnosticsOptions(previous);
		};
	});

	function disableAllLspStatuses() {
		for (const route of lspRoutes) route.setStatus({ state: 'disabled' });
	}
	// These workers implement incremental multi-document sync and never own
	// a user Run. Model switches close a view, not the project compiler.
	const projectKey = $derived.by(() => {
		if (!lspEnabled) return null;
		switch (activeLspLanguage) {
			case 'typescript':
			case 'javascript':
				return JSON.stringify([activeLspLanguage, typescriptLspLibUrl]);
			case 'ocaml':
				return JSON.stringify([
					activeLspLanguage,
					ocamlLspModuleUrl,
					ocamlLspManifestUrl,
					ocamlBackend,
					ocamlWasmBinaryenMode
				]);
			case 'haskell':
				return JSON.stringify([
					activeLspLanguage,
					haskellLspModuleUrl,
					haskellLspRootfsUrl,
					haskellLspBsdtarUrl,
					haskellLspIntegrity,
					settledDiagnosticArgs
				]);
			case 'zig':
				return JSON.stringify([
					activeLspLanguage,
					zigLspCompilerUrl,
					zigLspStdlibUrl,
					settledDiagnosticArgs
				]);
			default:
				return null;
		}
	});
	const project = $derived<{ server?: ProjectLanguageServer } | undefined>(
		projectKey ? {} : undefined
	);
	$effect(() => {
		const owner = project;
		return () => owner?.server?.dispose();
	});
	$effect(() => {
		const paused = diagnosticsPaused;
		project?.server?.pauseDiagnostics(paused);
	});

	async function connectProject(
		context: IMonacoLspProviderContext,
		load: () => Promise<EditorLanguageServerHandle>,
		onStatus: (status: LanguageServerStatus) => void
	) {
		const owner = project;
		if (!owner || !Monaco) return load();
		const api = Monaco;
		if (!owner.server) {
			const server = await load();
			if (context.signal.aborted || owner !== project) {
				server.dispose();
				throw new DOMException('Language server startup cancelled', 'AbortError');
			}
			if (owner.server) server.dispose();
			else owner.server = new ProjectLanguageServer(server);
		}
		const files = new Map(
			projectLspFiles.map(({ path, content }) => [
				createWorkspaceModelUri(api.Uri, path).toString(true),
				content
			])
		);
		owner.server.pauseDiagnostics(untrack(() => diagnosticsPaused));
		const view = owner.server.connect(
			activeLspLanguage,
			context.model.uri.toString(true),
			files
		);
		onStatus({ state: 'ready' });
		return view;
	}

	const resolveLspConnection = $derived<IMonacoLspProvider>(
		((key) => async (_providerLanguage: string, context: IMonacoLspProviderContext) => {
			if (context?.signal?.aborted || key !== lspConnectionKey) return null;
			const currentUrl = globalThis.location?.href || '';
			if (!lspEnabled) {
				disableAllLspStatuses();
				return null;
			}
			const route = lspRoutes.find((candidate) =>
				candidate.languages.includes(activeLspLanguage)
			);
			if (!route) return null;
			if (!route.isEnabled()) {
				route.setStatus({ state: 'disabled' });
				return null;
			}
			try {
				// This connection owns one model, including while startup is pending.
				const sessionModel = context.model;
				route.setStatus({ state: 'loading', stage: 'startup', loaded: 0, total: 1 });
				const onStatus = (status: LanguageServerStatus) => {
					if (!context.signal.aborted && key === lspConnectionKey)
						route.setStatus(status);
				};
				const load = () => route.load(currentUrl, context.signal, onStatus);
				const connection = project
					? await connectProject(context, load, onStatus)
					: await load();
				if (context?.signal?.aborted || key !== lspConnectionKey) {
					connection.dispose();
					return null;
				}
				adaptMonacoFullDocumentSync(connection, (uri) => {
					if (
						sessionModel.isDisposed() ||
						sessionModel.uri.toString(true) !== uri
					)
						return undefined;
					return { uri: sessionModel.uri.toString(true), text: sessionModel.getValue() };
				});
				return connection as unknown as Exclude<IMonacoLspProviderResult, null | undefined>;
			} catch (error) {
				if (context?.signal?.aborted || key !== lspConnectionKey) return null;
				route.setStatus({
					state: 'error',
					message: error instanceof Error ? error.message : String(error)
				});
				throw error;
			}
		})(lspConnectionKey)
	);

	// A keyed editor owns this project's cache even if the page selects another language during teardown.
	const savedHistories = untrack(() => projectHistory);
	// Models own undo history; retain them while their files remain in this workspace.
	// Keep resource caches outside effect dependencies; the active model is reactive.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const workspaceModels = new Map<string, monaco.editor.ITextModel>();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const modelViewStates = new Map<monaco.editor.ITextModel, monaco.editor.ICodeEditorViewState>();
	const originalEndings = new WeakMap<
		monaco.editor.ITextModel,
		NonNullable<ReturnType<typeof createOriginalLineEndings>>
	>();
	function rememberText(model: monaco.editor.ITextModel, text: string) {
		const endings = createOriginalLineEndings(
			text,
			model.getEOL(),
			model.getAlternativeVersionId()
		);
		if (endings) originalEndings.set(model, endings);
		else originalEndings.delete(model);
	}

	// Read the live view before switching the keyed editor can dispose its child.
	export function rememberProjectView() {
		const active = editor?.getModel();
		const view = editor?.saveViewState();
		if (active && view) modelViewStates.set(active, view);
	}

	// A Monaco URI is immutable. Give the renamed file its real URI while its source still
	// owns the native history, view state and any original per-line separators.
	export function prepareFileRename(from: string, to: string) {
		const old = workspaceModels.get(from);
		if (!Monaco || !old || old.isDisposed()) return;
		const text = originalEndings.get(old)?.text ?? old.getValue(undefined, true);
		const uri = createWorkspaceModelUri(Monaco.Uri, to);
		const renamed =
			workspaceModels.get(to) ?? Monaco.editor.createModel(text, old.getLanguageId(), uri);
		renamed.setValue(text);
		try {
			// Native undo offsets refer to the source model's normalized line endings.
			const eol = Monaco.editor.EndOfLineSequence;
			renamed.setEOL(old.getEOL() === '\r\n' ? eol.CRLF : eol.LF);
			moveModelHistory(old, renamed);
		} catch (error) {
			workspaceModels.delete(to);
			renamed.dispose();
			throw error;
		}
		workspaceModels.set(to, renamed);
		const endings = originalEndings.get(old);
		if (endings) originalEndings.set(renamed, endings);
		const view = editor?.getModel() === old ? editor.saveViewState() : modelViewStates.get(old);
		if (view) modelViewStates.set(renamed, view);
	}

	$effect(() => {
		const monacoApi = Monaco;
		const path = normalizedFilePath;
		const modelLanguage = language;
		if (!monacoApi) return;
		untrack(() => {
			const activeEditor = editor;
			const previousModel = activeEditor?.getModel();
			const previousView = activeEditor?.saveViewState();
			if (previousModel && previousView) modelViewStates.set(previousModel, previousView);
			let nextModel = workspaceModels.get(path);
			if (!nextModel || nextModel.isDisposed()) {
				const uri = createWorkspaceModelUri(monacoApi.Uri, normalizedFilePath);
				const initialValue = value ?? defaultValue;
				nextModel = monacoApi.editor.createModel(initialValue, modelLanguage, uri);
				// Monaco can restore a disposed model's history by URI, even for equal text.
				// A newly owned model must start with fresh history; cached tabs keep theirs.
				nextModel.setValue(initialValue);
				const saved = savedHistories?.get(path);
				savedHistories?.delete(path);
				if (saved?.text === initialValue) {
					if (saved.history) restoreModelHistory(nextModel, saved.history);
					if (saved.view) modelViewStates.set(nextModel, saved.view);
					if (saved.endings) originalEndings.set(nextModel, saved.endings);
					else rememberText(nextModel, initialValue);
				} else {
					rememberText(nextModel, initialValue);
				}
				workspaceModels.set(path, nextModel);
			} else if (nextModel.getLanguageId() !== modelLanguage) {
				monacoApi.editor.setModelLanguage(nextModel, modelLanguage);
			}
			model = nextModel;
			if (activeEditor && previousModel !== nextModel) {
				activeEditor.setModel(nextModel);
				const view = modelViewStates.get(nextModel);
				if (view) activeEditor.restoreViewState(view);
			}
		});
	});

	$effect(() => {
		const api = Monaco;
		const owner = editor;
		const openFile = onOpenFile;
		if (!api || !owner || !openFile) return;
		const opener = api.editor.registerEditorOpener({
			async openCodeEditor(source, resource, target) {
				if (
					source !== owner ||
					resource.scheme !== 'file' ||
					resource.authority ||
					!resource.path.startsWith('/workspace/')
				)
					return false;
				const path = resource.path.slice('/workspace/'.length);
				if (!workspacePaths?.includes(path)) return false;
				openFile(path);
				await tick();
				if (owner.getModel()?.uri.path !== resource.path) return false;
				if (target && 'startLineNumber' in target) {
					owner.setSelection(target);
					owner.revealRangeInCenterIfOutsideViewport(target);
				} else if (target) {
					owner.setPosition(target);
					owner.revealPositionInCenterIfOutsideViewport(target);
				}
				owner.focus();
				return true;
			}
		});
		return () => opener.dispose();
	});

	$effect(() => {
		if (!workspacePaths) return;
		// Temporary membership index for this effect run.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const paths = new Set(workspacePaths);
		// The empty workspace still displays an editable placeholder model.
		paths.add(normalizedFilePath);
		if (savedHistories)
			for (const path of savedHistories.keys())
				if (!paths.has(path)) savedHistories.delete(path);
		for (const [path, cachedModel] of workspaceModels) {
			if (paths.has(path)) continue;
			modelViewStates.delete(cachedModel);
			workspaceModels.delete(path);
			if (!cachedModel.isDisposed()) cachedModel.dispose();
		}
	});

	$effect(() => {
		if (Monaco) void monacoLanguageContributionLoaders[language]?.();
	});

	$effect(() => {
		if (!lspEnabled) {
			disableAllLspStatuses();
			return;
		}
		for (const route of lspRoutes) {
			if (!route.languages.includes(activeLspLanguage) || !route.isEnabled()) {
				route.setStatus({ state: 'disabled' });
			}
		}
	});

	$effect(() => {
		Monaco?.editor.setTheme(dark ? 'wasm-idle-dark' : 'wasm-idle-light');
	});

	const handleEditorLoad = (nextEditor: monaco.editor.IStandaloneCodeEditor) => {
		editor = nextEditor;
		// The wrapper applies the model and font metrics after onload. Restoring
		// against its placeholder's line height shifts the saved viewport.
		// onload runs inside the wrapper's editor-creation effect. Tab changes must not recreate it.
		const loadedModel = untrack(() => model);
		const view = loadedModel && modelViewStates.get(loadedModel);
		if (view)
			void tick().then(() => {
				if (editor === nextEditor && nextEditor.getModel() === loadedModel)
					nextEditor.restoreViewState(view);
			});
		if (monacoTestHooksEnabled()) {
			(globalThis as MonacoTestGlobal).__wasmIdleMonacoEditor = nextEditor;
		}
	};

	$effect(() => {
		if (!monacoTestHooksEnabled()) return;
		const testGlobal = globalThis as MonacoTestGlobal;
		testGlobal.__wasmIdleMonacoApi = Monaco;
		testGlobal.__wasmIdleMonacoLspStatus = {
			java: javaLspStatus,
			clangd: clangdStatus,
			python: pythonLspStatus,
			dotnet: dotnetLspStatus,
			elixir: elixirLspStatus,
			erlang: erlangLspStatus,
			gleam: gleamLspStatus,
			php: phpLspStatus,
			forth: forthLspStatus,
			c3: c3LspStatus,
			v: vLspStatus,
			d: dLspStatus,
			lean4: lean4LspStatus,
			tcl: tclLspStatus,
			pascal: pascalLspStatus,
			go: goLspStatus,
			rust: rustLspStatus,
			typescript: typescriptLspStatus,
			assemblyscript: assemblyScriptLspStatus,
			wat: watLspStatus,
			wasm: wasmLspStatus,
			zig: zigLspStatus,
			lua: luaLspStatus,
			fennel: fennelLspStatus,
			grain: grainLspStatus,
			rescript: rescriptLspStatus,
			janet: janetLspStatus,
			lisp: lispLspStatus,
			ocaml: ocamlLspStatus,
			haskell: haskellLspStatus,
			fortran: fortranLspStatus,
			graphql: graphqlLspStatus,
			duckdb: duckdbLspStatus,
			sql: sqlLspStatus,
			postgresql: postgresqlLspStatus,
			bash: bashLspStatus,
			cobol: cobolLspStatus,
			nim: nimLspStatus,
			prolog: prologLspStatus,
			ruby: rubyLspStatus,
			r: rLspStatus,
			octave: octaveLspStatus,
			awk: awkLspStatus,
			perl: perlLspStatus,
			json: documentLspStatus,
			yaml: documentLspStatus,
			toml: documentLspStatus,
			html: documentLspStatus,
			css: documentLspStatus,
			markdown: documentLspStatus
		};
	});

	$effect(() => {
		lspStatus = activeLspStatusView;
	});

	const handleEditorInput = (event: IMonacoInputEvent) => {
		// Monaco stores a leading BOM separately from the editable text.
		if (applyingValue || event.reason !== 'change' || event.model !== model) return;
		const endings = originalEndings.get(event.model);
		onChange?.(
			endings && event.event
				? endings.change(event.model, event.event)
				: event.model.getValue(undefined, true),
			{
				lines: event.model.getLineCount(),
				changes:
					endings || event.event?.isFlush || event.event?.isEolChange
						? undefined
						: event.event?.changes
			}
		);
	};

	$effect(() => {
		if (!debugView) return;
		debugView.setBreakpoints(debugLanguage ? breakpoints : []);
		debugView.setPauseState(debugLanguage ? pausedLine : null, debugLocals, debugLanguage);
	});

	$effect(() => {
		const active = editor;
		if (!active || !model || !operatorRange || active.getModel() !== model) return;
		const start = model.getPositionAt(operatorRange.start);
		const end = model.getPositionAt(operatorRange.end);
		const range = {
			startLineNumber: start.lineNumber,
			startColumn: start.column,
			endLineNumber: end.lineNumber,
			endColumn: end.column
		};
		const highlights = active.createDecorationsCollection([
			{ range, options: { inlineClassName: 'debug-current-expression' } }
		]);
		active.revealRangeInCenterIfOutsideViewport(range);
		return () => highlights.clear();
	});

	$effect(() => {
		const monacoApi = Monaco;
		const activeEditor = editor;
		void model;
		if (!monacoApi || !activeEditor || (!debugViewLanguages.has(language) && !debugLanguage))
			return;
		untrack(() => {
			debugView?.dispose();
			debugActionBindings?.dispose();
		});
		const nextDebugView = new MonacoDebugView(monacoApi, activeEditor, onBreakpointsChange);
		// The update effect applies pause data without recreating editor listeners and actions.
		debugView = nextDebugView;
		debugActionBindings = attachMonacoDebugActions(activeEditor, {
			onCursorLineChange,
			onRunToCursor,
			onAddWatch,
			onEditBreakpoint
		});
		return () => {
			debugActionBindings?.dispose();
			debugActionBindings = null;
			nextDebugView.dispose();
			if (debugView === nextDebugView) debugView = null;
		};
	});

	$effect(() => {
		if (!Monaco || !editor || !debugHoverOptions) return;
		const binding = attachMonacoDebugHover(Monaco, editor, debugHoverOptions);
		debugHoverBinding = binding;
		return () => {
			binding.dispose();
			if (debugHoverBinding === binding) debugHoverBinding = null;
		};
	});

	$effect(() => {
		// A new stop invalidates hover handles even when it stops on the same source line.
		void debugStopKey;
		debugHoverBinding?.setEnabled(debugHoverEnabled);
	});

	$effect(() => {
		const activeModel = model || editor?.getModel();
		if (
			!activeModel ||
			value === undefined ||
			(originalEndings.get(activeModel)?.text ?? activeModel.getValue(undefined, true)) ===
				value
		)
			return;
		const viewState = editor?.saveViewState();
		applyingValue = true;
		activeModel.setValue(value);
		rememberText(activeModel, value);
		if (viewState) editor?.restoreViewState(viewState);
		applyingValue = false;
	});

	$effect(() => {
		const monacoApi = Monaco;
		if (!monacoApi || !editor) return;
		const activeModel = model || editor.getModel();
		if (!activeModel) return;
		// The page resolves each diagnostic to a workspace path; other files keep their own markers.
		const markers = diagnosticMarkerLanguages.has(language)
			? compilerDiagnostics
					.filter((diagnostic) => diagnostic.fileName === normalizedFilePath)
					.map((diagnostic) => ({
						severity:
							diagnostic.severity === 'warning'
								? monacoApi.MarkerSeverity.Warning
								: diagnostic.severity === 'other'
									? monacoApi.MarkerSeverity.Info
									: monacoApi.MarkerSeverity.Error,
						message: diagnostic.message,
						startLineNumber: Math.max(1, diagnostic.lineNumber || 1),
						startColumn: Math.max(1, diagnostic.columnNumber || 1),
						endLineNumber: Math.max(1, diagnostic.lineNumber || 1),
						endColumn: Math.max(
							1,
							diagnostic.endColumnNumber || diagnostic.columnNumber || 2
						)
					}))
			: [];
		monacoApi.editor.setModelMarkers(activeModel, 'wasm-idle-compiler', markers);
	});

	$effect(() => {
		const activeModel = model || editor?.getModel();
		if (!activeModel) return;
		if (value !== undefined) return;
		const currentValue = activeModel.getValue();
		if (!isEditorDefaultSource(currentValue) && !isLegacyEditorDefaultSource(currentValue)) {
			return;
		}
		if (currentValue !== defaultValue) {
			activeModel.setValue(defaultValue);
		}
	});

	onMount(() => {
		let disposed = false;
		void (async () => {
			const [monacoComponent, workers] = await Promise.all([
				import('@seorii/monaco'),
				import('@seorii/monaco/workers')
			]);
			if (disposed) return;
			(globalThis as typeof globalThis & { MonacoEnvironment?: unknown }).MonacoEnvironment =
				workers.createMonacoEnvironment();
			MonacoEditor = monacoComponent.default;
			const languageContribution =
				monacoLanguageContributionLoaders[language]?.() ?? Promise.resolve();
			const [m] = await Promise.all([monacoComponent.loadMonaco(), languageContribution]);
			if (disposed) return;
			const monacoApi = m;
			Monaco = monacoApi;
			monacoApi.editor.defineTheme('wasm-idle-light', {
				base: 'vs',
				inherit: true,
				rules: [],
				colors: {
					'editor.background': '#ffffff',
					'editor.lineHighlightBackground': '#f6f8fa',
					'editor.lineHighlightBorder': '#00000000',
					'editorLineNumber.foreground': '#b0b8c1',
					'editorLineNumber.activeForeground': '#4e5968',
					'editorIndentGuide.background1': '#eef0f3',
					'editor.selectionBackground': '#cfe3ff',
					'editor.inactiveSelectionBackground': '#e8f3ff',
					'editorCursor.foreground': '#3182f6',
					'editorOverviewRuler.border': '#00000000',
					'scrollbar.shadow': '#00000000',
					'scrollbarSlider.background': '#d1d6db80',
					'scrollbarSlider.hoverBackground': '#b0b8c1aa'
				}
			});
			monacoApi.editor.defineTheme('wasm-idle-dark', {
				base: 'vs-dark',
				inherit: true,
				rules: [],
				colors: {
					'editor.background': '#1b1b1e',
					'editor.lineHighlightBackground': '#232327',
					'editor.lineHighlightBorder': '#00000000',
					'editorLineNumber.foreground': '#5c6169',
					'editorLineNumber.activeForeground': '#c3c7ce',
					'editorIndentGuide.background1': '#2a2a2f',
					'editor.selectionBackground': '#2f4f80',
					'editor.inactiveSelectionBackground': '#283a56',
					'editorCursor.foreground': '#4593fc',
					'editorOverviewRuler.border': '#00000000',
					'scrollbar.shadow': '#00000000',
					'editorGutter.background': '#1b1b1e',
					'scrollbarSlider.background': '#35353b80',
					'scrollbarSlider.hoverBackground': '#5c6169aa'
				}
			});
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'lean4')) {
				monacoApi.languages.register({
					id: 'lean4',
					aliases: ['Lean 4', 'lean4'],
					extensions: ['.lean']
				});
			}
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'ocaml')) {
				monacoApi.languages.register({
					id: 'ocaml',
					aliases: ['OCaml', 'ocaml'],
					extensions: ['.ml', '.mli']
				});
			}
			monacoApi.languages.setLanguageConfiguration('ocaml', ocamlLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('ocaml', ocamlMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'fsharp')) {
				monacoApi.languages.register({
					id: 'fsharp',
					aliases: ['F#', 'FSharp', 'fsharp'],
					extensions: ['.fs', '.fsx', '.fsi']
				});
			}
			monacoApi.languages.setLanguageConfiguration('fsharp', fsharpLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('fsharp', fsharpMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'd')) {
				monacoApi.languages.register({
					id: 'd',
					aliases: ['D', 'd'],
					extensions: ['.d']
				});
			}
			monacoApi.languages.setLanguageConfiguration('d', dLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('d', dMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'zig')) {
				monacoApi.languages.register({
					id: 'zig',
					aliases: ['Zig', 'zig'],
					extensions: ['.zig']
				});
			}
			monacoApi.languages.setLanguageConfiguration('zig', zigLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('zig', zigMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'wat')) {
				monacoApi.languages.register({
					id: 'wat',
					aliases: ['WAT', 'WebAssembly Text', 'wat'],
					extensions: ['.wat', '.wast']
				});
			}
			monacoApi.languages.setLanguageConfiguration('wat', watLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('wat', watMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'wasm')) {
				monacoApi.languages.register({
					id: 'wasm',
					aliases: ['WASM', 'WebAssembly Binary', 'wasm'],
					extensions: ['.wasm']
				});
			}
			monacoApi.languages.setLanguageConfiguration('wasm', wasmLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('wasm', wasmMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'lua')) {
				monacoApi.languages.register({
					id: 'lua',
					aliases: ['Lua', 'lua'],
					extensions: ['.lua']
				});
			}
			monacoApi.languages.setLanguageConfiguration('lua', luaLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('lua', luaMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'erlang')) {
				monacoApi.languages.register({
					id: 'erlang',
					aliases: ['Erlang', 'erlang', 'erl'],
					extensions: ['.erl', '.hrl']
				});
			}
			monacoApi.languages.setLanguageConfiguration('erlang', erlangLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('erlang', erlangMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'prolog')) {
				monacoApi.languages.register({
					id: 'prolog',
					aliases: ['Prolog', 'SWI-Prolog', 'prolog', 'swipl'],
					extensions: ['.prolog', '.pro']
				});
			}
			monacoApi.languages.setLanguageConfiguration('prolog', prologLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('prolog', prologMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'gleam')) {
				monacoApi.languages.register({
					id: 'gleam',
					aliases: ['Gleam', 'gleam'],
					extensions: ['.gleam']
				});
			}
			monacoApi.languages.setLanguageConfiguration('gleam', gleamLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('gleam', gleamMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'awk')) {
				monacoApi.languages.register({
					id: 'awk',
					aliases: ['AWK', 'awk', 'gawk'],
					extensions: ['.awk', '.gawk']
				});
			}
			monacoApi.languages.setLanguageConfiguration('awk', awkLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('awk', awkMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'forth')) {
				monacoApi.languages.register({
					id: 'forth',
					aliases: ['Forth', 'forth', 'gforth'],
					extensions: ['.fth', '.forth', '.4th']
				});
			}
			monacoApi.languages.setLanguageConfiguration('forth', forthLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('forth', forthMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'j')) {
				monacoApi.languages.register({
					id: 'j',
					aliases: ['J', 'j'],
					extensions: ['.ijs', '.ijt', '.ijx']
				});
			}
			monacoApi.languages.setLanguageConfiguration('j', jLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('j', jMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'bqn')) {
				monacoApi.languages.register({
					id: 'bqn',
					aliases: ['BQN', 'bqn'],
					extensions: ['.bqn']
				});
			}
			monacoApi.languages.setLanguageConfiguration('bqn', bqnLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('bqn', bqnMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'janet')) {
				monacoApi.languages.register({
					id: 'janet',
					aliases: ['Janet', 'janet'],
					extensions: ['.janet']
				});
			}
			monacoApi.languages.setLanguageConfiguration('janet', janetLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('janet', janetMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'julia')) {
				monacoApi.languages.register({
					id: 'julia',
					aliases: ['Julia', 'julia'],
					extensions: ['.jl']
				});
			}
			monacoApi.languages.setLanguageConfiguration('julia', juliaLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('julia', juliaMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'nim')) {
				monacoApi.languages.register({
					id: 'nim',
					aliases: ['Nim', 'nim', 'nimrod'],
					extensions: ['.nim', '.nims']
				});
			}
			monacoApi.languages.setLanguageConfiguration('nim', nimLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('nim', nimMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'octave')) {
				monacoApi.languages.register({
					id: 'octave',
					aliases: ['Octave', 'MATLAB', 'octave', 'matlab'],
					extensions: ['.m']
				});
			}
			monacoApi.languages.setLanguageConfiguration('octave', octaveLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('octave', octaveMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'haskell')) {
				monacoApi.languages.register({
					id: 'haskell',
					aliases: ['Haskell', 'haskell'],
					extensions: ['.hs', '.lhs']
				});
			}
			monacoApi.languages.setLanguageConfiguration('haskell', haskellLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('haskell', haskellMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'fortran')) {
				monacoApi.languages.register({
					id: 'fortran',
					aliases: ['Fortran', 'fortran', 'f90'],
					extensions: ['.f', '.for', '.f90', '.f95']
				});
			}
			monacoApi.languages.setLanguageConfiguration('fortran', fortranLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('fortran', fortranMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'cobol')) {
				monacoApi.languages.register({
					id: 'cobol',
					aliases: ['COBOL', 'GnuCOBOL', 'cobol'],
					extensions: ['.cob', '.cbl', '.cpy']
				});
			}
			monacoApi.languages.setLanguageConfiguration('cobol', cobolLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('cobol', cobolMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'toml')) {
				monacoApi.languages.register({
					id: 'toml',
					aliases: ['TOML', 'toml'],
					extensions: ['.toml']
				});
			}
			monacoApi.languages.setLanguageConfiguration('toml', tomlLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('toml', tomlMonarchTokens);
			if (!monacoApi.languages.getLanguages().some(({ id }) => id === 'lisp')) {
				monacoApi.languages.register({
					id: 'lisp',
					aliases: ['Scheme', 'Lisp', 'scheme', 'lisp'],
					extensions: ['.scm', '.ss', '.sls', '.lisp', '.lsp']
				});
			}
			monacoApi.languages.setLanguageConfiguration('lisp', schemeLanguageConfiguration);
			monacoApi.languages.setMonarchTokensProvider('lisp', schemeMonarchTokens);
		})();

		return () => {
			disposed = true;
			debugActionBindings?.dispose();
			debugActionBindings = null;
			debugView?.dispose();
			debugView = null;
			const activeModel = model || editor?.getModel();
			if (Monaco && activeModel)
				Monaco.editor.setModelMarkers(activeModel, 'wasm-idle-compiler', []);
			const testGlobal = globalThis as MonacoTestGlobal;
			if (testGlobal.__wasmIdleMonacoEditor === editor) {
				testGlobal.__wasmIdleMonacoEditor = null;
			}
			testGlobal.__wasmIdleMonacoApi = null;
			testGlobal.__wasmIdleMonacoLspStatus = null;
			lspStatus = null;
			for (const [path, cachedModel] of workspaceModels) {
				if (cachedModel.isDisposed()) continue;
				const history = savedHistories && captureModelHistory(cachedModel);
				const view = modelViewStates.get(cachedModel);
				if (savedHistories && (history || view)) {
					const endings = originalEndings.get(cachedModel);
					savedHistories.set(path, {
						history,
						view,
						endings,
						text: endings?.text ?? cachedModel.getValue(undefined, true)
					});
				}
				cachedModel.dispose();
			}
			workspaceModels.clear();
			modelViewStates.clear();
			model = undefined;
			editor = null;
		};
	});
</script>

<main>
	<div class="editor-host">
		{#if Monaco && model}
			<MonacoEditor
				{model}
				setting={editorSetting}
				lsp={resolveLspConnection}
				onload={handleEditorLoad}
				oninput={handleEditorInput}
			/>
		{/if}
	</div>
</main>

<style>
	main {
		flex: 1;
		min-width: 0;
		min-height: 0;
		display: flex;
		border-left: 0;
		position: relative;
		overflow: hidden;
	}

	.editor-host {
		flex: 1;
		min-height: 0;
		display: flex;
	}

	.editor-host > :global(main) {
		flex: 1;
		min-width: 0;
		min-height: 0;
	}

	:global(.monaco-editor .debug-current-expression) {
		background: rgb(241 174 32 / 34%);
		box-shadow: inset 0 -2px #d48a05;
		border-radius: 3px;
	}

	:global(.monaco-editor .debug-breakpoint-glyph) {
		background: #dc2626;
		border-radius: 999px;
		margin-left: 5px;
		width: 10px !important;
		height: 10px !important;
	}

	:global(.debug-paused-line-widget) {
		background: rgba(37, 99, 235, 0.16);
		box-shadow: inset 0 0 0 1px rgba(37, 99, 235, 0.12);
		border-radius: 3px;
		pointer-events: none;
	}

	:global(.monaco-editor .debug-inline-values) {
		color: var(--text-3, #475569);
		font-style: italic;
		font-weight: 500;
	}

	@media (max-width: 960px) {
		main {
			min-height: 360px;
			border-left: 0;
			border-top: 0;
		}
	}
</style>
