import {
	CLANG_WASI_TARGET,
	OBJECTIVE_C_RUNTIME_FLAGS,
	clangSystemIncludePaths,
	resolveClangLanguageArgs
} from '../../core/src/clang-profile.js';
import type { BrowserClangArtifact, BrowserClangRuntime as Clang } from '../../clang/src/index.js';
import { createDwarfDebugDescriptor } from '../../clang/src/dwarf.js';
import { normalizeDwarfWorkspacePath } from '../../clang/src/workspace.js';
import {
	BrowserClangRuntime,
	BrowserClangTraceCommands,
	supportsJspi,
	executeBrowserClangArtifact,
	loadRuntimeManifest,
	resolveRuntimeManifestUrl
} from '../../clang/src/index.js';
import {
	DEFAULT_MAX_DECOMPRESSED_ASSET_BYTES,
	DEFAULT_MAX_RUNTIME_JSON_BYTES,
	readBuffer
} from '../../core/src/wasm.js';

const OBJECTIVEC_ASSET_NAMES = [
	'libobjc.a',
	'headers.json',
	'libgnustep-base.a',
	'libgnustep-base.o',
	'foundation-headers.json',
	'libffi.a'
] as const;

export type ObjectiveCAssetName = (typeof OBJECTIVEC_ASSET_NAMES)[number];

export interface ObjectiveCAssetIntegrityReceipt {
	bytes: number;
	sha256: string;
}

export type ObjectiveCAssetIntegrityMap = Record<
	ObjectiveCAssetName,
	ObjectiveCAssetIntegrityReceipt
>;

export interface ObjectiveCAssetIntegrityVerificationRequest {
	asset: ObjectiveCAssetName;
	bytes: Uint8Array;
	expected: {
		sha256: string;
		bytes: number;
		uncompressedSha256: string;
		uncompressedBytes: number;
	};
	stage: 'uncompressed';
	runtimeId: 'OBJC';
	profileId: 'wasm-llvm/objective-c-browser';
}

export interface ObjectiveCWorkspaceFile {
	path: string;
	content: string;
}

export interface ObjectiveCWorkerRuntimeAssetConfig {
	baseUrl: string;
	maxAssetBytes?: number;
	useAssetBridge: boolean;
}

export interface ObjectiveCWorkerScope {
	document?: { querySelectorAll: () => never[] };
	onmessage: ((event: { data: any }) => void | Promise<void>) | null;
	postMessage(message: unknown): void;
}

export interface ObjectiveCWorkerDependencies {
	configureRuntimeAssets(config: ObjectiveCWorkerRuntimeAssetConfig | null): void;
	handleAssetMessage(message: unknown): boolean;
	waitForStdin(buffer: Int32Array | null, requestInput: () => void): string | null;
	verifyRuntimeAssetIntegrity(
		request: ObjectiveCAssetIntegrityVerificationRequest
	): Promise<unknown>;
	/**
	 * Optionally supply one decompressed file from the host's cache. The worker still verifies
	 * it, and downloads the file itself when the result is `undefined`.
	 */
	loadCachedAsset?(request: ObjectiveCCachedAssetRequest): Promise<Uint8Array | undefined>;
}

export interface ObjectiveCCachedAssetRequest {
	url: string;
	maxAssetBytes: number;
	/** Cache policy that the host passed in the load message. */
	persistentCache?: unknown;
}

let workerScope: ObjectiveCWorkerScope | null = null;
let workerDependencies: ObjectiveCWorkerDependencies | null = null;

const postMessage = (message: unknown) => workerScope?.postMessage(message);
const configureWorkerRuntimeAssets = (config: ObjectiveCWorkerRuntimeAssetConfig | null) =>
	workerDependencies?.configureRuntimeAssets(config);
const handleWorkerAssetMessage = (message: unknown) =>
	workerDependencies?.handleAssetMessage(message) ?? false;
const waitForBufferedStdin = (buffer: Int32Array | null, requestInput: () => void) => {
	if (!workerDependencies) throw new Error('Objective-C worker dependencies are not installed.');
	return workerDependencies.waitForStdin(buffer, requestInput);
};

export interface ObjectiveCWorkerAssetConfig {
	libobjcUrl: string;
	headersUrl: string;
	libgnustepBaseUrl: string;
	libgnustepBaseObjectUrl: string;
	foundationHeadersUrl: string;
	libffiUrl: string;
	integrity: ObjectiveCAssetIntegrityMap;
	maxAssetBytes?: number;
	/** Opaque host cache policy, passed to `loadCachedAsset`. */
	persistentCache?: unknown;
}

type ObjectiveCSourceLanguage = 'c' | 'objective-c' | 'objective-c++';
type ObjectiveCBrowserClangArtifact = BrowserClangArtifact & { needsLibffi: boolean };

interface ObjectiveCCompilerOptions {
	cVersion?: string;
	cppVersion?: string;
	gnuExtensions?: boolean;
}

const textDecoder = new TextDecoder('utf-8', { fatal: true });
const textEncoder = new TextEncoder();
const MAX_OBJECTIVEC_HEADER_ENTRIES = 4096;
const MAX_OBJECTIVEC_HEADER_PATH_BYTES = 1024;
const OBJECTIVEC_HEADER_CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

const FFI_TYPE_VOID = 0;
const FFI_TYPE_INT = 1;
const FFI_TYPE_FLOAT = 2;
const FFI_TYPE_DOUBLE = 3;
const FFI_TYPE_UINT8 = 5;
const FFI_TYPE_SINT8 = 6;
const FFI_TYPE_UINT16 = 7;
const FFI_TYPE_SINT16 = 8;
const FFI_TYPE_UINT32 = 9;
const FFI_TYPE_SINT32 = 10;
const FFI_TYPE_UINT64 = 11;
const FFI_TYPE_SINT64 = 12;
const FFI_TYPE_POINTER = 14;
const freeObjectiveCTableIndexes: number[] = [];
const FOUNDATION_INCLUDE_PATTERN = /^\s*#\s*(?:include|import)(?:_next)?\s+[<"]([^>"]+)[>"]/gm;
const FOUNDATION_DIRECT_HEADER_PREFIXES = ['Foundation/', 'GNUstepBase/', 'CoreFoundation/'];
const FOUNDATION_OBJECTIVEC2_BLOCKS_HEADER = 'ObjectiveC2/blocks_runtime.h';
const FOUNDATION_OBJECTIVEC2_RUNTIME_HEADER = 'ObjectiveC2/objc/runtime.h';
const FOUNDATION_BLOCKS_MACRO_SHIM = `
#ifndef BLOCK_SCOPE
#define BLOCK_SCOPE __block
#endif
#ifndef DEFINE_BLOCK_TYPE
#define DEFINE_BLOCK_TYPE(name, retTy, argTys, ...) typedef retTy(^name)(argTys, ## __VA_ARGS__)
#endif
#ifndef DEFINE_BLOCK_TYPE_NO_ARGS
#define DEFINE_BLOCK_TYPE_NO_ARGS(name, retTy) typedef retTy(^name)()
#endif
#ifndef CALL_NON_NULL_BLOCK
#define CALL_NON_NULL_BLOCK(block, args, ...) block(args, ## __VA_ARGS__)
#endif
#ifndef CALL_NON_NULL_BLOCK_NO_ARGS
#define CALL_NON_NULL_BLOCK_NO_ARGS(block) block()
#endif
`;

const OBJC_CONSTRUCTOR_SOURCE = `extern void __wasm_idle_objc_load(void) __asm__(".objcv2_load_function") __attribute__((weak));

__attribute__((constructor))
static void __wasm_idle_objc_ctor(void)
{
    if (__wasm_idle_objc_load) __wasm_idle_objc_load();
}
`;

const FOUNDATION_LINK_ROOT_SYMBOLS = [
	'._OBJC_CLASS_NSObject',
	'._OBJC_CLASS_NSConstantString',
	'GSPrivateNotifyASAP'
];

let runPort: MessagePort | undefined;
let pendingInput: ((chunk: string | null) => void) | undefined;
let stdinBufferObjectiveC: Int32Array | null = null;
let clang: Clang | null = null;
let objectiveCAssetsObjectiveC: ObjectiveCWorkerAssetConfig | null = null;
let buildCounter = 0;
let preparedArtifactObjectiveC: ObjectiveCBrowserClangArtifact | null = null;
let preparedArtifactKeyObjectiveC = '';
let foundationAssetsLoadedObjectiveC = false;
let foundationHeadersObjectiveC: Record<string, string> | null = null;
let libgnustepBaseBytesObjectiveC: Uint8Array | null = null;
let libffiBytesObjectiveC: Uint8Array | null = null;
let foundationLibrariesInstalledObjectiveC = false;
const installedHeaderPathsObjectiveC = new Set<string>();
let hasInitialStdinObjectiveC = false;
let initialStdinObjectiveC: string | null = null;
let initialStdinConsumedObjectiveC = false;

const normalizeWorkspacePath = (value: string) =>
	value
		.replaceAll('\\', '/')
		.split('/')
		.filter((part) => part && part !== '.' && part !== '..')
		.join('/');

const basename = (value: string) => value.split('/').pop() || value;

const stemOf = (value: string) => basename(value).replace(/\.[^.]+$/, '') || 'main';

const ensureTrailingNewline = (source: string) => (source.endsWith('\n') ? source : `${source}\n`);

function resolveHostedAssetUrl(value: string, label: string) {
	const href = value?.trim();
	if (!href) throw new Error(`${label} is required.`);
	let resolved: URL;
	try {
		resolved = new URL(href, typeof location !== 'undefined' ? location.href : undefined);
	} catch {
		throw new Error(`${label} must be an absolute HTTP(S) URL.`);
	}
	if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
		throw new Error(`${label} must use HTTP(S).`);
	}
	return resolved.toString();
}

function resolveObjectiveCAssetConfig(assets: ObjectiveCWorkerAssetConfig) {
	if (typeof workerDependencies?.verifyRuntimeAssetIntegrity !== 'function') {
		throw new Error('Objective-C runtime asset integrity verifier is not installed.');
	}
	const integrity = assets.integrity;
	const maxAssetBytes = assets.maxAssetBytes ?? DEFAULT_MAX_DECOMPRESSED_ASSET_BYTES;
	if (!Number.isSafeInteger(maxAssetBytes) || maxAssetBytes <= 0) {
		throw new Error('Objective-C maxAssetBytes must be a positive safe integer.');
	}
	if (!integrity || typeof integrity !== 'object' || Array.isArray(integrity)) {
		throw new Error('Objective-C runtime asset integrity receipt is required.');
	}
	const receivedAssetNames = Object.keys(integrity).sort();
	const expectedAssetNames = [...OBJECTIVEC_ASSET_NAMES].sort();
	if (
		receivedAssetNames.length !== expectedAssetNames.length ||
		receivedAssetNames.some((assetName, index) => assetName !== expectedAssetNames[index])
	) {
		throw new Error('Objective-C runtime asset integrity receipt is incomplete.');
	}
	const verifiedIntegrity = Object.freeze(
		Object.fromEntries(
			OBJECTIVEC_ASSET_NAMES.map((assetName) => {
				const receipt = integrity[assetName];
				if (
					!receipt ||
					typeof receipt !== 'object' ||
					!Number.isSafeInteger(receipt.bytes) ||
					receipt.bytes <= 0 ||
					typeof receipt.sha256 !== 'string' ||
					!/^[a-f0-9]{64}$/u.test(receipt.sha256)
				) {
					throw new Error(
						`Objective-C runtime asset integrity receipt is invalid for ${assetName}.`
					);
				}
				if (receipt.bytes > maxAssetBytes) {
					throw new Error(
						`Objective-C runtime asset ${assetName} exceeds the ${maxAssetBytes} byte limit.`
					);
				}
				return [assetName, Object.freeze({ bytes: receipt.bytes, sha256: receipt.sha256 })];
			})
		)
	) as ObjectiveCAssetIntegrityMap;
	return {
		libobjcUrl: resolveHostedAssetUrl(assets.libobjcUrl, 'Objective-C libobjc URL'),
		headersUrl: resolveHostedAssetUrl(assets.headersUrl, 'Objective-C headers URL'),
		libgnustepBaseUrl: resolveHostedAssetUrl(
			assets.libgnustepBaseUrl,
			'Objective-C GNUstep Base URL'
		),
		libgnustepBaseObjectUrl: resolveHostedAssetUrl(
			assets.libgnustepBaseObjectUrl,
			'Objective-C GNUstep Base object URL'
		),
		foundationHeadersUrl: resolveHostedAssetUrl(
			assets.foundationHeadersUrl,
			'Objective-C Foundation headers URL'
		),
		libffiUrl: resolveHostedAssetUrl(assets.libffiUrl, 'Objective-C libffi URL'),
		integrity: verifiedIntegrity,
		maxAssetBytes,
		persistentCache: assets.persistentCache
	} satisfies ObjectiveCWorkerAssetConfig;
}

const resolveInputPath = (activePath?: string) => {
	const normalized = normalizeWorkspacePath(activePath || '');
	if (!normalized) return 'main.m';
	return /\.[A-Za-z0-9_-]+$/.test(normalized) ? normalized : `${normalized}.m`;
};

async function fetchBytes(
	url: string,
	label: string,
	assetName: ObjectiveCAssetName,
	integrity: ObjectiveCAssetIntegrityMap,
	maxOutputBytes = integrity[assetName].bytes
) {
	const receipt = integrity[assetName];
	const byteLimit = Math.min(maxOutputBytes, receipt.bytes);
	const resolvedUrl = new URL(url).href;
	// readBuffer caches successful reads before this worker can verify them. A per-load
	// signal keeps unverified bytes out of that shared URL cache so a repaired asset can retry.
	const requestSignal = new AbortController().signal;
	const cached = await workerDependencies?.loadCachedAsset?.({
		url: resolvedUrl,
		maxAssetBytes: byteLimit,
		persistentCache: objectiveCAssetsObjectiveC?.persistentCache
	});
	let bytes: Uint8Array;
	try {
		bytes = cached ?? (await readBuffer(resolvedUrl, undefined, byteLimit, requestSignal));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const failedResponsePrefix = `Failed to load runtime asset ${resolvedUrl}: `;
		if (!message.startsWith(failedResponsePrefix)) throw error;
		const compressedAssetUrl = new URL(resolvedUrl);
		compressedAssetUrl.pathname += '.gz';
		const compressedUrl = compressedAssetUrl.href;
		try {
			bytes = await readBuffer(compressedUrl, undefined, byteLimit, requestSignal);
		} catch (compressedError) {
			const compressedMessage =
				compressedError instanceof Error
					? compressedError.message
					: String(compressedError);
			if (!compressedMessage.startsWith(`Failed to load runtime asset ${compressedUrl}: `)) {
				throw compressedError;
			}
			throw new Error(
				`Failed to load ${label}: ${message.slice(failedResponsePrefix.length)}`,
				{
					cause: compressedError
				}
			);
		}
	}
	const verifyIntegrity = workerDependencies?.verifyRuntimeAssetIntegrity;
	if (!verifyIntegrity) {
		throw new Error('Objective-C runtime asset integrity verifier is not installed.');
	}
	await verifyIntegrity({
		asset: assetName,
		bytes,
		expected: {
			sha256: receipt.sha256,
			bytes: receipt.bytes,
			uncompressedSha256: receipt.sha256,
			uncompressedBytes: receipt.bytes
		},
		stage: 'uncompressed',
		runtimeId: 'OBJC',
		profileId: 'wasm-llvm/objective-c-browser'
	});
	return bytes;
}

async function fetchJson(
	url: string,
	label: string,
	assetName: ObjectiveCAssetName,
	integrity: ObjectiveCAssetIntegrityMap
) {
	const bytes = await fetchBytes(
		url,
		label,
		assetName,
		integrity,
		DEFAULT_MAX_RUNTIME_JSON_BYTES
	);
	let parsed: unknown;
	try {
		parsed = JSON.parse(textDecoder.decode(bytes));
	} catch (error) {
		throw new Error(`${label} metadata is not valid UTF-8 JSON.`, { cause: error });
	}
	if (
		typeof parsed !== 'object' ||
		parsed === null ||
		Array.isArray(parsed) ||
		Object.getPrototypeOf(parsed) !== Object.prototype
	) {
		throw new Error(`${label} metadata must be a plain object.`);
	}
	const entries = Object.entries(parsed);
	if (entries.length > MAX_OBJECTIVEC_HEADER_ENTRIES) {
		throw new Error(
			`${label} metadata exceeds the ${MAX_OBJECTIVEC_HEADER_ENTRIES} header entry limit.`
		);
	}
	const headers = Object.create(null) as Record<string, string>;
	const filePaths = new Set<string>();
	const directoryPaths = new Set<string>();
	for (const [headerPath, headerSource] of entries) {
		if (typeof headerSource !== 'string') {
			throw new Error(`${label} metadata contains a non-string header source.`);
		}
		const pathParts = headerPath.split('/');
		if (
			!headerPath ||
			headerPath.startsWith('/') ||
			/^[A-Za-z]:\//u.test(headerPath) ||
			headerPath.includes('\\') ||
			OBJECTIVEC_HEADER_CONTROL_CHARACTER_PATTERN.test(headerPath) ||
			pathParts.some((part) => !part || part === '.' || part === '..')
		) {
			throw new Error(`${label} metadata contains an unsafe header path.`);
		}
		if (textEncoder.encode(headerPath).byteLength > MAX_OBJECTIVEC_HEADER_PATH_BYTES) {
			throw new Error(
				`${label} metadata header path exceeds the ${MAX_OBJECTIVEC_HEADER_PATH_BYTES} byte limit.`
			);
		}
		if (directoryPaths.has(headerPath)) {
			throw new Error(`${label} metadata contains a file/directory path collision.`);
		}
		let parentPath = '';
		for (const part of pathParts.slice(0, -1)) {
			parentPath = parentPath ? `${parentPath}/${part}` : part;
			if (filePaths.has(parentPath)) {
				throw new Error(`${label} metadata contains a file/directory path collision.`);
			}
			directoryPaths.add(parentPath);
		}
		filePaths.add(headerPath);
		headers[headerPath] = headerSource;
	}
	return headers;
}

function createObjectiveCLibffiImports(instanceRef: { current: WebAssembly.Instance | null }) {
	const dataView = () => {
		const memory = instanceRef.current?.exports.memory;
		if (!(memory instanceof WebAssembly.Memory)) {
			throw new Error('Objective-C libffi bridge missing exported memory');
		}
		return new DataView(memory.buffer);
	};
	const functionTable = () => {
		const table = instanceRef.current?.exports.__indirect_function_table;
		if (!(table instanceof WebAssembly.Table)) {
			throw new Error('Objective-C libffi bridge missing exported function table');
		}
		return table;
	};
	const malloc = () => {
		const exportedMalloc = instanceRef.current?.exports.malloc;
		if (typeof exportedMalloc !== 'function') {
			throw new Error('Objective-C libffi bridge missing exported malloc');
		}
		return exportedMalloc as (size: number) => number;
	};
	const free = () => {
		const exportedFree = instanceRef.current?.exports.free;
		if (typeof exportedFree !== 'function') {
			throw new Error('Objective-C libffi bridge missing exported free');
		}
		return exportedFree as (pointer: number) => void;
	};
	const emptyTableSlot = () => {
		const table = functionTable();
		const reused = freeObjectiveCTableIndexes.pop();
		if (reused != null) return reused;
		const index = table.length;
		table.grow(1);
		return index;
	};
	const readU32 = (view: DataView, pointer: number) => view.getUint32(pointer, true);
	const readTypeId = (view: DataView, typePointer: number) =>
		view.getUint16(typePointer + 6, true);
	const readArgument = (view: DataView, argPointer: number, typeId: number): number | bigint => {
		switch (typeId) {
			case FFI_TYPE_INT:
			case FFI_TYPE_UINT32:
				return view.getUint32(argPointer, true);
			case FFI_TYPE_SINT32:
				return view.getInt32(argPointer, true);
			case FFI_TYPE_FLOAT:
				return view.getFloat32(argPointer, true);
			case FFI_TYPE_DOUBLE:
				return view.getFloat64(argPointer, true);
			case FFI_TYPE_UINT8:
				return view.getUint8(argPointer);
			case FFI_TYPE_SINT8:
				return view.getInt8(argPointer);
			case FFI_TYPE_UINT16:
				return view.getUint16(argPointer, true);
			case FFI_TYPE_SINT16:
				return view.getInt16(argPointer, true);
			case FFI_TYPE_UINT64:
				return view.getBigUint64(argPointer, true);
			case FFI_TYPE_SINT64:
				return view.getBigInt64(argPointer, true);
			case FFI_TYPE_POINTER:
				return view.getUint32(argPointer, true);
			default:
				throw new Error(`Objective-C libffi bridge cannot marshal argument type ${typeId}`);
		}
	};
	const writeResult = (view: DataView, rvalue: number, typeId: number, result: unknown) => {
		if (!rvalue || typeId === FFI_TYPE_VOID) return;
		switch (typeId) {
			case FFI_TYPE_INT:
			case FFI_TYPE_UINT32:
				view.setUint32(rvalue, Number(result), true);
				break;
			case FFI_TYPE_SINT32:
				view.setInt32(rvalue, Number(result), true);
				break;
			case FFI_TYPE_FLOAT:
				view.setFloat32(rvalue, Number(result), true);
				break;
			case FFI_TYPE_DOUBLE:
				view.setFloat64(rvalue, Number(result), true);
				break;
			case FFI_TYPE_UINT8:
				view.setUint8(rvalue, Number(result));
				break;
			case FFI_TYPE_SINT8:
				view.setInt8(rvalue, Number(result));
				break;
			case FFI_TYPE_UINT16:
				view.setUint16(rvalue, Number(result), true);
				break;
			case FFI_TYPE_SINT16:
				view.setInt16(rvalue, Number(result), true);
				break;
			case FFI_TYPE_UINT64:
				view.setBigUint64(rvalue, BigInt(result as bigint | number), true);
				break;
			case FFI_TYPE_SINT64:
				view.setBigInt64(rvalue, BigInt(result as bigint | number), true);
				break;
			case FFI_TYPE_POINTER:
				view.setUint32(rvalue, Number(result), true);
				break;
			default:
				throw new Error(`Objective-C libffi bridge cannot marshal return type ${typeId}`);
		}
	};

	return {
		env: {
			ffi_call_js: (cif: number, fn: number, rvalue: number, avalue: number) => {
				const view = dataView();
				const nargs = readU32(view, cif + 4);
				const argTypesPointer = readU32(view, cif + 8);
				const returnTypePointer = readU32(view, cif + 12);
				const returnTypeId = readTypeId(view, returnTypePointer);
				const args: Array<number | bigint> = [];
				for (let index = 0; index < nargs; index += 1) {
					const argPointer = readU32(view, avalue + index * 4);
					const argTypePointer = readU32(view, argTypesPointer + index * 4);
					args.push(readArgument(view, argPointer, readTypeId(view, argTypePointer)));
				}
				const callable = functionTable().get(fn);
				if (typeof callable !== 'function') {
					throw new Error(`Objective-C libffi bridge missing function table entry ${fn}`);
				}
				writeResult(view, rvalue, returnTypeId, callable(...args));
			},
			ffi_closure_alloc_js: (size: number, code: number) => {
				const view = dataView();
				const closure = malloc()(size);
				const index = emptyTableSlot();
				if (code) view.setUint32(code, index, true);
				view.setUint32(closure, index, true);
				return closure;
			},
			ffi_closure_free_js: (closure: number) => {
				const view = dataView();
				const index = readU32(view, closure);
				freeObjectiveCTableIndexes.push(index);
				free()(closure);
			},
			ffi_prep_closure_loc_js: () => 2,
			GSLeftInsertionPointForKeyInSortedRange: (
				_key: number,
				_buffer: number,
				location = 0
			) => location,
			GSRightInsertionPointForKeyInSortedRange: (
				_key: number,
				_buffer: number,
				location = 0
			) => location,
			GSSortStable: () => undefined,
			GSSortStableConcurrent: () => undefined,
			GSSortUnstable: () => undefined,
			GSSortUnstableConcurrent: () => undefined
		}
	};
}

async function addFileWithDirectories(
	runtime: Clang,
	filePath: string,
	contents: string | Uint8Array
) {
	const parts = normalizeWorkspacePath(filePath).split('/').slice(0, -1);
	let directory = '';
	for (const part of parts) {
		directory = directory ? `${directory}/${part}` : part;
		try {
			runtime.memfs.addDirectory(directory);
		} catch {
			// Directory may already exist from another file in this runtime.
		}
	}
	runtime.memfs.addFile(filePath, contents);
}

async function loadObjectiveCRuntime(
	clangAssets: ObjectiveCWorkerRuntimeAssetConfig | undefined,
	objectivecAssets: ObjectiveCWorkerAssetConfig,
	log: boolean
) {
	const trace = (stage: string) => {
		if (log) console.log(`[wasm-idle:objectivec-worker] load: ${stage}`);
	};
	trace('resolving asset configuration');
	const hostedObjectiveCAssets = resolveObjectiveCAssetConfig(objectivecAssets);
	configureWorkerRuntimeAssets(clangAssets || null);
	const clangBaseUrl = clangAssets?.baseUrl || '';
	const manifest = await loadRuntimeManifest(
		resolveRuntimeManifestUrl(clangBaseUrl),
		fetch,
		undefined,
		hostedObjectiveCAssets.maxAssetBytes
	);
	trace('compiler manifest loaded');
	clang = new BrowserClangRuntime({
		stdout: (output) => postMessage({ output }),
		stdin: () => '',
		...(supportsJspi() ? { stdinAsync: readGuestInput } : {}),
		progress: (value) => postMessage({ progress: value }),
		onDebugEvent: (debugEvent) => postMessage({ debugEvent }),
		log,
		maxAssetBytes: hostedObjectiveCAssets.maxAssetBytes,
		runtimeBaseUrl: clangBaseUrl,
		manifest
	});
	trace('compiler host constructed');

	objectiveCAssetsObjectiveC = hostedObjectiveCAssets;
	foundationAssetsLoadedObjectiveC = false;
	libgnustepBaseBytesObjectiveC = null;
	libffiBytesObjectiveC = null;
	foundationLibrariesInstalledObjectiveC = false;
	installedHeaderPathsObjectiveC.clear();
	const [libobjcBytes, headers] = await Promise.all([
		fetchBytes(
			hostedObjectiveCAssets.libobjcUrl,
			'libobjc.a',
			'libobjc.a',
			hostedObjectiveCAssets.integrity
		),
		fetchJson(
			hostedObjectiveCAssets.headersUrl,
			'Objective-C headers',
			'headers.json',
			hostedObjectiveCAssets.integrity
		)
	]);
	trace('Objective-C base assets loaded');
	await clang.ready;
	trace('compiler host ready');
	trace('installing Objective-C headers and runtime');
	postMessage({
		progress: { percent: 99, stage: 'Installing Objective-C headers and runtime' }
	});
	for (const [headerPath, headerSource] of Object.entries(headers)) {
		installedHeaderPathsObjectiveC.add(headerPath);
		await addFileWithDirectories(clang, headerPath, headerSource);
	}
	clang.memfs.addFile('libobjc.a', libobjcBytes);
	trace('Objective-C headers and runtime installed');
}

async function ensureObjectiveCFoundationAssets() {
	if (!clang) throw new Error('Objective-C runtime is not loaded.');
	if (!objectiveCAssetsObjectiveC) {
		throw new Error('Objective-C runtime asset config is not loaded.');
	}
	if (foundationAssetsLoadedObjectiveC) return;
	const foundationHeaders = await fetchJson(
		objectiveCAssetsObjectiveC.foundationHeadersUrl,
		'Objective-C Foundation headers',
		'foundation-headers.json',
		objectiveCAssetsObjectiveC.integrity
	);
	foundationHeadersObjectiveC = foundationHeaders;
	if (
		foundationHeaders['blocks_runtime.h'] != null &&
		!installedHeaderPathsObjectiveC.has('blocks_runtime.h')
	) {
		installedHeaderPathsObjectiveC.add('blocks_runtime.h');
		await addFileWithDirectories(
			clang,
			'blocks_runtime.h',
			foundationHeaders['blocks_runtime.h']
		);
	}
	foundationAssetsLoadedObjectiveC = true;
}

async function installObjectiveCFoundationLibraries() {
	if (!clang) throw new Error('Objective-C runtime is not loaded.');
	if (!objectiveCAssetsObjectiveC) {
		throw new Error('Objective-C runtime asset config is not loaded.');
	}
	if (foundationLibrariesInstalledObjectiveC) return;
	if (!libgnustepBaseBytesObjectiveC || !libffiBytesObjectiveC) {
		const [libgnustepBaseBytes, libffiBytes] = await Promise.all([
			fetchBytes(
				objectiveCAssetsObjectiveC.libgnustepBaseUrl,
				'libgnustep-base.a',
				'libgnustep-base.a',
				objectiveCAssetsObjectiveC.integrity
			),
			fetchBytes(
				objectiveCAssetsObjectiveC.libffiUrl,
				'libffi.a',
				'libffi.a',
				objectiveCAssetsObjectiveC.integrity
			)
		]);
		libgnustepBaseBytesObjectiveC = libgnustepBaseBytes;
		libffiBytesObjectiveC = libffiBytes;
	}
	clang.memfs.addFile('libffi.a', libffiBytesObjectiveC);
	clang.memfs.addFile('libgnustep-base.a', libgnustepBaseBytesObjectiveC);
	foundationLibrariesInstalledObjectiveC = true;
}

function readGuestInput(): string | null | Promise<string | null> {
	if (hasInitialStdinObjectiveC || !runPort) return readProgramStdin();
	return new Promise((resolve) => {
		pendingInput = resolve;
		postMessage({ buffer: true });
	});
}

function readProgramStdin() {
	if (hasInitialStdinObjectiveC) {
		if (initialStdinConsumedObjectiveC) return null;
		initialStdinConsumedObjectiveC = true;
		return initialStdinObjectiveC ?? '';
	}
	return waitForBufferedStdin(stdinBufferObjectiveC, () => postMessage({ buffer: true }));
}

function sourceLanguageForPath(filePath: string): ObjectiveCSourceLanguage | null {
	const normalized = filePath.toLowerCase();
	if (normalized.endsWith('.mm')) return 'objective-c++';
	if (normalized.endsWith('.m')) return 'objective-c';
	if (normalized.endsWith('.c')) return 'c';
	return null;
}

function usesObjectiveCRuntime(language: ObjectiveCSourceLanguage) {
	return language === 'objective-c' || language === 'objective-c++';
}

function sourceImportsFoundation(source: string) {
	return /#\s*(?:include|import)\s+[<"]Foundation\/|@import\s+Foundation\b/u.test(source);
}

function resolveFoundationHeaderPath(
	currentPath: string,
	includeName: string,
	headers: Record<string, string>
) {
	if (includeName.startsWith('ObjectiveC2/')) {
		const aliasedHeader = includeName.slice('ObjectiveC2/'.length);
		if (headers[aliasedHeader] != null) return aliasedHeader;
		if (headers[`objc/${aliasedHeader}`] != null) return `objc/${aliasedHeader}`;
		return resolveFoundationHeaderPath(currentPath, aliasedHeader, headers);
	}
	if (headers[includeName] != null) return includeName;
	const currentDirectory = currentPath.includes('/')
		? currentPath.split('/').slice(0, -1).join('/')
		: '';
	if (currentDirectory && !includeName.includes('/')) {
		const relativePath = `${currentDirectory}/${includeName}`;
		if (headers[relativePath] != null) return relativePath;
	}
	for (const prefix of ['Foundation', 'CoreFoundation', 'GNUstepBase']) {
		const prefixedPath = `${prefix}/${includeName}`;
		if (headers[prefixedPath] != null) return prefixedPath;
	}
	return null;
}

function foundationHeaderSourceForInline(headerPath: string, headers: Record<string, string>) {
	const source = headers[headerPath];
	if (source == null) return '';
	if (headerPath === 'Foundation/NSObjCRuntime.h') {
		return `#include <stdint.h>
@class NSString;
#ifndef GSNativeChar
typedef char GSNativeChar;
#endif
${source
	.replace(/^\s*#\s*import\s*<GNUstepBase\/GSBlocks\.h>\s*$/m, FOUNDATION_BLOCKS_MACRO_SHIM)
	.replace(/^\s*#\s*import\s*<GNUstepBase\/GSObjCRuntime\.h>\s*$/m, '')}`;
	}
	return source;
}

function inlineFoundationHeader(
	headerPath: string,
	headers: Record<string, string>,
	seen = new Set<string>()
) {
	if (seen.has(headerPath)) return '';
	seen.add(headerPath);
	const source = foundationHeaderSourceForInline(headerPath, headers);
	if (!source) return '';
	let rewritten = '';
	let lastIndex = 0;
	FOUNDATION_INCLUDE_PATTERN.lastIndex = 0;
	for (const match of source.matchAll(FOUNDATION_INCLUDE_PATTERN)) {
		const includeName = match[1];
		const resolvedPath = resolveFoundationHeaderPath(headerPath, includeName, headers);
		const shouldInlineHeader =
			resolvedPath != null &&
			FOUNDATION_DIRECT_HEADER_PREFIXES.some((prefix) => resolvedPath.startsWith(prefix));
		rewritten += source.slice(lastIndex, match.index);
		if (
			resolvedPath &&
			shouldInlineHeader &&
			resolvedPath !== 'GNUstepBase/GSBlocks.h' &&
			resolvedPath !== 'GNUstepBase/GSObjCRuntime.h'
		) {
			rewritten += `\n${inlineFoundationHeader(resolvedPath, headers, seen)}\n`;
		} else if (includeName === FOUNDATION_OBJECTIVEC2_BLOCKS_HEADER) {
			rewritten += match[0].replace(includeName, 'blocks_runtime.h');
		} else if (includeName === FOUNDATION_OBJECTIVEC2_RUNTIME_HEADER) {
			rewritten += match[0].replace(includeName, 'objc/runtime.h');
		} else {
			rewritten += match[0];
		}
		lastIndex = match.index + match[0].length;
	}
	return rewritten + source.slice(lastIndex);
}

function inlineFoundationImportsForSource(sourcePath: string, source: string) {
	if (!foundationHeadersObjectiveC) return source;
	const seen = new Set<string>();
	let rewritten = '';
	let lastIndex = 0;
	FOUNDATION_INCLUDE_PATTERN.lastIndex = 0;
	for (const match of source.matchAll(FOUNDATION_INCLUDE_PATTERN)) {
		if (
			!FOUNDATION_DIRECT_HEADER_PREFIXES.some((prefix) => match[1].startsWith(prefix)) &&
			match[1] !== 'Foundation.h'
		) {
			continue;
		}
		const headerPath = resolveFoundationHeaderPath(
			sourcePath,
			match[1],
			foundationHeadersObjectiveC
		);
		if (!headerPath) continue;
		rewritten += source.slice(lastIndex, match.index);
		rewritten += `\n${inlineFoundationHeader(headerPath, foundationHeadersObjectiveC, seen)}\n`;
		lastIndex = match.index + match[0].length;
	}
	return rewritten + source.slice(lastIndex);
}

async function compileObjectiveCObject(
	input: string,
	code: string | null,
	obj: string,
	language: ObjectiveCSourceLanguage,
	compileArgs: string[] = [],
	debug = false,
	transformSource?: (source: string) => string,
	lldb = false,
	compilerOptions: ObjectiveCCompilerOptions = {}
) {
	if (!clang) throw new Error('Objective-C runtime is not loaded.');
	const gnuStandard = resolveClangLanguageArgs(
		language === 'objective-c++' ? 'CPP' : 'C',
		compilerOptions
	).standardArg;
	const standardArg =
		compilerOptions.gnuExtensions === false
			? gnuStandard.replace(/^-std=gnu/u, '-std=c')
			: gnuStandard;
	if (debug) {
		if (code == null) {
			throw new Error('Objective-C debug compilation requires the active source text.');
		}
		await clang.compile({
			input,
			code,
			obj,
			language: language === 'objective-c++' ? 'OBJCXX' : language === 'objective-c' ? 'OBJC' : 'C',
			compileArgs: [standardArg, ...compileArgs],
			debug: true,
			transformSource
		});
		return;
	}
	if (code != null) await addFileWithDirectories(clang, input, code);
	clang.memfs.addFile(obj, new Uint8Array(0));
	const clangModule = await clang.getModule(clang.assetUrls.clang);
	const clangRuntime = clang as Clang & { stdout: (chunk: string) => void };
	const originalStdout = clangRuntime.stdout;
	const compileOutput: string[] = [];
	const resourceDir = (clang as any).compilerConfig?.resourceDir || '/lib/clang/8.0.1';
	const args = [
		'-cc1',
		'-triple',
		CLANG_WASI_TARGET,
		'-emit-obj',
		'-disable-free',
		'-isysroot',
		'/',
		'-resource-dir',
		resourceDir,
		...clangSystemIncludePaths(
			language === 'objective-c++' ? 'OBJCXX' : 'OBJC',
			'',
			resourceDir
		).flatMap((path) => ['-internal-isystem', path]),
		'-I.',
		'-ferror-limit',
		'20',
		'-O2',
		'-o',
		obj,
		standardArg,
		'-x',
		language,
		...(usesObjectiveCRuntime(language) ? OBJECTIVE_C_RUNTIME_FLAGS : []),
		input,
		...compileArgs,
		...(lldb
			? [
					'-O0',
					'-debug-info-kind=standalone',
					'-dwarf-version=4',
					'-debugger-tuning=gdb',
					'-fdebug-compilation-dir=/'
				]
			: [])
	];
	try {
		clangRuntime.stdout = (chunk) => compileOutput.push(chunk);
		await clang.run(clangModule, true, 'clang', ...args);
	} catch (error) {
		const objectBytes = Uint8Array.from(clang.memfs.getFileContents(obj));
		if (objectBytes.length > 0) return;
		for (const chunk of compileOutput) postMessage({ output: chunk });
		throw error;
	} finally {
		clangRuntime.stdout = originalStdout;
	}
}

async function compileAndLinkObjectiveC(
	code: string,
	activePath: string | undefined,
	workspaceFiles: ObjectiveCWorkspaceFile[],
	compileArgs: string[] = [],
	debug = false,
	lldb = false,
	compilerOptions: ObjectiveCCompilerOptions = {}
) {
	if (!clang) throw new Error('Objective-C runtime is not loaded.');
	const trace = (message: string) => console.log(`[wasm-idle:objectivec-worker] ${message}`);
	const inputPath = resolveInputPath(
		lldb ? normalizeDwarfWorkspacePath(activePath || '') : activePath
	);
	// Absolute DWARF paths must match the immutable source snapshots sent to LLDB.
	const prefix = lldb ? 'workspace' : `__wasm_idle_objc_${++buildCounter}`;
	if (
		lldb &&
		compileArgs.some(
			(arg) =>
				typeof arg !== 'string' ||
				/^(?:@|-x|-target|--target|-triple|-mcpu|-march|-mattr|-mllvm|-mthread-model|-pthread|-fopenmp|-m(?:no-)?(?:simd128|atomics|memory64|shared-memory|multi-memory))/.test(
					arg
				)
		)
	) {
		throw new Error(
			'Objective-C LLDB compile arguments cannot change the WAMR debug target profile.'
		);
	}
	const auxiliarySources: {
		path: string;
		prefixedPath: string;
		language: ObjectiveCSourceLanguage;
	}[] = [];
	const seenWorkspaceFiles = new Set<string>();
	for (const file of workspaceFiles) {
		const safePath = lldb
			? normalizeDwarfWorkspacePath(file.path)
			: normalizeWorkspacePath(file.path);
		if (!safePath || safePath === inputPath || seenWorkspaceFiles.has(safePath)) continue;
		seenWorkspaceFiles.add(safePath);
		const prefixedPath = `${prefix}/${safePath}`;
		await addFileWithDirectories(clang, prefixedPath, file.content);
		const language = sourceLanguageForPath(safePath);
		if (language) auxiliarySources.push({ path: safePath, prefixedPath, language });
	}
	const stem = stemOf(inputPath);
	const input = `${prefix}/${inputPath}`;
	const mainObj = `${prefix}/${stem}.o`;
	const ctorSource = `${prefix}/objc_ctor.c`;
	const ctorObj = `${prefix}/objc_ctor.o`;
	const wasmPath = `${prefix}/${stem}.wasm`;
	const auxiliaryObjects: string[] = [];
	const mainLanguage = sourceLanguageForPath(inputPath) || 'objective-c';
	const needsFoundation =
		sourceImportsFoundation(code) ||
		workspaceFiles.some((file) => sourceImportsFoundation(file.content));
	if (lldb && needsFoundation) {
		throw new Error(
			'Objective-C Foundation LLDB debugging requires libffi host imports that the WAMR debug runtime does not support. Use the normal runner for Foundation programs.'
		);
	}
	const needsObjectiveCLoad =
		!needsFoundation &&
		usesObjectiveCRuntime(mainLanguage) &&
		(/@\s*(?:interface|implementation|protocol)\b/u.test(code) ||
			workspaceFiles.some((file) => {
				const language = sourceLanguageForPath(file.path);
				return (
					language !== null &&
					usesObjectiveCRuntime(language) &&
					/@\s*(?:interface|implementation|protocol)\b/u.test(file.content)
				);
			}));
	const foundationCompileArgs = needsFoundation
		? ['-Wno-macro-redefined', '-Wno-nullability-completeness']
		: [];
	let mainCode = code;
	if (needsFoundation) {
		await ensureObjectiveCFoundationAssets();
		if (!debug) mainCode = inlineFoundationImportsForSource(inputPath, code);
	}
	if (needsObjectiveCLoad) {
		trace('compiling Objective-C load constructor');
		await compileObjectiveCObject(ctorSource, OBJC_CONSTRUCTOR_SOURCE, ctorObj, 'c');
	}
	trace(`compiling ${inputPath}`);
	await compileObjectiveCObject(
		input,
		lldb ? mainCode : ensureTrailingNewline(mainCode),
		mainObj,
		mainLanguage,
		['-I', prefix, ...foundationCompileArgs, ...compileArgs],
		debug,
		debug && needsFoundation
			? (source) => inlineFoundationImportsForSource(inputPath, source)
			: undefined,
		lldb,
		compilerOptions
	);
	for (const source of auxiliarySources) {
		const objectName = source.path.replace(/[^A-Za-z0-9_.-]/g, '_').replace(/\.[^.]+$/, '');
		const objectPath = `${prefix}/${objectName}.o`;
		trace(`compiling ${source.path}`);
		await compileObjectiveCObject(
			source.prefixedPath,
			null,
			objectPath,
			source.language,
			['-I', prefix, ...foundationCompileArgs, ...compileArgs],
			false,
			undefined,
			lldb,
			compilerOptions
		);
		auxiliaryObjects.push(objectPath);
	}

	const stackSize = 1024 * 1024;
	const libdir = 'lib/wasm32-wasi';
	const compilerRuntimeLibDir =
		(clang as any).compilerConfig?.compilerRuntimeLibDir || 'lib/clang/8.0.1/lib/wasi';
	const longDoubleLinkArgs = await clang.prepareLongDoubleLinkArgs();
	const lld = await clang.getModule(clang.assetUrls.lld);
	if (needsFoundation) {
		await installObjectiveCFoundationLibraries();
	}
	await clang.run(
		lld,
		clang.log,
		'wasm-ld',
		...(needsFoundation ? ['--export=malloc', '--export=free'] : ['--export-dynamic']),
		'--gc-sections',
		...(needsFoundation || debug ? ['--allow-undefined'] : []),
		...(needsFoundation ? ['--export-table'] : []),
		'-z',
		`stack-size=${stackSize}`,
		`-L${libdir}/noeh`,
		`-L${libdir}`,
		`${libdir}/crt1.o`,
		...(needsObjectiveCLoad ? [ctorObj] : []),
		mainObj,
		...auxiliaryObjects,
		...(needsFoundation
			? FOUNDATION_LINK_ROOT_SYMBOLS.flatMap((symbol) => ['-u', symbol])
			: []),
		...(needsFoundation ? ['libgnustep-base.a'] : []),
		'libobjc.a',
		...(needsFoundation ? ['libffi.a'] : []),
		'-lwasi-emulated-mman',
		...longDoubleLinkArgs,
		'-lc',
		'-lc++',
		'-lc++abi',
		'-lm',
		`-L${compilerRuntimeLibDir}`,
		'-lclang_rt.builtins-wasm32',
		'-o',
		wasmPath
	);
	const bytes = Uint8Array.from(clang.memfs.getFileContents(wasmPath));
	const wasm = lldb ? undefined : await WebAssembly.compile(bytes);
	const descriptor = lldb
		? await createDwarfDebugDescriptor(
				{
					code,
					language: 'C',
					activePath: inputPath,
					workspaceFiles
				},
				bytes,
				clang.compilerConfig?.provenance
			)
		: undefined;
	return {
		bytes,
		wasm,
		target: 'wasm32-wasi',
		format: 'wasi-core-wasm',
		fileName: wasmPath,
		language: 'C',
		debug: descriptor,
		debugMetadata: debug
			? {
					variableMetadata: clang.debugVariableMetadata,
					globalVariableMetadata: clang.debugGlobalMetadata,
					functionMetadata: clang.debugFunctionMetadata
				}
			: undefined,
		needsLibffi: needsFoundation
	} satisfies ObjectiveCBrowserClangArtifact;
}

function artifactCacheKey(
	code: string,
	activePath: string | undefined,
	workspaceFiles: ObjectiveCWorkspaceFile[],
	compileArgs: string[],
	debug: boolean,
	lldb: boolean,
	compilerOptions: ObjectiveCCompilerOptions
) {
	return JSON.stringify({
		code,
		activePath: activePath || '',
		workspaceFiles,
		compileArgs,
		compilerOptions,
		debug,
		lldb
	});
}

const handleObjectiveCWorkerMessage = async (event: { data: any }) => {
	if (handleWorkerAssetMessage(event.data)) return;
	const {
		code,
		buffer,
		load,
		log,
		prepare,
		compileArgs,
		programArgs,
		cVersion,
		cppVersion,
		gnuExtensions,
		activePath,
		workspaceFiles,
		stdin,
		debug,
		debugMode,
		breakpoints,
		pauseOnEntry,
		debugBuffer,
		watchBuffer,
		watchResultBuffer,
		interrupt,
		clangAssets,
		objectivecAssets
	} = event.data;
	if (load) {
		try {
			await loadObjectiveCRuntime(clangAssets, objectivecAssets, log);
			postMessage({ load: true, ...(supportsJspi() ? { jspi: true } : {}) });
		} catch (error: any) {
			postMessage({ error: error.message });
		}
	} else if (typeof log === 'boolean' && !code) {
		if (clang) clang.log = log;
		if (typeof code === 'string') postMessage({ results: true });
	} else if (code) {
		if (!clang) {
			postMessage({ error: 'Objective-C runtime is not loaded.' });
			return;
		}
		clang.log = log;
		stdinBufferObjectiveC = new Int32Array(buffer);
		hasInitialStdinObjectiveC = typeof stdin === 'string';
		initialStdinObjectiveC = hasInitialStdinObjectiveC ? stdin : null;
		initialStdinConsumedObjectiveC = false;

		try {
			const normalizedWorkspaceFiles = workspaceFiles || [];
			const normalizedCompileArgs = compileArgs || [];
			const compilerOptions: ObjectiveCCompilerOptions = {
				cVersion,
				cppVersion,
				gnuExtensions
			};
			const lldb = debugMode === 'lldb';
			const debugEnabled = !lldb && !!debug;
			clang.beginTrace(debugEnabled);
			runPort = event.data.runPort;
			const commands = debugEnabled && runPort ? new BrowserClangTraceCommands() : undefined;
			commands?.setBreakpoints(breakpoints ?? []);
			clang.debugCommands = commands;
			if (runPort)
				runPort.onmessage = ({ data, ports }) => {
					switch (data.type) {
						case 'stdin':
							pendingInput?.(data.chunk);
							pendingInput = undefined;
							break;
						case 'breakpoints':
							commands?.setBreakpoints(data.lines);
							break;
						case 'pause':
							if (commands) commands.pauseRequested = true;
							break;
						case 'command':
							commands?.dispatch(data.command);
							break;
						case 'evaluate':
							ports[0].postMessage(commands?.evaluate(data.expression) ?? '?');
							ports[0].close();
							break;
					}
				};
			clang.debugBreakpoints = new Set(debugEnabled ? breakpoints || [] : []);
			clang.debugPauseOnEntry = debugEnabled && !!pauseOnEntry;
			clang.debugBuffer = !commands && debugBuffer ? new Int32Array(debugBuffer) : undefined;
			clang.debugWatchBuffer = watchBuffer ? new Int32Array(watchBuffer) : undefined;
			clang.debugWatchResultBuffer = watchResultBuffer
				? new Int32Array(watchResultBuffer)
				: undefined;
			clang.debugInterruptBuffer = interrupt ? new Uint8Array(interrupt) : undefined;
			const cacheKey = artifactCacheKey(
				code,
				activePath,
				normalizedWorkspaceFiles,
				normalizedCompileArgs,
				debugEnabled,
				lldb,
				compilerOptions
			);
			let artifact: ObjectiveCBrowserClangArtifact;
			if (prepare) {
				artifact = await compileAndLinkObjectiveC(
					code,
					activePath,
					normalizedWorkspaceFiles,
					normalizedCompileArgs,
					debugEnabled,
					lldb,
					compilerOptions
				);
				preparedArtifactObjectiveC = artifact;
				preparedArtifactKeyObjectiveC = cacheKey;
				postMessage({ results: true });
				return;
			}
			if (preparedArtifactObjectiveC && preparedArtifactKeyObjectiveC === cacheKey) {
				artifact = preparedArtifactObjectiveC;
			} else {
				artifact = await compileAndLinkObjectiveC(
					code,
					activePath,
					normalizedWorkspaceFiles,
					normalizedCompileArgs,
					debugEnabled,
					lldb,
					compilerOptions
				);
				preparedArtifactObjectiveC = artifact;
				preparedArtifactKeyObjectiveC = cacheKey;
			}
			if (lldb) {
				if (!artifact.debug)
					throw new Error('Objective-C compiler did not produce a DWARF descriptor.');
				const sources = new Map<string, string>(
					normalizedWorkspaceFiles.map((file: ObjectiveCWorkspaceFile) => [
						`/workspace/${normalizeDwarfWorkspacePath(file.path)}`,
						file.content
					])
				);
				sources.set(
					`/workspace/${resolveInputPath(normalizeDwarfWorkspacePath(activePath || ''))}`,
					code
				);
				postMessage({
					lldbArtifact: {
						bytes: artifact.bytes,
						descriptor: artifact.debug,
						sources: artifact.debug.files.map((file) => ({
							...file,
							content: sources.get(file.path)!
						}))
					}
				});
				return;
			}
			if (!prepare && debugEnabled) {
				clang.wasm = artifact.wasm;
				clang.memfs.stdin = () => readProgramStdin() ?? '';
				const instanceRef = { current: null as WebAssembly.Instance | null };
				await clang.runWithOptions(
					artifact.wasm!,
					true,
					[artifact.fileName || 'main.wasm', ...(programArgs || [])],
					{},
					artifact.needsLibffi ? createObjectiveCLibffiImports(instanceRef) : undefined,
					instanceRef
				);
			} else if (!prepare) {
				const result = await executeBrowserClangArtifact(artifact, {
					args: programArgs || [],
					stdin: readGuestInput,
					stdout: (output) => postMessage({ output }),
					stderr: (output) => postMessage({ output }),
					extraImports: artifact.needsLibffi
						? ({ instance }) => createObjectiveCLibffiImports(instance)
						: undefined
				});
				if (result.exitCode) {
					throw new Error(`Objective-C program exited with ${result.exitCode}`);
				}
			}
			postMessage({ results: true });
		} catch (error: any) {
			postMessage({ error: error.message || error.stack });
		} finally {
			runPort?.close();
			runPort = undefined;
			pendingInput = undefined;
			clang.debugCommands = undefined;
		}
	}
};

export function installObjectiveCWorker(
	scope: ObjectiveCWorkerScope,
	dependencies: ObjectiveCWorkerDependencies
) {
	workerScope = scope;
	workerDependencies = dependencies;
	scope.document = {
		querySelectorAll() {
			return [];
		}
	};
	scope.onmessage = handleObjectiveCWorkerMessage;
}
