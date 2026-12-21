import {
	assertStaticElf64ProgramHeaders,
	verifyRuntimeAssetIntegrity,
	waitForRuntimeAssetOperation
} from '@wasm-idle/core';
import untar from '@wasm-idle/core/runtime-tar';
import { readBuffer } from '@wasm-idle/core/runtime-asset-loader';
import {
	gccDigest,
	gccExceptionRuntimePaths,
	gccTlsIncludePath,
	gccTlsRuntimePaths,
	parseCrossGccManifest,
	parseWasiGccManifest
} from './manifest.js';
import { loadGccModuleFactory, type GccModule, type GccModuleFactory } from './module-loader.js';
import {
	aonohakoDirectory,
	aonohakoOptions,
	installAonohakoImports,
	installAonohakoLocale,
	prepareAonohakoDirectory
} from './aonohako.js';
import { gccCompilePlan, gccReferencePlan, gccRelativePath, gccUtf8ByteLength } from './plan.js';
import {
	gccSysrootTree,
	mountGccSysroot,
	mountGccPch,
	matchesGccPchWorkspace,
	watchGccPchWorkspace,
	requireGccDirectoryTraversal,
	writeGccWorkspaceFile,
	type GccSysrootFile
} from './sysroot-fs.js';
import { gccSysrootIndex, GccSysrootPackRequest, indexGccSysrootPacks } from './sysroot-packs.js';
import { wasiGccCompilePlan } from './wasi-plan.js';
import {
	gccStdModulesDirectory,
	gccStdModulesMapper,
	gccStdModulesMapperPath
} from './std-modules.js';
import { compileGccWasm, inspectGccWasm, GccExecutableCache } from './wasm-output.js';
import { executeWasiCommand } from './wasi-run.js';
import { runWasiGccLinker } from './wasi-linker.js';
import {
	gccLinkDigest,
	inspectWasiGccObject,
	validateWasiGccLinkInputs
} from './wasm-link-inputs.js';
import type {
	CreateCrossGccCompilerOptions,
	CreateGccCompilerOptions,
	CrossGccAsset,
	CrossGccAssetName,
	CrossGccCompileRequest,
	CrossGccCompiler,
	CrossGccEmit,
	CrossGccManifest,
	CrossGccPrecompileRequest,
	CrossGccStageResult,
	CrossGccTool,
	GccOutputTarget,
	GccWasmInspection,
	GccSharedMemoryProfile,
	WasiGccArtifact,
	WasiGccCompileRequest,
	WasiGccCompiler,
	WasiGccCoverageNote,
	WasiGccLinkInput,
	WasiGccLinkedInput,
	WasiGccLinkInputReceipt,
	WasiGccRunOptions
} from './types.js';

const tools = ['cc1', 'cc1plus', 'as', 'ld'] as const;
const encoder = new TextEncoder();
const maxDiagnosticsBytes = 4 * 1024 * 1024;
const maxCoverageNoteBytes = 16 * 1024 * 1024;
const maxCoverageNotesBytes = 64 * 1024 * 1024;
const pchDirectory = '/pch',
	pchPath = `${pchDirectory}/bits/stdc++.h.gch`;

function validateOutput(bytes: Uint8Array, emit: CrossGccEmit, target: GccOutputTarget) {
	if (emit === 'assembly') {
		if (!bytes.length) throw new Error('GCC produced empty assembly');
		// WAT is UTF-8. GNU assembly can contain literal bytes inside quoted directives.
		if (target === 'wasm32-wasi') new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		return;
	}
	if (
		bytes.length < 64 ||
		bytes[0] !== 0x7f ||
		bytes[1] !== 69 ||
		bytes[2] !== 76 ||
		bytes[3] !== 70 ||
		bytes[4] !== 2 ||
		bytes[5] !== 1 ||
		bytes[6] !== 1
	)
		throw new Error('GCC did not produce little-endian ELF64');
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (
		view.getUint16(18, true) !== 62 ||
		view.getUint16(16, true) !== (emit === 'object' ? 1 : 2) ||
		view.getUint32(20, true) !== 1 ||
		view.getUint16(52, true) !== 64
	)
		throw new Error('GCC produced an unexpected ELF target or output type');
	if (emit === 'executable') assertStaticElf64ProgramHeaders(view);
}

export function createGccCompiler(
	options: CreateGccCompilerOptions & { target: 'x86_64-linux-gnu' }
): Promise<CrossGccCompiler>;
export function createGccCompiler(
	options: CreateGccCompilerOptions & { target: 'wasm32-wasi' }
): Promise<WasiGccCompiler>;
export function createGccCompiler(
	options: CreateGccCompilerOptions
): Promise<CrossGccCompiler | WasiGccCompiler>;
/** Load a pinned real GCC bundle for the explicitly selected output target. */
export async function createGccCompiler(
	options: CreateGccCompilerOptions
): Promise<CrossGccCompiler | WasiGccCompiler> {
	if (options.target !== 'x86_64-linux-gnu' && options.target !== 'wasm32-wasi')
		throw new Error('GCC requires an explicit supported output target');
	const aonohako = options.aonohako === undefined ? undefined : aonohakoOptions(options.aonohako);
	const jobDirectory = () => (aonohako ? aonohakoDirectory(aonohako) : undefined);
	const manifestSha256 = gccDigest(options.manifestSha256);
	const manifestUrl = new URL(options.manifestUrl.toString());
	if (
		!['https:', 'http:'].includes(manifestUrl.protocol) ||
		manifestUrl.username ||
		manifestUrl.password ||
		manifestUrl.hash
	)
		throw new Error('GCC requires an HTTP(S) manifest URL');
	const maxAssetBytes = options.maxAssetBytes ?? 512 * 1024 * 1024;
	if (!Number.isSafeInteger(maxAssetBytes) || maxAssetBytes < 1024)
		throw new Error('Invalid GCC asset byte limit');
	// Pinned asset bytes belong to this compiler. A cancellable read bypasses the
	// shared raw-byte cache, which would otherwise outlive dispose() with this handle.
	const fetchImpl = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);
	const controller = new AbortController();
	const signal = options.signal
		? AbortSignal.any([options.signal, controller.signal])
		: controller.signal;
	const manifestBytes = await readBuffer(
		manifestUrl.href,
		undefined,
		1024 * 1024,
		signal,
		fetchImpl
	);
	await verifyRuntimeAssetIntegrity({
		asset: manifestUrl.href,
		bytes: manifestBytes,
		expected: manifestSha256
	});
	const manifest = (
		options.target === 'wasm32-wasi' ? parseWasiGccManifest : parseCrossGccManifest
	)(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes)));
	if (
		aonohako &&
		(manifest.target !== 'x86_64-linux-gnu' ||
			manifest.compiler.version !== '16.2.0' ||
			manifest.referenceDriver?.profile !== 'aonohako')
	)
		throw new Error('Expected an Aonohako reference bundle');
	const manifestAssets: Partial<Record<CrossGccAssetName, CrossGccAsset>> = manifest.assets;
	const packs = manifest.target === 'x86_64-linux-gnu' ? manifest.sysrootPacks : undefined;
	for (const asset of [...Object.values(manifest.assets), ...Object.values(packs ?? {})])
		if (asset.bytes > maxAssetBytes)
			throw new Error('GCC asset exceeds the configured byte limit');
	const lazyTools = options.lazyTools === true;
	// Only the platform's own fetch is known to enforce the integrity it is given.
	const streamingTools =
		options.streamingTools === true &&
		!options.fetchImpl &&
		typeof WebAssembly.compileStreaming === 'function';
	// The WASI linker is checked as a standalone command from its bytes.
	const streamed = (tool: CrossGccTool) =>
		streamingTools && !(manifest.target === 'wasm32-wasi' && tool === 'ld');
	const loads = new Map<CrossGccTool, NonNullable<CrossGccStageResult['load']>>();
	/** A stage reports its tool's load once: on the first result after the tool was loaded. */
	function takeLoad(tool: CrossGccTool) {
		const load = loads.get(tool);
		loads.delete(tool);
		return load ? { load } : {};
	}
	/** Compile from the uncompressed response, which the browser may answer from its code cache. */
	async function streamTool(tool: CrossGccTool, signal: AbortSignal) {
		const receipt = manifestAssets[`${tool}Wasm`]!;
		const url = new URL(receipt.path.replace(/\.gz$/u, ''), manifestUrl).href;
		const digest = receipt.sha256.match(/../gu)!.map((pair) => parseInt(pair, 16));
		const response = await waitForRuntimeAssetOperation(
			Promise.resolve(
				fetchImpl(url, {
					credentials: 'omit',
					redirect: 'error',
					referrerPolicy: 'no-referrer',
					// The browser refuses the body unless its bytes are the receipt's.
					integrity: 'sha256-' + btoa(String.fromCharCode(...digest)),
					signal
				})
			),
			signal,
			(late) => void late.body?.cancel().catch(() => {})
		);
		if (!response.ok || (response.url && response.url !== url)) {
			void response.body?.cancel().catch(() => {});
			throw new Error(`GCC ${tool} stream failed: ${response.status}`);
		}
		try {
			return await waitForRuntimeAssetOperation(
				WebAssembly.compileStreaming(response),
				signal
			);
		} catch (error) {
			// A refused MIME type leaves the body unread.
			if (!response.bodyUsed) void response.body?.cancel().catch(() => {});
			throw error;
		}
	}
	async function readAsset(receipt: CrossGccAsset, signal: AbortSignal) {
		const url = new URL(receipt.path, manifestUrl).href;
		const bytes = await readBuffer(url, undefined, receipt.bytes, signal, fetchImpl, receipt);
		await waitForRuntimeAssetOperation(
			verifyRuntimeAssetIntegrity({ asset: url, bytes, expected: receipt }),
			signal
		);
		return bytes;
	}
	async function readAssets(
		names: readonly CrossGccAssetName[],
		parent: AbortSignal,
		initializationController?: AbortController
	) {
		const batch = initializationController ?? new AbortController();
		const downloadSignal = initializationController
			? parent
			: AbortSignal.any([parent, batch.signal]);
		try {
			return new Map(
				await Promise.all(
					names.map(async (name) => {
						const bytes = await readAsset(manifestAssets[name]!, downloadSignal);
						return [name, bytes] as const;
					})
				)
			);
		} catch (error) {
			batch.abort(error);
			throw error;
		}
	}
	const assets = await readAssets(
		lazyTools
			? ['sysroot']
			: (Object.keys(manifest.assets) as CrossGccAssetName[]).filter(
					(name) =>
						!(name.endsWith('Wasm') && streamed(name.slice(0, -4) as CrossGccTool))
				),
		signal,
		controller
	);
	signal.throwIfAborted();
	const sysroot = new Map<string, GccSysrootFile>(),
		directories = new Set<string>();
	let extractedBytes = 0,
		entries = 0;
	function addPath(path: string, isDirectory: boolean) {
		const normalized = gccRelativePath(path.replace(/^\.\//u, '').replace(/\/$/u, ''));
		if (++entries > 100_000) throw new Error('GCC sysroot has too many entries');
		const absolute = `/sysroot/${normalized}`;
		if (sysroot.has(absolute) || (!isDirectory && directories.has(absolute)))
			throw new Error('Duplicate or conflicting GCC sysroot entry');
		for (
			let end = absolute.lastIndexOf('/');
			end > 0;
			end = absolute.lastIndexOf('/', end - 1)
		) {
			const parent = absolute.slice(0, end);
			if (directories.has(parent)) break;
			if (sysroot.has(parent)) throw new Error('GCC sysroot file/directory collision');
			directories.add(parent);
		}
		if (isDirectory) directories.add(absolute);
		return absolute;
	}
	function addFile(path: string, file: GccSysrootFile) {
		extractedBytes += file.byteLength;
		if (extractedBytes > maxAssetBytes)
			throw new Error('GCC sysroot exceeds its extraction limit');
		sysroot.set(addPath(path, false), file);
	}
	untar(assets.get('sysroot')!, {
		pathEncoding: manifest.target === 'x86_64-linux-gnu' ? 'utf-8' : undefined,
		addDirectory(path) {
			if (path !== '.' && path !== './') addPath(path, true);
		},
		addFile
	});
	const indexPath = '/sysroot/' + gccSysrootIndex;
	if (manifest.target === 'x86_64-linux-gnu' && !packs && sysroot.has(indexPath))
		throw new Error('Missing GCC sysroot pack receipts');
	if (packs) {
		const metadata = sysroot.get(indexPath);
		if (!(metadata instanceof Uint8Array)) throw new Error('Missing GCC sysroot pack index');
		sysroot.delete(indexPath);
		extractedBytes -= metadata.byteLength;
		indexGccSysrootPacks(packs, metadata, sysroot, addFile);
	}
	if (!sysroot.size) throw new Error('GCC sysroot is empty');
	if (aonohako) {
		// Reject the earlier three-header overlay before a feature test can
		// silently choose a different branch. The packer pins the entire tree.
		for (const path of [
			'/usr/include/zlib.h',
			'/usr/include/zconf.h',
			'/usr/local/include/testlib.h',
			'/usr/include/zstd.h',
			'/usr/include/zstd_errors.h',
			'/usr/include/c++/14/vector',
			'/usr/lib/x86_64-linux-gnu/libpthread.a'
		])
			if (!sysroot.get('/sysroot' + path)?.byteLength)
				throw new Error(
					`Aonohako sysroot is missing ${path}. Run prepare-gcc-aonohako.py.`
				);
	}
	if (
		manifest.target === 'wasm32-wasi' &&
		manifest.capabilities.timezoneDatabase &&
		!sysroot.get('/sysroot/lib/wasm32-wasi/libstdc++.a')?.byteLength
	)
		throw new Error('GCC timezone bundle is missing its GNU libstdc++ archive');
	if (manifest.target === 'wasm32-wasi' && manifest.capabilities.exceptions)
		for (const path of Object.values(gccExceptionRuntimePaths))
			if (!sysroot.get(path)?.byteLength)
				throw new Error(
					'GCC exception bundle is missing its qualified runtime archive: ' + path
				);
	if (
		manifest.target === 'wasm32-wasi' &&
		manifest.capabilities.atomics &&
		!sysroot.get('/sysroot/lib/wasm32-wasi/libatomic.a')?.byteLength
	)
		throw new Error('GCC atomic bundle is missing its qualified libatomic archive');
	if (manifest.target === 'wasm32-wasi' && manifest.capabilities.tls) {
		if (!sysroot.get(`${gccTlsIncludePath}/__errno.h`)?.byteLength)
			throw new Error('GCC TLS bundle is missing its qualified errno header');
		for (const path of Object.values(gccTlsRuntimePaths))
			if (
				(path !== gccTlsRuntimePaths.ordinaryLongDouble ||
					manifest.capabilities.longDouble) &&
				!sysroot.get(path)?.byteLength
			)
				throw new Error('GCC TLS bundle is missing its qualified runtime archive: ' + path);
	}
	const sysrootTree = gccSysrootTree(sysroot, directories, '/sysroot');
	const sysrootTime = Date.now();
	const factories = new Map<
		CrossGccTool,
		{ factory?: GccModuleFactory; revoke(): void; wasm: WebAssembly.Module }
	>();
	let precompiled:
		| {
				flags: readonly string[];
				bytes: Uint8Array;
				workspaceLookups: Map<string, number>;
		  }
		| undefined;
	let stdModulesFiles: ReadonlyMap<string, Uint8Array> | undefined;
	const executable = new GccExecutableCache();
	let disposed = false,
		active = false;
	function dispose() {
		disposed = true;
		executable.clear();
		if (lazyTools || packs) controller.abort(new Error('GCC compiler is disposed'));
		for (const entry of factories.values()) entry.revoke();
		factories.clear();
		assets.clear();
		sysroot.clear();
		directories.clear();
		sysrootTree.clear();
		precompiled = undefined;
		stdModulesFiles = undefined;
	}
	async function loadStdModules() {
		if (stdModulesFiles) return stdModulesFiles;
		if (manifest.target !== 'wasm32-wasi' || !manifest.stdModules)
			throw new Error('GCC std modules descriptor is missing');
		const descriptor = manifest.stdModules;
		const receipts = [
			...descriptor.modules.map((module) => module.bmi),
			descriptor.initializerArchive.asset,
			descriptor.signalArchive
		];
		for (const receipt of receipts)
			if (receipt.bytes > maxAssetBytes)
				throw new Error('GCC std modules asset exceeds the configured byte limit');
		const files = new Map<string, Uint8Array>();
		for (const receipt of receipts) {
			const bytes = await readAsset(receipt, signal);
			if (disposed) throw new Error('GCC compiler is disposed');
			files.set(`${gccStdModulesDirectory}/${receipt.path.split('/').at(-1)!}`, bytes);
		}
		const initializer = descriptor.initializerArchive;
		const [validated] = await validateWasiGccLinkInputs(
			[
				{
					path: 'libstdc++modules.a',
					format: 'wasm-archive',
					bytes: files.get(`${gccStdModulesDirectory}/libstdc++modules.a`)!,
					sha256: initializer.asset.sha256,
					profile: {
						target: 'wasm32-wasi',
						abi: 'wasm32-wasi-preview1',
						simd: false,
						language: 'cpp',
						rtti: false,
						compatibility: {
							kind: 'gcc-bundle',
							manifestSha256,
							sysrootSha256: manifest.assets.sysroot.sha256
						}
					}
				}
			],
			manifest,
			manifestSha256,
			false,
			'cpp'
		);
		if (
			validated.members?.length !== initializer.members.length ||
			initializer.members.some((expected, index) => {
				const member = validated.members![index];
				return (
					member.path !== expected.name ||
					member.bytes !== expected.bytes ||
					member.sha256 !== expected.sha256
				);
			})
		)
			throw new Error('GCC std modules initializer member identity mismatch');
		const signalArchive = files.get(`${gccStdModulesDirectory}/libwasi-emulated-signal.a`)!;
		if (!encoder.encode('!<arch>\n').every((byte, index) => signalArchive[index] === byte))
			throw new Error('GCC std modules signal provider is not a GNU archive');
		if (disposed) throw new Error('GCC compiler is disposed');
		stdModulesFiles = files;
		return files;
	}
	async function prepareTools(
		required: readonly CrossGccTool[],
		assets: ReadonlyMap<CrossGccAssetName, Uint8Array<ArrayBuffer>>,
		signal: AbortSignal,
		start = performance.now()
	) {
		// Streamed downloads overlap; modules are still compiled in plan order, and every
		// one is in hand and verified before any loader JS runs.
		const batch = new AbortController();
		const streaming = required.filter(streamed);
		const streamSignal = streaming.length ? AbortSignal.any([signal, batch.signal]) : signal;
		const streams = new Map(
			streaming.map((tool) => {
				const pending = streamTool(tool, streamSignal);
				pending.catch(() => {});
				return [tool, pending] as const;
			})
		);
		const modules = new Map<
			CrossGccTool,
			{
				wasm: WebAssembly.Module;
				milliseconds: number;
				delivery: 'bytes' | 'streamed' | 'fallback';
			}
		>();
		try {
			for (const tool of required) {
				signal.throwIfAborted();
				const stream = streams.get(tool);
				if (stream)
					try {
						const wasm = await stream;
						modules.set(tool, {
							wasm,
							milliseconds: performance.now() - start,
							delivery: 'streamed'
						});
						continue;
					} catch {
						signal.throwIfAborted();
					}
				const bytes =
					assets.get(`${tool}Wasm`) ??
					(await readAssets([`${tool}Wasm`], signal)).get(`${tool}Wasm`)!;
				if (bytes[0] !== 0 || bytes[1] !== 97 || bytes[2] !== 115 || bytes[3] !== 109)
					throw new Error(`GCC ${tool} host asset is not WebAssembly`);
				const wasm =
					manifest.target === 'wasm32-wasi' && tool === 'ld'
						? (await compileGccWasm(bytes, 'executable')).module
						: await WebAssembly.compile(bytes);
				modules.set(tool, {
					wasm,
					milliseconds: performance.now() - start,
					delivery: stream ? 'fallback' : 'bytes'
				});
			}
		} finally {
			batch.abort(new Error('GCC tool loading ended'));
		}
		for (const [tool, { wasm, milliseconds, delivery }] of modules) {
			signal.throwIfAborted();
			const loading = performance.now();
			if (manifest.target === 'wasm32-wasi' && tool === 'ld')
				factories.set(tool, { revoke() {}, wasm });
			else {
				const loader = await loadGccModuleFactory(assets.get(`${tool}Js`)!);
				if (signal.aborted) {
					loader.revoke();
					signal.throwIfAborted();
				}
				factories.set(tool, { ...loader, wasm });
			}
			loads.set(tool, {
				milliseconds: milliseconds + performance.now() - loading,
				delivery
			});
		}
		signal.throwIfAborted();
	}
	try {
		if (!lazyTools) await prepareTools(tools, assets, signal);
		// Results report loads made by their own call.
		loads.clear();
		assets.clear();
	} catch (error) {
		dispose();
		throw error;
	}
	/** Each stage gets a fresh module and workspace; the first failing tool ends the run. */
	async function run(
		stages: readonly {
			tool: CrossGccTool;
			argv: readonly string[];
			output: string;
			precompiledHeader?: NonNullable<typeof precompiled>;
			preparePch?: { directories: readonly string[]; lookups: Map<string, number> };
			coverageNote?: { path: string; dataPath: string };
			/** Run with the reference system's layout: its files at /usr, its work directory. */
			reference?: { workDirectory: string };
		}[],
		files: readonly { path: string; contents: Uint8Array }[],
		simdEnabled = false,
		linkInputs: readonly WasiGccLinkInput[] = [],
		language: 'c' | 'cpp' = 'cpp',
		rttiEnabled = false,
		relaxedSimdEnabled = false,
		atomicsEnabled = false,
		sharedMemory?: GccSharedMemoryProfile,
		tlsEnabled = false,
		exceptionsEnabled = false,
		stdModulesEnabled = false
	): Promise<{
		exitCode: number;
		stdout: string;
		stderr: string;
		stdoutTruncated?: boolean;
		stderrTruncated?: boolean;
		stages: CrossGccStageResult[];
		workspace?: Map<string, Uint8Array>;
		wasmInspection?: GccWasmInspection;
		linkInputs?: readonly WasiGccLinkedInput[];
		coverageNotes?: readonly WasiGccCoverageNote[];
	}> {
		if (disposed) throw new Error('GCC compiler is disposed');
		if (active) throw new Error('GCC compiler is busy');
		active = true;
		const job = stages[0]?.reference ? aonohako : undefined;
		const workspaceTime =
			job?.sourceMtimeSeconds === undefined ? Date.now() : job.sourceMtimeSeconds * 1000;
		const workspace = new Map(files.map((file) => [file.path, file.contents]));
		// A load reported by an earlier call that ended before its tool ran is not this call's.
		loads.clear();
		const workspaceDirs = new Set(job ? ['/tmp'] : ['/workspace', '/tmp']);
		for (const { path } of files) workspaceDirs.add(path.slice(0, path.lastIndexOf('/')));
		const results: CrossGccStageResult[] = [];
		const coverageNotes: WasiGccCoverageNote[] = [];
		let coverageNotesBytes = 0;
		let wasmInspection: GccWasmInspection | undefined;
		let linkedInputs: readonly WasiGccLinkedInput[] | undefined;
		async function inspectOutput(bytes: Uint8Array, emit: 'object' | 'executable') {
			const profile = {
				exceptions: exceptionsEnabled,
				relaxedSimd: relaxedSimdEnabled,
				atomics: atomicsEnabled,
				tls: tlsEnabled,
				...(emit === 'executable' && sharedMemory ? { sharedMemory } : {})
			};
			const inspection =
				emit === 'executable' && !sharedMemory
					? (await executable.compile(bytes, profile)).inspection
					: await inspectGccWasm(bytes, emit, profile);
			if (inspection.features.simd128 && !simdEnabled)
				throw new Error(
					'GCC produced Wasm SIMD without an enabled SIMD compilation request'
				);
			if (exceptionsEnabled && emit === 'object' && manifest.target === 'wasm32-wasi')
				await inspectWasiGccObject(
					bytes,
					{
						target: 'wasm32-wasi',
						abi: 'wasm32-wasi-preview1',
						simd: false,
						exceptions: true,
						language: 'cpp',
						rtti: rttiEnabled,
						compatibility: {
							kind: 'gcc-bundle',
							manifestSha256,
							sysrootSha256: manifest.assets.sysroot.sha256
						}
					},
					manifest
				);
			return inspection;
		}
		let stdout = '',
			stderr = '',
			diagnosticBytes = 0;
		let remaining = { stdout: 1 << 20, stderr: 1 << 20 };
		let truncated: { stdoutTruncated?: boolean; stderrTruncated?: boolean } = {};
		const print = (stream: 'stdout' | 'stderr') => (line: unknown) => {
			let text = String(line) + '\n';
			if (job) {
				// compilewire.OutputBytes limits each stream independently.
				// Excess warnings do not turn a successful compile into an error.
				const budget = remaining[stream];
				const size = gccUtf8ByteLength(text, budget);
				if (size > budget) {
					truncated[stream === 'stdout' ? 'stdoutTruncated' : 'stderrTruncated'] = true;
					if (!budget) return;
					const bytes = new Uint8Array(budget);
					const { written } = new TextEncoder().encodeInto(text, bytes);
					text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
						bytes.subarray(0, written)
					);
				}
				remaining[stream] = Math.max(0, budget - size);
			} else {
				diagnosticBytes += gccUtf8ByteLength(text, maxDiagnosticsBytes - diagnosticBytes);
				if (diagnosticBytes > maxDiagnosticsBytes)
					throw new Error('GCC diagnostics exceeded four MiB');
			}
			if (stream === 'stdout') stdout += text;
			else stderr += text;
		};
		// GCC and binutils read synchronously. When a file first needs its bytes,
		// restart just that tool on a fresh FS, preserving prior stages and discarding
		// diagnostics and byte counts from the interrupted attempt. Each successful
		// download resolves every file in its pack, bounding retries by the pack count.
		async function withSysrootPacks<T>(attempt: () => Promise<T>) {
			if (!packs) return attempt();
			const before = {
				stdout,
				stderr,
				diagnosticBytes,
				remaining: { ...remaining },
				truncated: { ...truncated }
			};
			for (;;) {
				try {
					return await attempt();
				} catch (error) {
					if (!(error instanceof GccSysrootPackRequest)) throw error;
					({ stdout, stderr, diagnosticBytes } = before);
					remaining = { ...before.remaining };
					truncated = { ...before.truncated };
					const bytes = await readAsset(error.asset, controller.signal);
					controller.signal.throwIfAborted();
					error.install(bytes);
				}
			}
		}
		try {
			if (lazyTools) {
				const missing = [...new Set(stages.map((stage) => stage.tool))].filter(
					(tool) => !factories.has(tool)
				);
				if (missing.length) {
					// A WASI linker is a standalone command. Check the entire selected
					// plan before loading JS, then compile tools one at a time.
					const names = missing.flatMap<CrossGccAssetName>((tool) =>
						tool === 'ld' && manifest.target === 'wasm32-wasi'
							? ['ldWasm']
							: streamed(tool)
								? [`${tool}Js`]
								: [`${tool}Js`, `${tool}Wasm`]
					);
					const start = performance.now();
					const assets = await readAssets(names, controller.signal);
					await prepareTools(missing, assets, controller.signal, start);
				}
			}
			const moduleFiles = stdModulesEnabled ? await loadStdModules() : undefined;
			if (linkInputs.length && manifest.target === 'wasm32-wasi')
				linkedInputs = await validateWasiGccLinkInputs(
					linkInputs,
					manifest,
					manifestSha256,
					simdEnabled,
					language,
					rttiEnabled,
					relaxedSimdEnabled,
					atomicsEnabled,
					tlsEnabled,
					exceptionsEnabled
				);
			async function runEmscriptenStage(stage: (typeof stages)[number]) {
				const loaded = factories.get(stage.tool)!;
				let exitCode = 0;
				let activeModule: GccModule | undefined;
				let wasmExports: WebAssembly.Exports;
				const frontEnd = job && (stage.tool === 'cc1' || stage.tool === 'cc1plus');
				const module = await new Promise<GccModule>((resolve, reject) => {
					loaded.factory!({
						noInitialRun: true,
						noExitRuntime: false,
						...(job && {
							thisProgram: stage.tool === 'ld' ? '/usr/bin/ld' : stage.tool
						}),
						instantiateWasm(
							imports: WebAssembly.Imports,
							receive: (
								instance: WebAssembly.Instance,
								module: WebAssembly.Module
							) => void
						) {
							// The generated loader waits for receive(). Route asynchronous linking
							// errors to the caller as well, so a failed stage cannot hang.
							if (frontEnd)
								installAonohakoImports(
									imports,
									job.epochSeconds,
									() => activeModule?.HEAPU8
								);
							WebAssembly.instantiate(loaded.wasm, imports)
								.then((instance) => {
									wasmExports = instance.exports;
									receive(instance, loaded.wasm);
								})
								.catch(reject);
							return {};
						},
						locateFile(path: string) {
							// Binutils' generated loader keeps its build-time *-new filename
							// after packaging. Both names resolve to the same pinned module.
							if (
								path === `${stage.tool}.wasm` ||
								((stage.tool === 'as' || stage.tool === 'ld') &&
									path === `${stage.tool}-new.wasm`) ||
								(manifest.target === 'wasm32-wasi' &&
									stage.tool === 'as' &&
									path === 'wat2wasm.wasm')
							) {
								return new URL(
									manifest.assets[`${stage.tool}Wasm`].path,
									manifestUrl
								).href;
							}
							throw new Error(`GCC requested an unverified asset: ${path}`);
						},
						print: print('stdout'),
						printErr: print('stderr'),
						onExit(code: number) {
							exitCode = code;
						}
					}).then(resolve, reject);
				});
				if (disposed) throw new Error('GCC compiler is disposed');
				if (
					!module?.FS ||
					typeof module.FS.mount !== 'function' ||
					typeof module.FS.createNode !== 'function' ||
					typeof module.callMain !== 'function' ||
					!(module.HEAPU8 instanceof Uint8Array)
				)
					throw new Error(`GCC ${stage.tool} has an incompatible Emscripten interface`);
				for (const dir of workspaceDirs) module.FS.mkdirTree(dir);
				if (stage.output === pchPath) module.FS.mkdirTree(`${pchDirectory}/bits`);
				const watAssembler = manifest.target === 'wasm32-wasi' && stage.tool === 'as';
				const reference = stage.reference;
				if (reference) {
					// The reference commands name that system's own paths, so its files
					// are mounted where they are installed there instead of at /sysroot.
					const usr = sysrootTree.get('usr');
					if (!(usr instanceof Map))
						throw new Error('GCC reference bundle has no /usr tree');
					mountGccSysroot(module.FS, usr, '/usr', sysrootTime);
					module.FS.mkdirTree(reference.workDirectory);
					if (job)
						prepareAonohakoDirectory(module.FS, reference.workDirectory, stage.tool);
				} else if (!watAssembler)
					mountGccSysroot(module.FS, sysrootTree, '/sysroot', sysrootTime);
				for (const [path, bytes] of workspace) {
					// wat2wasm accepts one self-contained WAT file. It has no GNU as
					// .include or .incbin support and never needs system headers.
					if (watAssembler) {
						if (stage.argv.includes(path))
							module.FS.writeFile(path, bytes, { canOwn: true });
						continue;
					}
					if (manifest.target === 'x86_64-linux-gnu' && path.startsWith('/tmp/')) {
						// GNU as has always resolved .include and .incbin from the workspace,
						// including outputs of earlier units. Only its private FS gets these aliases.
						// A reference stage sees only what the reference system has.
						if (stage.tool === 'as' && !reference)
							writeGccWorkspaceFile(
								module.FS,
								'/workspace/' + path.slice('/tmp/'.length),
								bytes
							);
						// The reference driver runs every tool in the directory that holds
						// the source, so each of them may open it by a relative name.
						if (
							!stage.argv.includes(path) &&
							!(reference && path.startsWith(`${reference.workDirectory}/`))
						)
							continue;
					}
					// The x86 plan owns private snapshots of user files and prior stage
					// outputs. Its tools only write to distinct, reserved output paths.
					// Keep all inputs visible for #include, .include and .incbin.
					if (manifest.target === 'x86_64-linux-gnu')
						writeGccWorkspaceFile(module.FS, path, bytes, workspaceTime);
					else module.FS.writeFile(path, bytes, { canOwn: false });
				}
				if (moduleFiles && stage.tool === 'cc1plus') {
					module.FS.mkdirTree(gccStdModulesDirectory);
					module.FS.writeFile(
						gccStdModulesMapperPath,
						encoder.encode(gccStdModulesMapper)
					);
					for (const [path, bytes] of moduleFiles)
						if (path.endsWith('.gcm'))
							// GCC mmap writes into MEMFS: each frontend owns a fresh BMI copy.
							module.FS.writeFile(path, Uint8Array.from(bytes), {
								canOwn: true
							});
				}
				module.FS.chdir(reference ? reference.workDirectory : '/workspace');
				if (manifest.target === 'x86_64-linux-gnu') requireGccDirectoryTraversal(module.FS);
				const argv = [...stage.argv];
				const pch = stage.precompiledHeader;
				if (pch && matchesGccPchWorkspace(module.FS, pch.workspaceLookups)) {
					mountGccPch(module.FS, pchPath, pch.bytes);
					// A reference command has no -isystem of its own to go before.
					argv.splice(Math.max(argv.indexOf('-isystem'), 0), 0, '-isystem', pchDirectory);
				}
				if (stage.preparePch?.directories.length) {
					for (const dir of stage.preparePch.directories) module.FS.mkdirTree(dir);
					stage.preparePch.lookups.clear();
					watchGccPchWorkspace(module.FS, stage.preparePch.lookups);
				}
				try {
					activeModule = module;
					if (frontEnd)
						installAonohakoLocale(
							manifest.assets[`${stage.tool}Wasm`].sha256,
							wasmExports!,
							module.HEAPU8
						);
					const status = module.callMain([...argv]);
					if (typeof status === 'number') exitCode = status;
				} catch (error) {
					if (
						error &&
						typeof error === 'object' &&
						'name' in error &&
						error.name === 'ExitStatus' &&
						'status' in error &&
						Number.isSafeInteger(error.status)
					)
						exitCode = error.status as number;
					else throw error;
				}
				return { module, argv, exitCode, watAssembler };
			}
			for (const stage of stages) {
				if (disposed) throw new Error('GCC compiler is disposed');
				if (stage.tool === 'ld') {
					// The last assembler has consumed its input and all workspace aliases.
					// Release the assembly buffers before instantiating the static linker.
					for (const producer of stages)
						if (producer.tool === 'cc1' || producer.tool === 'cc1plus')
							workspace.delete(producer.output);
				}
				const start = performance.now();
				if (manifest.target === 'wasm32-wasi' && stage.tool === 'ld') {
					// The planner supplies absolute objects/archives and -L/-l pairs.
					// Never clone the entire header tree into the linker's WASI filesystem.
					const linkerFiles = new Map<string, Uint8Array>();
					const libraryRoots = stage.argv
						.filter((arg) => arg.startsWith('-L'))
						.map((arg) => arg.slice(2));
					for (const arg of stage.argv) {
						const paths = arg.startsWith('-l')
							? libraryRoots.map((root) => `${root}/lib${arg.slice(2)}.a`)
							: [arg];
						for (const path of paths) {
							const bytes =
								workspace.get(path) ?? sysroot.get(path) ?? moduleFiles?.get(path);
							if (bytes instanceof Uint8Array && path !== stage.output)
								linkerFiles.set(path, bytes);
						}
					}
					const linked = await runWasiGccLinker(
						factories.get(stage.tool)!.wasm,
						stage.argv,
						linkerFiles,
						stage.output,
						(stream, text) => print(stream)(text)
					);
					results.push({
						tool: stage.tool,
						argv: [...stage.argv],
						exitCode: linked.exitCode,
						milliseconds: performance.now() - start,
						peakMemoryBytes: linked.peakMemoryBytes,
						...takeLoad(stage.tool)
					});
					if (linked.exitCode !== 0)
						return {
							exitCode: linked.exitCode,
							stdout,
							stderr,
							stages: results,
							...(linkedInputs ? { linkInputs: linkedInputs } : {})
						};
					wasmInspection = await inspectOutput(linked.output!, 'executable');
					workspace.set(stage.output, linked.output!);
					continue;
				}
				const { module, argv, exitCode, watAssembler } = await withSysrootPacks(() =>
					runEmscriptenStage(stage)
				);
				if (!Number.isSafeInteger(exitCode))
					throw new Error('GCC tool returned an invalid exit code');
				// The browser drives ld directly. GCC's collect2 also reports its
				// failure on the same bounded stderr stream.
				if (job && stage.tool === 'ld' && exitCode !== 0)
					print('stderr')(`collect2: error: ld returned ${exitCode} exit status`);
				results.push({
					tool: stage.tool,
					argv,
					exitCode,
					milliseconds: performance.now() - start,
					peakMemoryBytes: module.HEAPU8.byteLength,
					...takeLoad(stage.tool)
				});
				if (exitCode !== 0)
					return {
						exitCode,
						stdout,
						stderr,
						...truncated,
						stages: results,
						...(linkedInputs ? { linkInputs: linkedInputs } : {})
					};
				if (stage.coverageNote) {
					const path = `/workspace/${stage.coverageNote.path}`;
					if (typeof module.FS.stat !== 'function')
						throw new Error('GCC coverage requires an Emscripten filesystem with stat');
					const { size } = module.FS.stat(path);
					if (
						!Number.isSafeInteger(size) ||
						size < 1 ||
						size > maxCoverageNoteBytes ||
						coverageNotesBytes + size > maxCoverageNotesBytes
					)
						throw new Error(
							'GCC coverage notes exceed 16 MiB per file or 64 MiB total, or are empty'
						);
					const contents = module.FS.readFile(path);
					if (!(contents instanceof Uint8Array) || contents.byteLength !== size)
						throw new Error('GCC coverage notes have an invalid filesystem size');
					coverageNotesBytes += size;
					// Each frontend owns a fresh FS. Save raw notes before it is discarded,
					// without mounting them into later stages or sharing module-owned bytes.
					coverageNotes.push({
						...stage.coverageNote,
						contents: Uint8Array.from(contents)
					});
				}
				// compilewire.ArtifactBytes applies to the returned Main, not the
				// intermediate object or the compiler's private precompiled header.
				if (
					job &&
					stage.tool === 'ld' &&
					module.FS.stat(stage.output).size > 32 * 1024 * 1024
				)
					throw new Error('artifact too large: Main');
				// Emscripten FS.readFile already returns a fresh array of the requested size.
				const output = module.FS.readFile(stage.output);
				if (watAssembler) {
					wasmInspection = await inspectOutput(output, 'object');
					for (const arg of stage.argv) if (arg.endsWith('.wat')) workspace.delete(arg);
				} else if (stage.output !== pchPath)
					validateOutput(
						output,
						stage.tool === 'as'
							? 'object'
							: stage.tool === 'ld'
								? 'executable'
								: 'assembly',
						manifest.target
					);
				workspace.set(stage.output, output);
			}
			return {
				exitCode: 0,
				stdout,
				stderr,
				...truncated,
				stages: results,
				workspace,
				wasmInspection,
				...(coverageNotes.length ? { coverageNotes } : {}),
				...(linkedInputs ? { linkInputs: linkedInputs } : {})
			};
		} catch (error) {
			// Worker transport forwards only the error message. Preserve diagnostics
			// printed before an unexpected host abort, without turning it into a
			// normal tool exit or allowing an artifact from a previous request.
			throw new Error(
				[
					`GCC compilation failed: ${error instanceof Error ? error.message : String(error)}`,
					stdout && `GCC stdout:\n${stdout}`,
					stderr && `GCC stderr:\n${stderr}`
				]
					.filter(Boolean)
					.join('\n'),
				{ cause: error }
			);
		} finally {
			active = false;
		}
	}
	/**
	 * Precompile the reference system's own bits/stdc++.h with its own C++
	 * command, the way its driver precompiles a header: the same front-end
	 * arguments as a compile, the header in place of the source.
	 */
	async function precompileReferenceHeader(
		request: CrossGccPrecompileRequest,
		manifest: CrossGccManifest
	) {
		if (Object.keys(request).some((key) => !['reference', 'standard'].includes(key)))
			throw new Error('A GCC reference precompilation accepts only standard');
		const plan = gccReferencePlan(
			{ code: '', language: 'cpp', standard: request.standard, reference: true },
			manifest,
			jobDirectory()
		);
		const front = plan.stages[0];
		if (!front.frontEndFlags) throw new Error('This GCC reference has no C++ front end');
		const source = plan.files[0].path;
		// GCC searches its C++ directory before the multiarch one.
		const multiarch = front.argv.indexOf('-imultiarch') + 1;
		if (multiarch === front.argv.length) throw new Error('This GCC reference has no multiarch');
		const major = manifest.compiler.version.split('.')[0];
		const header = [
			`c++/${major}`,
			...(multiarch ? [`${front.argv[multiarch]}/c++/${major}`] : [])
		]
			.map((directory) => `/usr/include/${directory}/bits/stdc++.h`)
			.find((path) => sysroot.has('/sysroot' + path));
		if (!header) throw new Error('GCC sysroot has no bits/stdc++.h');
		precompiled = undefined;
		const argv = front.argv.map((argument, index, all) =>
			argument === source
				? header
				: all[index - 1] === '-dumpbase'
					? 'stdc++.h'
					: all[index - 1] === '-dumpbase-ext'
						? '.h'
						: argument
		);
		const result = await run(
			[
				{
					tool: 'cc1plus',
					argv: [...argv, '--output-pch', pchPath],
					output: pchPath,
					reference: front.reference
				}
			],
			[]
		);
		if (!result.workspace) return result;
		const { workspace, ...completed } = result;
		const bytes = workspace.get(pchPath)!;
		precompiled = { flags: front.frontEndFlags, bytes, workspaceLookups: new Map() };
		return { ...completed, bytes: bytes.byteLength };
	}
	async function precompileHeader(request: CrossGccPrecompileRequest = {}) {
		if (disposed) throw new Error('GCC compiler is disposed');
		if (active) throw new Error('GCC compiler is busy');
		if (manifest.target !== 'x86_64-linux-gnu' || !manifest.capabilities.precompiledHeaders)
			throw new Error('This GCC bundle cannot load precompiled headers');
		if (request && typeof request === 'object' && request.reference === true)
			return precompileReferenceHeader(request, manifest);
		if (
			!request ||
			typeof request !== 'object' ||
			Object.keys(request).some(
				(key) =>
					!['cpu', 'optimization', 'standard', 'defines', 'includePaths'].includes(key) &&
					!(key === 'reference' && request.reference === false)
			)
		)
			throw new Error('Unsupported GCC precompiled header option');
		const { frontEndFlags, includePaths } = gccCompilePlan(
			{ ...request, code: '', language: 'cpp', emit: 'assembly' },
			manifest,
			sysroot
		);
		// Precompile the copy GCC would find first, exactly as #include <bits/stdc++.h> does.
		const header = frontEndFlags
			.flatMap((flag, index) =>
				frontEndFlags[index - 1] === '-isystem' ? [`${flag}/bits/stdc++.h`] : []
			)
			.find((path) => sysroot.has(path));
		if (!header) throw new Error('GCC sysroot has no bits/stdc++.h');
		precompiled = undefined;
		const workspaceLookups = new Map<string, number>();
		const result = await run(
			[
				{
					tool: 'cc1plus',
					argv: [
						...frontEndFlags,
						header,
						'-o',
						'/tmp/stdc++.h.s',
						'--output-pch',
						pchPath
					],
					output: pchPath,
					preparePch: { directories: includePaths, lookups: workspaceLookups }
				}
			],
			[]
		);
		if (!result.workspace) return result;
		const { workspace } = result;
		const bytes = workspace.get(pchPath)!;
		precompiled = { flags: frontEndFlags, bytes, workspaceLookups };
		return {
			exitCode: result.exitCode,
			stdout: result.stdout,
			stderr: result.stderr,
			stages: result.stages,
			bytes: bytes.byteLength
		};
	}
	const compiler = {
		manifest,
		identity: Object.freeze({
			compiler: 'gcc',
			compilerVersion: manifest.compiler.version,
			compilerHost: manifest.host,
			target: manifest.target,
			manifestSha256,
			sysrootSha256: manifest.assets.sysroot.sha256,
			...(manifest.target === 'wasm32-wasi'
				? { compilerCommit: manifest.compiler.commit }
				: {})
		}),
		async compile(request: CrossGccCompileRequest | WasiGccCompileRequest) {
			if (disposed) throw new Error('GCC compiler is disposed');
			if (active) throw new Error('GCC compiler is busy');
			const plan =
				manifest.target === 'wasm32-wasi'
					? wasiGccCompilePlan(request as WasiGccCompileRequest, manifest)
					: (request as CrossGccCompileRequest | undefined)?.reference === true
						? gccReferencePlan(
								request as CrossGccCompileRequest,
								manifest,
								jobDirectory()
							)
						: gccCompilePlan(request as CrossGccCompileRequest, manifest, sysroot);
			const result = await run(
				plan.stages.map((stage) => {
					const flags = 'frontEndFlags' in stage ? stage.frontEndFlags : undefined;
					const pch = precompiled;
					if (
						stage.tool !== 'cc1plus' ||
						!pch ||
						flags?.length !== pch.flags.length ||
						!flags.every((flag, index) => flag === pch.flags[index])
					)
						return stage;
					return { ...stage, precompiledHeader: pch };
				}),
				plan.files,
				'simd' in plan && plan.simd,
				'linkInputs' in plan ? plan.linkInputs : [],
				'language' in plan ? plan.language : 'cpp',
				'rtti' in plan && plan.rtti,
				'relaxedSimd' in plan && plan.relaxedSimd,
				'atomics' in plan && plan.atomics,
				'sharedMemory' in plan ? plan.sharedMemory : undefined,
				'tls' in plan && plan.tls === true,
				'exceptions' in plan && plan.exceptions === true,
				'stdModules' in plan && plan.stdModules === true
			);
			if (!result.workspace) return result;
			const { workspace, wasmInspection, coverageNotes, ...completed } = result;
			const bytes = workspace.get(plan.stages.at(-1)!.output)!;
			const linkInput: WasiGccLinkInputReceipt | undefined =
				manifest.target === 'wasm32-wasi' && plan.emit === 'object'
					? Object.freeze({
							format: 'wasm-object',
							sha256: await gccLinkDigest(bytes),
							profile: Object.freeze({
								target: 'wasm32-wasi',
								abi: 'wasm32-wasi-preview1',
								simd: 'simd' in plan && plan.simd,
								...('relaxedSimd' in plan && plan.relaxedSimd
									? { relaxedSimd: true }
									: {}),
								...('atomics' in plan && plan.atomics ? { atomics: true } : {}),
								...('tls' in plan && plan.tls ? { tls: true } : {}),
								...('exceptions' in plan && plan.exceptions
									? { exceptions: true }
									: {}),
								...('coverage' in plan && plan.coverage ? { coverage: true } : {}),
								// Preserve legacy false-bundle receipt shapes. New bundles
								// distinguish pure C from both C++ RTTI profiles.
								...((manifest.capabilities.rtti ||
									('exceptions' in plan && plan.exceptions)) &&
								'language' in plan
									? {
											language: plan.language,
											...(plan.language === 'cpp' ? { rtti: plan.rtti } : {})
										}
									: {}),
								compatibility: Object.freeze({
									kind: 'gcc-bundle',
									manifestSha256,
									sysrootSha256: manifest.assets.sysroot.sha256
								})
							})
						})
					: undefined;
			return {
				...completed,
				...(manifest.target === 'wasm32-wasi' && coverageNotes
					? {
							coverage: {
								format: 'gcc-gcov' as const,
								compilerVersion: manifest.compiler.version,
								compilerCommit: manifest.compiler.commit,
								notes: coverageNotes
							}
						}
					: {}),
				artifact: {
					compiler: 'gcc',
					compilerHost: manifest.host,
					target: manifest.target,
					format:
						plan.emit === 'assembly'
							? 'assembly'
							: manifest.target === 'wasm32-wasi'
								? plan.emit === 'object'
									? 'wasm-object'
									: 'wasm-executable'
								: plan.emit === 'object'
									? 'elf-object'
									: 'elf-executable',
					fileName: plan.fileName,
					bytes,
					cpu: plan.cpu,
					...(linkInput ? { linkInput } : {}),
					...(wasmInspection ? { wasm: wasmInspection } : {}),
					...('relaxedSimd' in plan && plan.relaxedSimd ? { relaxedSimd: true } : {}),
					...('atomics' in plan && plan.atomics ? { atomics: true } : {}),
					...('tls' in plan && plan.tls ? { tls: true } : {}),
					...('exceptions' in plan && plan.exceptions ? { exceptions: true } : {}),
					...('sharedMemory' in plan && plan.sharedMemory
						? { sharedMemory: plan.sharedMemory }
						: {}),
					...(plan.emit === 'executable' && coverageNotes
						? {
								coverage: {
									format: 'gcc-gcov' as const,
									directory: '/profile' as const,
									dataPaths: coverageNotes.map((note) => note.dataPath)
								}
							}
						: {})
				}
			};
		},
		...(manifest.target === 'x86_64-linux-gnu' ? { precompileHeader } : {}),
		dispose,
		...(manifest.target === 'wasm32-wasi'
			? {
					async run(artifact: WasiGccArtifact, runOptions?: WasiGccRunOptions) {
						if (disposed) throw new Error('GCC compiler is disposed');
						if (active) throw new Error('GCC compiler is busy');
						active = true;
						try {
							return await executeWasiCommand(
								artifact,
								runOptions,
								manifest,
								executable
							);
						} finally {
							active = false;
						}
					}
				}
			: {})
	};
	// The target selects both the manifest parser and the planner above. Public overloads
	// preserve the existing narrow x86 types while exposing the separate WASI contract.
	return compiler as CrossGccCompiler | WasiGccCompiler;
}

/** Backward-compatible x86 API. It never infers a target from downloaded metadata. */
export function createCrossGccCompiler(
	options: CreateCrossGccCompilerOptions
): Promise<CrossGccCompiler> {
	return createGccCompiler({ ...options, target: 'x86_64-linux-gnu' });
}
