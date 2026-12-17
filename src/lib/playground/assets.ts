import {
	resolveRuntimeAssetCacheOptions,
	resolveRuntimeAssetLockEntryFromManifest,
	type RuntimeAssetCacheOptions
} from '@wasm-idle/core';
import { BUNDLED_CLANG_ASSET_INTEGRITY } from '$lib/playground/clangAssetIntegrity';
import { snapshotDOuterAssetConfig, type DOuterAssetReceipts } from '$lib/playground/dOuterAssets';
import type { ElixirRuntimeAssetReceipts } from '$lib/playground/elixirAssets';
import {
	snapshotFortranExecutionAssetReceipts,
	type FortranExecutionAssetReceipts
} from '$lib/playground/fortranAssets';
import { normalizeTeaVmBaseUrl, resolveTeaVmBaseUrl } from '$lib/playground/teavmConfig';
import {
	WASM_GLEAM_ASSET_VERSION,
	WASM_GLEAM_RUNNER_RECEIPT
} from '$lib/playground/wasmGleamVersion';
import {
	WASM_FORTH_ASSET_VERSION,
	WASM_FORTH_RUNTIME_PROFILE,
	WASM_FORTH_RUNNER_RECEIPT
} from '$lib/playground/wasmForthVersion';
import {
	WASM_BQN_ASSET_VERSION,
	WASM_BQN_RUNTIME_PROFILE,
	WASM_BQN_RUNNER_RECEIPT
} from '$lib/playground/wasmBqnVersion';
import { WASM_BASH_RUNTIME_BUNDLE } from '$lib/playground/wasmBashVersion';
import {
	WASM_CLOJURESCRIPT_ASSET_VERSION,
	WASM_CLOJURESCRIPT_RUNNER_RECEIPT,
	WASM_CLOJURESCRIPT_RUNTIME_PROFILE
} from '$lib/playground/wasmClojureScriptVersion';
import {
	WASM_RESCRIPT_ASSET_VERSION,
	WASM_RESCRIPT_RUNNER_RECEIPT,
	WASM_RESCRIPT_RUNTIME_PROFILE
} from '$lib/playground/wasmReScriptVersion';
import {
	WASM_J_ASSET_VERSION,
	WASM_J_RUNNER_RECEIPT,
	WASM_J_RUNTIME_PROFILE
} from '$lib/playground/wasmJVersion';
import { WASM_JANET_RUNTIME_BUNDLE } from '$lib/playground/wasmJanetVersion';
import { WASM_FENNEL_COMPILER_RECEIPT } from '$lib/playground/wasmFennelVersion';
import { WASM_TEAL_COMPILER_RECEIPT } from '$lib/playground/wasmTealVersion';
import {
	WASM_GOLFSCRIPT_ASSET_VERSION,
	WASM_GOLFSCRIPT_INTERPRETER_RECEIPT
} from '$lib/playground/wasmGolfscriptVersion';
import { WASM_JULIA_RUNTIME_BUNDLE } from '$lib/playground/wasmJuliaVersion';
import {
	WASM_LISP_ASSET_VERSION,
	WASM_LISP_MANIFEST_RECEIPT
} from '$lib/playground/wasmLispVersion';
import { WASM_NIM_RUNTIME_BUNDLE } from '$lib/playground/wasmNimVersion';
import { WASM_PASCAL_RUNTIME_BUNDLE } from '$lib/playground/wasmPascalVersion';
import { WASM_AWK_RUNTIME_BUNDLE } from '$lib/playground/wasmAwkVersion';
import {
	WASM_PROLOG_ASSET_VERSION,
	WASM_PROLOG_RUNNER_RECEIPT,
	WASM_PROLOG_RUNTIME_PROFILE
} from '$lib/playground/wasmPrologVersion';
import { WASM_PERL_RUNTIME_BUNDLE } from '$lib/playground/wasmPerlVersion';
import { WASM_TCL_RUNTIME_BUNDLE } from '$lib/playground/wasmTclVersion';
import { WASM_TINYGO_EXECUTABLE_GRAPH_PROFILE } from '$lib/playground/wasmTinyGoVersion';
import { WASM_GRAPHQL_RUNNER_RECEIPT } from '$lib/playground/wasmGraphqlVersion';
import { WASM_OBJECTIVEC_ASSET_RECEIPTS } from '$lib/playground/wasmObjectiveCVersion';
import { supportsJspi } from '@wasm-idle/core/jspi';
import { PRIVATE_DEBUG_MANIFEST_RECEIPT } from './wasmDebugPrivateVersion';
import { WASM_DEBUG_RUNTIME_PROFILE } from '$lib/playground/wasmDebugVersion';
import {
	RUBY_RUNTIME_BUNDLE,
	RUBY_RUNTIME_MANIFEST_PATH,
	RUBY_RUNTIME_MODULE_STORAGE_PATH,
	RUBY_RUNTIME_WASM_STORAGE_PATH,
	TEAVM_RUNTIME_ASSET_NAMES,
	TEAVM_RUNTIME_ASSET_RECEIPTS,
	RuntimeConfigurationError,
	snapshotBashRuntimePreflightProfile,
	snapshotAwkRuntimePreflightProfile,
	snapshotJanetRuntimePreflightProfile,
	snapshotJuliaRuntimePreflightProfile,
	snapshotNimRuntimePreflightProfile,
	snapshotPascalRuntimePreflightProfile,
	snapshotPerlRuntimePreflightProfile,
	snapshotPrologRuntimePreflightProfile,
	snapshotRubyRuntimePreflightProfile,
	snapshotTclRuntimePreflightProfile,
	snapshotTeaVmRuntimeAssetReceipts,
	type HaskellRuntimeAssetReceipts,
	type AwkRuntimePreflightProfile,
	type RubyRuntimePreflightProfile
} from '@wasm-idle/core';
import { WASM_FORTRAN_EXECUTION_ASSET_RECEIPTS } from '$lib/playground/wasmFortranExecutionAssets';
import { WASM_D_OUTER_ASSET_RECEIPTS } from '$lib/playground/wasmDIntegrity';
import { WASM_ZIG_ASSET_RECEIPTS } from '$lib/playground/wasmZigVersion';
import {
	snapshotZigExecutionAssetReceipts,
	type ZigExecutionAssetReceipts
} from '$lib/playground/zigAssets';
import type {
	RuntimeAssetIntegrityEntry as CoreRuntimeAssetIntegrityEntry,
	RuntimeAssetKeySource
} from '@wasm-idle/core';
import type {
	ObjectiveCAssetIntegrityMap,
	ObjectiveCAssetName
} from '@wasm-idle/llvm-core/objective-c';

export type RuntimeAssetRuntime = 'python' | 'java' | 'clang' | 'clangd';

export interface RuntimeAssetLoadRequest {
	runtime: RuntimeAssetRuntime;
	asset: string;
	reportProgress: (loaded: number, total?: number) => void;
	signal?: AbortSignal;
}

export interface RuntimeAssetDataResult {
	data: string | ArrayBuffer | Uint8Array | Blob;
	mimeType?: string;
	transferOwnership?: boolean;
}

export interface RuntimeAssetUrlResult {
	url: string | URL;
}

export type RuntimeAssetLoaderResult =
	| RuntimeAssetDataResult
	| RuntimeAssetUrlResult
	| string
	| URL
	| ArrayBuffer
	| Uint8Array
	| Blob
	| null
	| undefined;

export type RuntimeAssetLoader = (
	request: RuntimeAssetLoadRequest
) => RuntimeAssetLoaderResult | Promise<RuntimeAssetLoaderResult>;

export type RuntimeAssetIntegrityEntry = CoreRuntimeAssetIntegrityEntry;

export type RuntimeAssetIntegrityMap = Record<string, string | RuntimeAssetIntegrityEntry>;

export interface RuntimeAssetConfig {
	persistentCache?: import('@wasm-idle/core').RuntimeAssetCacheOptions;
	baseUrl?: string;
	loader?: RuntimeAssetLoader;
	loaderKey?: string;
	integrity?: RuntimeAssetIntegrityMap;
	allowedBaseUrls?: string[];
	/** Opt in to the pinned C/C++ sysroot split only for the built-in Clang asset profile. */
	bundledLanguageSysroots?: boolean;
}

export interface RustRuntimeAssetConfig {
	compilerUrl?: string;
	manifestUrl?: string;
	debugModuleUrl?: string;
	executableGraphFingerprint?: string;
	profileId?: string;
	protocolVersion?: number;
	manifestPath?: string;
	manifestFingerprint?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	assetReceipts?: RuntimeAssetIntegrityMap;
}

export interface DebugRuntimeAssetConfig {
	baseUrl?: string;
	manifestUrl?: string;
	manifestSha256?: string;
}

export interface GoRuntimeAssetConfig {
	compilerUrl?: string;
	manifestUrl?: string;
}

export interface DRuntimeAssetConfig {
	moduleUrl?: string;
	manifestUrl?: string;
	integrity?: DOuterAssetReceipts;
}

export interface DotnetRuntimeAssetConfig {
	moduleUrl?: string;
}

export interface OcamlRuntimeAssetConfig {
	moduleUrl?: string;
	manifestUrl?: string;
	moduleReceipt?: RuntimeAssetIntegrityEntry;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
}

export interface TinyGoRuntimeAssetConfig {
	moduleUrl?: string;
	appUrl?: string;
	executableGraphFingerprint?: string;
	assetLoader?: TinyGoRuntimeAssetLoader;
	assetLoaderKey?: string;
	profileId?: string;
	protocolVersion?: number;
	manifestPath?: string;
	manifestFingerprint?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	assetReceipts?: RuntimeAssetIntegrityMap;
}

export interface ElixirRuntimeAssetConfig {
	bundleUrl?: string;
	integrity?: ElixirRuntimeAssetReceipts;
}

export interface ErlangRuntimeAssetConfig {
	bundleUrl?: string;
	integrity?: ElixirRuntimeAssetReceipts;
}

export interface TypeScriptRuntimeAssetConfig {
	moduleUrl?: string;
	/** Optional official JavaScript-only bundle; must match its generated receipt. */
	javascriptModuleUrl?: string;
	coffeeScriptModuleUrl?: string;
	libUrl?: string;
}

export interface WatRuntimeAssetConfig {
	moduleUrl?: string;
}

export interface LuaRuntimeAssetConfig {
	moduleUrl?: string;
}

export interface FennelRuntimeAssetConfig {
	compilerUrl?: string;
}

export interface TealRuntimeAssetConfig {
	compilerUrl?: string;
}

export interface HaskellRuntimeAssetConfig {
	moduleUrl?: string;
	rootfsUrl?: string;
	bsdtarUrl?: string;
	integrity?: HaskellRuntimeAssetReceipts;
	mainSoPath?: string;
	searchDirs?: string[];
}

export interface FortranRuntimeAssetConfig {
	baseUrl?: string;
	f2cWasmUrl?: string;
	libf2cUrl?: string;
	f2cHeaderUrl?: string;
	analyzerUrl?: string;
	integrity?: FortranExecutionAssetReceipts;
}

export interface CobolRuntimeAssetConfig {
	baseUrl?: string;
}

export interface VRuntimeAssetConfig {
	baseUrl?: string;
}

export interface ObjectiveCRuntimeAssetConfig {
	baseUrl?: string;
	libobjcUrl?: string;
	headersUrl?: string;
	libgnustepBaseUrl?: string;
	libgnustepBaseObjectUrl?: string;
	foundationHeadersUrl?: string;
	libffiUrl?: string;
	integrity?: ObjectiveCAssetIntegrityMap;
}

export interface ZigRuntimeAssetConfig {
	compilerUrl?: string;
	stdlibUrl?: string;
	integrity?: ZigExecutionAssetReceipts;
}

export interface LispRuntimeAssetConfig {
	moduleUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	/** Optional raw JSON byte receipt; distinct from the canonical manifest fingerprint. */
	manifestReceipt?: RuntimeAssetIntegrityEntry;
}

export interface ResolvedLispRuntimeAssetConfig {
	moduleUrl: string;
	manifestUrl: string;
	manifestFingerprint: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
}

export interface RubyRuntimeAssetConfig {
	/** Keep full stdlib compatibility, but load its data separately from the core Wasm. */
	splitStdlib?: boolean;
	baseUrl?: string;
	manifestUrl?: string;
	moduleUrl?: string;
	wasmUrl?: string;
	profileId?: string;
	artifactRevision?: string;
	rubyVersion?: string;
	rubyRevision?: string;
	rubyWasmVersion?: string;
	rubyWasmRevision?: string;
	wasiSdkVersion?: string;
	manifestFingerprint?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	moduleJavaScriptReceipt?: RuntimeAssetIntegrityEntry;
	wasmReceipt?: RuntimeAssetIntegrityEntry;
}

export interface ResolvedRubyRuntimeAssetConfig {
	splitStdlib?: boolean;
	baseUrl: string;
	manifestUrl: string;
	moduleUrl: string;
	wasmUrl: string;
	preflightKey: string;
	preflightProfile: Readonly<Required<RubyRuntimePreflightProfile>>;
}

export interface RRuntimeAssetConfig {
	baseUrl?: string;
}

export interface OctaveRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
}

export interface PrologRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	packageRevision?: string;
	swiplRevision?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	javascriptReceipt?: RuntimeAssetIntegrityEntry;
	wasmReceipt?: RuntimeAssetIntegrityEntry;
	dataReceipt?: RuntimeAssetIntegrityEntry;
	workerReceipt?: Readonly<{ bytes: number; sha256: string }>;
}

export interface GleamRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	workerReceipt?: Readonly<{ bytes: number; sha256: string }>;
}

export interface PerlRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	artifactRevision?: string;
	webperlRevision?: string;
	perlRevision?: string;
	emscriptenRevision?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	javascriptReceipt?: RuntimeAssetIntegrityEntry;
	wasmReceipt?: RuntimeAssetIntegrityEntry;
	dataReceipt?: RuntimeAssetIntegrityEntry;
	workerReceipt?: Readonly<{ bytes: number; sha256: string }>;
}

export interface TclRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	artifactRevision?: string;
	waclRevision?: string;
	tclRevision?: string;
	requireJsRevision?: string;
	emscriptenRevision?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	requireJsReceipt?: RuntimeAssetIntegrityEntry;
	customDataReceipt?: RuntimeAssetIntegrityEntry;
	libraryDataReceipt?: RuntimeAssetIntegrityEntry;
	glueReceipt?: RuntimeAssetIntegrityEntry;
	wasmReceipt?: RuntimeAssetIntegrityEntry;
	workerReceipt?: Readonly<{ bytes: number; sha256: string }>;
}

export interface AwkRuntimeAssetConfig {
	wasmStoragePath?: AwkRuntimePreflightProfile['wasmStoragePath'];
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	goVersion?: string;
	goawkVersion?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	workerReceipt?: RuntimeAssetIntegrityEntry;
	goShimReceipt?: RuntimeAssetIntegrityEntry;
	wasmReceipt?: RuntimeAssetIntegrityEntry;
}

export interface PascalRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	compilerJavaScriptUrl?: string;
	rtlJavaScriptUrl?: string;
	systemPascalUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	artifactRevision?: string;
	pas2jsVersion?: string;
	pas2jsRevision?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	compilerJavaScriptReceipt?: RuntimeAssetIntegrityEntry;
	rtlJavaScriptReceipt?: RuntimeAssetIntegrityEntry;
	systemPascalReceipt?: RuntimeAssetIntegrityEntry;
	workerReceipt?: Readonly<{ bytes: number; sha256: string }>;
}

export interface ForthRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	implementationVersion?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	runtimeReceipt?: RuntimeAssetIntegrityEntry;
	workerReceipt?: Readonly<{ bytes: number; sha256: string }>;
}

export interface ForthRuntimePreflightProfile {
	readonly profileId: string;
	readonly implementationVersion: string;
	readonly manifestFingerprint: string;
	readonly manifestReceipt?: Readonly<{ bytes?: number; sha256: string }>;
	readonly runtimeReceipt?: Readonly<{ bytes?: number; sha256: string }>;
}

export interface JRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	sourceRevision?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	moduleReceipt?: RuntimeAssetIntegrityEntry;
	wasmReceipt?: RuntimeAssetIntegrityEntry;
	workerReceipt?: Readonly<{ bytes: number; sha256: string }>;
}

export interface JRuntimePreflightProfile {
	readonly profileId: string;
	readonly sourceRevision: string;
	readonly manifestFingerprint: string;
	readonly manifestReceipt?: Readonly<{ bytes?: number; sha256: string }>;
	readonly moduleReceipt?: Readonly<{ bytes?: number; sha256: string }>;
	readonly wasmReceipt?: Readonly<{
		bytes?: number;
		sha256: string;
		uncompressedBytes?: number;
		uncompressedSha256?: string;
	}>;
}

export interface BqnRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	sourceRevision?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	moduleReceipt?: RuntimeAssetIntegrityEntry;
	wasmReceipt?: RuntimeAssetIntegrityEntry;
	workerReceipt?: Readonly<{ bytes: number; sha256: string }>;
}

export interface BqnRuntimePreflightProfile {
	readonly profileId: string;
	readonly sourceRevision: string;
	readonly manifestFingerprint: string;
	readonly manifestReceipt?: Readonly<{ bytes?: number; sha256: string }>;
	readonly moduleReceipt?: Readonly<{ bytes?: number; sha256: string }>;
	readonly wasmReceipt?: Readonly<{
		bytes?: number;
		sha256: string;
		uncompressedBytes?: number;
		uncompressedSha256?: string;
	}>;
}

export interface JanetRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	artifactRevision?: string;
	janetVersion?: string;
	emscriptenVersion?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	javascriptReceipt?: RuntimeAssetIntegrityEntry;
	wasmReceipt?: RuntimeAssetIntegrityEntry;
	workerReceipt?: Readonly<{ bytes: number; sha256: string }>;
}

export interface JuliaRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	packageRevision?: string;
	importedByCommit?: string;
	juliaVersion?: string;
	emscriptenVersion?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	javascriptReceipt?: RuntimeAssetIntegrityEntry;
	wasmReceipt?: RuntimeAssetIntegrityEntry;
	dataReceipt?: RuntimeAssetIntegrityEntry;
	workerReceipt?: Readonly<{ bytes: number; sha256: string }>;
}

export interface NimRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	artifactRevision?: string;
	nimRevision?: string;
	llvmRevision?: string;
	memfsRevision?: string;
	emscriptenRevision?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	nimJavaScriptReceipt?: RuntimeAssetIntegrityEntry;
	nimWasmReceipt?: RuntimeAssetIntegrityEntry;
	nimbaseReceipt?: RuntimeAssetIntegrityEntry;
	clangJavaScriptReceipt?: RuntimeAssetIntegrityEntry;
	clangWasmReceipt?: RuntimeAssetIntegrityEntry;
	lldWasmReceipt?: RuntimeAssetIntegrityEntry;
	memfsWasmReceipt?: RuntimeAssetIntegrityEntry;
	sysrootReceipt?: RuntimeAssetIntegrityEntry;
	workerReceipt?: Readonly<{ bytes: number; sha256: string }>;
}

export interface BashRuntimeAssetConfig {
	baseUrl?: string;
	manifestUrl?: string;
	moduleUrl?: string;
	wasmerWasmUrl?: string;
	webcUrl?: string;
	workerUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	bashPackageVersion?: string;
	bashSourceRevision?: string;
	wasmerSdkVersion?: string;
	wasmerSdkPackageIntegrity?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	sdkJavaScriptReceipt?: RuntimeAssetIntegrityEntry;
	wasmerWasmReceipt?: RuntimeAssetIntegrityEntry;
	webcReceipt?: RuntimeAssetIntegrityEntry;
}

export interface ClojureScriptRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	sourceRevision?: string;
	integrationRevision?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	compilerReceipt?: RuntimeAssetIntegrityEntry;
	workerReceipt?: Readonly<{ bytes: number; sha256: string }>;
}

export interface ClojureScriptRuntimePreflightProfile {
	readonly profileId: string;
	readonly sourceRevision: string;
	readonly integrationRevision: string;
	readonly manifestFingerprint: string;
	readonly manifestReceipt?: Readonly<{ bytes?: number; sha256: string }>;
	readonly compilerReceipt?: Readonly<{
		bytes?: number;
		sha256: string;
		uncompressedBytes?: number;
		uncompressedSha256?: string;
	}>;
}

export interface ReScriptRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
	manifestFingerprint?: string;
	profileId?: string;
	sourceRevision?: string;
	manifestReceipt?: RuntimeAssetIntegrityEntry;
	compilerReceipt?: RuntimeAssetIntegrityEntry;
	workerReceipt?: Readonly<{ bytes: number; sha256: string }>;
}

export interface ReScriptRuntimePreflightProfile {
	readonly profileId: string;
	readonly sourceRevision: string;
	readonly manifestFingerprint: string;
	readonly manifestReceipt?: Readonly<{ bytes?: number; sha256: string }>;
	readonly compilerReceipt?: Readonly<{
		bytes?: number;
		sha256: string;
		uncompressedBytes?: number;
		uncompressedSha256?: string;
	}>;
}

export interface SwiftRuntimeAssetConfig {
	baseUrl?: string;
	workerUrl?: string;
	manifestUrl?: string;
}

export interface SqliteRuntimeAssetConfig {
	moduleUrl?: string;
	wasmUrl?: string;
}

export interface AssemblyScriptRuntimeAssetConfig {
	moduleUrl?: string;
}

export interface DuckDbRuntimeAssetConfig {
	moduleUrl?: string;
}

export interface PostgresqlRuntimeAssetConfig {
	moduleUrl?: string;
}

export interface PhpRuntimeAssetConfig {
	moduleUrl?: string;
}

export interface PlaygroundRuntimeAssets extends RuntimeAssetKeySource {
	/** Mirror of the pinned Scala.js compiler assets; integrity cannot be overridden. */
	scala?: { baseUrl?: string };
	javaLsp?: {
		baseUrl?: string;
		assets?: readonly {
			readonly path: 'javacs-runtime.mjs' | 'javacs.wasm' | 'jdk-platform.zip';
			readonly bytes: number;
			readonly sha256: string;
		}[];
	};
	python?: RuntimeAssetConfig;
	java?: RuntimeAssetConfig;
	clang?: RuntimeAssetConfig;
	clangd?: RuntimeAssetConfig;
	debug?: DebugRuntimeAssetConfig;
	rust?: RustRuntimeAssetConfig;
	go?: GoRuntimeAssetConfig;
	d?: DRuntimeAssetConfig;
	dotnet?: DotnetRuntimeAssetConfig;
	ocaml?: OcamlRuntimeAssetConfig;
	tinygo?: TinyGoRuntimeAssetConfig;
	elixir?: ElixirRuntimeAssetConfig;
	erlang?: ErlangRuntimeAssetConfig;
	typescript?: TypeScriptRuntimeAssetConfig;
	wat?: WatRuntimeAssetConfig;
	lua?: LuaRuntimeAssetConfig;
	fennel?: FennelRuntimeAssetConfig;
	teal?: TealRuntimeAssetConfig;
	haskell?: HaskellRuntimeAssetConfig;
	fortran?: FortranRuntimeAssetConfig;
	cobol?: CobolRuntimeAssetConfig;
	v?: VRuntimeAssetConfig;
	objectivec?: ObjectiveCRuntimeAssetConfig;
	zig?: ZigRuntimeAssetConfig;
	lisp?: LispRuntimeAssetConfig;
	ruby?: RubyRuntimeAssetConfig;
	r?: RRuntimeAssetConfig;
	octave?: OctaveRuntimeAssetConfig;
	prolog?: PrologRuntimeAssetConfig;
	gleam?: GleamRuntimeAssetConfig;
	perl?: PerlRuntimeAssetConfig;
	tcl?: TclRuntimeAssetConfig;
	awk?: AwkRuntimeAssetConfig;
	pascal?: PascalRuntimeAssetConfig;
	graphql?: { workerUrl?: string; workerReceipt?: Readonly<{ bytes: number; sha256: string }> };
	forth?: ForthRuntimeAssetConfig;
	j?: JRuntimeAssetConfig;
	bqn?: BqnRuntimeAssetConfig;
	janet?: JanetRuntimeAssetConfig;
	julia?: JuliaRuntimeAssetConfig;
	c3?: { baseUrl?: string };
	grain?: { baseUrl?: string };
	hy?: { baseUrl?: string };
	coconut?: { baseUrl?: string };
	aheui?: { baseUrl?: string };
	apecode?: { baseUrl?: string };
	golfscript?: { interpreterUrl?: string };
	nim?: NimRuntimeAssetConfig;
	bash?: BashRuntimeAssetConfig;
	clojurescript?: ClojureScriptRuntimeAssetConfig;
	rescript?: ReScriptRuntimeAssetConfig;
	swift?: SwiftRuntimeAssetConfig;
	assemblyscript?: AssemblyScriptRuntimeAssetConfig;
	duckdb?: DuckDbRuntimeAssetConfig;
	postgresql?: PostgresqlRuntimeAssetConfig;
	sqlite?: SqliteRuntimeAssetConfig;
	php?: PhpRuntimeAssetConfig;
}

export interface TinyGoRuntimeAssetLoaderRequest {
	assetPath: string;
	assetUrl: string;
	label: string;
}

export type TinyGoRuntimeAssetLoaderResult =
	| RuntimeAssetDataResult
	| RuntimeAssetUrlResult
	| string
	| URL
	| ArrayBuffer
	| Uint8Array
	| Blob
	| null
	| undefined;

export type TinyGoRuntimeAssetLoader = (
	request: TinyGoRuntimeAssetLoaderRequest
) => TinyGoRuntimeAssetLoaderResult | Promise<TinyGoRuntimeAssetLoaderResult>;

export interface ResolvedRuntimeAssetConfig {
	persistentCache?: import('@wasm-idle/core').RuntimeAssetCacheOptions;
	/** Built-in lock prefix; custom loaders use only explicitly supplied receipts. */
	assetPrefix?: string;
	baseUrl: string;
	loader?: RuntimeAssetLoader;
	integrity?: RuntimeAssetIntegrityMap;
	allowedBaseUrls?: string[];
	useAssetBridge: boolean;
}

export interface ResolvedFortranRuntimeAssetConfig {
	baseUrl: string;
	f2cWasmUrl: string;
	libf2cUrl: string;
	f2cHeaderUrl: string;
	analyzerUrl: string;
	integrity: FortranExecutionAssetReceipts;
}

export interface ResolvedDRuntimeAssetConfig {
	moduleUrl: string;
	manifestUrl: string;
	integrity: DOuterAssetReceipts;
}

export interface ResolvedObjectiveCRuntimeAssetConfig {
	baseUrl: string;
	libobjcUrl: string;
	headersUrl: string;
	libgnustepBaseUrl: string;
	libgnustepBaseObjectUrl: string;
	foundationHeadersUrl: string;
	libffiUrl: string;
	integrity: ObjectiveCAssetIntegrityMap;
}

export interface ResolvedZigRuntimeAssetConfig {
	compilerUrl: string;
	stdlibUrl: string;
	integrity: ZigExecutionAssetReceipts;
}

export const PYTHON_RUNTIME_LOAD_ASSETS = [
	'pyodide.mjs',
	'pyodide.asm.mjs',
	'pyodide-lock.json',
	'pyodide.asm.wasm',
	'python_stdlib.zip'
] as const;

export const JAVA_RUNTIME_LOAD_ASSETS = TEAVM_RUNTIME_ASSET_NAMES;

export const CLANG_RUNTIME_LOAD_ASSETS = [
	'runtime-manifest.v1.json',
	'bin/memfs.wasm.gz',
	'bin/clang.wasm.gz',
	'bin/lld.wasm.gz',
	'bin/sysroot.tar.gz'
] as const;

export const CLANGD_RUNTIME_LOAD_ASSETS = [
	'clangd.js',
	'clangd.wasm.gz',
	'clangd.headers.json.gz'
] as const;

export const RUNTIME_LOAD_ASSETS = {
	python: PYTHON_RUNTIME_LOAD_ASSETS,
	java: JAVA_RUNTIME_LOAD_ASSETS,
	clang: CLANG_RUNTIME_LOAD_ASSETS,
	clangd: CLANGD_RUNTIME_LOAD_ASSETS
} satisfies Record<RuntimeAssetRuntime, readonly string[]>;

interface RuntimeAssetFolderConfig {
	folder: string;
	virtualBaseUrl: string;
	resolveRootBaseUrl?: (rootUrl: string, currentUrl: string) => string;
	resolveConfiguredBaseUrl?: (baseUrl: string, currentUrl: string) => string;
}

const normalizeBaseUrl = (baseUrl: string, currentUrl = '') => {
	const normalized = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
	return currentUrl ? new URL(normalized, currentUrl).href : normalized;
};

const resolveConfiguredUrl = (url: string, currentUrl = '') =>
	currentUrl ? new URL(url, currentUrl).href : url;

const resolveAllowedBaseUrls = (urls: string[] | undefined, currentUrl = '') =>
	urls?.map((url) => normalizeBaseUrl(url, currentUrl));

const useAssetBridgeForConfig = (
	config: RuntimeAssetConfig | undefined,
	integrity = config?.integrity
) => !!config?.loader || !!integrity || !!config?.allowedBaseUrls?.length;

const resolveRuntimeAssetIntegrity = (
	runtime: RuntimeAssetRuntime,
	config: RuntimeAssetConfig | undefined
): RuntimeAssetIntegrityMap | undefined => {
	if (runtime === 'java') {
		return snapshotTeaVmRuntimeAssetReceipts(
			config?.integrity === undefined ? TEAVM_RUNTIME_ASSET_RECEIPTS : config.integrity
		);
	}
	if (config?.integrity) return config.integrity;
	if (runtime === 'clang' && !config?.baseUrl && !config?.loader) {
		return BUNDLED_CLANG_ASSET_INTEGRITY;
	}
	return undefined;
};

const normalizeRootUrl = (rootUrl: string) =>
	rootUrl.endsWith('/') ? rootUrl.slice(0, -1) : rootUrl;

const resolveFolderRuntimeBaseUrl = (folder: string, rootUrl = '', currentUrl = '') =>
	normalizeBaseUrl(
		rootUrl ? `${normalizeRootUrl(rootUrl) || ''}/${folder}/` : `${folder}/`,
		currentUrl
	);

const normalizeTeaVmConfiguredBaseUrl = (baseUrl: string, currentUrl = '') =>
	currentUrl
		? new URL(normalizeTeaVmBaseUrl(baseUrl), currentUrl).href
		: normalizeTeaVmBaseUrl(baseUrl);

const RUNTIME_ASSET_FOLDERS = {
	python: {
		folder: 'pyodide',
		virtualBaseUrl: 'https://wasm-idle.invalid/python/'
	},
	java: {
		folder: 'teavm',
		virtualBaseUrl: 'https://wasm-idle.invalid/java/',
		resolveRootBaseUrl: (rootUrl: string, currentUrl: string) =>
			rootUrl
				? resolveTeaVmBaseUrl(rootUrl, currentUrl)
				: normalizeBaseUrl('teavm/', currentUrl),
		resolveConfiguredBaseUrl: normalizeTeaVmConfiguredBaseUrl
	},
	clang: {
		folder: 'clang',
		virtualBaseUrl: 'https://wasm-idle.invalid/clang/'
	},
	clangd: {
		folder: 'clangd',
		virtualBaseUrl: 'https://wasm-idle.invalid/clangd/'
	}
} satisfies Record<RuntimeAssetRuntime, RuntimeAssetFolderConfig>;

const resolveRuntimeRootBaseUrl = (
	config: RuntimeAssetFolderConfig,
	rootUrl = '',
	currentUrl = ''
) =>
	config.resolveRootBaseUrl?.(rootUrl, currentUrl) ||
	resolveFolderRuntimeBaseUrl(config.folder, rootUrl, currentUrl);

const resolveRuntimeConfiguredBaseUrl = (
	config: RuntimeAssetFolderConfig,
	baseUrl: string,
	currentUrl = ''
) =>
	config.resolveConfiguredBaseUrl?.(baseUrl, currentUrl) || normalizeBaseUrl(baseUrl, currentUrl);

export function resolveRuntimeAssetConfig(
	runtime: RuntimeAssetRuntime,
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = '',
	callCache?: RuntimeAssetCacheOptions
): ResolvedRuntimeAssetConfig {
	const config = resolveRuntimeAssetConfigWithoutCache(runtime, options, currentUrl);
	const runtimeConfig = typeof options === 'object' ? options?.[runtime] : undefined;
	const persistentCache = resolveRuntimeAssetCacheOptions(
		typeof options === 'object' ? options?.persistentCache : undefined,
		runtimeConfig?.persistentCache,
		callCache
	);
	const assetPrefix =
		!config.loader && !runtimeConfig?.baseUrl
			? RUNTIME_ASSET_FOLDERS[runtime].folder
			: undefined;
	return {
		...config,
		persistentCache,
		assetPrefix,
		useAssetBridge: config.useAssetBridge || (persistentCache.enabled && !!assetPrefix)
	};
}

function resolveRuntimeAssetConfigWithoutCache(
	runtime: RuntimeAssetRuntime,
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
): ResolvedRuntimeAssetConfig {
	const runtimeFolder = RUNTIME_ASSET_FOLDERS[runtime];
	if (typeof options === 'string') {
		const integrity = resolveRuntimeAssetIntegrity(runtime, undefined);
		return {
			baseUrl: resolveRuntimeRootBaseUrl(runtimeFolder, options, currentUrl),
			...(integrity ? { integrity } : {}),
			useAssetBridge: !!integrity
		};
	}

	const runtimeConfig = options?.[runtime];
	const integrity = resolveRuntimeAssetIntegrity(runtime, runtimeConfig);
	const allowedBaseUrls = resolveAllowedBaseUrls(runtimeConfig?.allowedBaseUrls, currentUrl);
	if (runtimeConfig?.baseUrl) {
		return {
			baseUrl: resolveRuntimeConfiguredBaseUrl(
				runtimeFolder,
				runtimeConfig.baseUrl,
				currentUrl
			),
			loader: runtimeConfig.loader,
			integrity,
			allowedBaseUrls,
			useAssetBridge: useAssetBridgeForConfig(runtimeConfig, integrity)
		};
	}

	if (options?.rootUrl) {
		return {
			baseUrl: resolveRuntimeRootBaseUrl(runtimeFolder, options.rootUrl, currentUrl),
			loader: runtimeConfig?.loader,
			integrity,
			allowedBaseUrls,
			useAssetBridge: useAssetBridgeForConfig(runtimeConfig, integrity)
		};
	}

	if (runtimeConfig?.loader) {
		return {
			baseUrl: runtimeFolder.virtualBaseUrl,
			loader: runtimeConfig.loader,
			integrity,
			allowedBaseUrls,
			useAssetBridge: true
		};
	}

	if (runtimeConfig?.integrity || runtimeConfig?.allowedBaseUrls?.length) {
		return {
			baseUrl: resolveRuntimeRootBaseUrl(runtimeFolder, '', currentUrl),
			integrity,
			allowedBaseUrls,
			useAssetBridge: true
		};
	}

	return {
		baseUrl: resolveRuntimeRootBaseUrl(runtimeFolder, '', currentUrl),
		...(integrity ? { integrity } : {}),
		useAssetBridge: !!integrity
	};
}

export function resolveRustCompilerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredCompilerUrl =
		typeof options === 'object' ? options?.rust?.compilerUrl : undefined;

	if (!configuredCompilerUrl) return '';
	return currentUrl ? new URL(configuredCompilerUrl, currentUrl).href : configuredCompilerUrl;
}

export function resolveDebugRuntimeUrls(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredDebug = typeof options === 'object' ? options?.debug : undefined;
	const configuredBaseUrl = configuredDebug?.baseUrl;
	const rootUrl = (typeof options === 'string' ? options : options?.rootUrl) || '';
	const sharedBaseUrl = resolveFolderRuntimeBaseUrl('wasm-debug', rootUrl, currentUrl);
	const privateBaseUrl = resolveFolderRuntimeBaseUrl('wasm-debug-private', rootUrl, currentUrl);
	const bundledBaseUrl =
		!configuredDebug?.manifestUrl && supportsJspi() ? privateBaseUrl : sharedBaseUrl;
	const baseUrl = configuredBaseUrl
		? normalizeBaseUrl(configuredBaseUrl, currentUrl)
		: bundledBaseUrl;
	const configuredManifestUrl = configuredDebug?.manifestUrl;
	const manifestUrl = configuredManifestUrl
		? resolveConfiguredUrl(configuredManifestUrl, currentUrl)
		: new URL('runtime-manifest.v2.json', baseUrl).href;
	const bundledReceipt =
		baseUrl === privateBaseUrl
			? PRIVATE_DEBUG_MANIFEST_RECEIPT
			: baseUrl === sharedBaseUrl
				? WASM_DEBUG_RUNTIME_PROFILE.manifestReceipt
				: undefined;
	const explicitManifestSha256 = configuredDebug?.manifestSha256?.trim();
	const manifestReceipt = explicitManifestSha256
		? Object.freeze({ sha256: explicitManifestSha256 })
		: manifestUrl === new URL('runtime-manifest.v2.json', baseUrl).href
			? bundledReceipt
			: undefined;
	return {
		baseUrl,
		manifestUrl,
		manifestReceipt
	};
}

export function resolveRustDebugModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredDebugModuleUrl =
		typeof options === 'object' ? options?.rust?.debugModuleUrl : undefined;
	if (configuredDebugModuleUrl) {
		return currentUrl
			? new URL(configuredDebugModuleUrl, currentUrl).href
			: configuredDebugModuleUrl;
	}

	const compilerUrl = resolveRustCompilerUrl(options, currentUrl);
	if (!compilerUrl) return '';
	try {
		const compiler = currentUrl ? new URL(compilerUrl, currentUrl) : new URL(compilerUrl);
		const debugModule = new URL('./debug-instrumenter.js', compiler);
		debugModule.search = compiler.search;
		return debugModule.href;
	} catch {
		const queryIndex = compilerUrl.indexOf('?');
		const path = queryIndex >= 0 ? compilerUrl.slice(0, queryIndex) : compilerUrl;
		const query = queryIndex >= 0 ? compilerUrl.slice(queryIndex) : '';
		const slashIndex = path.lastIndexOf('/');
		return `${slashIndex >= 0 ? path.slice(0, slashIndex + 1) : ''}debug-instrumenter.js${query}`;
	}
}

export function resolveGoCompilerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredCompilerUrl =
		typeof options === 'object' ? options?.go?.compilerUrl : undefined;

	if (!configuredCompilerUrl) return '';
	return currentUrl ? new URL(configuredCompilerUrl, currentUrl).href : configuredCompilerUrl;
}

export function resolveDModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredModuleUrl = typeof options === 'object' ? options?.d?.moduleUrl : undefined;

	if (configuredModuleUrl) {
		return resolveConfiguredUrl(configuredModuleUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-d/index.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-d/index.js`,
			currentUrl
		);
	}

	return '';
}

export function resolveDRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
): ResolvedDRuntimeAssetConfig {
	const moduleUrl = resolveDModuleUrl(options, currentUrl);
	if (!moduleUrl) {
		throw new TypeError('D runtime is not configured. Set runtimeAssets.d.moduleUrl.');
	}
	const configuredManifestUrl = typeof options === 'object' ? options?.d?.manifestUrl : undefined;
	let manifestUrl: string;
	if (configuredManifestUrl) {
		manifestUrl = resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	} else {
		const module = new URL(moduleUrl);
		const manifest = new URL('runtime/runtime-manifest.v1.json', module);
		manifest.search = module.search;
		manifestUrl = manifest.href;
	}
	return snapshotDOuterAssetConfig({
		moduleUrl,
		manifestUrl,
		integrity:
			(typeof options === 'object' && options?.d?.integrity) || WASM_D_OUTER_ASSET_RECEIPTS
	});
}

export function resolveDotnetModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredModuleUrl =
		typeof options === 'object' ? options?.dotnet?.moduleUrl : undefined;

	if (configuredModuleUrl) {
		return resolveConfiguredUrl(configuredModuleUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-dotnet/index.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-dotnet/index.js`,
			currentUrl
		);
	}

	return '';
}

export function resolveOcamlModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredModuleUrl = typeof options === 'object' ? options?.ocaml?.moduleUrl : undefined;

	if (configuredModuleUrl) {
		return currentUrl ? new URL(configuredModuleUrl, currentUrl).href : configuredModuleUrl;
	}
	if (typeof options === 'string') {
		return currentUrl
			? new URL(
					`${normalizeRootUrl(options)}/wasm-of-js-of-ocaml/browser-native/src/index.js`,
					currentUrl
				).href
			: `${normalizeRootUrl(options)}/wasm-of-js-of-ocaml/browser-native/src/index.js`;
	}
	if (options?.rootUrl) {
		return currentUrl
			? new URL(
					`${normalizeRootUrl(options.rootUrl)}/wasm-of-js-of-ocaml/browser-native/src/index.js`,
					currentUrl
				).href
			: `${normalizeRootUrl(options.rootUrl)}/wasm-of-js-of-ocaml/browser-native/src/index.js`;
	}
	return '';
}

export function resolveOcamlManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.ocaml?.manifestUrl : undefined;

	if (configuredManifestUrl) {
		return currentUrl ? new URL(configuredManifestUrl, currentUrl).href : configuredManifestUrl;
	}
	if (typeof options === 'string') {
		return currentUrl
			? new URL(
					`${normalizeRootUrl(options)}/wasm-of-js-of-ocaml/browser-native-bundle/browser-native-manifest.v1.json`,
					currentUrl
				).href
			: `${normalizeRootUrl(options)}/wasm-of-js-of-ocaml/browser-native-bundle/browser-native-manifest.v1.json`;
	}
	if (options?.rootUrl) {
		return currentUrl
			? new URL(
					`${normalizeRootUrl(options.rootUrl)}/wasm-of-js-of-ocaml/browser-native-bundle/browser-native-manifest.v1.json`,
					currentUrl
				).href
			: `${normalizeRootUrl(options.rootUrl)}/wasm-of-js-of-ocaml/browser-native-bundle/browser-native-manifest.v1.json`;
	}
	return '';
}

export function resolveTinyGoAppUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredAppUrl = typeof options === 'object' ? options?.tinygo?.appUrl : undefined;

	if (configuredAppUrl) {
		return resolveConfiguredUrl(configuredAppUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-tinygo/index.html`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-tinygo/index.html`,
			currentUrl
		);
	}

	return '';
}

function deriveTinyGoModuleUrlFromAppUrl(appUrl: string, currentUrl = '') {
	const resolvedAppUrl = resolveConfiguredUrl(appUrl, currentUrl);
	const [withoutHash, hash = ''] = resolvedAppUrl.split('#', 2);
	const [withoutQuery, query = ''] = withoutHash.split('?', 2);
	let moduleUrlPath = withoutQuery;
	if (moduleUrlPath.endsWith('/index.html')) {
		moduleUrlPath = `${moduleUrlPath.slice(0, -'index.html'.length)}upstream.js`;
	} else if (moduleUrlPath.endsWith('/')) {
		moduleUrlPath = `${moduleUrlPath}upstream.js`;
	} else {
		moduleUrlPath = `${moduleUrlPath.replace(/\/$/, '')}/upstream.js`;
	}
	return `${moduleUrlPath}${query ? `?${query}` : ''}${hash ? `#${hash}` : ''}`;
}

function pinTinyGoExecutableModuleUrl(moduleUrl: string, currentUrl = '') {
	const entryReceipt =
		WASM_TINYGO_EXECUTABLE_GRAPH_PROFILE.modules[
			WASM_TINYGO_EXECUTABLE_GRAPH_PROFILE.entryPath
		];
	if (!entryReceipt) {
		throw new RuntimeConfigurationError('TinyGo executable graph entry receipt is missing', {
			phase: 'asset',
			runtimeId: 'TINYGO'
		});
	}
	let parsed: URL | undefined;
	try {
		parsed = currentUrl ? new URL(moduleUrl, currentUrl) : new URL(moduleUrl);
	} catch {
		// Relative URLs without a current document stay relative until browser resolution.
	}
	if (parsed?.protocol === 'http:' || parsed?.protocol === 'https:') {
		if (parsed.username || parsed.password || parsed.hash) {
			throw new RuntimeConfigurationError('TinyGo executable module URL is unsafe', {
				phase: 'asset',
				runtimeId: 'TINYGO'
			});
		}
		const receiptQuery = `?v=${entryReceipt.sha256}`;
		if (parsed.search && parsed.search !== receiptQuery) {
			throw new RuntimeConfigurationError(
				'TinyGo executable module URL must use its exact receipt query pin',
				{ phase: 'asset', runtimeId: 'TINYGO' }
			);
		}
		parsed.search = receiptQuery;
		return parsed.href;
	}
	if (!parsed) {
		const [withoutHash, hash = ''] = moduleUrl.split('#', 2);
		const [withoutQuery, query = ''] = withoutHash.split('?', 2);
		if (hash || (query && query !== `v=${entryReceipt.sha256}`)) {
			throw new RuntimeConfigurationError(
				'TinyGo executable module URL must use its exact receipt query pin',
				{ phase: 'asset', runtimeId: 'TINYGO' }
			);
		}
		return `${withoutQuery}?v=${entryReceipt.sha256}`;
	}
	return moduleUrl;
}

export function resolveTinyGoModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredModuleUrl =
		typeof options === 'object' ? options?.tinygo?.moduleUrl : undefined;

	if (configuredModuleUrl) {
		return pinTinyGoExecutableModuleUrl(
			resolveConfiguredUrl(configuredModuleUrl, currentUrl),
			currentUrl
		);
	}

	const configuredLegacyAppUrl =
		typeof options === 'object' ? options?.tinygo?.appUrl : undefined;

	if (configuredLegacyAppUrl) {
		return pinTinyGoExecutableModuleUrl(
			deriveTinyGoModuleUrlFromAppUrl(configuredLegacyAppUrl, currentUrl),
			currentUrl
		);
	}

	if (typeof options === 'string') {
		return pinTinyGoExecutableModuleUrl(
			resolveConfiguredUrl(
				`${normalizeRootUrl(options) || ''}/wasm-tinygo/upstream.js`,
				currentUrl
			),
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return pinTinyGoExecutableModuleUrl(
			resolveConfiguredUrl(
				`${normalizeRootUrl(options.rootUrl) || ''}/wasm-tinygo/upstream.js`,
				currentUrl
			),
			currentUrl
		);
	}

	return '';
}

export function resolveElixirBundleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBundleUrl =
		typeof options === 'object' ? options?.elixir?.bundleUrl : undefined;

	if (configuredBundleUrl) {
		return resolveConfiguredUrl(configuredBundleUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-elixir/bundle.avm`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-elixir/bundle.avm`,
			currentUrl
		);
	}

	return '';
}

export function resolveErlangBundleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBundleUrl =
		(typeof options === 'object' && options?.erlang?.bundleUrl) ||
		(typeof options === 'object' && options?.elixir?.bundleUrl);

	if (configuredBundleUrl) {
		return resolveConfiguredUrl(configuredBundleUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-elixir/bundle.avm`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-elixir/bundle.avm`,
			currentUrl
		);
	}

	return '';
}

export function resolveTypeScriptModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = '',
	entryModule = 'index.js'
) {
	const configuredModuleUrl =
		typeof options === 'object' ? options?.typescript?.moduleUrl : undefined;

	if (configuredModuleUrl) {
		return resolveConfiguredUrl(configuredModuleUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-typescript/${entryModule}`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-typescript/${entryModule}`,
			currentUrl
		);
	}

	return '';
}

export function resolveWatModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredModuleUrl = typeof options === 'object' ? options?.wat?.moduleUrl : undefined;

	if (configuredModuleUrl) {
		return resolveConfiguredUrl(configuredModuleUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-wat/index.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-wat/index.js`,
			currentUrl
		);
	}

	return '';
}

export function resolveLuaModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredModuleUrl = typeof options === 'object' ? options?.lua?.moduleUrl : undefined;

	if (configuredModuleUrl) {
		return resolveConfiguredUrl(configuredModuleUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-lua/index.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-lua/index.js`,
			currentUrl
		);
	}

	return '';
}

export function resolveFennelCompilerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredCompilerUrl =
		typeof options === 'object' ? options?.fennel?.compilerUrl : undefined;

	if (configuredCompilerUrl) {
		return resolveConfiguredUrl(configuredCompilerUrl, currentUrl);
	}

	const rootUrl = typeof options === 'string' ? options : options?.rootUrl;
	if (rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(rootUrl) || ''}/${WASM_FENNEL_COMPILER_RECEIPT.path}`,
			currentUrl
		);
	}

	return '';
}

export function resolveTealCompilerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredCompilerUrl =
		typeof options === 'object' ? options?.teal?.compilerUrl : undefined;

	if (configuredCompilerUrl) {
		return resolveConfiguredUrl(configuredCompilerUrl, currentUrl);
	}

	const rootUrl = typeof options === 'string' ? options : options?.rootUrl;
	if (rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(rootUrl) || ''}/${WASM_TEAL_COMPILER_RECEIPT.path}`,
			currentUrl
		);
	}

	return '';
}

export function resolveZigCompilerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredCompilerUrl =
		typeof options === 'object' ? options?.zig?.compilerUrl : undefined;

	if (configuredCompilerUrl) {
		return resolveConfiguredUrl(configuredCompilerUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-zig/zig_small.wasm`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-zig/zig_small.wasm`,
			currentUrl
		);
	}

	return '';
}

export function resolveHaskellModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredModuleUrl =
		typeof options === 'object' ? options?.haskell?.moduleUrl : undefined;

	if (configuredModuleUrl) {
		return resolveConfiguredUrl(configuredModuleUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-haskell/dyld.mjs`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-haskell/dyld.mjs`,
			currentUrl
		);
	}

	return '';
}

export function resolveHaskellRootfsUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredRootfsUrl =
		typeof options === 'object' ? options?.haskell?.rootfsUrl : undefined;

	if (configuredRootfsUrl) {
		return resolveConfiguredUrl(configuredRootfsUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-haskell/rootfs.tar.zst`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-haskell/rootfs.tar.zst`,
			currentUrl
		);
	}

	return '';
}

export function resolveHaskellBsdtarUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBsdtarUrl =
		typeof options === 'object' ? options?.haskell?.bsdtarUrl : undefined;

	if (configuredBsdtarUrl) {
		return resolveConfiguredUrl(configuredBsdtarUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-haskell/bsdtar.wasm`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-haskell/bsdtar.wasm`,
			currentUrl
		);
	}

	return '';
}

export function resolveFortranBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.fortran?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-fortran/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-fortran/`,
			currentUrl
		);
	}

	return normalizeBaseUrl('/wasm-fortran/', currentUrl);
}

function resolveFortranAssetUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl: string,
	configKey: keyof Pick<
		FortranRuntimeAssetConfig,
		'f2cWasmUrl' | 'libf2cUrl' | 'f2cHeaderUrl' | 'analyzerUrl'
	>,
	defaultAsset: string
) {
	const configuredUrl = typeof options === 'object' ? options?.fortran?.[configKey] : undefined;

	if (configuredUrl) {
		return resolveConfiguredUrl(configuredUrl, currentUrl);
	}

	return resolveConfiguredUrl(
		new URL(defaultAsset, resolveFortranBaseUrl(options, currentUrl)).href,
		currentUrl
	);
}

export function resolveFortranF2cWasmUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveFortranAssetUrl(options, currentUrl, 'f2cWasmUrl', 'f2c.wasm');
}

export function resolveFortranLibf2cUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveFortranAssetUrl(options, currentUrl, 'libf2cUrl', 'libf2c.a');
}

export function resolveFortranF2cHeaderUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveFortranAssetUrl(options, currentUrl, 'f2cHeaderUrl', 'f2c.h');
}

export function resolveFortranAnalyzerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveFortranAssetUrl(options, currentUrl, 'analyzerUrl', 'analyzer.js');
}

export function resolveFortranRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
): ResolvedFortranRuntimeAssetConfig {
	const configuredIntegrity =
		typeof options === 'object' ? options?.fortran?.integrity : undefined;
	return {
		baseUrl: resolveFortranBaseUrl(options, currentUrl),
		f2cWasmUrl: resolveFortranF2cWasmUrl(options, currentUrl),
		libf2cUrl: resolveFortranLibf2cUrl(options, currentUrl),
		f2cHeaderUrl: resolveFortranF2cHeaderUrl(options, currentUrl),
		analyzerUrl: resolveFortranAnalyzerUrl(options, currentUrl),
		integrity: snapshotFortranExecutionAssetReceipts(
			configuredIntegrity === undefined
				? WASM_FORTRAN_EXECUTION_ASSET_RECEIPTS
				: configuredIntegrity
		)
	};
}

export function resolveCobolBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.cobol?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-cobol/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-cobol/`,
			currentUrl
		);
	}

	return normalizeBaseUrl('/wasm-cobol/', currentUrl);
}

export function resolveVBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.v?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-v/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(`${normalizeRootUrl(options.rootUrl) || ''}/wasm-v/`, currentUrl);
	}

	return normalizeBaseUrl('/wasm-v/', currentUrl);
}

export function resolveObjectiveCBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl =
		typeof options === 'object' ? options?.objectivec?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-objectivec/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-objectivec/`,
			currentUrl
		);
	}

	return normalizeBaseUrl('/wasm-objectivec/', currentUrl);
}

function resolveObjectiveCAssetUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl: string,
	configKey: keyof Pick<
		ObjectiveCRuntimeAssetConfig,
		| 'libobjcUrl'
		| 'headersUrl'
		| 'libgnustepBaseUrl'
		| 'libgnustepBaseObjectUrl'
		| 'foundationHeadersUrl'
		| 'libffiUrl'
	>,
	defaultAsset: string
) {
	const configuredUrl =
		typeof options === 'object' ? options?.objectivec?.[configKey] : undefined;

	if (configuredUrl) {
		return resolveConfiguredUrl(configuredUrl, currentUrl);
	}

	return resolveConfiguredUrl(
		new URL(defaultAsset, resolveObjectiveCBaseUrl(options, currentUrl)).href,
		currentUrl
	);
}

export function resolveObjectiveCLibobjcUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveObjectiveCAssetUrl(options, currentUrl, 'libobjcUrl', 'libobjc.a');
}

export function resolveObjectiveCHeadersUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveObjectiveCAssetUrl(options, currentUrl, 'headersUrl', 'headers.json');
}

export function resolveObjectiveCLibgnustepBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveObjectiveCAssetUrl(options, currentUrl, 'libgnustepBaseUrl', 'libgnustep-base.a');
}

export function resolveObjectiveCLibgnustepBaseObjectUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveObjectiveCAssetUrl(
		options,
		currentUrl,
		'libgnustepBaseObjectUrl',
		'libgnustep-base.o'
	);
}

export function resolveObjectiveCFoundationHeadersUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveObjectiveCAssetUrl(
		options,
		currentUrl,
		'foundationHeadersUrl',
		'foundation-headers.json'
	);
}

export function resolveObjectiveCLibffiUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveObjectiveCAssetUrl(options, currentUrl, 'libffiUrl', 'libffi.a');
}

export function resolveObjectiveCRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
): ResolvedObjectiveCRuntimeAssetConfig {
	const configuredIntegrity =
		typeof options === 'object' ? options?.objectivec?.integrity : undefined;
	let integrity: ObjectiveCAssetIntegrityMap = WASM_OBJECTIVEC_ASSET_RECEIPTS;
	if (configuredIntegrity !== undefined) {
		if (
			!configuredIntegrity ||
			typeof configuredIntegrity !== 'object' ||
			Array.isArray(configuredIntegrity)
		) {
			throw new TypeError('Objective-C runtime asset integrity receipt is required.');
		}
		const expectedAssetNames = Object.keys(WASM_OBJECTIVEC_ASSET_RECEIPTS).sort();
		const receivedAssetNames = Object.keys(configuredIntegrity).sort();
		if (
			receivedAssetNames.length !== expectedAssetNames.length ||
			receivedAssetNames.some((assetName, index) => assetName !== expectedAssetNames[index])
		) {
			throw new TypeError('Objective-C runtime asset integrity receipt is incomplete.');
		}
		integrity = Object.freeze(
			Object.fromEntries(
				expectedAssetNames.map((assetName) => {
					const receipt = configuredIntegrity[assetName as ObjectiveCAssetName];
					const bytes = receipt?.bytes;
					const sha256 = receipt?.sha256;
					if (
						!Number.isSafeInteger(bytes) ||
						(bytes as number) <= 0 ||
						typeof sha256 !== 'string' ||
						!/^[a-f0-9]{64}$/u.test(sha256)
					) {
						throw new TypeError(
							`Objective-C runtime asset integrity receipt is invalid for ${assetName}.`
						);
					}
					return [assetName, Object.freeze({ bytes: bytes as number, sha256 })];
				})
			)
		) as ObjectiveCAssetIntegrityMap;
	}
	return {
		baseUrl: resolveObjectiveCBaseUrl(options, currentUrl),
		libobjcUrl: resolveObjectiveCLibobjcUrl(options, currentUrl),
		headersUrl: resolveObjectiveCHeadersUrl(options, currentUrl),
		libgnustepBaseUrl: resolveObjectiveCLibgnustepBaseUrl(options, currentUrl),
		libgnustepBaseObjectUrl: resolveObjectiveCLibgnustepBaseObjectUrl(options, currentUrl),
		foundationHeadersUrl: resolveObjectiveCFoundationHeadersUrl(options, currentUrl),
		libffiUrl: resolveObjectiveCLibffiUrl(options, currentUrl),
		integrity
	};
}

export function resolveZigStdlibUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredStdlibUrl = typeof options === 'object' ? options?.zig?.stdlibUrl : undefined;

	if (configuredStdlibUrl) {
		return resolveConfiguredUrl(configuredStdlibUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-zig/std.tar.gz`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-zig/std.tar.gz`,
			currentUrl
		);
	}

	return '';
}

export function resolveZigRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
): ResolvedZigRuntimeAssetConfig {
	const configuredIntegrity = typeof options === 'object' ? options?.zig?.integrity : undefined;
	return {
		compilerUrl: resolveZigCompilerUrl(options, currentUrl),
		stdlibUrl: resolveZigStdlibUrl(options, currentUrl),
		integrity: snapshotZigExecutionAssetReceipts(
			configuredIntegrity === undefined ? WASM_ZIG_ASSET_RECEIPTS : configuredIntegrity
		)
	};
}

export function resolveLispModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredModuleUrl = typeof options === 'object' ? options?.lisp?.moduleUrl : undefined;

	if (configuredModuleUrl) {
		return resolveConfiguredUrl(configuredModuleUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-lisp/index.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-lisp/index.js`,
			currentUrl
		);
	}

	return '';
}

function deriveLispManifestUrl(moduleUrl: string, currentUrl: string) {
	if (!moduleUrl) return '';
	try {
		const module = new URL(moduleUrl, currentUrl || undefined);
		const manifest = new URL('runtime-manifest.v2.json', module);
		manifest.search = module.search;
		return manifest.href;
	} catch {
		const queryIndex = moduleUrl.indexOf('?');
		const query = queryIndex >= 0 ? moduleUrl.slice(queryIndex) : '';
		const path = queryIndex >= 0 ? moduleUrl.slice(0, queryIndex) : moduleUrl;
		return `${path.replace(/[^/]*$/u, '')}runtime-manifest.v2.json${query}`;
	}
}

export function resolveLispRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
): ResolvedLispRuntimeAssetConfig {
	const configured = typeof options === 'object' ? options?.lisp : undefined;
	const configuredModuleUrl = configured?.moduleUrl;
	const rootUrl = typeof options === 'string' ? options : options?.rootUrl;
	const moduleUrl = configuredModuleUrl
		? resolveConfiguredUrl(configuredModuleUrl, currentUrl)
		: rootUrl !== undefined
			? resolveConfiguredUrl(
					`${normalizeRootUrl(rootUrl) || ''}/wasm-lisp/index.js`,
					currentUrl
				)
			: '';
	const configuredManifestUrl = configured?.manifestUrl;
	const configuredFingerprint = configured?.manifestFingerprint?.trim();
	const usesBundledRoot = !configuredModuleUrl && rootUrl !== undefined;
	const manifestUrl = configuredManifestUrl
		? resolveConfiguredUrl(configuredManifestUrl, currentUrl)
		: deriveLispManifestUrl(moduleUrl, currentUrl);
	const manifestReceipt =
		configured?.manifestReceipt ??
		(usesBundledRoot && !configuredManifestUrl && !configuredFingerprint
			? resolveRuntimeAssetLockEntryFromManifest(manifestUrl, {
					assetRoot: new URL('./', new URL(moduleUrl, currentUrl || 'http://localhost/')),
					assetPrefix: 'wasm-lisp',
					manifest: {
						schemaVersion: 1,
						version: WASM_LISP_ASSET_VERSION,
						assets: { 'wasm-lisp/runtime-manifest.v2.json': WASM_LISP_MANIFEST_RECEIPT }
					}
				})
			: undefined);
	return {
		moduleUrl,
		manifestUrl,
		manifestFingerprint:
			configuredFingerprint || (usesBundledRoot ? WASM_LISP_ASSET_VERSION : ''),
		...(manifestReceipt ? { manifestReceipt: Object.freeze({ ...manifestReceipt }) } : {})
	};
}

const RUBY_RUNTIME_CONFIG_KEYS = [
	'baseUrl',
	'manifestUrl',
	'moduleUrl',
	'wasmUrl',
	'profileId',
	'artifactRevision',
	'rubyVersion',
	'rubyRevision',
	'rubyWasmVersion',
	'rubyWasmRevision',
	'wasiSdkVersion',
	'manifestFingerprint',
	'manifestReceipt',
	'moduleJavaScriptReceipt',
	'wasmReceipt'
] as const satisfies readonly (keyof RubyRuntimeAssetConfig)[];

function snapshotRubyRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined
): Readonly<RubyRuntimeAssetConfig> | undefined {
	const source = typeof options === 'object' ? options?.ruby : undefined;
	if (!source) return undefined;
	const snapshot: Record<string, unknown> = {};
	for (const key of RUBY_RUNTIME_CONFIG_KEYS) snapshot[key] = source[key];
	snapshot.splitStdlib = source.splitStdlib;
	return Object.freeze(snapshot) as Readonly<RubyRuntimeAssetConfig>;
}

function resolveRubyBaseUrlFromSnapshot(
	options: string | PlaygroundRuntimeAssets | undefined,
	configured: Readonly<RubyRuntimeAssetConfig> | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = configured?.baseUrl;
	if (configuredBaseUrl) return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-ruby/`, currentUrl);
	}
	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-ruby/`,
			currentUrl
		);
	}
	return normalizeBaseUrl('/wasm-ruby/', currentUrl);
}

export function resolveRubyBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveRubyBaseUrlFromSnapshot(
		options,
		snapshotRubyRuntimeAssetConfig(options),
		currentUrl
	);
}

export function resolveRubyRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
): ResolvedRubyRuntimeAssetConfig {
	const configured = snapshotRubyRuntimeAssetConfig(options);
	if (configured?.splitStdlib !== undefined && typeof configured.splitStdlib !== 'boolean')
		throw new RuntimeConfigurationError('Ruby splitStdlib must be a boolean', {
			runtimeId: 'RUBY'
		});
	const usesCustomTrustBoundary = Boolean(
		configured && RUBY_RUNTIME_CONFIG_KEYS.some((key) => configured[key] !== undefined)
	);
	let preflightProfile: Readonly<Required<RubyRuntimePreflightProfile>>;
	try {
		preflightProfile = snapshotRubyRuntimePreflightProfile(
			usesCustomTrustBoundary
				? {
						profileId: configured?.profileId?.trim(),
						artifactRevision: configured?.artifactRevision?.trim(),
						rubyVersion: configured?.rubyVersion?.trim(),
						rubyRevision: configured?.rubyRevision?.trim(),
						rubyWasmVersion: configured?.rubyWasmVersion?.trim(),
						rubyWasmRevision: configured?.rubyWasmRevision?.trim(),
						wasiSdkVersion: configured?.wasiSdkVersion?.trim(),
						manifestFingerprint: configured?.manifestFingerprint?.trim(),
						manifestReceipt: configured?.manifestReceipt,
						moduleJavaScriptReceipt: configured?.moduleJavaScriptReceipt,
						wasmReceipt: configured?.wasmReceipt
					}
				: RUBY_RUNTIME_BUNDLE.profile
		);
	} catch (cause) {
		throw new RuntimeConfigurationError(
			'Ruby runtime custom assets require one complete profile and receipt bundle.',
			{ cause, runtimeId: 'RUBY' }
		);
	}
	if (
		configured?.splitStdlib &&
		JSON.stringify(preflightProfile) !==
			JSON.stringify(snapshotRubyRuntimePreflightProfile(RUBY_RUNTIME_BUNDLE.profile))
	)
		throw new RuntimeConfigurationError(
			'Ruby split stdlib is supported only for the bundled profile',
			{ runtimeId: 'RUBY' }
		);
	const baseUrl = resolveRubyBaseUrlFromSnapshot(options, configured, currentUrl);
	const resolvePinnedUrl = (configuredUrl: string | undefined, path: string, pin: string) => {
		const sentinelOrigin = 'https://wasm-idle.invalid';
		const candidate = resolveConfiguredUrl(configuredUrl || `${baseUrl}${path}`, currentUrl);
		let url: URL;
		let expected: URL;
		try {
			url = new URL(candidate, currentUrl || sentinelOrigin);
			expected = new URL(`${baseUrl}${path}`, currentUrl || sentinelOrigin);
		} catch (cause) {
			throw new RuntimeConfigurationError(`Ruby runtime ${path} URL is invalid.`, {
				cause,
				runtimeId: 'RUBY'
			});
		}
		if (
			(url.protocol !== 'http:' && url.protocol !== 'https:') ||
			url.username ||
			url.password ||
			url.hash ||
			url.origin !== expected.origin ||
			url.pathname !== expected.pathname ||
			(url.search && url.search !== `?v=${pin}`)
		) {
			throw new RuntimeConfigurationError(
				`Ruby runtime ${path} URL must use its canonical query-pinned path.`,
				{ runtimeId: 'RUBY' }
			);
		}
		if (!url.search) url.searchParams.set('v', pin);
		return currentUrl || candidate.startsWith('http://') || candidate.startsWith('https://')
			? url.href
			: `${url.pathname}${url.search}`;
	};
	const manifestUrl = resolvePinnedUrl(
		configured?.manifestUrl,
		RUBY_RUNTIME_MANIFEST_PATH,
		preflightProfile.manifestFingerprint
	);
	const moduleUrl = resolvePinnedUrl(
		configured?.moduleUrl,
		RUBY_RUNTIME_MODULE_STORAGE_PATH,
		preflightProfile.moduleJavaScriptReceipt.sha256
	);
	const wasmUrl = resolvePinnedUrl(
		configured?.wasmUrl,
		RUBY_RUNTIME_WASM_STORAGE_PATH,
		preflightProfile.wasmReceipt.sha256
	);
	return {
		...(configured?.splitStdlib === true ? { splitStdlib: true } : {}),
		baseUrl,
		manifestUrl,
		moduleUrl,
		wasmUrl,
		preflightKey: JSON.stringify({
			...(configured?.splitStdlib === true ? { splitStdlib: true } : {}),
			baseUrl,
			manifestUrl,
			moduleUrl,
			wasmUrl,
			profile: preflightProfile
		}),
		preflightProfile
	};
}

export function resolveRubyWasmUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveRubyRuntimeAssetConfig(options, currentUrl).wasmUrl;
}

export function resolveRBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.r?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/webr/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(`${normalizeRootUrl(options.rootUrl) || ''}/webr/`, currentUrl);
	}

	return '';
}

export function resolveOctaveBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.octave?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options) || ''}/wasm-octave/runtime/`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-octave/runtime/`,
			currentUrl
		);
	}

	return normalizeBaseUrl('/wasm-octave/runtime/', currentUrl);
}

export function resolveOctaveWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl =
		typeof options === 'object' ? options?.octave?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-octave/runner-worker.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-octave/runner-worker.js`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-octave/runner-worker.js', currentUrl);
}

export function resolveOctaveManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.octave?.manifestUrl : undefined;

	if (configuredManifestUrl) {
		return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-octave/runtime/runtime-manifest.v1.json`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-octave/runtime/runtime-manifest.v1.json`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-octave/runtime/runtime-manifest.v1.json', currentUrl);
}

export function resolveOctaveRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return {
		baseUrl: resolveOctaveBaseUrl(options, currentUrl),
		workerUrl: resolveOctaveWorkerUrl(options, currentUrl),
		manifestUrl: resolveOctaveManifestUrl(options, currentUrl)
	};
}

export function resolvePrologBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.prolog?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-prolog/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-prolog/`,
			currentUrl
		);
	}

	return normalizeBaseUrl('/wasm-prolog/', currentUrl);
}

export function resolvePrologWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl =
		typeof options === 'object' ? options?.prolog?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-prolog/runner-worker.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-prolog/runner-worker.js`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-prolog/runner-worker.js', currentUrl);
}

export function resolvePrologManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.prolog?.manifestUrl : undefined;
	if (configuredManifestUrl) return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	return `${resolvePrologBaseUrl(options, currentUrl)}runtime-manifest.v2.json`;
}

export function resolvePrologRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.prolog : undefined;
	const manifestFingerprint =
		configured?.manifestFingerprint?.trim() || WASM_PROLOG_ASSET_VERSION;
	const usesBundledProfile = manifestFingerprint === WASM_PROLOG_ASSET_VERSION;
	const receipt = (
		configuredReceipt: RuntimeAssetIntegrityEntry | undefined,
		bundledReceipt: RuntimeAssetIntegrityEntry
	) => {
		const selected = configuredReceipt || (usesBundledProfile ? bundledReceipt : undefined);
		return selected
			? Object.freeze({
					bytes: selected.bytes,
					sha256: selected.sha256,
					...(selected.uncompressedBytes === undefined
						? {}
						: { uncompressedBytes: selected.uncompressedBytes }),
					...(selected.uncompressedSha256 === undefined
						? {}
						: { uncompressedSha256: selected.uncompressedSha256 })
				})
			: undefined;
	};
	const preflightProfile = snapshotPrologRuntimePreflightProfile({
		profileId:
			configured?.profileId?.trim() ||
			(usesBundledProfile ? WASM_PROLOG_RUNTIME_PROFILE.profileId : ''),
		packageRevision:
			configured?.packageRevision?.trim() ||
			(usesBundledProfile ? WASM_PROLOG_RUNTIME_PROFILE.packageRevision : ''),
		swiplRevision:
			configured?.swiplRevision?.trim() ||
			(usesBundledProfile ? WASM_PROLOG_RUNTIME_PROFILE.swiplRevision : ''),
		manifestFingerprint,
		manifestReceipt: receipt(
			configured?.manifestReceipt,
			WASM_PROLOG_RUNTIME_PROFILE.manifestReceipt
		),
		javascriptReceipt: receipt(
			configured?.javascriptReceipt,
			WASM_PROLOG_RUNTIME_PROFILE.javascriptReceipt
		),
		wasmReceipt: receipt(configured?.wasmReceipt, WASM_PROLOG_RUNTIME_PROFILE.wasmReceipt),
		dataReceipt: receipt(configured?.dataReceipt, WASM_PROLOG_RUNTIME_PROFILE.dataReceipt)
	});
	return {
		baseUrl: resolvePrologBaseUrl(options, currentUrl),
		workerUrl: resolvePrologWorkerUrl(options, currentUrl),
		manifestUrl: resolvePrologManifestUrl(options, currentUrl),
		manifestFingerprint,
		preflightKey: JSON.stringify(preflightProfile),
		preflightProfile,
		workerReceipt: configured?.workerReceipt || WASM_PROLOG_RUNNER_RECEIPT
	};
}

export function resolveGleamBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.gleam?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-gleam/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-gleam/`,
			currentUrl
		);
	}

	return normalizeBaseUrl('/wasm-gleam/', currentUrl);
}

export function resolveGleamWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl = typeof options === 'object' ? options?.gleam?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-gleam/runner-worker.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-gleam/runner-worker.js`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-gleam/runner-worker.js', currentUrl);
}

export function resolveGleamManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.gleam?.manifestUrl : undefined;

	if (configuredManifestUrl) {
		return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-gleam/source-manifest.v2.json`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-gleam/source-manifest.v2.json`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-gleam/source-manifest.v2.json', currentUrl);
}

export function resolveGleamRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.gleam : undefined;
	const usesCustomUrls = Boolean(
		configured?.baseUrl || configured?.workerUrl || configured?.manifestUrl
	);
	return {
		baseUrl: resolveGleamBaseUrl(options, currentUrl),
		workerUrl: resolveGleamWorkerUrl(options, currentUrl),
		manifestUrl: resolveGleamManifestUrl(options, currentUrl),
		manifestFingerprint:
			configured?.manifestFingerprint?.trim() ||
			(!usesCustomUrls ? WASM_GLEAM_ASSET_VERSION : undefined),
		workerReceipt:
			configured?.workerReceipt || (!usesCustomUrls ? WASM_GLEAM_RUNNER_RECEIPT : undefined)
	};
}

export function resolvePerlBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.perl?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-perl/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-perl/`,
			currentUrl
		);
	}

	return normalizeBaseUrl('/wasm-perl/', currentUrl);
}

export function resolvePerlWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl = typeof options === 'object' ? options?.perl?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-perl/runner-worker.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-perl/runner-worker.js`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-perl/runner-worker.js', currentUrl);
}

export function resolvePerlManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.perl?.manifestUrl : undefined;
	if (configuredManifestUrl) return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	return `${resolvePerlBaseUrl(options, currentUrl)}runtime-manifest.v2.json`;
}

export function resolvePerlRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.perl : undefined;
	const usesCustomUrls = Boolean(
		configured?.baseUrl || configured?.workerUrl || configured?.manifestUrl
	);
	const hasConfiguredTrust =
		!!configured &&
		[
			configured.manifestFingerprint,
			configured.profileId,
			configured.artifactRevision,
			configured.webperlRevision,
			configured.perlRevision,
			configured.emscriptenRevision,
			configured.manifestReceipt,
			configured.javascriptReceipt,
			configured.wasmReceipt,
			configured.dataReceipt,
			configured.workerReceipt
		].some((value) => value !== undefined);
	const usesCustomTrustBoundary = usesCustomUrls || hasConfiguredTrust;
	const selectedProfile = usesCustomTrustBoundary
		? {
				profileId: configured?.profileId?.trim(),
				artifactRevision: configured?.artifactRevision?.trim(),
				webperlRevision: configured?.webperlRevision?.trim(),
				perlRevision: configured?.perlRevision?.trim(),
				emscriptenRevision: configured?.emscriptenRevision?.trim(),
				manifestFingerprint: configured?.manifestFingerprint?.trim(),
				manifestReceipt: configured?.manifestReceipt,
				javascriptReceipt: configured?.javascriptReceipt,
				wasmReceipt: configured?.wasmReceipt,
				dataReceipt: configured?.dataReceipt
			}
		: WASM_PERL_RUNTIME_BUNDLE.profile;
	const preflightProfile = snapshotPerlRuntimePreflightProfile(selectedProfile);
	const workerReceipt = usesCustomTrustBoundary
		? configured?.workerReceipt
		: WASM_PERL_RUNTIME_BUNDLE.workerReceipt;
	if (!workerReceipt) {
		throw new RuntimeConfigurationError(
			'WebPerl runtime requires one complete profile and runner receipt bundle.',
			{ runtimeId: 'PERL' }
		);
	}
	return {
		baseUrl: resolvePerlBaseUrl(options, currentUrl),
		workerUrl: resolvePerlWorkerUrl(options, currentUrl),
		manifestUrl: resolvePerlManifestUrl(options, currentUrl),
		manifestFingerprint: preflightProfile.manifestFingerprint,
		preflightKey: JSON.stringify(preflightProfile),
		preflightProfile,
		workerReceipt
	};
}

export function resolveTclBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.tcl?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-tcl/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(`${normalizeRootUrl(options.rootUrl) || ''}/wasm-tcl/`, currentUrl);
	}

	return normalizeBaseUrl('/wasm-tcl/', currentUrl);
}

export function resolveTclWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl = typeof options === 'object' ? options?.tcl?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-tcl/runner-worker.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-tcl/runner-worker.js`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-tcl/runner-worker.js', currentUrl);
}

export function resolveTclManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.tcl?.manifestUrl : undefined;
	if (configuredManifestUrl) return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	return `${resolveTclBaseUrl(options, currentUrl)}runtime-manifest.v2.json`;
}

export function resolveTclRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.tcl : undefined;
	const hasConfiguredTrust =
		!!configured &&
		[
			configured.manifestFingerprint,
			configured.profileId,
			configured.artifactRevision,
			configured.waclRevision,
			configured.tclRevision,
			configured.requireJsRevision,
			configured.emscriptenRevision,
			configured.manifestReceipt,
			configured.requireJsReceipt,
			configured.customDataReceipt,
			configured.libraryDataReceipt,
			configured.glueReceipt,
			configured.wasmReceipt,
			configured.workerReceipt
		].some((value) => value !== undefined);
	const selectedProfile = hasConfiguredTrust
		? {
				profileId: configured?.profileId?.trim(),
				artifactRevision: configured?.artifactRevision?.trim(),
				waclRevision: configured?.waclRevision?.trim(),
				tclRevision: configured?.tclRevision?.trim(),
				requireJsRevision: configured?.requireJsRevision?.trim(),
				emscriptenRevision: configured?.emscriptenRevision?.trim(),
				manifestFingerprint: configured?.manifestFingerprint?.trim(),
				manifestReceipt: configured?.manifestReceipt,
				requireJsReceipt: configured?.requireJsReceipt,
				customDataReceipt: configured?.customDataReceipt,
				libraryDataReceipt: configured?.libraryDataReceipt,
				glueReceipt: configured?.glueReceipt,
				wasmReceipt: configured?.wasmReceipt
			}
		: WASM_TCL_RUNTIME_BUNDLE.profile;
	const preflightProfile = snapshotTclRuntimePreflightProfile(selectedProfile);
	const workerReceipt = hasConfiguredTrust
		? configured?.workerReceipt
		: WASM_TCL_RUNTIME_BUNDLE.workerReceipt;
	if (!workerReceipt) {
		throw new RuntimeConfigurationError(
			'Tcl runtime requires one complete profile and runner receipt bundle.',
			{ runtimeId: 'TCL' }
		);
	}
	return {
		baseUrl: resolveTclBaseUrl(options, currentUrl),
		workerUrl: resolveTclWorkerUrl(options, currentUrl),
		manifestUrl: resolveTclManifestUrl(options, currentUrl),
		manifestFingerprint: preflightProfile.manifestFingerprint,
		preflightKey: JSON.stringify(preflightProfile),
		preflightProfile,
		workerReceipt
	};
}

export function resolveAwkBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.awk?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-awk/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(`${normalizeRootUrl(options.rootUrl) || ''}/wasm-awk/`, currentUrl);
	}

	return normalizeBaseUrl('/wasm-awk/', currentUrl);
}

export function resolveAwkWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl = typeof options === 'object' ? options?.awk?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-awk/runner-worker.v2.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-awk/runner-worker.v2.js`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-awk/runner-worker.v2.js', currentUrl);
}

function resolveAwkPinnedAssetUrl(
	configuredUrl: string,
	currentUrl: string,
	expectedFileName: string,
	pin: string
) {
	const sentinelOrigin = 'https://wasm-idle.invalid';
	let url: URL;
	try {
		url = new URL(configuredUrl, currentUrl || sentinelOrigin);
	} catch (cause) {
		throw new RuntimeConfigurationError(`AWK runtime ${expectedFileName} URL is invalid.`, {
			cause,
			runtimeId: 'AWK'
		});
	}
	if (
		(url.protocol !== 'http:' && url.protocol !== 'https:') ||
		url.username ||
		url.password ||
		url.hash ||
		!url.pathname.endsWith(`/${expectedFileName}`) ||
		(url.search && url.search !== `?v=${pin}`)
	) {
		throw new RuntimeConfigurationError(
			`AWK runtime ${expectedFileName} URL must use its query-pinned immutable path.`,
			{ runtimeId: 'AWK' }
		);
	}
	if (!url.search) url.searchParams.set('v', pin);
	return currentUrl || configuredUrl.startsWith('http://') || configuredUrl.startsWith('https://')
		? url.href
		: `${url.pathname}${url.search}`;
}

export function resolveAwkRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.awk : undefined;
	const hasConfiguredTrust =
		!!configured &&
		[
			configured.profileId,
			configured.goVersion,
			configured.goawkVersion,
			configured.wasmStoragePath,
			configured.manifestFingerprint,
			configured.manifestReceipt,
			configured.workerReceipt,
			configured.goShimReceipt,
			configured.wasmReceipt
		].some((value) => value !== undefined);
	const bundledProfile = snapshotAwkRuntimePreflightProfile(WASM_AWK_RUNTIME_BUNDLE.profile);
	let preflightProfile: Readonly<AwkRuntimePreflightProfile> = bundledProfile;
	if (hasConfiguredTrust) {
		let configuredProfile: Readonly<AwkRuntimePreflightProfile>;
		try {
			configuredProfile = snapshotAwkRuntimePreflightProfile({
				profileId: configured?.profileId?.trim(),
				goVersion: configured?.goVersion?.trim(),
				goawkVersion: configured?.goawkVersion?.trim(),
				wasmStoragePath: configured?.wasmStoragePath ?? bundledProfile.wasmStoragePath,
				manifestFingerprint: configured?.manifestFingerprint?.trim(),
				manifestReceipt: configured?.manifestReceipt,
				workerReceipt: configured?.workerReceipt,
				goShimReceipt: configured?.goShimReceipt,
				wasmReceipt: configured?.wasmReceipt
			});
		} catch (cause) {
			throw new RuntimeConfigurationError(
				'AWK runtime custom assets require one complete profile and receipt bundle.',
				{ cause, runtimeId: 'AWK' }
			);
		}
		if (JSON.stringify(configuredProfile) !== JSON.stringify(bundledProfile)) {
			throw new RuntimeConfigurationError(
				'AWK runtime public configuration accepts URL mirrors only; receipts must match the bundled profile.',
				{ runtimeId: 'AWK' }
			);
		}
		preflightProfile = configuredProfile;
	}
	const baseUrl = resolveAwkBaseUrl(options, currentUrl);
	const workerUrl = resolveAwkPinnedAssetUrl(
		configured?.workerUrl || `${baseUrl}runner-worker.v2.js`,
		currentUrl,
		'runner-worker.v2.js',
		preflightProfile.workerReceipt.sha256
	);
	const manifestUrl = resolveAwkPinnedAssetUrl(
		configured?.manifestUrl || `${baseUrl}runtime-manifest.v2.json`,
		currentUrl,
		'runtime-manifest.v2.json',
		preflightProfile.manifestFingerprint
	);
	const identity = { baseUrl, workerUrl, manifestUrl, profile: preflightProfile };
	return {
		baseUrl,
		workerUrl,
		manifestUrl,
		manifestFingerprint: preflightProfile.manifestFingerprint,
		preflightKey: JSON.stringify(identity),
		preflightProfile,
		workerReceipt: preflightProfile.workerReceipt
	};
}

export function resolvePascalBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.pascal?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-pascal/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-pascal/`,
			currentUrl
		);
	}

	return normalizeBaseUrl('/wasm-pascal/', currentUrl);
}

export function resolvePascalWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl =
		typeof options === 'object' ? options?.pascal?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-pascal/runner-worker.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-pascal/runner-worker.js`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-pascal/runner-worker.js', currentUrl);
}

export function resolvePascalRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.pascal : undefined;
	const usesCustomTrustBoundary = Boolean(
		configured && Object.values(configured).some((value) => value !== undefined)
	);
	let preflightProfile;
	try {
		preflightProfile = snapshotPascalRuntimePreflightProfile(
			usesCustomTrustBoundary
				? {
						profileId: configured?.profileId?.trim(),
						artifactRevision: configured?.artifactRevision?.trim(),
						pas2jsVersion: configured?.pas2jsVersion?.trim(),
						pas2jsRevision: configured?.pas2jsRevision?.trim(),
						manifestFingerprint: configured?.manifestFingerprint?.trim(),
						manifestReceipt: configured?.manifestReceipt,
						compilerJavaScriptReceipt: configured?.compilerJavaScriptReceipt,
						rtlJavaScriptReceipt: configured?.rtlJavaScriptReceipt,
						systemPascalReceipt: configured?.systemPascalReceipt
					}
				: WASM_PASCAL_RUNTIME_BUNDLE.profile
		);
	} catch (cause) {
		throw new RuntimeConfigurationError(
			'Pascal runtime custom assets require one complete profile and receipt bundle.',
			{ cause, runtimeId: 'PASCAL' }
		);
	}
	const workerReceipt = usesCustomTrustBoundary
		? configured?.workerReceipt
		: WASM_PASCAL_RUNTIME_BUNDLE.workerReceipt;
	if (
		!workerReceipt ||
		Object.keys(workerReceipt).sort().join(',') !== 'bytes,sha256' ||
		!Number.isSafeInteger(workerReceipt.bytes) ||
		workerReceipt.bytes <= 0 ||
		typeof workerReceipt.sha256 !== 'string' ||
		!/^[a-f0-9]{64}$/u.test(workerReceipt.sha256)
	) {
		throw new RuntimeConfigurationError(
			'Pascal runtime custom assets require one complete profile and runner receipt bundle.',
			{ runtimeId: 'PASCAL' }
		);
	}
	const baseUrl = resolvePascalBaseUrl(options, currentUrl);
	const resolvePinnedUrl = (configuredUrl: string | undefined, path: string, pin: string) => {
		const sentinelOrigin = 'https://wasm-idle.invalid';
		const candidate = resolveConfiguredUrl(configuredUrl || `${baseUrl}${path}`, currentUrl);
		let url: URL;
		let expected: URL;
		try {
			url = new URL(candidate, currentUrl || sentinelOrigin);
			expected = new URL(`${baseUrl}${path}`, currentUrl || sentinelOrigin);
		} catch (cause) {
			throw new RuntimeConfigurationError(`Pascal runtime ${path} URL is invalid.`, {
				cause,
				runtimeId: 'PASCAL'
			});
		}
		if (
			(url.protocol !== 'http:' && url.protocol !== 'https:') ||
			url.username ||
			url.password ||
			url.hash ||
			url.origin !== expected.origin ||
			url.pathname !== expected.pathname ||
			(url.search && url.search !== `?v=${pin}`)
		) {
			throw new RuntimeConfigurationError(
				`Pascal runtime ${path} URL must use its canonical query-pinned path.`,
				{ runtimeId: 'PASCAL' }
			);
		}
		if (!url.search) url.searchParams.set('v', pin);
		return currentUrl || candidate.startsWith('http://') || candidate.startsWith('https://')
			? url.href
			: `${url.pathname}${url.search}`;
	};
	const workerUrl = resolvePinnedUrl(
		configured?.workerUrl || resolvePascalWorkerUrl(options, currentUrl),
		'runner-worker.js',
		workerReceipt.sha256
	);
	const manifestUrl = resolvePinnedUrl(
		configured?.manifestUrl,
		'runtime-manifest.v2.json',
		preflightProfile.manifestFingerprint
	);
	const compilerJavaScriptUrl = resolvePinnedUrl(
		configured?.compilerJavaScriptUrl,
		'compiler.js.gz.bin',
		preflightProfile.compilerJavaScriptReceipt.sha256
	);
	const rtlJavaScriptUrl = resolvePinnedUrl(
		configured?.rtlJavaScriptUrl,
		'rtl.js.bin',
		preflightProfile.rtlJavaScriptReceipt.sha256
	);
	const systemPascalUrl = resolvePinnedUrl(
		configured?.systemPascalUrl,
		'system.pas.bin',
		preflightProfile.systemPascalReceipt.sha256
	);
	const identity = {
		baseUrl,
		workerUrl,
		manifestUrl,
		compilerJavaScriptUrl,
		rtlJavaScriptUrl,
		systemPascalUrl,
		profile: preflightProfile,
		workerReceipt
	};
	return {
		baseUrl,
		workerUrl,
		manifestUrl,
		compilerJavaScriptUrl,
		rtlJavaScriptUrl,
		systemPascalUrl,
		manifestFingerprint: preflightProfile.manifestFingerprint,
		preflightKey: JSON.stringify(identity),
		preflightProfile,
		workerReceipt
	};
}

export function resolveClojureScriptBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl =
		typeof options === 'object' ? options?.clojurescript?.baseUrl : undefined;

	if (configuredBaseUrl) return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	if (typeof options === 'string') {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options) || ''}/wasm-clojurescript/`,
			currentUrl
		);
	}
	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-clojurescript/`,
			currentUrl
		);
	}
	return normalizeBaseUrl('/wasm-clojurescript/', currentUrl);
}

export function resolveClojureScriptWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl =
		typeof options === 'object' ? options?.clojurescript?.workerUrl : undefined;

	if (configuredWorkerUrl) return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-clojurescript/runner-worker.js`,
			currentUrl
		);
	}
	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-clojurescript/runner-worker.js`,
			currentUrl
		);
	}
	return resolveConfiguredUrl('/wasm-clojurescript/runner-worker.js', currentUrl);
}

export function resolveClojureScriptManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.clojurescript?.manifestUrl : undefined;
	if (configuredManifestUrl) {
		return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	}
	return `${resolveClojureScriptBaseUrl(options, currentUrl)}runtime-manifest.v2.json`;
}

export function resolveClojureScriptRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.clojurescript : undefined;
	const manifestFingerprint =
		configured?.manifestFingerprint?.trim() || WASM_CLOJURESCRIPT_ASSET_VERSION;
	const usesBundledProfile = manifestFingerprint === WASM_CLOJURESCRIPT_ASSET_VERSION;
	const receipt = (
		configuredReceipt: RuntimeAssetIntegrityEntry | undefined,
		bundledReceipt: RuntimeAssetIntegrityEntry
	) => {
		const selected = configuredReceipt || (usesBundledProfile ? bundledReceipt : undefined);
		return selected
			? Object.freeze({
					bytes: selected.bytes,
					sha256: selected.sha256,
					...(selected.uncompressedBytes === undefined
						? {}
						: { uncompressedBytes: selected.uncompressedBytes }),
					...(selected.uncompressedSha256 === undefined
						? {}
						: { uncompressedSha256: selected.uncompressedSha256 })
				})
			: undefined;
	};
	const preflightProfile: ClojureScriptRuntimePreflightProfile = Object.freeze({
		profileId:
			configured?.profileId?.trim() ||
			(usesBundledProfile ? WASM_CLOJURESCRIPT_RUNTIME_PROFILE.profileId : ''),
		sourceRevision:
			configured?.sourceRevision?.trim() ||
			(usesBundledProfile ? WASM_CLOJURESCRIPT_RUNTIME_PROFILE.sourceRevision : ''),
		integrationRevision:
			configured?.integrationRevision?.trim() ||
			(usesBundledProfile ? WASM_CLOJURESCRIPT_RUNTIME_PROFILE.integrationRevision : ''),
		manifestFingerprint,
		manifestReceipt: receipt(
			configured?.manifestReceipt,
			WASM_CLOJURESCRIPT_RUNTIME_PROFILE.manifestReceipt
		),
		compilerReceipt: receipt(
			configured?.compilerReceipt,
			WASM_CLOJURESCRIPT_RUNTIME_PROFILE.compilerReceipt
		)
	});
	return {
		baseUrl: resolveClojureScriptBaseUrl(options, currentUrl),
		workerUrl: resolveClojureScriptWorkerUrl(options, currentUrl),
		manifestUrl: resolveClojureScriptManifestUrl(options, currentUrl),
		manifestFingerprint,
		preflightKey: JSON.stringify(preflightProfile),
		preflightProfile,
		workerReceipt: configured?.workerReceipt || WASM_CLOJURESCRIPT_RUNNER_RECEIPT
	};
}

export function resolveReScriptBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.rescript?.baseUrl : undefined;

	if (configuredBaseUrl) return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-rescript/`, currentUrl);
	}
	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-rescript/`,
			currentUrl
		);
	}
	return normalizeBaseUrl('/wasm-rescript/', currentUrl);
}

export function resolveReScriptWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl =
		typeof options === 'object' ? options?.rescript?.workerUrl : undefined;

	if (configuredWorkerUrl) return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-rescript/runner-worker.js`,
			currentUrl
		);
	}
	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-rescript/runner-worker.js`,
			currentUrl
		);
	}
	return resolveConfiguredUrl('/wasm-rescript/runner-worker.js', currentUrl);
}

export function resolveReScriptManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.rescript?.manifestUrl : undefined;
	if (configuredManifestUrl) {
		return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	}
	return `${resolveReScriptBaseUrl(options, currentUrl)}runtime-manifest.v1.json`;
}

export function resolveReScriptRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.rescript : undefined;
	const manifestFingerprint =
		configured?.manifestFingerprint?.trim() || WASM_RESCRIPT_ASSET_VERSION;
	const usesBundledProfile = manifestFingerprint === WASM_RESCRIPT_ASSET_VERSION;
	const receipt = (
		configuredReceipt: RuntimeAssetIntegrityEntry | undefined,
		bundledReceipt: RuntimeAssetIntegrityEntry
	) => {
		const selected = configuredReceipt || (usesBundledProfile ? bundledReceipt : undefined);
		return selected
			? Object.freeze({
					bytes: selected.bytes,
					sha256: selected.sha256,
					...(selected.uncompressedBytes === undefined
						? {}
						: { uncompressedBytes: selected.uncompressedBytes }),
					...(selected.uncompressedSha256 === undefined
						? {}
						: { uncompressedSha256: selected.uncompressedSha256 })
				})
			: undefined;
	};
	const preflightProfile: ReScriptRuntimePreflightProfile = Object.freeze({
		profileId:
			configured?.profileId?.trim() ||
			(usesBundledProfile ? WASM_RESCRIPT_RUNTIME_PROFILE.profileId : ''),
		sourceRevision:
			configured?.sourceRevision?.trim() ||
			(usesBundledProfile ? WASM_RESCRIPT_RUNTIME_PROFILE.sourceRevision : ''),
		manifestFingerprint,
		manifestReceipt: receipt(
			configured?.manifestReceipt,
			WASM_RESCRIPT_RUNTIME_PROFILE.manifestReceipt
		),
		compilerReceipt: receipt(
			configured?.compilerReceipt,
			WASM_RESCRIPT_RUNTIME_PROFILE.compilerReceipt
		)
	});
	return {
		baseUrl: resolveReScriptBaseUrl(options, currentUrl),
		workerUrl: resolveReScriptWorkerUrl(options, currentUrl),
		manifestUrl: resolveReScriptManifestUrl(options, currentUrl),
		manifestFingerprint,
		preflightKey: JSON.stringify(preflightProfile),
		preflightProfile,
		workerReceipt: configured?.workerReceipt || WASM_RESCRIPT_RUNNER_RECEIPT
	};
}

export function resolveGraphqlRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const rootUrl = typeof options === 'string' ? options : options?.rootUrl || '';
	const baseUrl = normalizeBaseUrl(`${normalizeRootUrl(rootUrl)}/wasm-graphql/`, currentUrl);
	const configured = typeof options === 'object' ? options?.graphql : undefined;
	const workerUrl = configured?.workerUrl?.trim();
	return {
		baseUrl,
		workerUrl: workerUrl
			? resolveConfiguredUrl(workerUrl, currentUrl)
			: `${baseUrl}runner-worker.js`,
		workerReceipt: configured?.workerReceipt || WASM_GRAPHQL_RUNNER_RECEIPT
	};
}

export function resolveForthBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.forth?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-forth/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-forth/`,
			currentUrl
		);
	}

	return normalizeBaseUrl('/wasm-forth/', currentUrl);
}

export function resolveForthWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl = typeof options === 'object' ? options?.forth?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}
	return `${resolveForthBaseUrl(options, currentUrl)}runner-worker.js`;
}

export function resolveForthManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.forth?.manifestUrl : undefined;
	if (configuredManifestUrl) {
		return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	}
	return `${resolveForthBaseUrl(options, currentUrl)}runtime-manifest.v2.json`;
}

export function resolveForthRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.forth : undefined;
	const manifestFingerprint = configured?.manifestFingerprint?.trim() || WASM_FORTH_ASSET_VERSION;
	const usesBundledProfile = manifestFingerprint === WASM_FORTH_ASSET_VERSION;
	const manifestReceipt =
		configured?.manifestReceipt ||
		(usesBundledProfile ? WASM_FORTH_RUNTIME_PROFILE.manifestReceipt : undefined);
	const runtimeReceipt =
		configured?.runtimeReceipt ||
		(usesBundledProfile ? WASM_FORTH_RUNTIME_PROFILE.runtimeReceipt : undefined);
	const preflightProfile: ForthRuntimePreflightProfile = Object.freeze({
		profileId:
			configured?.profileId?.trim() ||
			(usesBundledProfile ? WASM_FORTH_RUNTIME_PROFILE.profileId : ''),
		implementationVersion:
			configured?.implementationVersion?.trim() ||
			(usesBundledProfile ? WASM_FORTH_RUNTIME_PROFILE.implementationVersion : ''),
		manifestFingerprint,
		manifestReceipt: manifestReceipt
			? Object.freeze({ bytes: manifestReceipt.bytes, sha256: manifestReceipt.sha256 })
			: undefined,
		runtimeReceipt: runtimeReceipt
			? Object.freeze({ bytes: runtimeReceipt.bytes, sha256: runtimeReceipt.sha256 })
			: undefined
	});
	return {
		baseUrl: resolveForthBaseUrl(options, currentUrl),
		workerUrl: resolveForthWorkerUrl(options, currentUrl),
		manifestUrl: resolveForthManifestUrl(options, currentUrl),
		manifestFingerprint,
		preflightKey: JSON.stringify(preflightProfile),
		preflightProfile,
		workerReceipt: configured?.workerReceipt || WASM_FORTH_RUNNER_RECEIPT
	};
}

export function resolveJBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.j?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-j/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(`${normalizeRootUrl(options.rootUrl) || ''}/wasm-j/`, currentUrl);
	}

	return normalizeBaseUrl('/wasm-j/', currentUrl);
}

export function resolveJWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl = typeof options === 'object' ? options?.j?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-j/runner-worker.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-j/runner-worker.js`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-j/runner-worker.js', currentUrl);
}

export function resolveJManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl = typeof options === 'object' ? options?.j?.manifestUrl : undefined;
	if (configuredManifestUrl) {
		return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	}
	return `${resolveJBaseUrl(options, currentUrl)}runtime-manifest.v2.json`;
}

export function resolveJRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.j : undefined;
	const manifestFingerprint = configured?.manifestFingerprint?.trim() || WASM_J_ASSET_VERSION;
	const usesBundledProfile = manifestFingerprint === WASM_J_ASSET_VERSION;
	const receipt = (
		configuredReceipt: RuntimeAssetIntegrityEntry | undefined,
		bundledReceipt: RuntimeAssetIntegrityEntry
	) => {
		const selected = configuredReceipt || (usesBundledProfile ? bundledReceipt : undefined);
		return selected
			? Object.freeze({
					bytes: selected.bytes,
					sha256: selected.sha256,
					...(selected.uncompressedBytes === undefined
						? {}
						: { uncompressedBytes: selected.uncompressedBytes }),
					...(selected.uncompressedSha256 === undefined
						? {}
						: { uncompressedSha256: selected.uncompressedSha256 })
				})
			: undefined;
	};
	const preflightProfile: JRuntimePreflightProfile = Object.freeze({
		profileId:
			configured?.profileId?.trim() ||
			(usesBundledProfile ? WASM_J_RUNTIME_PROFILE.profileId : ''),
		sourceRevision:
			configured?.sourceRevision?.trim() ||
			(usesBundledProfile ? WASM_J_RUNTIME_PROFILE.sourceRevision : ''),
		manifestFingerprint,
		manifestReceipt: receipt(
			configured?.manifestReceipt,
			WASM_J_RUNTIME_PROFILE.manifestReceipt
		),
		moduleReceipt: receipt(configured?.moduleReceipt, WASM_J_RUNTIME_PROFILE.moduleReceipt),
		wasmReceipt: receipt(configured?.wasmReceipt, WASM_J_RUNTIME_PROFILE.wasmReceipt)
	});
	return {
		baseUrl: resolveJBaseUrl(options, currentUrl),
		workerUrl: resolveJWorkerUrl(options, currentUrl),
		manifestUrl: resolveJManifestUrl(options, currentUrl),
		manifestFingerprint,
		preflightKey: JSON.stringify(preflightProfile),
		preflightProfile,
		workerReceipt: configured?.workerReceipt || WASM_J_RUNNER_RECEIPT
	};
}

export function resolveBqnBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.bqn?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-bqn/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(`${normalizeRootUrl(options.rootUrl) || ''}/wasm-bqn/`, currentUrl);
	}

	return normalizeBaseUrl('/wasm-bqn/', currentUrl);
}

export function resolveBqnWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl = typeof options === 'object' ? options?.bqn?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-bqn/runner-worker.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-bqn/runner-worker.js`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-bqn/runner-worker.js', currentUrl);
}

export function resolveBqnManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.bqn?.manifestUrl : undefined;
	if (configuredManifestUrl) {
		return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	}
	return `${resolveBqnBaseUrl(options, currentUrl)}runtime-manifest.v2.json`;
}

export function resolveBqnRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.bqn : undefined;
	const manifestFingerprint = configured?.manifestFingerprint?.trim() || WASM_BQN_ASSET_VERSION;
	const usesBundledProfile = manifestFingerprint === WASM_BQN_ASSET_VERSION;
	const receipt = (
		configuredReceipt: RuntimeAssetIntegrityEntry | undefined,
		bundledReceipt: RuntimeAssetIntegrityEntry
	) => {
		const selected = configuredReceipt || (usesBundledProfile ? bundledReceipt : undefined);
		return selected
			? Object.freeze({
					bytes: selected.bytes,
					sha256: selected.sha256,
					...(selected.uncompressedBytes === undefined
						? {}
						: { uncompressedBytes: selected.uncompressedBytes }),
					...(selected.uncompressedSha256 === undefined
						? {}
						: { uncompressedSha256: selected.uncompressedSha256 })
				})
			: undefined;
	};
	const preflightProfile: BqnRuntimePreflightProfile = Object.freeze({
		profileId:
			configured?.profileId?.trim() ||
			(usesBundledProfile ? WASM_BQN_RUNTIME_PROFILE.profileId : ''),
		sourceRevision:
			configured?.sourceRevision?.trim() ||
			(usesBundledProfile ? WASM_BQN_RUNTIME_PROFILE.sourceRevision : ''),
		manifestFingerprint,
		manifestReceipt: receipt(
			configured?.manifestReceipt,
			WASM_BQN_RUNTIME_PROFILE.manifestReceipt
		),
		moduleReceipt: receipt(configured?.moduleReceipt, WASM_BQN_RUNTIME_PROFILE.moduleReceipt),
		wasmReceipt: receipt(configured?.wasmReceipt, WASM_BQN_RUNTIME_PROFILE.wasmReceipt)
	});
	return {
		baseUrl: resolveBqnBaseUrl(options, currentUrl),
		workerUrl: resolveBqnWorkerUrl(options, currentUrl),
		manifestUrl: resolveBqnManifestUrl(options, currentUrl),
		manifestFingerprint,
		preflightKey: JSON.stringify(preflightProfile),
		preflightProfile,
		workerReceipt: configured?.workerReceipt || WASM_BQN_RUNNER_RECEIPT
	};
}

export function resolveJanetBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.janet?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-janet/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-janet/`,
			currentUrl
		);
	}

	return normalizeBaseUrl('/wasm-janet/', currentUrl);
}

export function resolveJanetWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl = typeof options === 'object' ? options?.janet?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-janet/runner-worker.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-janet/runner-worker.js`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-janet/runner-worker.js', currentUrl);
}

export function resolveJanetManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.janet?.manifestUrl : undefined;
	if (configuredManifestUrl) return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	return `${resolveJanetBaseUrl(options, currentUrl)}runtime-manifest.v2.json`;
}

export function resolveJanetRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.janet : undefined;
	const usesCustomUrls = Boolean(
		configured?.baseUrl || configured?.workerUrl || configured?.manifestUrl
	);
	const hasConfiguredTrust =
		!!configured &&
		[
			configured.manifestFingerprint,
			configured.profileId,
			configured.artifactRevision,
			configured.janetVersion,
			configured.emscriptenVersion,
			configured.manifestReceipt,
			configured.javascriptReceipt,
			configured.wasmReceipt,
			configured.workerReceipt
		].some((value) => value !== undefined);
	const usesCustomTrustBoundary = usesCustomUrls || hasConfiguredTrust;
	const selectedProfile = usesCustomTrustBoundary
		? {
				profileId: configured?.profileId?.trim(),
				artifactRevision: configured?.artifactRevision?.trim(),
				janetVersion: configured?.janetVersion?.trim(),
				emscriptenVersion: configured?.emscriptenVersion?.trim(),
				manifestFingerprint: configured?.manifestFingerprint?.trim(),
				manifestReceipt: configured?.manifestReceipt,
				javascriptReceipt: configured?.javascriptReceipt,
				wasmReceipt: configured?.wasmReceipt
			}
		: WASM_JANET_RUNTIME_BUNDLE.profile;
	const preflightProfile = snapshotJanetRuntimePreflightProfile(selectedProfile);
	const workerReceipt = usesCustomTrustBoundary
		? configured?.workerReceipt
		: WASM_JANET_RUNTIME_BUNDLE.workerReceipt;
	if (!workerReceipt) {
		throw new RuntimeConfigurationError(
			'Janet runtime requires one complete profile and runner receipt bundle.',
			{ runtimeId: 'JANET' }
		);
	}
	return {
		baseUrl: resolveJanetBaseUrl(options, currentUrl),
		workerUrl: resolveJanetWorkerUrl(options, currentUrl),
		manifestUrl: resolveJanetManifestUrl(options, currentUrl),
		manifestFingerprint: preflightProfile.manifestFingerprint,
		preflightKey: JSON.stringify(preflightProfile),
		preflightProfile,
		workerReceipt
	};
}

export function resolveJuliaBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.julia?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-julia/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-julia/`,
			currentUrl
		);
	}

	return normalizeBaseUrl('/wasm-julia/', currentUrl);
}

export function resolveJuliaWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl = typeof options === 'object' ? options?.julia?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-julia/runner-worker.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-julia/runner-worker.js`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-julia/runner-worker.js', currentUrl);
}

export function resolveJuliaRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.julia : undefined;
	const usesCustomUrls = Boolean(
		configured?.baseUrl || configured?.workerUrl || configured?.manifestUrl
	);
	const hasConfiguredTrust =
		!!configured &&
		[
			configured.manifestFingerprint,
			configured.profileId,
			configured.packageRevision,
			configured.importedByCommit,
			configured.juliaVersion,
			configured.emscriptenVersion,
			configured.manifestReceipt,
			configured.javascriptReceipt,
			configured.wasmReceipt,
			configured.dataReceipt,
			configured.workerReceipt
		].some((value) => value !== undefined);
	const usesCustomTrustBoundary = usesCustomUrls || hasConfiguredTrust;
	const selectedProfile = usesCustomTrustBoundary
		? {
				profileId: configured?.profileId?.trim(),
				packageRevision: configured?.packageRevision?.trim(),
				importedByCommit: configured?.importedByCommit?.trim(),
				juliaVersion: configured?.juliaVersion?.trim(),
				emscriptenVersion: configured?.emscriptenVersion?.trim(),
				manifestFingerprint: configured?.manifestFingerprint?.trim(),
				manifestReceipt: configured?.manifestReceipt,
				javascriptReceipt: configured?.javascriptReceipt,
				wasmReceipt: configured?.wasmReceipt,
				dataReceipt: configured?.dataReceipt
			}
		: WASM_JULIA_RUNTIME_BUNDLE.profile;
	const preflightProfile = snapshotJuliaRuntimePreflightProfile(selectedProfile);
	const workerReceipt = usesCustomTrustBoundary
		? configured?.workerReceipt
		: WASM_JULIA_RUNTIME_BUNDLE.workerReceipt;
	if (!workerReceipt) {
		throw new RuntimeConfigurationError(
			'Julia runtime requires one complete profile and runner receipt bundle.',
			{ runtimeId: 'JULIA' }
		);
	}
	return {
		baseUrl: resolveJuliaBaseUrl(options, currentUrl),
		workerUrl: resolveJuliaWorkerUrl(options, currentUrl),
		manifestUrl: resolveJuliaManifestUrl(options, currentUrl),
		manifestFingerprint: preflightProfile.manifestFingerprint,
		preflightKey: JSON.stringify(preflightProfile),
		preflightProfile,
		workerReceipt
	};
}

export function resolveJuliaManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.julia?.manifestUrl : undefined;
	if (configuredManifestUrl) return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	return `${resolveJuliaBaseUrl(options, currentUrl)}runtime-manifest.v2.json`;
}

export function resolveNimBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.nim?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-nim/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(`${normalizeRootUrl(options.rootUrl) || ''}/wasm-nim/`, currentUrl);
	}

	return normalizeBaseUrl('/wasm-nim/', currentUrl);
}

export function resolveNimWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl = typeof options === 'object' ? options?.nim?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-nim/runner-worker.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-nim/runner-worker.js`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-nim/runner-worker.js', currentUrl);
}

export function resolveNimRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.nim : undefined;
	const usesCustomUrls = Boolean(
		configured?.baseUrl || configured?.workerUrl || configured?.manifestUrl
	);
	const hasConfiguredTrust =
		!!configured &&
		[
			configured.manifestFingerprint,
			configured.profileId,
			configured.artifactRevision,
			configured.nimRevision,
			configured.llvmRevision,
			configured.memfsRevision,
			configured.emscriptenRevision,
			configured.manifestReceipt,
			configured.nimJavaScriptReceipt,
			configured.nimWasmReceipt,
			configured.nimbaseReceipt,
			configured.clangJavaScriptReceipt,
			configured.clangWasmReceipt,
			configured.lldWasmReceipt,
			configured.memfsWasmReceipt,
			configured.sysrootReceipt,
			configured.workerReceipt
		].some((value) => value !== undefined);
	const usesCustomTrustBoundary = usesCustomUrls || hasConfiguredTrust;
	const selectedProfile = usesCustomTrustBoundary
		? {
				profileId: configured?.profileId?.trim(),
				artifactRevision: configured?.artifactRevision?.trim(),
				nimRevision: configured?.nimRevision?.trim(),
				llvmRevision: configured?.llvmRevision?.trim(),
				memfsRevision: configured?.memfsRevision?.trim(),
				emscriptenRevision: configured?.emscriptenRevision?.trim(),
				manifestFingerprint: configured?.manifestFingerprint?.trim(),
				manifestReceipt: configured?.manifestReceipt,
				nimJavaScriptReceipt: configured?.nimJavaScriptReceipt,
				nimWasmReceipt: configured?.nimWasmReceipt,
				nimbaseReceipt: configured?.nimbaseReceipt,
				clangJavaScriptReceipt: configured?.clangJavaScriptReceipt,
				clangWasmReceipt: configured?.clangWasmReceipt,
				lldWasmReceipt: configured?.lldWasmReceipt,
				memfsWasmReceipt: configured?.memfsWasmReceipt,
				sysrootReceipt: configured?.sysrootReceipt
			}
		: WASM_NIM_RUNTIME_BUNDLE.profile;
	const preflightProfile = snapshotNimRuntimePreflightProfile(selectedProfile);
	const workerReceipt = usesCustomTrustBoundary
		? configured?.workerReceipt
		: WASM_NIM_RUNTIME_BUNDLE.workerReceipt;
	if (
		!workerReceipt ||
		!Number.isSafeInteger(workerReceipt.bytes) ||
		workerReceipt.bytes <= 0 ||
		!/^[a-f0-9]{64}$/u.test(workerReceipt.sha256)
	) {
		throw new RuntimeConfigurationError(
			'Nim runtime requires one complete profile and runner receipt bundle.',
			{ runtimeId: 'NIM' }
		);
	}
	const hasConfiguredManifestUrl = Boolean(configured?.manifestUrl);
	const baseUrl = resolveNimBaseUrl(options, currentUrl);
	const resolvedManifestUrl = resolveNimManifestUrl(options, currentUrl);
	const manifestUrl = hasConfiguredManifestUrl
		? resolvedManifestUrl
		: `${resolvedManifestUrl}?v=${preflightProfile.manifestFingerprint}`;
	try {
		const comparisonBaseUrl = new URL(baseUrl, 'https://wasm-idle.invalid/');
		const expectedManifestUrl = new URL('runtime-manifest.v2.json', comparisonBaseUrl);
		expectedManifestUrl.search = `?v=${preflightProfile.manifestFingerprint}`;
		if (new URL(manifestUrl, comparisonBaseUrl).href !== expectedManifestUrl.href) {
			throw new Error('manifest URL mismatch');
		}
	} catch (error) {
		throw new RuntimeConfigurationError(
			'Nim runtime manifest URL must be the canonical query-pinned v2 manifest.',
			{ cause: error, runtimeId: 'NIM' }
		);
	}
	return {
		baseUrl,
		workerUrl: resolveNimWorkerUrl(options, currentUrl),
		manifestUrl,
		manifestFingerprint: preflightProfile.manifestFingerprint,
		preflightKey: JSON.stringify(preflightProfile),
		preflightProfile,
		workerReceipt
	};
}

export function resolveNimManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.nim?.manifestUrl : undefined;
	if (configuredManifestUrl) return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	return `${resolveNimBaseUrl(options, currentUrl)}runtime-manifest.v2.json`;
}

export function resolveBashBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.bash?.baseUrl : undefined;
	if (configuredBaseUrl) return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-bash/`, currentUrl);
	}
	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-bash/`,
			currentUrl
		);
	}
	return normalizeBaseUrl('/wasm-bash/', currentUrl);
}

export function resolveBashRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.bash : undefined;
	if (configured?.workerUrl !== undefined) {
		throw new RuntimeConfigurationError(
			'Bash runtime workerUrl overrides are no longer supported; use the fixed verified bootstrap.',
			{ runtimeId: 'BASH' }
		);
	}
	const usesCustomTrustBoundary = Boolean(
		configured && Object.values(configured).some((value) => value !== undefined)
	);
	let preflightProfile;
	try {
		preflightProfile = snapshotBashRuntimePreflightProfile(
			usesCustomTrustBoundary
				? {
						profileId: configured?.profileId?.trim(),
						bashPackageVersion: configured?.bashPackageVersion?.trim(),
						bashSourceRevision: configured?.bashSourceRevision?.trim(),
						wasmerSdkVersion: configured?.wasmerSdkVersion?.trim(),
						wasmerSdkPackageIntegrity: configured?.wasmerSdkPackageIntegrity?.trim(),
						manifestFingerprint: configured?.manifestFingerprint?.trim(),
						manifestReceipt: configured?.manifestReceipt,
						sdkJavaScriptReceipt: configured?.sdkJavaScriptReceipt,
						wasmerWasmReceipt: configured?.wasmerWasmReceipt,
						webcReceipt: configured?.webcReceipt
					}
				: WASM_BASH_RUNTIME_BUNDLE.profile
		);
	} catch (cause) {
		throw new RuntimeConfigurationError(
			'Bash runtime custom assets require one complete profile and receipt bundle.',
			{ cause, runtimeId: 'BASH' }
		);
	}
	const baseUrl = resolveBashBaseUrl(options, currentUrl);
	const manifestUrl = configured?.manifestUrl
		? resolveConfiguredUrl(configured.manifestUrl, currentUrl)
		: `${baseUrl}runtime-manifest.v2.json?v=${preflightProfile.manifestFingerprint}`;
	const moduleUrl = configured?.moduleUrl
		? resolveConfiguredUrl(configured.moduleUrl, currentUrl)
		: `${baseUrl}sdk/index.mjs.bin?v=${preflightProfile.sdkJavaScriptReceipt.sha256}`;
	const wasmerWasmUrl = configured?.wasmerWasmUrl
		? resolveConfiguredUrl(configured.wasmerWasmUrl, currentUrl)
		: `${baseUrl}sdk/wasmer_js_bg.wasm.gz.bin?v=${preflightProfile.wasmerWasmReceipt.sha256}`;
	const webcUrl = configured?.webcUrl
		? resolveConfiguredUrl(configured.webcUrl, currentUrl)
		: `${baseUrl}bash.webc.gz.bin?v=${preflightProfile.webcReceipt.sha256}`;
	const identity = {
		baseUrl,
		manifestUrl,
		moduleUrl,
		wasmerWasmUrl,
		webcUrl,
		profile: preflightProfile
	};
	return {
		baseUrl,
		manifestUrl,
		moduleUrl,
		wasmerWasmUrl,
		webcUrl,
		manifestFingerprint: preflightProfile.manifestFingerprint,
		preflightKey: JSON.stringify(identity),
		preflightProfile
	};
}

export function resolveSwiftBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredBaseUrl = typeof options === 'object' ? options?.swift?.baseUrl : undefined;

	if (configuredBaseUrl) {
		return normalizeBaseUrl(configuredBaseUrl, currentUrl);
	}

	if (typeof options === 'string') {
		return normalizeBaseUrl(`${normalizeRootUrl(options) || ''}/wasm-swift/`, currentUrl);
	}

	if (options?.rootUrl) {
		return normalizeBaseUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-swift/`,
			currentUrl
		);
	}

	return normalizeBaseUrl('/wasm-swift/', currentUrl);
}

export function resolveSwiftWorkerUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWorkerUrl = typeof options === 'object' ? options?.swift?.workerUrl : undefined;

	if (configuredWorkerUrl) {
		return resolveConfiguredUrl(configuredWorkerUrl, currentUrl);
	}

	const configuredBaseUrl = typeof options === 'object' ? options?.swift?.baseUrl : undefined;
	if (configuredBaseUrl) {
		return resolveConfiguredUrl(
			`${normalizeBaseUrl(configuredBaseUrl, currentUrl)}runner-worker.js`,
			currentUrl
		);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-swift/runner-worker.js`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-swift/runner-worker.js`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-swift/runner-worker.js', currentUrl);
}

export function resolveSwiftManifestUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredManifestUrl =
		typeof options === 'object' ? options?.swift?.manifestUrl : undefined;

	if (configuredManifestUrl) {
		return resolveConfiguredUrl(configuredManifestUrl, currentUrl);
	}

	const configuredBaseUrl = typeof options === 'object' ? options?.swift?.baseUrl : undefined;
	if (configuredBaseUrl) {
		return resolveConfiguredUrl(
			`${normalizeBaseUrl(configuredBaseUrl, currentUrl)}runtime-manifest.v1.json`,
			currentUrl
		);
	}

	if (typeof options === 'string') {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options) || ''}/wasm-swift/runtime-manifest.v1.json`,
			currentUrl
		);
	}

	if (options?.rootUrl) {
		return resolveConfiguredUrl(
			`${normalizeRootUrl(options.rootUrl) || ''}/wasm-swift/runtime-manifest.v1.json`,
			currentUrl
		);
	}

	return resolveConfiguredUrl('/wasm-swift/runtime-manifest.v1.json', currentUrl);
}

export function resolveSwiftRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return {
		baseUrl: resolveSwiftBaseUrl(options, currentUrl),
		workerUrl: resolveSwiftWorkerUrl(options, currentUrl),
		manifestUrl: resolveSwiftManifestUrl(options, currentUrl)
	};
}

export function resolveSqliteWasmUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configuredWasmUrl = typeof options === 'object' ? options?.sqlite?.wasmUrl : undefined;

	if (configuredWasmUrl) {
		return resolveConfiguredUrl(configuredWasmUrl, currentUrl);
	}

	return '';
}

function resolveStaticRuntimeModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	configuredModuleUrl: string | undefined,
	folder: string,
	currentUrl = ''
) {
	const moduleUrl = configuredModuleUrl;
	if (moduleUrl) return resolveConfiguredUrl(moduleUrl, currentUrl);
	const rootUrl = typeof options === 'string' ? options : options?.rootUrl || '';
	return resolveConfiguredUrl(
		`${normalizeRootUrl(rootUrl) || ''}/${folder}/runtime.mjs`,
		currentUrl
	);
}

export function resolveAssemblyScriptRuntimeModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveStaticRuntimeModuleUrl(
		options,
		typeof options === 'object' ? options?.assemblyscript?.moduleUrl : undefined,
		'wasm-assemblyscript',
		currentUrl
	);
}

export function resolveDuckDbRuntimeModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveStaticRuntimeModuleUrl(
		options,
		typeof options === 'object' ? options?.duckdb?.moduleUrl : undefined,
		'wasm-duckdb',
		currentUrl
	);
}

export function resolvePhpRuntimeModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveStaticRuntimeModuleUrl(
		options,
		typeof options === 'object' ? options?.php?.moduleUrl : undefined,
		'wasm-php',
		currentUrl
	);
}

/** Both pinned php-wasm loaders await PHP.onMessage listeners, in JSPI and Asyncify mode. */
export function isBundledPhpRuntime(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const canonical = resolvePhpRuntimeModuleUrl(
		typeof options === 'string' ? options : options?.rootUrl,
		currentUrl
	);
	const selected = resolvePhpRuntimeModuleUrl(options, currentUrl).split('#')[0];
	const [path, query = ''] = selected.split('?');
	return (
		(path === canonical || path === canonical.replace(/runtime\.mjs$/, 'startup.mjs')) &&
		[...new URLSearchParams(query).keys()].every((key) => key === 'v')
	);
}

export function resolvePostgresqlRuntimeModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveStaticRuntimeModuleUrl(
		options,
		typeof options === 'object' ? options?.postgresql?.moduleUrl : undefined,
		'wasm-postgresql',
		currentUrl
	);
}

export function resolveRubyRuntimeModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveRubyRuntimeAssetConfig(options, currentUrl).moduleUrl;
}

export function resolveSqliteRuntimeModuleUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	return resolveStaticRuntimeModuleUrl(
		options,
		typeof options === 'object' ? options?.sqlite?.moduleUrl : undefined,
		'wasm-sqlite',
		currentUrl
	);
}

/** C3 uses one code-pinned compiler/worker receipt, served from this base URL. */
export function resolveC3BaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.c3?.baseUrl : undefined;
	if (configured) return normalizeBaseUrl(configured, currentUrl);
	const root = typeof options === 'string' ? options : options?.rootUrl;
	return normalizeBaseUrl(`${normalizeRootUrl(root || '') || ''}/wasm-c3/`, currentUrl);
}

/** Grain uses one code-pinned compiler/stdlib/worker receipt, served from this base URL. */
export function resolveGrainBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.grain?.baseUrl : undefined;
	if (configured) return normalizeBaseUrl(configured, currentUrl);
	const root = typeof options === 'string' ? options : options?.rootUrl;
	return normalizeBaseUrl(`${normalizeRootUrl(root || '') || ''}/wasm-grain/`, currentUrl);
}

/** Hy wheels are code-pinned receipts served from this base URL and installed into Pyodide. */
export function resolveHyBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.hy?.baseUrl : undefined;
	if (configured) return normalizeBaseUrl(configured, currentUrl);
	const root = typeof options === 'string' ? options : options?.rootUrl;
	return normalizeBaseUrl(`${normalizeRootUrl(root || '') || ''}/wasm-hy/`, currentUrl);
}

/** Coconut and pyparsing wheels are code-pinned receipts served from this base URL and installed into Pyodide. */
export function resolveCoconutBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.coconut?.baseUrl : undefined;
	if (configured) return normalizeBaseUrl(configured, currentUrl);
	const root = typeof options === 'string' ? options : options?.rootUrl;
	return normalizeBaseUrl(`${normalizeRootUrl(root || '') || ''}/wasm-coconut/`, currentUrl);
}

/** Aheui's receipt-verified upstream wheel is installed into Pyodide from this base URL. */
export function resolveAheuiBaseUrl(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = ''
) {
	const configured = typeof options === 'object' ? options?.aheui?.baseUrl : undefined;
	if (configured) return normalizeBaseUrl(configured, currentUrl);
	const root = typeof options === 'string' ? options : options?.rootUrl;
	return normalizeBaseUrl(`${normalizeRootUrl(root || '') || ''}/wasm-aheui/`, currentUrl);
}

/** APECode's pinned original wheel is installed into Pyodide from this base URL. */
export function resolveApecodeBaseUrl(
	options: string | PlaygroundRuntimeAssets = '',
	currentUrl: string = globalThis.location?.href || 'http://localhost/'
) {
	const configured = typeof options === 'object' ? options?.apecode?.baseUrl : undefined;
	if (configured) return normalizeBaseUrl(configured, currentUrl);
	const root = typeof options === 'string' ? options : options?.rootUrl;
	return normalizeBaseUrl(`${normalizeRootUrl(root || '') || ''}/wasm-apecode/`, currentUrl);
}

/** Resolve the unchanged GolfScript source; its receipt is pinned independently of the URL. */
export function resolveGolfscriptRuntimeAssetConfig(
	options: string | PlaygroundRuntimeAssets | undefined,
	currentUrl = globalThis.location?.href || 'http://localhost/'
) {
	const configured =
		typeof options === 'object' ? options?.golfscript?.interpreterUrl : undefined;
	const root = typeof options === 'string' ? options : options?.rootUrl;
	const interpreterUrl = resolveConfiguredUrl(
		configured ||
			`${normalizeRootUrl(root || '')}/wasm-golfscript/golfscript.rb?v=${WASM_GOLFSCRIPT_ASSET_VERSION}`,
		currentUrl || 'http://localhost/'
	);
	return {
		interpreterUrl,
		assetKey: JSON.stringify({ interpreterUrl, receipt: WASM_GOLFSCRIPT_INTERPRETER_RECEIPT })
	};
}
