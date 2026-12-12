import { createWasiClockPoll, wasiStringImports } from '@wasm-idle/core/wasi-host';
import {
	ConsoleStdout,
	Directory,
	Fd,
	File,
	OpenFile,
	PreopenDirectory,
	WASI,
	WASIProcExit,
	wasi
} from '@bjorn3/browser_wasi_shim';
import {
	BufferedExecutionInput,
	getJspi,
	supportsJspi,
	suspendingWasiImports
} from '@wasm-idle/core/jspi';
import { WorkerProgramInput } from './programInput';
import { decompressGzip, untar } from '@wasm-idle/llvm-core';
import {
	configureRuntimeAssetCache,
	loadRuntimeAssetLockEntry,
	verifyRuntimeAssetIntegrity,
	type RuntimeAssetIntegrityEntry,
	type WorkspaceFile
} from '@wasm-idle/core';
import { waitForBufferedStdin } from '$lib/playground/stdinBuffer';
import type { ZigTargetTriple } from '$lib/playground/options';
import {
	snapshotZigExecutionAssetReceipts,
	type ZigExecutionAssetReceipt,
	type ZigExecutionAssetReceipts
} from '$lib/playground/zigAssets';
import { fetchRuntimeAssetBytes, resolveRuntimeAssetUrl } from './runtimeAssetFetch';
import type { ZigDebugBackend, ZigLldbArtifact } from './zigDebug';

declare var self: any;

const encoder = new TextEncoder();
const programInput = new WorkerProgramInput();
const DEFAULT_ZIG_STDLIB_MAX_EXPANDED_BYTES = 256 * 1024 * 1024;
const DEFAULT_ZIG_STDLIB_MAX_FILES = 32768;
const DEFAULT_ZIP_FILE_BUFFER_BYTES = 64 * 1024;

interface ZigStdlibArchiveLimits {
	maxExpandedBytes?: number;
	maxFiles?: number;
	signal?: AbortSignal;
}

let stdinBufferZig: Int32Array | null = null;
let stdinChunkZig = new Uint8Array(0);
let stdinChunkOffsetZig = 0;
let compilerUrl = '';
let stdlibUrl = '';
let loadedAssetKey = '';
type LoadedZigAssets = {
	compilerModule: WebAssembly.Module;
	libDirectory: Directory;
};
let loadedAssets: LoadedZigAssets | null = null;
let loadingAssets: { key: string; promise: Promise<LoadedZigAssets> } | null = null;
let assetIntegrity: ZigExecutionAssetReceipts | null = null;
let runtimeMaxAssetBytes = 0;
let compiledArtifact: { bytes: Uint8Array; debug?: ZigLldbArtifact } | null = null;
let compiledCacheKey = '';

// std.Io first attempts positional I/O, then switches to streaming on ESPIPE.
// The base shim returns NOTSUP, which Zig reports as an unexpected I/O error.
class ZigStdout extends ConsoleStdout {
	fd_pwrite(_data: Uint8Array, _offset: bigint) {
		return { ret: wasi.ERRNO_SPIPE, nwritten: 0 };
	}

	fd_seek(_offset: bigint, _whence: number) {
		return { ret: wasi.ERRNO_SPIPE, offset: 0n };
	}

	fd_tell() {
		return { ret: wasi.ERRNO_SPIPE, offset: 0n };
	}
}

class ZigStdin extends Fd {
	private initialStdin: string | null;
	private readonly hasInitialStdin: boolean;
	private readonly log: boolean;

	constructor(initialStdin: string | undefined, log: boolean) {
		super();
		this.initialStdin = typeof initialStdin === 'string' ? initialStdin : null;
		this.hasInitialStdin = typeof initialStdin === 'string';
		this.log = log;
	}

	fd_fdstat_get() {
		const fdstat = new wasi.Fdstat(wasi.FILETYPE_CHARACTER_DEVICE, 0);
		fdstat.fs_rights_base = BigInt(wasi.RIGHTS_FD_READ);
		fdstat.fs_rights_inherited = 0n;
		return { ret: wasi.ERRNO_SUCCESS, fdstat };
	}

	fd_filestat_get() {
		return {
			ret: wasi.ERRNO_SUCCESS,
			filestat: new wasi.Filestat(0n, wasi.FILETYPE_CHARACTER_DEVICE, 0n)
		};
	}

	fd_pread(_size: number, _offset: bigint) {
		return { ret: wasi.ERRNO_SPIPE, data: new Uint8Array(0) };
	}

	fd_seek(_offset: bigint, _whence: number) {
		return { ret: wasi.ERRNO_SPIPE, offset: 0n };
	}

	fd_tell() {
		return { ret: wasi.ERRNO_SPIPE, offset: 0n };
	}

	fd_read(size: number) {
		if (stdinChunkOffsetZig >= stdinChunkZig.length) {
			const nextChunk = this.readNextChunk();
			if (nextChunk === null) {
				stdinChunkZig = new Uint8Array(0);
				stdinChunkOffsetZig = 0;
				return {
					ret: wasi.ERRNO_SUCCESS,
					data: new Uint8Array(0)
				};
			}
			stdinChunkZig = encoder.encode(nextChunk);
			stdinChunkOffsetZig = 0;
		}

		const end = Math.min(stdinChunkOffsetZig + size, stdinChunkZig.length);
		const data = stdinChunkZig.slice(stdinChunkOffsetZig, end);
		stdinChunkOffsetZig = end;
		return {
			ret: wasi.ERRNO_SUCCESS,
			data
		};
	}

	private readNextChunk() {
		if (this.hasInitialStdin) {
			const chunk = this.initialStdin;
			this.initialStdin = null;
			this.logRead(chunk);
			return chunk;
		}

		if (stdinBufferZig === null) {
			this.logRead(null);
			return null;
		}

		const chunk = waitForBufferedStdin(stdinBufferZig, () => postMessage({ buffer: true }));
		this.logRead(chunk);
		return chunk;
	}

	private logRead(chunk: string | null) {
		if (!this.log) return;
		if (chunk === null) {
			console.log('[wasm-idle:zig-stdin] fd_read(bytes=0, eof=true)');
			return;
		}
		console.log(
			`[wasm-idle:zig-stdin] fd_read(bytes=${encoder.encode(chunk).byteLength}, text=${JSON.stringify(chunk)})`
		);
	}
}

function normalizeWorkspacePath(value: string, fallback = 'main.zig') {
	const normalized = value
		.trim()
		.replaceAll('\\', '/')
		.split('/')
		.filter((part) => part && part !== '.' && part !== '..')
		.join('/');
	return normalized || fallback;
}

function addFileToDirectory(root: Directory, filePath: string, data: Uint8Array) {
	const parts = normalizeWorkspacePath(filePath).split('/').filter(Boolean);
	let current = root;
	for (const part of parts.slice(0, -1)) {
		const next = current.contents.get(part);
		if (next instanceof Directory) {
			current = next;
			continue;
		}
		const directory = new Directory(new Map());
		current.contents.set(part, directory);
		current = directory;
	}
	current.contents.set(parts.at(-1) || 'main.zig', new File(data));
}

function getFile(root: Directory, filePath: string) {
	const parts = normalizeWorkspacePath(filePath).split('/').filter(Boolean);
	let current: Directory | File = root;
	for (const part of parts) {
		if (!(current instanceof Directory)) return null;
		const next = current.contents.get(part);
		if (!(next instanceof Directory) && !(next instanceof File)) return null;
		current = next;
	}
	return current instanceof File ? current : null;
}

function buildWorkspaceRoot(code: string, activePath: string, workspaceFiles: WorkspaceFile[]) {
	const root = new Directory(new Map());
	const entryPath = normalizeWorkspacePath(activePath || 'main.zig');
	for (const file of workspaceFiles) {
		if (!file || typeof file.path !== 'string') continue;
		const content = file.path === activePath ? code : file.content;
		if (typeof content !== 'string' && !(content instanceof Uint8Array)) continue;
		addFileToDirectory(
			root,
			file.path,
			typeof content === 'string' ? encoder.encode(content) : content
		);
	}
	addFileToDirectory(root, entryPath, encoder.encode(code));
	return { root, entryPath };
}

async function fetchBytes(
	url: string,
	asset: string,
	maxAssetBytes: number,
	progressStart: number,
	progressEnd: number,
	expected: RuntimeAssetIntegrityEntry | undefined,
	signal?: AbortSignal
) {
	const data = await fetchRuntimeAssetBytes({
		url,
		label: asset,
		expected,
		integrityContext: { asset, runtimeId: 'ZIG' },
		maxAssetBytes,
		signal,
		onProgress: ({ loaded, total }) => {
			if (total && total > 0) {
				postProgress(progressStart + ((progressEnd - progressStart) * loaded) / total);
			}
		}
	});
	postProgress(progressEnd);
	return data;
}

class ZigStdlibArchiveBudget {
	private declaredBytes = 0;
	private expandedBytes = 0;
	private fileCount = 0;
	private readonly entries = new Map<string, 'directory' | 'file'>();
	private archiveRoot: string | null = null;

	constructor(
		private readonly maxExpandedBytes: number,
		private readonly maxFiles: number
	) {}

	addDirectory(path: string) {
		const normalized = this.normalizePath(path, true);
		const parts = normalized.split('/');
		for (let index = 1; index <= parts.length; index += 1) {
			const directoryPath = parts.slice(0, index).join('/');
			if (this.entries.get(directoryPath) === 'file') {
				throw new Error(`Zig standard library archive path collision: ${normalized}`);
			}
			this.entries.set(directoryPath, 'directory');
		}
	}

	startFile(path: string, declaredBytes?: number) {
		const normalized = this.normalizePath(path, false);
		if (this.entries.has(normalized)) {
			throw new Error(`Zig standard library archive repeats path: ${normalized}`);
		}
		const parts = normalized.split('/');
		for (let index = 1; index < parts.length; index += 1) {
			const parent = parts.slice(0, index).join('/');
			if (this.entries.get(parent) === 'file') {
				throw new Error(`Zig standard library archive path collision: ${normalized}`);
			}
		}
		const nextFileCount = this.fileCount + 1;
		if (nextFileCount > this.maxFiles) {
			throw new Error(`Zig standard library archive exceeds the ${this.maxFiles} file limit`);
		}
		if (
			declaredBytes !== undefined &&
			(!Number.isSafeInteger(declaredBytes) || declaredBytes < 0)
		) {
			throw new Error(`Zig standard library archive has an invalid size for ${normalized}`);
		}
		const nextDeclaredBytes = this.declaredBytes + (declaredBytes ?? 0);
		if (nextDeclaredBytes > this.maxExpandedBytes) {
			throw new Error(
				`Zig standard library archive exceeds the ${this.maxExpandedBytes} byte expanded-size limit`
			);
		}
		for (let index = 1; index < parts.length; index += 1) {
			const parent = parts.slice(0, index).join('/');
			if (!this.entries.has(parent)) this.entries.set(parent, 'directory');
		}
		this.entries.set(normalized, 'file');
		this.fileCount = nextFileCount;
		this.declaredBytes = nextDeclaredBytes;
		return normalized;
	}

	addExpandedBytes(byteLength: number) {
		const nextExpandedBytes = this.expandedBytes + byteLength;
		if (nextExpandedBytes > this.maxExpandedBytes) {
			throw new Error(
				`Zig standard library archive exceeds the ${this.maxExpandedBytes} byte expanded-size limit`
			);
		}
		this.expandedBytes = nextExpandedBytes;
	}

	private normalizePath(path: string, directory: boolean) {
		const candidate = directory ? path.replace(/\/+$/u, '') : path;
		if (
			!candidate ||
			candidate.includes('\\') ||
			candidate.includes('\0') ||
			candidate.startsWith('/') ||
			/%2f|%5c/iu.test(candidate)
		) {
			throw new Error(`Zig standard library archive has an unsafe path: ${path}`);
		}
		const parts = candidate.split('/');
		if (parts.some((part) => !part || part === '.' || part === '..')) {
			throw new Error(`Zig standard library archive has an unsafe path: ${path}`);
		}
		const normalized = parts.join('/');
		if (parts[0] !== 'lib' && parts[0] !== 'std') {
			throw new Error(`Zig standard library archive path is outside lib/ or std/: ${path}`);
		}
		if (this.archiveRoot && this.archiveRoot !== parts[0]) {
			throw new Error('Zig standard library archive must use a single lib/ or std/ root');
		}
		this.archiveRoot = parts[0];
		if (!directory && parts.length === 1) {
			throw new Error(`Zig standard library archive has an unsafe file path: ${path}`);
		}
		return normalized;
	}
}

export async function loadLibDirectory(
	source: Uint8Array,
	assetUrl: string,
	limits: ZigStdlibArchiveLimits = {},
	receipt?: ZigExecutionAssetReceipt
) {
	const signal = limits.signal;
	signal?.throwIfAborted();
	const maxExpandedBytes = limits.maxExpandedBytes ?? DEFAULT_ZIG_STDLIB_MAX_EXPANDED_BYTES;
	const maxFiles = limits.maxFiles ?? DEFAULT_ZIG_STDLIB_MAX_FILES;
	if (!Number.isSafeInteger(maxExpandedBytes) || maxExpandedBytes <= 0) {
		throw new TypeError(
			'Zig standard library maxExpandedBytes must be a positive safe integer'
		);
	}
	if (!Number.isSafeInteger(maxFiles) || maxFiles <= 0) {
		throw new TypeError('Zig standard library maxFiles must be a positive safe integer');
	}
	const root = new Directory(new Map());
	const budget = new ZigStdlibArchiveBudget(maxExpandedBytes, maxFiles);
	if (source.byteLength >= 2 && source[0] === 0x50 && source[1] === 0x4b) {
		if (receipt) {
			throw new Error('Zig receipt-backed standard library must be a gzip archive or TAR');
		}
		const { Unzip, UnzipInflate } = await import('fflate');
		signal?.throwIfAborted();
		let archiveError: unknown;
		const unzip = new Unzip((file) => {
			const stopFile = (error: unknown) => {
				archiveError ??= error;
				try {
					file.terminate();
				} catch {
					// Preserve the archive validation or decompression error.
				}
			};
			if (archiveError) {
				stopFile(archiveError);
				return;
			}
			if (file.name.endsWith('/')) {
				try {
					budget.addDirectory(file.name);
				} catch (error) {
					stopFile(error);
				}
				return;
			}
			let normalizedPath: string;
			try {
				normalizedPath = budget.startFile(file.name, file.originalSize);
			} catch (error) {
				stopFile(error);
				return;
			}
			let contents = new Uint8Array(
				Math.min(
					maxExpandedBytes,
					file.originalSize ?? DEFAULT_ZIP_FILE_BUFFER_BYTES,
					DEFAULT_ZIP_FILE_BUFFER_BYTES
				)
			);
			let length = 0;
			file.ondata = (error, data, final) => {
				if (error) {
					stopFile(error);
					return;
				}
				if (archiveError) return;
				const nextLength = length + data.byteLength;
				try {
					budget.addExpandedBytes(data.byteLength);
				} catch (budgetError) {
					stopFile(budgetError);
					return;
				}
				if (nextLength > contents.byteLength) {
					const nextCapacity = Math.min(
						maxExpandedBytes,
						Math.max(nextLength, Math.max(1, contents.byteLength * 2))
					);
					const grown = new Uint8Array(nextCapacity);
					grown.set(contents.subarray(0, length));
					contents = grown;
				}
				contents.set(data, length);
				length = nextLength;
				if (!final) return;
				if (file.originalSize !== undefined && length !== file.originalSize) {
					stopFile(
						new Error(
							`Zig standard library archive size mismatch for ${normalizedPath}: expected ${file.originalSize}, received ${length}`
						)
					);
					return;
				}
				addFileToDirectory(root, normalizedPath, contents.slice(0, length));
			};
			file.start();
		});
		unzip.register(UnzipInflate);
		unzip.push(source, true);
		if (archiveError) throw archiveError;
	} else {
		const sourceIsGzip = source.byteLength >= 2 && source[0] === 0x1f && source[1] === 0x8b;
		if (receipt && sourceIsGzip) {
			await verifyRuntimeAssetIntegrity({
				asset: 'std.tar.gz',
				bytes: source,
				expected: receipt,
				runtimeId: 'ZIG'
			});
		}
		signal?.throwIfAborted();
		const expanded = sourceIsGzip
			? await decompressGzip(source, assetUrl, maxExpandedBytes, signal)
			: source;
		signal?.throwIfAborted();
		if (receipt) {
			await verifyRuntimeAssetIntegrity({
				asset: 'std.tar.gz',
				bytes: expanded,
				expected: receipt,
				stage: 'uncompressed',
				runtimeId: 'ZIG'
			});
		}
		signal?.throwIfAborted();
		untar(expanded, {
			addDirectory(directoryPath) {
				budget.addDirectory(directoryPath);
			},
			addFile(filePath, contents) {
				const normalizedPath = budget.startFile(filePath, contents.byteLength);
				budget.addExpandedBytes(contents.byteLength);
				addFileToDirectory(root, normalizedPath, contents);
			}
		});
	}
	const libDirectory = root.contents.get('lib');
	if (libDirectory instanceof Directory) {
		if (!(libDirectory.contents.get('std') instanceof Directory)) {
			throw new Error('Zig library archive must contain lib/std/');
		}
		return libDirectory;
	}
	if (!(root.contents.get('std') instanceof Directory)) {
		throw new Error('Zig standard library archive must contain lib/std/ or std/');
	}
	// Legacy std-only bundles are already a valid /lib tree.
	return root;
}

function postProgress(percent: number) {
	postMessage({ progress: { percent: Math.max(0, Math.min(100, percent)) } });
}

async function loadAssets(
	nextCompilerUrl: string,
	nextStdlibUrl: string,
	nextIntegrity: ZigExecutionAssetReceipts,
	maxAssetBytes: number
) {
	if (!nextCompilerUrl || !nextStdlibUrl) {
		throw new Error(
			'Zig runtime is not configured. Set runtimeAssets.zig.compilerUrl and runtimeAssets.zig.stdlibUrl.'
		);
	}
	if (!Number.isSafeInteger(maxAssetBytes) || maxAssetBytes <= 0) {
		throw new TypeError('Zig maxAssetBytes must be a positive safe integer');
	}
	const receipts = snapshotZigExecutionAssetReceipts(nextIntegrity);
	for (const [asset, url] of [
		['zig_small.wasm', nextCompilerUrl],
		['std.tar.gz', nextStdlibUrl]
	] as const) {
		resolveRuntimeAssetUrl(url, asset);
		const receipt = receipts[asset];
		if (Math.max(receipt.bytes, receipt.uncompressedBytes || 0) > maxAssetBytes) {
			throw new Error(`Zig execution asset ${asset} exceeds the ${maxAssetBytes} byte limit`);
		}
	}
	const nextAssetKey = JSON.stringify({
		compilerUrl: nextCompilerUrl,
		stdlibUrl: nextStdlibUrl,
		integrity: receipts
	});
	if (loadedAssetKey === nextAssetKey && loadedAssets) return loadedAssets;
	if (loadingAssets?.key === nextAssetKey) return await loadingAssets.promise;

	const pending = (async () => {
		postProgress(5);
		const controller = new AbortController();
		try {
			// Each asset can finish verification and preparation while its peer is downloading.
			// Observe both branches together so a failure cancels outstanding sibling I/O.
			const [compilerModule, libDirectory] = await Promise.all([
				(async () => {
					const logical = receipts['zig_small.wasm'];
					const compilerURL = resolveRuntimeAssetUrl(nextCompilerUrl, 'zig_small.wasm');
					const compressed = compilerURL.pathname.endsWith('.gz');
					// Static hosts can serve the physical gzip file directly. A custom host may
					// also return decoded bytes through HTTP Content-Encoding.
					const pinnedDelivery = compressed
						? await loadRuntimeAssetLockEntry('zig_small.wasm.gz', {
								assetRoot: new URL('.', compilerURL),
								assetPrefix: 'wasm-zig',
								signal: controller.signal
							})
						: undefined;
					const delivery = compressed
						? pinnedDelivery?.uncompressedSha256 === logical.sha256
							? pinnedDelivery
							: undefined
						: logical;
					const downloaded = await fetchBytes(
						nextCompilerUrl,
						'zig_small.wasm',
						compressed ? maxAssetBytes : logical.bytes,
						5,
						45,
						delivery,
						controller.signal
					);
					const compilerBytes =
						compressed && downloaded[0] === 0x1f && downloaded[1] === 0x8b
							? await decompressGzip(
									downloaded,
									nextCompilerUrl,
									logical.bytes,
									controller.signal
								)
							: downloaded;
					await verifyRuntimeAssetIntegrity({
						asset: 'zig_small.wasm',
						bytes: compilerBytes,
						expected: receipts['zig_small.wasm'],
						runtimeId: 'ZIG'
					});
					controller.signal.throwIfAborted();
					return WebAssembly.compile(compilerBytes.slice());
				})(),
				(async () => {
					const stdlibBytes = await fetchBytes(
						nextStdlibUrl,
						'std.tar.gz',
						Math.max(
							receipts['std.tar.gz'].bytes,
							receipts['std.tar.gz'].uncompressedBytes || 0
						),
						45,
						70,
						receipts['std.tar.gz'],
						controller.signal
					);
					return loadLibDirectory(
						stdlibBytes,
						nextStdlibUrl,
						{ maxExpandedBytes: maxAssetBytes, signal: controller.signal },
						receipts['std.tar.gz']
					);
				})()
			]);
			postProgress(100);
			return { compilerModule, libDirectory };
		} catch (error) {
			controller.abort(error);
			throw error;
		}
	})();
	loadingAssets = { key: nextAssetKey, promise: pending };
	try {
		const nextAssets = await pending;
		if (loadingAssets?.promise === pending) {
			loadedAssetKey = nextAssetKey;
			loadedAssets = nextAssets;
			loadingAssets = null;
			compiledArtifact = null;
			compiledCacheKey = '';
		}
		return nextAssets;
	} catch (error) {
		if (loadingAssets?.promise === pending) loadingAssets = null;
		throw error;
	}
}

function instantiateResult(
	result: WebAssembly.Instance | WebAssembly.WebAssemblyInstantiatedSource
) {
	return result instanceof WebAssembly.Instance ? result : result.instance;
}

async function compileZig({
	code,
	activePath,
	workspaceFiles,
	targetTriple,
	compileArgs,
	debugBackend,
	log
}: {
	code: string;
	activePath: string;
	workspaceFiles: WorkspaceFile[];
	targetTriple: ZigTargetTriple;
	compileArgs: string[];
	debugBackend?: ZigDebugBackend;
	log: boolean;
}): Promise<{ bytes: Uint8Array; debug?: ZigLldbArtifact }> {
	if (!assetIntegrity) throw new Error('Zig runtime assets are not loaded');
	const { compilerModule, libDirectory } = await loadAssets(
		compilerUrl,
		stdlibUrl,
		assetIntegrity,
		runtimeMaxAssetBytes
	);
	const { root, entryPath } = buildWorkspaceRoot(code, activePath, workspaceFiles);
	const cache = new Map();
	const emit = async (args: string[], outputPath: string) => {
		let compilerOutput = '';
		const outputDecoder = new TextDecoder();
		const errorDecoder = new TextDecoder();
		const outputFd = new ZigStdout((chunk) => {
			compilerOutput += outputDecoder.decode(chunk, { stream: true });
		});
		const errorFd = new ZigStdout((chunk) => {
			compilerOutput += errorDecoder.decode(chunk, { stream: true });
		});
		const zigWasi = new WASI(
			['zigc.wasm', ...args],
			['ZIG_LOCAL_CACHE_DIR=.zig-cache/local'],
			[
				new OpenFile(new File([])),
				outputFd,
				errorFd,
				new PreopenDirectory('.', root.contents),
				new PreopenDirectory('/lib', libDirectory.contents),
				new PreopenDirectory('/cache', cache)
			],
			{ debug: false }
		);
		const instance = instantiateResult(
			await WebAssembly.instantiate(compilerModule, {
				wasi_snapshot_preview1: zigWasi.wasiImport
			})
		);
		const exitCode = zigWasi.start(
			instance as { exports: { memory: WebAssembly.Memory; _start: () => unknown } }
		);
		compilerOutput += outputDecoder.decode() + errorDecoder.decode();
		if (compilerOutput) postMessage({ output: compilerOutput });
		if (exitCode !== 0)
			throw new Error(compilerOutput || `Zig compilation failed with code ${exitCode}`);
		const outputFile = getFile(root, outputPath);
		if (!outputFile?.data?.byteLength)
			throw new Error(`Zig compiler did not emit ${outputPath}`);
		return new Uint8Array(outputFile.data);
	};
	if (log)
		console.log(
			`[wasm-idle:zig-worker] compile start target=${targetTriple} activePath=${entryPath} bytes=${code.length}`
		);
	if (!debugBackend) {
		const bytes = await emit(
			[
				'build-exe',
				entryPath,
				'-target',
				targetTriple,
				'-fno-llvm',
				'-fno-lld',
				'-O',
				'fast',
				'-femit-bin=output.wasm',
				...compileArgs
			],
			'output.wasm'
		);
		return { bytes };
	}
	const sources = new Map<string, string>();
	// The container supplies file bytes, including binary @embedFile resources.
	// Only Zig source bytes need a lossless text representation in LLDB.
	const sourceDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
	for (const file of workspaceFiles) {
		if (!file || typeof file.path !== 'string') continue;
		const path = normalizeWorkspacePath(file.path);
		if (path === entryPath) continue;
		if (typeof file.content === 'string') sources.set(path, file.content);
		else if (file.content instanceof Uint8Array && path.endsWith('.zig')) {
			try {
				sources.set(path, sourceDecoder.decode(file.content));
			} catch (cause) {
				throw new Error(`Zig debug source is not valid UTF-8: /workspace/${path}`, {
					cause
				});
			}
		}
	}
	sources.set(entryPath, code);
	const flags = [
		'-target',
		'wasm32-wasi',
		'-mcpu=mvp',
		'-O',
		'debug',
		'-fllvm',
		'-fno-libllvm',
		'-fno-lld',
		'-fno-emit-bin',
		'-fno-compiler-rt'
	];
	const bitcode = await emit(
		['build-exe', entryPath, ...flags, '-femit-llvm-bc=output.bc'],
		'output.bc'
	);
	// Zig's IR-only mode has no implicit compiler_rt link. Supply its matching real implementation.
	const compilerRt = await emit(
		['build-obj', '/lib/compiler_rt.zig', ...flags, '-femit-llvm-bc=compiler_rt.bc'],
		'compiler_rt.bc'
	);
	const { compileZigDebugArtifact } = await import('./zigDebug');
	const debug = await compileZigDebugArtifact({
		bitcode: [bitcode, compilerRt],
		sources: [...sources]
			.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
			.map(([path, content]) => ({ path: `/workspace/${path}`, content })),
		zigReceipts: assetIntegrity,
		backend: debugBackend,
		log
	});
	return { bytes: debug.bytes, debug };
}

async function runZigArtifact({
	artifact,
	args,
	stdin,
	runId,
	log
}: {
	artifact: Uint8Array;
	args: string[];
	stdin?: string;
	runId?: number;
	log: boolean;
}) {
	stdinChunkZig = new Uint8Array(0);
	stdinChunkOffsetZig = 0;
	const stdoutDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
	const stderrDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
	const stdout = new ZigStdout((chunk) => {
		const text = stdoutDecoder.decode(chunk, { stream: true });
		if (text) postMessage({ output: text });
	});
	const stderr = new ZigStdout((chunk) => {
		const text = stderrDecoder.decode(chunk, { stream: true });
		if (text) postMessage({ output: text });
	});
	const stdinFd = new ZigStdin(stdin, log);
	const zigWasi = new WASI(
		['output.wasm', ...args],
		['USER=jungol'],
		[stdinFd, stdout, stderr, new PreopenDirectory('.', new Map())],
		{ debug: false }
	);
	const jspi =
		runId !== undefined || typeof zigWasi.wasiImport.poll_oneoff === 'function'
			? getJspi()
			: undefined;
	const memory = () => zigWasi.inst.exports.memory.buffer;
	Object.assign(zigWasi.wasiImport, wasiStringImports(memory, zigWasi.args, zigWasi.env));
	const imports: WebAssembly.ModuleImports =
		jspi && runId !== undefined
			? suspendingWasiImports(
					jspi,
					zigWasi,
					stdinFd,
					new BufferedExecutionInput(programInput.forRun(stdin, undefined, runId))
				)
			: { ...zigWasi.wasiImport };
	if (jspi)
		imports.poll_oneoff = new jspi.Suspending(
			createWasiClockPoll(memory, zigWasi.wasiImport.poll_oneoff)
		);
	const instance = instantiateResult(
		await WebAssembly.instantiate(artifact, {
			wasi_snapshot_preview1: imports,
			wasi_unstable: imports
		})
	);
	postMessage({
		progress: {
			kind: 'ready',
			state: 'running',
			reason: 'started',
			label: 'Zig program started'
		}
	});
	let exitCode: number;
	try {
		const guest = instance as Parameters<WASI['start']>[0];
		if (jspi) {
			zigWasi.inst = guest;
			await jspi.promising(guest.exports._start)();
			exitCode = 0;
		} else {
			exitCode = zigWasi.start(guest);
		}
	} catch (error) {
		if (!jspi || !(error instanceof WASIProcExit)) throw error;
		exitCode = error.code;
	} finally {
		for (const decoder of [stdoutDecoder, stderrDecoder]) {
			const text = decoder.decode();
			if (text) postMessage({ output: text });
		}
	}
	if (log) {
		console.log(`[wasm-idle:zig-worker] wasi run complete exitCode=${String(exitCode)}`);
	}
	if (exitCode !== 0) {
		throw new Error(`Zig program exited with code ${exitCode}`);
	}
}

self.onmessage = async (event: { data: any }) => {
	if (programInput.handleMessage(event.data)) return;
	const {
		load,
		compilerUrl: nextCompilerUrl,
		stdlibUrl: nextStdlibUrl,
		integrity: nextIntegrity,
		maxAssetBytes: nextMaxAssetBytes,
		buffer,
		code,
		prepare,
		args = [],
		compileArgs = [],
		debugMode = 'none',
		debugClangPath,
		debugClangIntegrity,
		maxWasmMemoryBytes,
		stdin,
		activePath = 'main.zig',
		workspaceFiles = [],
		targetTriple = 'wasm32-wasi',
		log
	} = event.data;
	try {
		if (load) {
			configureRuntimeAssetCache(event.data.persistentCache ?? {});
			if (log) {
				console.log(
					`[wasm-idle:zig-worker] load compilerUrl=${nextCompilerUrl} stdlibUrl=${nextStdlibUrl}`
				);
			}
			const receipts = snapshotZigExecutionAssetReceipts(nextIntegrity);
			await loadAssets(nextCompilerUrl, nextStdlibUrl, receipts, nextMaxAssetBytes);
			compilerUrl = nextCompilerUrl;
			stdlibUrl = nextStdlibUrl;
			assetIntegrity = receipts;
			runtimeMaxAssetBytes = nextMaxAssetBytes;
			postMessage({ load: true, ...(supportsJspi() ? { jspi: true } : {}) });
			return;
		}

		if (debugMode !== 'none' && debugMode !== 'lldb')
			throw new Error(`Unsupported Zig debug mode: ${String(debugMode)}`);
		let debugBackend: ZigDebugBackend | undefined;
		if (debugMode === 'lldb') {
			if (targetTriple !== 'wasm32-wasi')
				throw new Error('Zig LLDB debugging requires wasm32-wasi');
			if (compileArgs.length)
				throw new Error('Zig LLDB debugging does not accept compiler argument overrides');
			const { snapshotZigDebugBackend } = await import('./zigDebug');
			debugBackend = snapshotZigDebugBackend(
				debugClangPath,
				debugClangIntegrity,
				runtimeMaxAssetBytes,
				maxWasmMemoryBytes
			);
		}
		stdinBufferZig = buffer ? new Int32Array(buffer) : null;
		const compileCacheKey = JSON.stringify({
			targetTriple,
			activePath,
			code,
			workspaceFiles,
			compileArgs,
			debugMode,
			debugBackend
		});
		if (!compiledArtifact || compiledCacheKey !== compileCacheKey) {
			compiledArtifact = await compileZig({
				code,
				activePath,
				workspaceFiles,
				targetTriple,
				compileArgs,
				debugBackend,
				log
			});
			compiledCacheKey = compileCacheKey;
		}

		if (prepare) {
			postMessage({ results: true });
			return;
		}

		if (debugMode === 'lldb') {
			if (!compiledArtifact.debug)
				throw new Error('Zig compiler did not return an LLDB artifact');
			postMessage({ lldbArtifact: compiledArtifact.debug });
			return;
		}
		await runZigArtifact({
			artifact: compiledArtifact.bytes,
			runId: event.data.runId,
			args,
			stdin,
			log
		});
		postMessage({ results: true });
	} catch (error: any) {
		if (log) {
			console.error('[wasm-idle:zig-worker] failed', error);
		}
		postMessage({ error: error?.message || String(error) });
	}
};
