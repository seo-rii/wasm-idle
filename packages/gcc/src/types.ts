export type CrossGccCpu = 'x86-64' | 'avx2' | 'avx2-fma';
export type CrossGccEmit = 'assembly' | 'object' | 'executable';
export type CrossGccTool = 'cc1' | 'cc1plus' | 'as' | 'ld';
export type CrossGccAssetName =
	| 'cc1Js'
	| 'cc1Wasm'
	| 'cc1plusJs'
	| 'cc1plusWasm'
	| 'asJs'
	| 'asWasm'
	| 'ldJs'
	| 'ldWasm'
	| 'sysroot';

export interface CrossGccAsset {
	readonly path: string;
	readonly sha256: string;
	readonly bytes: number;
}

export interface CrossGccManifest {
	readonly schemaVersion: 1;
	readonly kind: 'gcc-x86_64-linux-gnu';
	readonly host: 'wasm32-emscripten';
	readonly target: 'x86_64-linux-gnu';
	readonly compiler: Readonly<{ family: 'gcc'; version: '13.3.0' | '16.2.0' }>;
	/** Producer v1 capabilities; the request-only `avx2` profile is a subset of `avx2-fma`. */
	readonly cpuProfiles: readonly ['x86-64', 'avx2-fma'];
	readonly linkMode: 'static';
	readonly sysrootPath: '/sysroot';
	readonly gccInstallation: `/sysroot/usr/lib/gcc/x86_64-linux-gnu/${'13' | '16'}`;
	readonly resourceDir: `${CrossGccManifest['gccInstallation']}/include`;
	readonly assets: Readonly<Record<CrossGccAssetName, CrossGccAsset>>;
	/** Optional Aonohako archives. The verified base sysroot indexes their files. */
	readonly sysrootPacks?: Readonly<
		Partial<Record<'gcc14' | 'libraries' | 'stdcxxexp', CrossGccAsset>>
	>;
	readonly gnu: Readonly<{ gccVersion: string; glibcVersion: string; distribution: string }>;
	/** Optional producer capabilities; absent fields are false for older bundles. */
	readonly capabilities: Readonly<{ precompiledHeaders: boolean }>;
	/** Present when the bundle reproduces one system's own compiler. See `reference`. */
	readonly referenceDriver?: CrossGccReferenceDriver;
	readonly qualification: Readonly<{ status: 'unverified' | 'verified' }>;
}

/**
 * The commands a reference system's own gcc/g++ driver runs for its compile
 * command, captured on that system. `{source}`, `{standard}`, `{assembly}`,
 * `{object}` and `{output}` stand for what differs between two compilations.
 */
export interface CrossGccReferenceDriver {
	readonly schemaVersion: 1;
	readonly profile: string;
	/** Where the reference system keeps the source; also the working directory. */
	readonly workDirectory: string;
	readonly languages: Readonly<
		Partial<
			Record<
				'c' | 'cpp',
				Readonly<{
					source: string;
					/** Accepted `standard` values and the argument the driver passes for each. */
					standards: Readonly<Record<string, string>>;
					stages: readonly Readonly<{ tool: CrossGccTool; argv: readonly string[] }>[];
				}>
			>
		>
	>;
}

/** Aonohako job inputs. Omit the numeric fields for a fresh job on the UTC clock. */
export interface GccAonohakoOptions {
	readonly workRoot?: '/work' | '/tmp';
	/** The unsigned 32-bit suffix of the compile directory, without zero padding. */
	readonly compileId?: number;
	/** Optional wall time for replay, in whole Unix seconds. */
	readonly epochSeconds?: number;
	/** Source modification time in whole Unix seconds. Defaults to epochSeconds or file creation. */
	readonly sourceMtimeSeconds?: number;
}

export interface CreateCrossGccCompilerOptions {
	readonly manifestUrl: string | URL;
	/** Obtained independently of the fetched manifest (for example, from the CI receipt). */
	readonly manifestSha256: string;
	/** Opt in for reference compiles with a prepared Aonohako bundle. */
	readonly aonohako?: GccAonohakoOptions;
	readonly fetchImpl?: typeof fetch;
	readonly signal?: AbortSignal;
	/** Limit per asset and for the expanded GNU sysroot. Default: 512 MiB. */
	readonly maxAssetBytes?: number;
	/** Load and verify tools on first use. Optional sysroot packs always load on first read. */
	readonly lazyTools?: boolean;
	/**
	 * Compile each Emscripten-hosted tool with `WebAssembly.compileStreaming` from the
	 * uncompressed file its receipt names (`cc1plus.wasm` for `cc1plus.wasm.gz`), fetched
	 * with the receipt's SHA-256 as Subresource Integrity. A browser keeps the code it
	 * compiles from such a response with its HTTP cache entry, so a later page skips most of
	 * the JIT warm-up. Serve those files as `application/wasm`, cacheable, and with an HTTP
	 * `Content-Encoding`; without one they download uncompressed. Any failure falls back to
	 * the receipt's own path. Ignored with a `fetchImpl`, which may not enforce the
	 * integrity, and where `WebAssembly.compileStreaming` is missing.
	 */
	readonly streamingTools?: boolean;
}

/** Select a per-file profile for a translation unit in an x86 executable. */
export interface CrossGccSourceUnit {
	readonly path: string;
	readonly language?: 'c' | 'cpp';
	readonly standard?: string;
	readonly preprocessed?: boolean;
}

/** This is the complete option allowlist; arbitrary gcc driver flags are not accepted. */
export interface CrossGccCompileRequest {
	readonly code: string;
	readonly language?: 'c' | 'cpp';
	readonly cpu?: CrossGccCpu;
	/** Request GCC -H include and PCH diagnostics in stderr. */
	readonly traceIncludes?: boolean;
	readonly emit?: CrossGccEmit;
	readonly optimization?: '0' | '1' | '2' | '3' | 's';
	readonly standard?: string;
	/** Already preprocessed .i/.ii input. Ordinary source is the default. */
	readonly preprocessed?: boolean;
	readonly files?: readonly { readonly path: string; readonly contents: string | Uint8Array }[];
	/** Additional translation unit paths in files, in link order. Executable output only. */
	readonly sources?: readonly (string | CrossGccSourceUnit)[];
	/** Project include directories, in GCC -I order, relative to the workspace. */
	readonly includePaths?: readonly string[];
	/** Object-like macro definitions passed as real -D arguments, e.g. ONLINE_JUDGE=1. */
	readonly defines?: readonly string[];
	/**
	 * Compile as the bundle's reference system does: its driver's own commands,
	 * with the bundle's files at that system's paths. Requires
	 * `manifest.referenceDriver`. Only `code`, `language` and `standard` (one of
	 * the reference standards, required) may accompany it; every other choice
	 * belongs to the reference command.
	 */
	readonly reference?: boolean;
}

/**
 * The C++ profile a precompiled header serves; defaults match compile(). With
 * `reference: true` it is the reference system's C++ command for `standard`
 * (required), and only reference compiles of that standard are offered it.
 */
export type CrossGccPrecompileRequest = Pick<
	CrossGccCompileRequest,
	'cpu' | 'optimization' | 'standard' | 'defines' | 'includePaths' | 'reference'
>;

export interface CrossGccIdentity {
	readonly compiler: 'gcc';
	readonly compilerVersion: CrossGccManifest['compiler']['version'];
	readonly compilerHost: 'wasm32-emscripten';
	readonly target: 'x86_64-linux-gnu';
	readonly manifestSha256: string;
	readonly sysrootSha256: string;
}

export interface CrossGccArtifact {
	readonly compiler: 'gcc';
	readonly compilerHost: 'wasm32-emscripten';
	readonly target: 'x86_64-linux-gnu';
	readonly format: 'assembly' | 'elf-object' | 'elf-executable';
	readonly fileName: string;
	readonly bytes: Uint8Array;
	readonly cpu: CrossGccCpu;
}

export interface CrossGccStageResult {
	readonly tool: CrossGccTool;
	/** Arguments passed directly to the real tool, without a shell or gcc driver. */
	readonly argv: readonly string[];
	readonly exitCode: number;
	readonly milliseconds: number;
	/** Final linear memory size (Wasm memory only grows); excludes JS/MEMFS allocations. */
	readonly peakMemoryBytes: number;
	/**
	 * Present when this call loaded the tool: milliseconds from the start of the call's tool
	 * downloads until this tool was ready, and how its Wasm came.
	 */
	readonly load?: {
		readonly milliseconds: number;
		/** `streamed`: compiled from its uncompressed response; `fallback`: that failed. */
		readonly delivery: 'bytes' | 'streamed' | 'fallback';
	};
}

interface CrossGccDiagnostics {
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;
	/** Set when an Aonohako diagnostic stream exceeded its one MiB capture limit. */
	readonly stdoutTruncated?: boolean;
	readonly stderrTruncated?: boolean;
	readonly stages: readonly CrossGccStageResult[];
}

export interface CrossGccCompileResult extends CrossGccDiagnostics {
	readonly artifact?: CrossGccArtifact;
}

export interface CrossGccPrecompileResult extends CrossGccDiagnostics {
	/** Size of the retained precompiled header after a successful run. */
	readonly bytes?: number;
}

export interface CrossGccCompiler {
	readonly manifest: CrossGccManifest;
	readonly identity: CrossGccIdentity;
	/** Tool main() blocks its thread. Use createCrossGccWorker for interruptible compilation. */
	compile(request: CrossGccCompileRequest): Promise<CrossGccCompileResult>;
	/**
	 * Precompile GNU bits/stdc++.h for this C++ profile and retain it, replacing any earlier
	 * one. Later C++ compiles with identical front-end flags offer it to GCC, which uses it
	 * only where valid. Requires manifest.capabilities.precompiledHeaders.
	 */
	precompileHeader(request?: CrossGccPrecompileRequest): Promise<CrossGccPrecompileResult>;
	dispose(): void;
}

export interface CrossGccWorker extends Omit<CrossGccCompiler, 'compile' | 'precompileHeader'> {
	compile(
		request: CrossGccCompileRequest,
		options?: { signal?: AbortSignal }
	): Promise<CrossGccCompileResult>;
	precompileHeader(
		request?: CrossGccPrecompileRequest,
		options?: { signal?: AbortSignal }
	): Promise<CrossGccPrecompileResult>;
	/** Invalidates the Worker and requests termination. Engine CPU work may stop later. */
	cancel(): void;
}

export type GccOutputTarget = 'x86_64-linux-gnu' | 'wasm32-wasi';
export type WasiGccAssetName = Exclude<CrossGccAssetName, 'ldJs'>;

export interface GccSourceRevision {
	readonly repository: string;
	readonly commit: string;
	readonly version: string;
}

export type GccStdModulesIdentity = Pick<CrossGccAsset, 'bytes' | 'sha256'>;

/** GCC serializes host-specific BMIs: a native producer cannot serve the Wasm compiler. */
export interface GccStdModulesManifest {
	readonly schemaVersion: 1;
	readonly kind: 'gnu-libstdcxx-std-modules';
	readonly compilerHost: 'wasm32-unknown-emscripten';
	readonly target: 'wasm32-wasi';
	readonly abi: 'wasm32-wasi-preview1';
	readonly bindings: Readonly<{
		gccSource: Readonly<{
			gccCommit: string;
			sourceDiffSha256: string;
			patches: readonly Readonly<{ path: string; purpose: string; sha256: string }>[];
		}>;
		cc1plusJs: GccStdModulesIdentity;
		cc1plusWasm: GccStdModulesIdentity;
		sysroot: GccStdModulesIdentity;
	}>;
	readonly profile: Readonly<{
		standard: 'gnu++23';
		optimization: '2';
		exceptions: false;
		rtti: false;
		/** Required by the original interfaces; does not enable C++ throw/catch or setjmp. */
		targetExceptionHandling: true;
		signalEmulation: true;
		cxx11Abi: 1;
		dualAbi: true;
		glibcxxDebug: false;
		simd: false;
		relaxedSimd: false;
		atomics: false;
		tls: false;
		sharedMemory: false;
		debug: false;
		coverage: false;
		defines: readonly ['__GCC_WASI_SINGLE_THREAD__=1', '_WASI_EMULATED_SIGNAL=1'];
	}>;
	readonly interfaces: Readonly<{
		sources: Readonly<
			Record<'std.cc.in' | 'std.compat.cc.in' | 'std-clib.cc.in', GccStdModulesIdentity>
		>;
		std: GccStdModulesIdentity;
		stdCompat: GccStdModulesIdentity;
	}>;
	readonly modules: readonly [
		Readonly<{ name: 'std'; requires: readonly []; bmi: CrossGccAsset }>,
		Readonly<{ name: 'std.compat'; requires: readonly ['std']; bmi: CrossGccAsset }>
	];
	readonly initializerArchive: Readonly<{
		asset: CrossGccAsset;
		members: readonly (GccStdModulesIdentity & Readonly<{ name: 'std.o' | 'std.compat.o' }>)[];
	}>;
	readonly signalArchive: CrossGccAsset;
	readonly qualification: Readonly<{ status: 'unverified' | 'verified' }>;
}

/** Separate contract: the Emscripten compiler host does not describe its output ABI. */
export interface WasiGccManifest {
	readonly schemaVersion: 2;
	readonly kind: 'gcc-wasm32-wasi';
	readonly host: 'wasm32-emscripten';
	readonly target: 'wasm32-wasi';
	readonly compiler: GccSourceRevision & Readonly<{ family: 'gcc' }>;
	readonly assembler: GccSourceRevision & Readonly<{ family: 'wabt' }>;
	readonly linker: GccSourceRevision & Readonly<{ family: 'lld'; host: 'wasm32-wasi' }>;
	readonly sysroot: GccSourceRevision & Readonly<{ family: 'wasi-libc' }>;
	readonly abi: 'wasm32-wasi-preview1';
	readonly linkMode: 'static';
	readonly sysrootPath: '/sysroot';
	readonly gccInstallation: string;
	readonly resourceDir: string;
	readonly assets: Readonly<Record<WasiGccAssetName, CrossGccAsset>>;
	/** Optional lazy assets, separate from the eagerly loaded compiler and sysroot. */
	readonly stdModules?: GccStdModulesManifest;
	/** Exact archive paths inside the sysroot, appended after libc/libm at link time. */
	readonly runtimeLibraries: readonly string[];
	readonly capabilities: Readonly<{
		c: true;
		cpp: boolean;
		libc: boolean;
		libm: boolean;
		libstdcxx: boolean;
		staticInitialization: boolean;
		/** Separately qualified host-specific GNU std/std.compat modules. Legacy absence is false. */
		stdModules?: boolean;
		/** Embedded GNU C++20 time zones for ordinary private-memory execution. */
		timezoneDatabase?: boolean;
		/** Qualified IEEE binary128 ABI, arithmetic and WASI long-double library interfaces. */
		longDouble?: boolean;
		/** Qualified signed/unsigned __int128 operations and ABI. */
		int128?: boolean;
		/** Qualified GCC single-thread gcov instrumentation and normal-exit profile writes. */
		coverage?: boolean;
		/** Qualified embedded DWARF4 source/type/location information at O0. */
		debug?: boolean;
		/** Qualified GNU C++26 debugger functions with explicit observer registration.
		 * Independent of DWARF debug information; std::breakpoint() traps without resumption. */
		debugger?: boolean;
		/** Qualified modern Wasm EH and the matching GNU C++ runtime. */
		exceptions: boolean;
		/** GNU RTTI; exception-dependent failures require the exception profile. */
		rtti: boolean;
		threads: false;
		dynamicLinking: false;
		/** True only for a producer bundle qualified with the GCC simd128 backend patch. */
		simd: boolean;
		/** Qualified relaxed SIMD backend; absent is false and true requires simd. */
		relaxedSimd?: boolean;
		/** Qualified native atomic lowering and the matching GNU libatomic provider. */
		atomics?: boolean;
		/** Qualified freestanding shared-entry linking; does not imply pthread. */
		sharedMemory?: boolean;
		/** Qualified local-exec TLS ABI and runtime. Legacy absence means false. */
		tls?: boolean;
	}>;
	readonly qualification: Readonly<{ status: 'unverified' | 'verified' }>;
}

export interface CreateGccCompilerOptions extends CreateCrossGccCompilerOptions {
	/** Required: a wasm32 compiler host can produce x86 ELF or wasm32 WASI output. */
	readonly target: GccOutputTarget;
}

export interface WasiGccCompileRequest extends Omit<
	CrossGccCompileRequest,
	'cpu' | 'traceIncludes' | 'sources' | 'includePaths'
> {
	readonly sources?: readonly string[];
	/** Baseline Wasm only. An x86 AVX2/FMA profile is not Wasm SIMD. */
	readonly cpu?: 'wasm32';
	/** Opt in to the separately qualified std/std.compat BMI profile. Requires explicit
	 * gnu++23, O2, ordinary C++ source and executable output; no additional feature opt-ins. */
	readonly stdModules?: boolean;
	/** Explicit modern Wasm EH for ordinary C++; omitted/false preserves -fno-exceptions. */
	readonly exceptions?: boolean;
	/** Opt in to qualified C++ RTTI. Omitted/false retains -fno-rtti. */
	readonly rtti?: boolean;
	readonly threads?: false;
	readonly dynamicLinking?: false;
	/** Opt in to the bundle's qualified baseline Wasm SIMD operations; never selects x86 AVX. */
	readonly simd?: boolean;
	/** Explicit relaxed SIMD profile. Requires simd: true, a capable bundle and engine. */
	readonly relaxedSimd?: boolean;
	/** Explicit native atomic instruction and libatomic profile; omitted means false. */
	readonly atomics?: boolean;
	/** Explicit local-exec TLS profile, independent of native atomic lowering. */
	readonly tls?: boolean;
	/** Separate freestanding C/C++ executable contract. Requires atomics: true. */
	readonly sharedMemory?: GccSharedMemoryProfile;
	/** Source-only GCC gcov instrumentation. Requires a qualified bundle and no linkInputs. */
	readonly coverage?: boolean;
	/** Embed standard DWARF4 in WAT/object/executable output. Requires a qualified bundle;
	 * defaults to optimization=0 and rejects explicitly selected nonzero optimization. */
	readonly debug?: boolean;
	/** Explicit static link inputs, after source objects and before runtime libraries, in this order. */
	readonly linkInputs?: readonly WasiGccLinkInput[];
}

/** Caller-declared ABI provenance. Wasm bytes cannot prove source-level C/C++ compatibility. */
export interface WasiGccLinkProfile {
	readonly target: 'wasm32-wasi';
	readonly abi: 'wasm32-wasi-preview1';
	readonly simd: boolean;
	/** Modern Wasm EH profile. Legacy omission means false. */
	readonly exceptions?: boolean;
	/** Relaxed SIMD compilation profile. Legacy omission means false. */
	readonly relaxedSimd?: boolean;
	/** Native atomic compilation profile. Legacy omission means false. */
	readonly atomics?: boolean;
	/** Local-exec TLS compilation profile. Legacy omission means false. */
	readonly tls?: boolean;
	/** Known source language. Legacy omission cannot establish that an input is pure C. */
	readonly language?: 'c' | 'cpp';
	/** C++ RTTI profile; legacy omission means false. Pure C inputs are RTTI-neutral. */
	readonly rtti?: boolean;
	/** Instrumented object provenance. Covered external inputs are currently unsupported. */
	readonly coverage?: boolean;
	readonly compatibility:
		| Readonly<{ kind: 'gcc-bundle'; manifestSha256: string; sysrootSha256: string }>
		| Readonly<{
				/** Nonvariadic scalar C interfaces only; no aggregates, vectors, long double or C++ ABI. */
				kind: 'clang-c-scalar-v1';
				compilerVersion: '22.1.0';
				compilerCommit: '4434dabb69916856b824f68a64b029c67175e532';
				sysrootSha256: string;
		  }>;
}

/** Object outputs supply this receipt for reuse; external inputs require independently known provenance. */
export interface WasiGccLinkInputReceipt {
	readonly format: 'wasm-object' | 'wasm-archive';
	readonly sha256: string;
	readonly profile: WasiGccLinkProfile;
}

export interface WasiGccLinkInput extends WasiGccLinkInputReceipt {
	/** Relative .o/.a name in a separate linker namespace; never a source or a driver option. */
	readonly path: string;
	readonly bytes: Uint8Array;
}

export interface WasiGccLinkedInput extends WasiGccLinkInputReceipt {
	readonly path: string;
	readonly bytes: number;
	readonly members?: readonly Readonly<{ path: string; bytes: number; sha256: string }>[];
}

export interface WasiGccIdentity extends Omit<CrossGccIdentity, 'target' | 'compilerVersion'> {
	readonly target: 'wasm32-wasi';
	readonly compilerVersion: string;
	readonly compilerCommit: string;
}

export interface GccWasmInspection {
	readonly imports: readonly WebAssembly.ModuleImportDescriptor[];
	readonly exports: readonly WebAssembly.ModuleExportDescriptor[];
	readonly hasLinkingMetadata: boolean;
	/** Instruction/type features and, when present, independently validated TLS ABI metadata. */
	readonly features: Readonly<{
		simd128: boolean;
		relaxedSimd: boolean;
		atomics: boolean;
		bulkMemory: boolean;
		/** Actual modern EH instructions, exception references or tag metadata. */
		exceptions?: boolean;
		/** Actual TLS object metadata or validated executable TLS ABI; absence means false. */
		tls?: boolean;
	}>;
	readonly memory?: Readonly<{ initialPages: number; maximumPages?: number; shared: boolean }>;
	/** Present only after validating the separate freestanding shared-entry ABI. */
	readonly sharedEntry?: Readonly<{
		name: string;
		parameterCount: number;
		dataEnd: number;
		heapBase: number;
		/** Present only for the validated TLS shared-entry contract. */
		tls?: Readonly<{
			size: number;
			alignment: number;
			reservedLow: number;
			reservedHigh: number;
		}>;
	}>;
}

export interface WasiGccArtifact extends Omit<CrossGccArtifact, 'target' | 'format' | 'cpu'> {
	readonly target: 'wasm32-wasi';
	readonly format: 'assembly' | 'wasm-object' | 'wasm-executable';
	readonly cpu: 'wasm32';
	readonly wasm?: GccWasmInspection;
	/** Retains explicit compile-time modern EH selection for checked execution. */
	readonly exceptions?: boolean;
	/** Retains explicit compile-time relaxed SIMD selection for checked execution. */
	readonly relaxedSimd?: boolean;
	/** Retains explicit compile-time atomic selection for checked execution. */
	readonly atomics?: boolean;
	/** Retains explicit compile-time TLS selection for checked execution. */
	readonly tls?: boolean;
	readonly sharedMemory?: GccSharedMemoryProfile;
	/** Present for object output. Reuse with {path, bytes: artifact.bytes, ...artifact.linkInput!}. */
	readonly linkInput?: WasiGccLinkInputReceipt;
	/** Present on covered executables. run() requires an exact writable /profile preopen. */
	readonly coverage?: Readonly<{
		format: 'gcc-gcov';
		directory: '/profile';
		dataPaths: readonly string[];
	}>;
}

export interface WasiGccCoverageNote {
	/** Stable relative filename, in source/link order: program.gcno, program.1.gcno, ... */
	readonly path: string;
	/** Absolute guest path emitted on normal exit; returned in run().files when written. */
	readonly dataPath: string;
	/** Independent exact binary GCC notes; interpret with the matching official gcov. */
	readonly contents: Uint8Array;
}

export interface WasiGccCompileResult extends Omit<CrossGccCompileResult, 'artifact'> {
	readonly artifact?: WasiGccArtifact;
	/** Validated external inputs in the exact linker order, including archive member identities. */
	readonly linkInputs?: readonly WasiGccLinkedInput[];
	/** Present after successful coverage compilation. Notes are bounded to 16 MiB each, 64 MiB total. */
	readonly coverage?: Readonly<{
		format: 'gcc-gcov';
		compilerVersion: string;
		compilerCommit: string;
		notes: readonly WasiGccCoverageNote[];
	}>;
}

export interface WasiGccPreopen {
	/** Canonical absolute guest path, e.g. /work. Mounts must not overlap. */
	readonly path: string;
	/** Denies all guest filesystem mutations in this mount. Default: false. */
	readonly readonly?: boolean;
	/** Canonical relative paths. Missing parent directories are created before execution. */
	readonly files?: readonly {
		readonly path: string;
		readonly contents: string | Uint8Array;
	}[];
	/** Additional empty directories, using canonical relative paths. */
	readonly directories?: readonly string[];
}

export interface WasiGccFilesystemLimits {
	/** Live files and directories, including mount roots and open unlinked files. Default: 1024. */
	readonly maxEntries?: number;
	/** Default: 16 MiB per file. */
	readonly maxFileBytes?: number;
	/** Default: 64 MiB across all mounts, including open unlinked files. */
	readonly maxTotalBytes?: number;
	/** Maximum absolute guest path length in UTF-8 bytes. Default: 4096. */
	readonly maxPathBytes?: number;
	/** Open filesystem descriptors, including preopens. Default: 256. */
	readonly maxOpenFiles?: number;
}

export interface WasiGccResultFile {
	readonly path: string;
	readonly contents: Uint8Array;
}

export interface WasiGccRunOptions {
	/** Cancels suspended WASI clock waits. Worker cancellation terminates the worker. */
	readonly signal?: AbortSignal;
	/** A complete input snapshot, or a stream of byte chunks for live JSPI execution. */
	readonly stdin?: string | Uint8Array | ReadableStream<Uint8Array>;
	/** Cumulative stdin byte limit. Live streams default to four MiB. */
	readonly maxStdinBytes?: number;
	/** Receives decoded output during execution in addition to the final result. */
	readonly onOutput?: (stream: 'stdout' | 'stderr', text: string) => void;
	readonly args?: readonly string[];
	readonly env?: Readonly<Record<string, string>>;
	/** Combined stdout and stderr limit. Default: four MiB. */
	readonly maxOutputBytes?: number;
	/** Fresh, copied in-memory mounts for this run only; absent means no filesystem access. */
	readonly preopens?: readonly WasiGccPreopen[];
	readonly filesystemLimits?: WasiGccFilesystemLimits;
}

export interface WasiGccRunResult {
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;
	readonly milliseconds: number;
	readonly peakMemoryBytes: number;
	/** Sorted absolute paths and copied final bytes of every remaining file, including inputs. */
	readonly files: readonly WasiGccResultFile[];
}

/** Fresh fixed-size shared memory for one freestanding exported entry, never WASI _start. */
export interface GccSharedMemoryProfile {
	readonly entry: string;
	/** TLS-only LLD reservation for all Worker stacks, TLS blocks and guards. */
	readonly reservedBytes?: number;
	readonly initialPages: number;
	/** Must equal initialPages; shared execution does not grow memory. */
	readonly maximumPages: number;
}

export interface GccSharedRunOptions {
	/** One row per Worker; rows must match the exported i32-arguments -> i32 signature. */
	readonly workerArguments: readonly (readonly number[])[];
	/** Per-Worker stack reservation, aligned to sixteen bytes. */
	readonly stackBytes: number;
	readonly signal?: AbortSignal;
	/** Bounds host acceptance of the entire cohort, including initialization. */
	readonly timeoutMs?: number;
}

export interface GccSharedRunResult {
	readonly values: readonly number[];
	/** Copied only after all entries return successfully; never a live shared buffer. */
	readonly memory: Uint8Array;
	readonly stackRegions: readonly Readonly<{ low: number; high: number }>[];
	/** Present only for TLS execution; each region lies below the allocator's heap. */
	readonly tlsRegions?: readonly Readonly<{ low: number; high: number; alignment: number }>[];
	readonly milliseconds: number;
	readonly peakMemoryBytes: number;
}

export interface WasiGccCompiler {
	readonly manifest: WasiGccManifest;
	readonly identity: WasiGccIdentity;
	compile(request: WasiGccCompileRequest): Promise<WasiGccCompileResult>;
	/** Runs only a linked WASI artifact. Use a Worker to interrupt synchronous guest code. */
	run(artifact: WasiGccArtifact, options?: WasiGccRunOptions): Promise<WasiGccRunResult>;
	dispose(): void;
}

export interface WasiGccWorker extends Omit<WasiGccCompiler, 'compile' | 'run'> {
	compile(
		request: WasiGccCompileRequest,
		options?: { signal?: AbortSignal }
	): Promise<WasiGccCompileResult>;
	run(
		artifact: WasiGccArtifact,
		options?: WasiGccRunOptions & { signal?: AbortSignal }
	): Promise<WasiGccRunResult>;
	/** Invalidates the Worker and requests termination; physical execution may stop later. */
	cancel(): void;
}
