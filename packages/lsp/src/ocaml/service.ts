import { matchesDiagnosticPath } from '../diagnostic-path.js';
import {
	positionAt,
	uriToPath,
	type LspDiagnostic,
	type LspDocument,
	type LspDocumentContext,
	type LspPosition,
	type WorkerLanguageService
} from '../lsp.js';
import { fetchBoundedExternalAsset } from '../external-asset.js';
import {
	createRuntimeAssetCacheBackend,
	runtimeModuleSiblingUrl,
	withLockedRuntimeWorker,
	type RuntimeAssetCacheBackend
} from '@wasm-idle/core';
import { createLanguageToolModuleUrl, importLanguageToolModule } from '../runtime-module.js';
import {
	resolveLanguageToolPersistentOptions,
	resolveLanguageToolPersistentReceipt
} from '../persistent-assets.js';

export type OcamlLanguageServerTarget = 'js' | 'wasm';
export type OcamlLanguageServerEffectsMode = 'cps' | 'jspi';
export type OcamlLanguageServerBinaryenMode = 'fast' | 'full';

export interface OcamlWorkerOptions {
	moduleUrl: string;
	manifestUrl: string;
	target?: OcamlLanguageServerTarget;
	effectsMode?: OcamlLanguageServerEffectsMode;
	wasmBinaryenMode?: OcamlLanguageServerBinaryenMode;
	packages?: string[];
}

interface BrowserNativeManifestFile {
	path: string;
	url?: string;
	size?: number;
}

interface BrowserNativeManifestPackage {
	files?: BrowserNativeManifestFile[];
	[key: string]: unknown;
}

interface BrowserNativeManifestAsset {
	url: string;
	bytes: number;
	sha256: string;
}

interface BrowserNativeManifest {
	findlibConf?: BrowserNativeManifestAsset;
	tools?: Record<string, BrowserNativeManifestAsset>;
	binaryenTools?: Record<string, BrowserNativeManifestAsset>;
	runtimePack?: {
		asset?: string;
		index?: string;
		[key: string]: unknown;
	};
	ocamlLibFiles?: BrowserNativeManifestFile[];
	packages?: BrowserNativeManifestPackage[];
	[key: string]: unknown;
}

interface OcamlCompilerDiagnostic {
	file?: string | null;
	fileName?: string | null;
	line?: number;
	lineNumber?: number;
	column?: number;
	columnNumber?: number;
	endColumn?: number;
	endColumnNumber?: number;
	severity?: 'error' | 'warning' | 'other';
	message?: string;
}

interface OcamlCompilerResult {
	success: boolean;
	stdout?: string;
	stderr?: string;
	diagnostics?: OcamlCompilerDiagnostic[];
}

interface OcamlCompilerModule {
	compile(
		request: {
			files: Record<string, string>;
			entry: string;
			target: OcamlLanguageServerTarget;
			effectsMode?: OcamlLanguageServerEffectsMode;
			wasmBinaryenMode?: OcamlLanguageServerBinaryenMode;
			packages?: string[];
		},
		options: {
			system: unknown;
			toolchainRoot: string;
		}
	): Promise<OcamlCompilerResult>;
	createBrowserWorkerSystemDispatcher(options: {
		manifest: BrowserNativeManifest;
		runtimeAssets?: { persistentCache: RuntimeAssetCacheBackend };
	}): unknown;
}

interface OcamlWorkspaceFile {
	path: string;
	content: string;
}

interface OcamlCompilerHost {
	compile(request: {
		activePath: string;
		workspaceFiles: OcamlWorkspaceFile[];
		target: OcamlLanguageServerTarget;
		effectsMode: OcamlLanguageServerEffectsMode;
		wasmBinaryenMode: OcamlLanguageServerBinaryenMode;
		packages: string[];
	}): Promise<OcamlCompilerResult>;
}

type LoadOcamlCompilerHost = (
	options: OcamlWorkerOptions,
	context: LspDocumentContext
) => Promise<OcamlCompilerHost>;

const OCAML_KEYWORDS = [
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
] as const;

const OCAML_MODULES = [
	'Array',
	'Bool',
	'Bytes',
	'Char',
	'Digest',
	'Either',
	'Float',
	'Format',
	'Fun',
	'Hashtbl',
	'Int',
	'Lazy',
	'List',
	'Map',
	'Option',
	'Printf',
	'Queue',
	'Random',
	'Result',
	'Seq',
	'Set',
	'String',
	'Sys'
] as const;

const OCAML_HOVER: Record<string, string> = {
	let: 'Binds a value or function.',
	rec: 'Allows a let binding to refer to itself.',
	fun: 'Creates an anonymous function.',
	function: 'Creates a pattern-matching function.',
	match: 'Pattern matches an expression.',
	module: 'Declares or references a module.',
	type: 'Declares a type.',
	open: 'Brings a module into scope.',
	Printf: 'Formatted output functions.',
	List: 'List operations.',
	Option: 'Optional value helpers.',
	Result: 'Success/error value helpers.',
	String: 'String operations.',
	Array: 'Mutable array operations.'
};

const normalizeWorkspacePath = (value: string, fallback = 'main.ml') => {
	const normalized = value
		.trim()
		.replaceAll('\\', '/')
		.replace(/^\/workspace\//u, '')
		.replace(/^\/+/u, '')
		.split('/')
		.filter((part) => part && part !== '.' && part !== '..')
		.join('/');
	return normalized || fallback;
};

const diagnosticSeverity = (severity: OcamlCompilerDiagnostic['severity']): 1 | 2 | 3 =>
	severity === 'warning' ? 2 : severity === 'other' ? 3 : 1;

const diagnosticFor = (diagnostic: OcamlCompilerDiagnostic): LspDiagnostic => {
	const line = Math.max(0, Number(diagnostic.lineNumber ?? diagnostic.line ?? 1) - 1);
	const character = Math.max(0, Number(diagnostic.columnNumber ?? diagnostic.column ?? 1) - 1);
	const endCharacter = Math.max(
		character + 1,
		Number(
			diagnostic.endColumnNumber ??
				diagnostic.endColumn ??
				diagnostic.columnNumber ??
				diagnostic.column ??
				character + 2
		) - 1
	);
	return {
		range: {
			start: { line, character },
			end: { line, character: endCharacter }
		},
		severity: diagnosticSeverity(diagnostic.severity),
		source: 'ocaml',
		message: String(diagnostic.message || 'OCaml diagnostic')
	};
};

const rewriteAbsoluteBundleUrl = (url: string | undefined, manifestUrl: string) => {
	if (!url || /^[a-z]+:/iu.test(url)) return url;
	const manifestLocation = new URL(manifestUrl, globalThis.location?.href || undefined);
	const basePath = manifestLocation.pathname.replace(
		/\/wasm-of-js-of-ocaml\/browser-native-bundle\/browser-native-manifest\.v1\.json$/u,
		''
	);
	return new URL(`${basePath}${url}`, manifestLocation.origin).toString();
};

const rewriteManifestAsset = (
	asset: BrowserNativeManifestAsset,
	manifestUrl: string
): BrowserNativeManifestAsset => ({
	...asset,
	url: rewriteAbsoluteBundleUrl(asset.url, manifestUrl) || asset.url
});

const rewriteManifest = (manifest: BrowserNativeManifest, manifestUrl: string) => ({
	...manifest,
	...(manifest.findlibConf
		? { findlibConf: rewriteManifestAsset(manifest.findlibConf, manifestUrl) }
		: {}),
	...(manifest.tools
		? {
				tools: Object.fromEntries(
					Object.entries(manifest.tools).map(([key, value]) => [
						key,
						rewriteManifestAsset(value, manifestUrl)
					])
				)
			}
		: {}),
	...(manifest.binaryenTools
		? {
				binaryenTools: Object.fromEntries(
					Object.entries(manifest.binaryenTools).map(([key, value]) => [
						key,
						rewriteManifestAsset(value, manifestUrl)
					])
				)
			}
		: {}),
	...(manifest.runtimePack
		? {
				runtimePack: {
					...manifest.runtimePack,
					...(manifest.runtimePack.asset
						? {
								asset: rewriteAbsoluteBundleUrl(
									manifest.runtimePack.asset,
									manifestUrl
								)
							}
						: {}),
					...(manifest.runtimePack.index
						? {
								index: rewriteAbsoluteBundleUrl(
									manifest.runtimePack.index,
									manifestUrl
								)
							}
						: {})
				}
			}
		: {}),
	ocamlLibFiles: (manifest.ocamlLibFiles || []).map((file) => ({
		...file,
		...(file.url ? { url: rewriteAbsoluteBundleUrl(file.url, manifestUrl) } : {})
	})),
	packages: (manifest.packages || []).map((manifestPackage) => ({
		...manifestPackage,
		files: (manifestPackage.files || []).map((file) => ({
			...file,
			...(file.url ? { url: rewriteAbsoluteBundleUrl(file.url, manifestUrl) } : {})
		}))
	}))
});

async function loadDefaultOcamlCompilerHost(
	options: OcamlWorkerOptions,
	context: LspDocumentContext
): Promise<OcamlCompilerHost> {
	const policy = resolveLanguageToolPersistentOptions();
	// Custom manifests without a trusted outer receipt stay on the original network path.
	const manifestReceipt = await resolveLanguageToolPersistentReceipt(options.manifestUrl, {});
	const persistentCache =
		policy.persistentCache.enabled && manifestReceipt?.sha256
			? createRuntimeAssetCacheBackend(policy.persistentCache)
			: undefined;
	const toolWorkerUrl = runtimeModuleSiblingUrl(
		'../browser-harness/native-tool-worker.js',
		options.moduleUrl
	);
	const [compilerModule, manifest, toolWorker] = await Promise.all([
		(async () => {
			context.reportProgress('load-ocaml-compiler');
			const module = await importLanguageToolModule<Partial<OcamlCompilerModule>>(
				options.moduleUrl
			);
			if (typeof module.compile !== 'function') {
				throw new Error('wasm-of-js-of-ocaml bundle must export compile');
			}
			if (typeof module.createBrowserWorkerSystemDispatcher !== 'function') {
				throw new Error(
					'wasm-of-js-of-ocaml bundle must export createBrowserWorkerSystemDispatcher'
				);
			}
			return module as OcamlCompilerModule;
		})(),
		(async () => {
			context.reportProgress('load-ocaml-manifest');
			return rewriteManifest(
				JSON.parse(
					new TextDecoder().decode(
						await fetchBoundedExternalAsset({
							url: options.manifestUrl,
							label: 'OCaml manifest',
							integrity: manifestReceipt,
							persistentCache: policy.persistentCache,
							cache: 'no-store'
						})
					)
				) as BrowserNativeManifest,
				options.manifestUrl
			);
		})(),
		toolWorkerUrl && createLanguageToolModuleUrl(toolWorkerUrl)
	]);

	return {
		async compile(request) {
			const compile = () =>
				compilerModule.compile(
					{
						files: Object.fromEntries(
							request.workspaceFiles.map((file) => [file.path, file.content])
						),
						entry: request.activePath,
						target: request.target,
						effectsMode: request.effectsMode,
						wasmBinaryenMode: request.wasmBinaryenMode,
						...(request.packages.length ? { packages: request.packages } : {})
					},
					{
						system: compilerModule.createBrowserWorkerSystemDispatcher({
							manifest,
							...(persistentCache ? { runtimeAssets: { persistentCache } } : {})
						}),
						toolchainRoot: '/static/toolchain'
					}
				);
			// Each compiler tool runs in its own nested Worker.
			return await withLockedRuntimeWorker(
				toolWorkerUrl,
				toolWorker ? { url: toolWorker } : undefined,
				compile
			);
		}
	};
}

const wordAt = (text: string, position: LspPosition) => {
	const line = text.split(/\r\n|[\r\n]/u)[position.line] || '';
	const character = Math.max(0, Math.min(position.character, line.length));
	return (
		(line.slice(0, character).match(/[A-Za-z_][A-Za-z0-9_']*$/u)?.[0] || '') +
		(line.slice(character).match(/^[A-Za-z0-9_']*/u)?.[0] || '')
	);
};

export function createOcamlWorkerService(
	loadCompilerHost: LoadOcamlCompilerHost = loadDefaultOcamlCompilerHost
): WorkerLanguageService {
	let compileProject:
		| ((activePath: string, files: OcamlWorkspaceFile[]) => Promise<OcamlCompilerResult>)
		| undefined;
	// The bundled OCaml compiler builds every .ml/.mli in one invocation.
	// Use one stable entry (the linker places the entry module last), and
	// distribute its result to every open document in this project revision.
	let project:
		| {
				entry: string;
				files: readonly { path: string; content: string }[];
				result: Promise<OcamlCompilerResult>;
		  }
		| undefined;

	const collectWorkspaceFiles = (document: LspDocument, context: LspDocumentContext) => {
		const activePath = normalizeWorkspacePath(uriToPath(document.uri));
		const files = new Map<string, string>();
		for (const nextDocument of context.documents.values()) {
			const path = normalizeWorkspacePath(uriToPath(nextDocument.uri));
			if (!/\.(?:ml|mli)$/u.test(path)) continue;
			files.set(path, path === activePath ? document.text : nextDocument.text);
		}
		files.set(activePath, document.text);
		return {
			activePath,
			workspaceFiles: Array.from(files, ([path, content]) => ({ path, content })).sort(
				(a, b) => a.path.localeCompare(b.path)
			)
		};
	};

	const isCurrentDocumentDiagnostic = (
		diagnostic: OcamlCompilerDiagnostic,
		activePath: string,
		workspaceFiles: readonly { path: string }[]
	) => {
		const fileName = diagnostic.fileName ?? diagnostic.file;
		if (!fileName) return true;
		return matchesDiagnosticPath(normalizeWorkspacePath(fileName), activePath, workspaceFiles);
	};

	return {
		name: 'wasm-idle-ocaml-lsp',
		diagnosticScheduling: 'latest-only',
		diagnosticDelay: 900,
		workspaceDiagnostics: true,
		capabilities: {
			completionProvider: { triggerCharacters: ['.', '#'] },
			hoverProvider: true
		},
		async initialize(options, context) {
			const config = (options || {}) as OcamlWorkerOptions;
			if (!config.moduleUrl || !config.manifestUrl) {
				throw new Error('OCaml language server requires moduleUrl and manifestUrl');
			}
			project = undefined;
			compileProject = undefined;
			// Effects configure the generated Wasm program. Browser JSPI support does
			// not change the LSP transport or a new project's compiler defaults.
			const settings = {
				target: config.target ?? 'js',
				effectsMode: config.effectsMode ?? 'cps',
				wasmBinaryenMode: config.wasmBinaryenMode ?? 'fast',
				packages: config.packages ?? []
			};
			const compiler = await loadCompilerHost({ ...config, ...settings }, context);
			compileProject = (activePath, workspaceFiles) =>
				compiler.compile({ activePath, workspaceFiles, ...settings });
		},
		async diagnostics(document, context) {
			if (!compileProject || !document.text.trim()) return [];
			const { activePath, workspaceFiles } = collectWorkspaceFiles(document, context);
			if (
				!project ||
				workspaceFiles.length !== project.files.length ||
				workspaceFiles.some(
					({ path, content }, i) =>
						path !== project!.files[i].path || content !== project!.files[i].content
				)
			) {
				const entry =
					workspaceFiles.find(({ path }) => /(?:^|\/)main\.ml$/iu.test(path))?.path ??
					workspaceFiles.filter(({ path }) => path.endsWith('.ml')).at(-1)?.path ??
					activePath;
				context.reportProgress('ocaml-diagnostics');
				const result = compileProject(entry, workspaceFiles);
				project = { entry, files: workspaceFiles, result };
				void result.catch(() => {
					if (project?.result === result) project = undefined;
				});
			}
			const { entry, result: pending } = project;
			const result = await pending;
			const diagnostics = (result.diagnostics || [])
				.filter((diagnostic) =>
					diagnostic.fileName || diagnostic.file
						? isCurrentDocumentDiagnostic(diagnostic, activePath, workspaceFiles)
						: entry === activePath
				)
				.map(diagnosticFor);
			return result.diagnostics?.length || result.success || entry !== activePath
				? diagnostics
				: [
						{
							range: {
								start: positionAt(document.text, 0),
								end: positionAt(document.text, Math.min(document.text.length, 1))
							},
							severity: 1,
							source: 'ocaml',
							message: result.stderr || result.stdout || 'OCaml compilation failed'
						}
					];
		},
		completion() {
			return {
				isIncomplete: false,
				items: [
					...OCAML_KEYWORDS.map((label) => ({ label, kind: 14 })),
					...OCAML_MODULES.map((label) => ({
						label,
						kind: 9,
						detail: OCAML_HOVER[label] || 'OCaml module'
					}))
				]
			};
		},
		hover(document, position) {
			const word = wordAt(document.text, position);
			const description = OCAML_HOVER[word];
			if (typeof description !== 'string') return null;
			return {
				contents: {
					kind: 'markdown',
					value: `\`${word}\`\n\n${description}`
				}
			};
		}
	};
}
