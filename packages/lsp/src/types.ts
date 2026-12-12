import type { C3LspAssetReceipts } from './c3/assets.js';
import type { VLspAssetReceipts } from './v/assets.js';
import type { MessageReader, MessageWriter } from 'vscode-jsonrpc';
import type { CompilerOptions } from 'typescript';
import type { LanguageToolAssetConfig } from './assets.js';
import type { DOuterAssetReceipts } from './d/assets.js';
import type { DocumentLanguageId } from './document/service.js';
import type { ElixirRuntimeAssetReceipts } from './elixir/assets.js';
import type { JavaLanguageServerConfig } from './java/language-server.js';
import type { GraphqlWorkerOptions } from './graphql/service.js';
import type { SqlWorkerOptions } from './sql/service.js';
import type {
	AwkRuntimePreflightProfile,
	HaskellRuntimeAssetReceipts,
	JanetRuntimePreflightProfile,
	PascalRuntimePreflightProfile,
	PerlRuntimePreflightProfile,
	PrologRuntimePreflightProfile,
	RubyRuntimePreflightProfile,
	RuntimeAssetIntegrityEntry,
	RuntimeAssetCacheOptions,
	TclRuntimePreflightProfile
} from '@wasm-idle/core';

export interface DuckDBBundleConfig {
	mainModule: string;
	mainWorker: string;
	pthreadWorker?: string;
}

export interface DuckDBBundles {
	mvp: DuckDBBundleConfig;
	eh?: DuckDBBundleConfig;
	coi?: DuckDBBundleConfig & { pthreadWorker: string };
}

export interface EditorLanguageServerTransport {
	reader: MessageReader;
	writer: MessageWriter;
}

export interface EditorLanguageServerHandle {
	transport: EditorLanguageServerTransport;
	syncFile?: (path: string) => void;
	dispose: () => void;
}

export interface EditorLanguageServerRuntimeOptions {
	createWorker?: () => Worker;
	currentUrl?: string;
	rootUrl?: string;
	/** Persistent verified tool assets. Overrides the global cache configuration. */
	persistentCache?: RuntimeAssetCacheOptions;
	signal?: AbortSignal;
	assetTimeoutMs?: number;
	maxAssetBytes?: number;
	startupTimeoutMs?: number;
	cpp?: LanguageToolAssetConfig & {
		/** Separate header asset for custom clangd builds; false keeps embedded headers. */
		headers?: string | false;
	};
	c3?: {
		baseUrl?: string;
		integrity?: C3LspAssetReceipts;
	};
	rescript?: {
		baseUrl?: string;
		/** Text snapshots relative to /workspace; plain ReScript projects, up to 64 source files. */
		workspaceFiles?: ReadonlyArray<{ path: string; content: string }>;
	};
	v?: {
		baseUrl?: string;
		integrity?: VLspAssetReceipts;
	};
	lean4?: {
		baseUrl?: string;
		/** Per-document shared Wasm memory ceiling; defaults to 1 GiB. */
		maxMemoryBytes?: number;
	};
	nim?: {
		/** Use the bundled page build's private-memory profiles when available. */
		bundledPrivateProfile?: boolean;
		/** External, pinned nimlsp/nimsuggest browser assets. */
		baseUrl?: string;
		workspaceFiles?: Array<{ path: string; content: string }>;
		/** Send standard didSave after opening/full changes for autosaving hosts. Default false. */
		autoSave?: boolean;
	};
	python?: {
		baseUrl?: string;
	};
	/** PHPantom's original WASI reactor. It does not currently publish diagnostics. */
	php?: {
		wasmUrl?: string;
		wasmReceipt?: RuntimeAssetIntegrityEntry;
	};
	/** Upstream forth-lsp compiled as a WASI reactor. */
	forth?: {
		wasmUrl?: string;
		wasmReceipt?: RuntimeAssetIntegrityEntry;
	};
	java?: JavaLanguageServerConfig;
	rust?: {
		compilerUrl?: string;
		expectedNetworkModuleUrls?: readonly string[];
		verifiedModuleUrls?: Readonly<Record<string, string>>;
		graphFingerprint?: string;
		runtimeProfile?: RustLanguageServerRuntimeProfile;
		targetTriple?: 'wasm32-wasip1' | 'wasm32-wasip2' | 'wasm32-wasip3';
		edition?: string;
	};
	go?: {
		compilerUrl?: string;
		/** wasm-go runtime manifest; defaults to the one next to the compiler module. */
		runtimeManifestUrl?: string;
		target?: 'wasip1/wasm' | 'wasip2/wasm' | 'wasip3/wasm' | 'js/wasm';
	};
	grain?: {
		baseUrl?: string;
		/** Read-only project snapshot mounted below file:///workspace/. */
		workspaceFiles?: ReadonlyArray<{ path: string; content: string }>;
	};
	d?: {
		moduleUrl?: string;
		manifestUrl?: string;
		integrity?: DOuterAssetReceipts;
		compileArgs?: string[];
	};
	typescript?: {
		compilerOptions?: CompilerOptions;
		extraLibs?: Record<string, string>;
		libUrl?: string;
	};
	javascript?: {
		compilerOptions?: CompilerOptions;
		extraLibs?: Record<string, string>;
		libUrl?: string;
	};
	wat?: {
		features?: Record<string, boolean>;
	};
	dotnet?: {
		moduleUrl?: string;
	};
	elixir?: {
		bundleUrl?: string;
		workerUrl?: string;
		integrity?: ElixirRuntimeAssetReceipts;
	};
	erlang?: {
		bundleUrl?: string;
		workerUrl?: string;
		integrity?: ElixirRuntimeAssetReceipts;
	};
	gleam?: {
		baseUrl?: string;
		manifestUrl?: string;
		manifestFingerprint?: string;
	};
	assemblyscript?: {
		moduleUrl?: string;
		extraFiles?: Record<string, string>;
	};
	zig?: {
		compilerUrl?: string;
		stdlibUrl?: string;
		targetTriple?: 'wasm32-wasi';
		compileArgs?: string[];
	};
	fennel?: {
		baseUrl?: string;
	};
	lua?: {
		moduleUrl?: string;
	};
	janet?: {
		baseUrl?: string;
		workerUrl?: string;
		manifestUrl?: string;
		manifestFingerprint?: string;
		profileId?: JanetRuntimePreflightProfile['profileId'];
		artifactRevision?: JanetRuntimePreflightProfile['artifactRevision'];
		janetVersion?: JanetRuntimePreflightProfile['janetVersion'];
		emscriptenVersion?: JanetRuntimePreflightProfile['emscriptenVersion'];
		manifestReceipt?: JanetRuntimePreflightProfile['manifestReceipt'];
		javascriptReceipt?: JanetRuntimePreflightProfile['javascriptReceipt'];
		wasmReceipt?: JanetRuntimePreflightProfile['wasmReceipt'];
		workerReceipt?: RuntimeAssetIntegrityEntry;
	};
	lisp?: {
		moduleUrl?: string;
		manifestUrl?: string;
		manifestFingerprint?: string;
	};
	octave?: {
		baseUrl?: string;
		workerUrl?: string;
		manifestUrl?: string;
	};
	ocaml?: {
		moduleUrl?: string;
		manifestUrl?: string;
		target?: 'js' | 'wasm';
		effectsMode?: 'cps' | 'jspi';
		wasmBinaryenMode?: 'fast' | 'full';
		packages?: string[];
	};
	haskell?: {
		moduleUrl?: string;
		rootfsUrl?: string;
		bsdtarUrl?: string;
		integrity?: HaskellRuntimeAssetReceipts;
		mainSoPath?: string;
		searchDirs?: string[];
		ghcArgs?: string;
	};
	sql?: SqlWorkerOptions;
	cobol?: {
		baseUrl?: string;
		workspaceFiles?: Array<{ path: string; content: string }>;
	};
	graphql?: GraphqlWorkerOptions;
	postgresql?: {
		/** Unmodified @postgres-language-server/wasm/lsp deployed outside the SDK. */
		moduleUrl?: string;
		/** JSON exported by postgres-language-server schema-export. */
		schema?: string;
	};
	bash?: {
		moduleUrl?: string;
		files?: Readonly<Record<string, string>>;
	};
	fortran?: {
		analyzerUrl?: string;
	};
	prolog?: {
		baseUrl?: string;
		workerUrl?: string;
		manifestUrl?: string;
		manifestFingerprint?: string;
		profileId?: PrologRuntimePreflightProfile['profileId'];
		packageRevision?: PrologRuntimePreflightProfile['packageRevision'];
		swiplRevision?: PrologRuntimePreflightProfile['swiplRevision'];
		manifestReceipt?: RuntimeAssetIntegrityEntry;
		javascriptReceipt?: RuntimeAssetIntegrityEntry;
		wasmReceipt?: RuntimeAssetIntegrityEntry;
		dataReceipt?: RuntimeAssetIntegrityEntry;
		workerReceipt?: RuntimeAssetIntegrityEntry;
	};
	ruby?: {
		baseUrl?: string;
		manifestUrl?: string;
		moduleUrl?: string;
		wasmUrl?: string;
		profileId?: RubyRuntimePreflightProfile['profileId'];
		artifactRevision?: RubyRuntimePreflightProfile['artifactRevision'];
		rubyVersion?: RubyRuntimePreflightProfile['rubyVersion'];
		rubyRevision?: RubyRuntimePreflightProfile['rubyRevision'];
		rubyWasmVersion?: RubyRuntimePreflightProfile['rubyWasmVersion'];
		rubyWasmRevision?: RubyRuntimePreflightProfile['rubyWasmRevision'];
		wasiSdkVersion?: RubyRuntimePreflightProfile['wasiSdkVersion'];
		manifestFingerprint?: RubyRuntimePreflightProfile['manifestFingerprint'];
		manifestReceipt?: RubyRuntimePreflightProfile['manifestReceipt'];
		moduleJavaScriptReceipt?: RubyRuntimePreflightProfile['moduleJavaScriptReceipt'];
		wasmReceipt?: RubyRuntimePreflightProfile['wasmReceipt'];
	};
	r?: {
		baseUrl?: string;
	};
	awk?: {
		baseUrl?: string;
		workerUrl?: string;
		manifestUrl?: string;
		manifestFingerprint?: AwkRuntimePreflightProfile['manifestFingerprint'];
		profileId?: AwkRuntimePreflightProfile['profileId'];
		goVersion?: AwkRuntimePreflightProfile['goVersion'];
		goawkVersion?: AwkRuntimePreflightProfile['goawkVersion'];
		wasmStoragePath?: AwkRuntimePreflightProfile['wasmStoragePath'];
		manifestReceipt?: AwkRuntimePreflightProfile['manifestReceipt'];
		workerReceipt?: AwkRuntimePreflightProfile['workerReceipt'];
		goShimReceipt?: AwkRuntimePreflightProfile['goShimReceipt'];
		wasmReceipt?: AwkRuntimePreflightProfile['wasmReceipt'];
	};
	perl?: {
		baseUrl?: string;
		workerUrl?: string;
		manifestUrl?: string;
		manifestFingerprint?: string;
		profileId?: PerlRuntimePreflightProfile['profileId'];
		artifactRevision?: PerlRuntimePreflightProfile['artifactRevision'];
		webperlRevision?: PerlRuntimePreflightProfile['webperlRevision'];
		perlRevision?: PerlRuntimePreflightProfile['perlRevision'];
		emscriptenRevision?: PerlRuntimePreflightProfile['emscriptenRevision'];
		manifestReceipt?: RuntimeAssetIntegrityEntry;
		javascriptReceipt?: RuntimeAssetIntegrityEntry;
		wasmReceipt?: RuntimeAssetIntegrityEntry;
		dataReceipt?: RuntimeAssetIntegrityEntry;
		workerReceipt?: RuntimeAssetIntegrityEntry;
	};
	tcl?: {
		baseUrl?: string;
		workerUrl?: string;
		manifestUrl?: string;
		manifestFingerprint?: string;
		profileId?: TclRuntimePreflightProfile['profileId'];
		artifactRevision?: TclRuntimePreflightProfile['artifactRevision'];
		waclRevision?: TclRuntimePreflightProfile['waclRevision'];
		tclRevision?: TclRuntimePreflightProfile['tclRevision'];
		requireJsRevision?: TclRuntimePreflightProfile['requireJsRevision'];
		emscriptenRevision?: TclRuntimePreflightProfile['emscriptenRevision'];
		manifestReceipt?: RuntimeAssetIntegrityEntry;
		requireJsReceipt?: RuntimeAssetIntegrityEntry;
		customDataReceipt?: RuntimeAssetIntegrityEntry;
		libraryDataReceipt?: RuntimeAssetIntegrityEntry;
		glueReceipt?: RuntimeAssetIntegrityEntry;
		wasmReceipt?: RuntimeAssetIntegrityEntry;
		workerReceipt?: RuntimeAssetIntegrityEntry;
	};
	pascal?: {
		baseUrl?: string;
		workerUrl?: string;
		manifestUrl?: string;
		compilerJavaScriptUrl?: string;
		rtlJavaScriptUrl?: string;
		systemPascalUrl?: string;
		manifestFingerprint?: string;
		profileId?: PascalRuntimePreflightProfile['profileId'];
		artifactRevision?: PascalRuntimePreflightProfile['artifactRevision'];
		pas2jsVersion?: PascalRuntimePreflightProfile['pas2jsVersion'];
		pas2jsRevision?: PascalRuntimePreflightProfile['pas2jsRevision'];
		manifestReceipt?: PascalRuntimePreflightProfile['manifestReceipt'];
		compilerJavaScriptReceipt?: PascalRuntimePreflightProfile['compilerJavaScriptReceipt'];
		rtlJavaScriptReceipt?: PascalRuntimePreflightProfile['rtlJavaScriptReceipt'];
		systemPascalReceipt?: PascalRuntimePreflightProfile['systemPascalReceipt'];
		workerReceipt?: RuntimeAssetIntegrityEntry;
	};
	document?: {
		language?: DocumentLanguageId;
	};
}

export interface RustLanguageServerRuntimeProfile {
	profileId: string;
	protocolVersion: 1;
	manifestPath: 'runtime/runtime-manifest.v3.json';
	manifestFingerprint: string;
	manifestReceipt: Readonly<{ bytes: number; sha256: string }>;
	moduleUrl: string;
}

export type EditorLanguageServerOptions = string | EditorLanguageServerRuntimeOptions;
