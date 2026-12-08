import { resolveVersionedAssetUrl } from './asset-url.js';
import { linkBitcodeWithLlvmWasm } from './browser-linker.js';
import {
	attachCompileLogs,
	createBrowserRustCompileRequestIdentity,
	describeWorkerErrorEvent,
	makeFailure,
	resolveBrowserRustWorkerLimits,
	resolveBrowserRustDebugMode,
	validateCompileRequest
} from './compiler-support.js';
import {
	preloadBrowserRustRuntime,
	type PreloadBrowserRustRuntimeOptions
} from './compiler-preload.js';
import { loadBundledRuntimeContext } from './compiler-runtime.js';
import { compileOwnedRustcModule } from './rustc-module.js';
import { loadRuntimePackEntries } from './runtime-asset-store.js';
import { createRustcModuleService, obtainRustcThroughPort } from './rustc-module-service.js';
import { createRuntimeAssetCacheService } from './runtime-asset-cache-service.js';
import { withRuntimeAssetPersistentCache } from './runtime-asset-cache.js';
import { isRegisteredRuntimeAssetCacheIdentity, fetchRuntimeAssetBytes } from './runtime-asset.js';
import { createModuleWorker } from './module-worker.js';
import { classifyRetryableFailureKind } from './retryable-failure-kind.js';
import {
	getVerifiedRuntimeExecutableGraphConfiguration,
	isIntegratedCompilerOutput,
	loadRuntimeManifest,
	selectRustcWasm,
	supportsCooperativeRustc,
	registerRuntimeManifestAssetReceipts,
	type WasmRustRuntimeProfile
} from './runtime-manifest.js';
import { readMirroredBitcode, validateRuntimeAssetBytes } from './rustc-runtime.js';
import { readWorkerFailure, WORKER_STATUS_BUFFER_BYTES } from './worker-status.js';
import {
	assertRuntimeAssetDeliveryBudgetAvailable,
	readRuntimeAssetDeliveryBudget,
	snapshotRuntimeAssetDeliveryBudget
} from './runtime-delivery-budget.js';
import type {
	CompileWorkerMessage,
	CompileWorkerRequest,
	PrivateCompileWorkerRequest
} from './worker-protocol.js';
import type {
	BrowserRustArtifact,
	BrowserRustCheckRequest,
	BrowserRustCheckResult,
	BrowserRustCompileProgress,
	BrowserRustCompileRequest,
	BrowserRustCompileStage,
	BrowserRustCompileWorkerRequest,
	BrowserRustCompilerResult,
	BrowserRustDebugMode,
	CompilerLogLevel,
	CompilerLogRecord,
	CompilerDiagnostic,
	DwarfDebugDescriptor,
	RuntimeAssetDeliveryBudgetDescriptor,
	RuntimeRustCompilerProvenance
} from './types.js';

export type {
	BrowserRustArtifact,
	BrowserRustCheckRequest,
	BrowserRustCheckResult,
	BrowserRustOptimizationProfile,
	BrowserRustCompileProgress,
	BrowserRustCompileRequest,
	BrowserRustCompileStage,
	BrowserRustCompiler,
	BrowserRustCompilerFactory,
	BrowserRustCompilerResult,
	BrowserRustDebugMode,
	BrowserRustWorkerLimits,
	CompilerDiagnostic,
	CompilerLogLevel,
	CompilerLogRecord,
	DwarfDebugDescriptor,
	RuntimeAssetDeliveryBudgetDescriptor,
	RuntimeAssetDeliveryBudgetSnapshot,
	RuntimeRustCompilerProvenance
} from './types.js';
export type { PreloadBrowserRustRuntimeOptions } from './compiler-preload.js';
export { createBrowserRustCompileRequestIdentity, resolveBrowserRustDebugMode };
export { preloadBrowserRustRuntime };

interface WorkerLike {
	postMessage(message: unknown, transfer?: Transferable[]): void;
	terminate(): void;
	addEventListener(
		type: 'message',
		listener: (event: MessageEvent<CompileWorkerMessage>) => void
	): void;
	addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
	removeEventListener(
		type: 'message',
		listener: (event: MessageEvent<CompileWorkerMessage>) => void
	): void;
	removeEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
}

export interface CompileRustDependencies {
	loadManifest?: typeof loadRuntimeManifest;
	runtimeProfile?: WasmRustRuntimeProfile;
	createWorker?: (url: URL) => WorkerLike;
	/** Creates a private module channel backed by the host's app-session cache. */
	createRustcModuleService?: typeof createRustcModuleService;
	linkBitcode?: typeof linkBitcodeWithLlvmWasm;
	now?: () => number;
	sleep?: (milliseconds: number) => Promise<void>;
}

export interface CreateRustCompilerOptions {
	dependencies?: CompileRustDependencies;
}

type SettledCompileWorkerMessage = Exclude<CompileWorkerMessage, { type: 'log' | 'progress' }>;
type BufferedCompileLog = CompilerLogRecord;
const PROGRESS_STAGE_RANGES: Record<BrowserRustCompileStage, readonly [number, number]> = {
	manifest: [0, 1],
	'fetch-rustc': [1, 3],
	'fetch-sysroot': [3, 8],
	'prepare-fs': [8, 11],
	'init-thread-pool': [11, 15],
	'rustc-main': [15, 48],
	'await-bitcode': [48, 68],
	link: [68, 95],
	componentize: [95, 99],
	retry: [0, 99],
	done: [100, 100]
};
async function runRustCompiler(
	request: BrowserRustCompileRequest,
	dependencies: CompileRustDependencies = {},
	checkOnly = false
): Promise<BrowserRustCompilerResult> {
	const validationError = validateCompileRequest(request);
	if (validationError) {
		return makeFailure(validationError);
	}
	const debugMode = resolveBrowserRustDebugMode(request);
	const optimizationProfile = request.optimizationProfile || 'interactive';
	if (debugMode !== 'none' && request.assetDeliveryBudget !== undefined) {
		return makeFailure('wasm-rust debug compilation does not accept an asset delivery budget');
	}
	let deliveryBudget: RuntimeAssetDeliveryBudgetDescriptor | undefined;
	try {
		deliveryBudget = request.assetDeliveryBudget
			? snapshotRuntimeAssetDeliveryBudget(request.assetDeliveryBudget)
			: undefined;
		if (deliveryBudget) assertRuntimeAssetDeliveryBudgetAvailable(deliveryBudget);
	} catch (error) {
		return makeFailure(error instanceof Error ? error.message : String(error));
	}
	const workerLimits = resolveBrowserRustWorkerLimits(request.workerLimits);
	if (
		(!dependencies.createWorker && typeof Worker === 'undefined') ||
		(typeof SharedArrayBuffer === 'undefined' && !supportsCooperativeRustc()) ||
		typeof Atomics === 'undefined'
	) {
		return makeFailure(
			'wasm-rust requires a cross-origin-isolated worker environment with SharedArrayBuffer support'
		);
	}

	const maxBrowserAttempts = 1;
	const compileLogs: BufferedCompileLog[] = [];
	const emitCompileLog = (message: string, level: CompilerLogLevel = 'log') => {
		if (!request.log) {
			return;
		}
		if (level === 'warn') {
			console.warn(message);
			return;
		}
		if (level === 'error') {
			console.error(message);
			return;
		}
		if (level === 'debug') {
			console.debug(message);
			return;
		}
		console.log(message);
	};
	const recordPersistentCompileLog = (message: string, level: CompilerLogLevel = 'log') => {
		if (request.log) {
			compileLogs.push({
				level,
				message
			});
		}
		emitCompileLog(message, level);
	};
	const flushAttemptCompileLogs = (attemptCompileLogs: BufferedCompileLog[], emit = true) => {
		if (request.log) {
			compileLogs.push(...attemptCompileLogs);
		}
		if (!emit) {
			return;
		}
		for (const record of attemptCompileLogs) {
			emitCompileLog(record.message, record.level);
		}
	};
	let lastProgressPercent = 0;
	const emitCompileProgress = (
		stage: BrowserRustCompileStage,
		attempt: number,
		payload: Omit<BrowserRustCompileProgress, 'stage' | 'attempt' | 'maxAttempts' | 'percent'>
	) => {
		if (!request.onProgress) {
			return;
		}
		const safeTotal = Math.max(1, payload.total);
		const safeCompleted = Math.max(0, Math.min(payload.completed, safeTotal));
		let percent = lastProgressPercent;
		if (stage === 'done') {
			percent = 100;
		} else if (stage !== 'retry') {
			const [startPercent, endPercent] = PROGRESS_STAGE_RANGES[stage];
			if (
				payload.bytesCompleted !== undefined &&
				payload.bytesTotal !== undefined &&
				payload.bytesTotal > 0
			) {
				percent =
					startPercent +
					((endPercent - startPercent) *
						Math.max(0, Math.min(payload.bytesCompleted, payload.bytesTotal))) /
						payload.bytesTotal;
			} else {
				percent = startPercent + ((endPercent - startPercent) * safeCompleted) / safeTotal;
			}
			percent = Math.min(99, Math.max(lastProgressPercent, percent));
		}
		lastProgressPercent = percent;
		try {
			const delivery = deliveryBudget
				? readRuntimeAssetDeliveryBudget(deliveryBudget)
				: payload.delivery;
			request.onProgress({
				stage,
				attempt,
				maxAttempts: maxBrowserAttempts,
				completed: safeCompleted,
				total: safeTotal,
				percent,
				...(payload.message !== undefined ? { message: payload.message } : {}),
				...(payload.bytesCompleted !== undefined
					? { bytesCompleted: payload.bytesCompleted }
					: {}),
				...(payload.bytesTotal !== undefined ? { bytesTotal: payload.bytesTotal } : {}),
				...(delivery ? { delivery } : {})
			});
		} catch {}
	};
	const now = dependencies.now || (() => Date.now());
	const sleep =
		dependencies.sleep ||
		((milliseconds: number) =>
			new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
	const readCompileLogs = () => (request.log ? compileLogs.map((entry) => entry.message) : []);
	const readCompileLogRecords = () => (request.log ? [...compileLogs] : []);
	let activeWorkerCleanup: (() => void) | undefined;
	emitCompileProgress('manifest', 1, {
		completed: 0,
		total: 1,
		message: 'loading runtime manifest'
	});
	try {
		const fetchImpl = withRuntimeAssetPersistentCache(fetch, request.assetCache);
		const { manifest, targetConfig, versionedModuleBaseUrl, versionedRuntimeBaseUrl } =
			await loadBundledRuntimeContext(
				dependencies.loadManifest,
				request.targetTriple,
				dependencies.runtimeProfile,
				{
					fetchImpl,
					...(deliveryBudget ? { deliveryBudget } : {}),
					onManifestProgress(progress) {
						emitCompileProgress('manifest', 1, {
							completed: 0,
							total: 1,
							message: 'loading runtime manifest',
							bytesCompleted: progress.loaded,
							bytesTotal: progress.total ?? progress.loaded
						});
					}
				}
			);
		const rustcPath = selectRustcWasm(manifest.compiler);
		const privateCompiler =
			supportsCooperativeRustc() && rustcPath === manifest.compiler.privateRustcWasm;
		if (
			!privateCompiler &&
			(typeof SharedArrayBuffer !== 'function' || deliveryBudget?.schemaVersion === 2)
		) {
			return makeFailure(
				'this Rust runtime requires a shared-memory compiler; use a runtime with a private JSPI compiler on ordinary pages'
			);
		}
		let dwarfDebugDescriptorBase: Omit<DwarfDebugDescriptor, 'moduleSha256'> | null = null;
		if (debugMode === 'lldb') {
			if (!globalThis.crypto?.subtle) {
				throw new Error('wasm-rust LLDB artifacts require Web Crypto SHA-256 support');
			}
			const sourceDigest = await globalThis.crypto.subtle.digest(
				'SHA-256',
				new TextEncoder().encode(request.code)
			);
			if (!manifest.compilerProvenance) {
				throw new Error(
					'wasm-rust LLDB artifacts require pinned rustc and LLVM provenance in the runtime manifest'
				);
			}
			dwarfDebugDescriptorBase = {
				kind: 'dwarf',
				sourceRoot: '/workspace',
				files: [
					{
						path: '/workspace/main.rs',
						contentSha256: Array.from(new Uint8Array(sourceDigest), (byte) =>
							byte.toString(16).padStart(2, '0')
						).join('')
					}
				],
				compiler: { ...manifest.compilerProvenance }
			};
		}
		const integratedCompilerOutput = isIntegratedCompilerOutput(targetConfig.compile);
		const mirroredOutputName = integratedCompilerOutput
			? 'linked WebAssembly artifact'
			: 'LLVM bitcode';
		const outputFinalizationName = integratedCompilerOutput
			? 'integrated rustc output finalization'
			: 'llvm-wasm link';
		const compileTimeoutMs =
			request.extendedTimeout || request.prepare
				? Math.max(manifest.compiler.compileTimeoutMs, 120_000)
				: manifest.compiler.compileTimeoutMs;
		emitCompileProgress('manifest', 1, {
			completed: 1,
			total: 1,
			message: `loaded runtime manifest for ${targetConfig.targetTriple}`
		});
		recordPersistentCompileLog(
			`[wasm-rust] manifest loaded target=${targetConfig.targetTriple} timeout=${compileTimeoutMs}ms idle=${manifest.compiler.artifactIdleMs}ms memory=${manifest.compiler.rustcMemory.initialPages}/${manifest.compiler.rustcMemory.maximumPages}`
		);
		const helperThreadFailureGraceMs = Math.max(
			1_000,
			Math.min(4_000, manifest.compiler.artifactIdleMs * 2)
		);
		let lastFailure = makeFailure(`browser rustc failed before emitting ${mirroredOutputName}`);
		const {
			assetCache: _ignoredAssetCache,
			onProgress: _ignoredOnProgress,
			workerLimits: _ignoredWorkerLimits,
			assetDeliveryBudget: _ignoredAssetDeliveryBudget,
			...workerRequestBase
		} = request;
		const workerRequest = {
			...workerRequestBase,
			optimizationProfile,
			...(checkOnly ? { checkOnly: true } : {}),
			...(workerLimits ? { workerLimits } : {}),
			...(!privateCompiler && deliveryBudget ? { assetDeliveryBudget: deliveryBudget } : {})
		};

		for (let attempt = 1; attempt <= maxBrowserAttempts; attempt += 1) {
			const attemptCompileLogs: BufferedCompileLog[] = [];
			const recordAttemptCompileLog = (message: string, level: CompilerLogLevel = 'log') => {
				attemptCompileLogs.push({
					level,
					message
				});
			};
			const workerUrl = resolveVersionedAssetUrl(
				versionedModuleBaseUrl,
				'./compiler-worker.js'
			);
			const executableGraph = getVerifiedRuntimeExecutableGraphConfiguration();
			const worker = (
				dependencies.createWorker || ((url) => createModuleWorker(url) as WorkerLike)
			)(workerUrl);
			activeWorkerCleanup = () => worker.terminate();
			// Only the activated, receipt-verified topology gets a private module service.
			const rustcReceiptPath = `wasm-rust/runtime/${rustcPath}`;
			const moduleService = executableGraph
				? (dependencies.createRustcModuleService?.(
						manifest.assetReceipts?.[rustcReceiptPath]
					) ?? createRustcModuleService(manifest.assetReceipts?.[rustcReceiptPath]))
				: undefined;
			if (manifest.assetReceipts)
				registerRuntimeManifestAssetReceipts(versionedRuntimeBaseUrl, manifest);
			const assetCacheService =
				!privateCompiler &&
				request.assetCache &&
				manifest.assetReceipts &&
				typeof MessageChannel === 'function'
					? createRuntimeAssetCacheService(
							request.assetCache,
							isRegisteredRuntimeAssetCacheIdentity
						)
					: undefined;
			let stopped = false;
			const stopWorker = () => {
				if (stopped) return;
				stopped = true;
				moduleService?.close();
				assetCacheService?.close();
				worker.terminate();
			};
			activeWorkerCleanup = stopWorker;
			const threaded = privateCompiler
				? undefined
				: {
						sharedBitcodeBuffer: new SharedArrayBuffer(
							16 + (checkOnly ? 0 : manifest.compiler.workerSharedOutputBytes)
						),
						sharedWorkspaceBuffer: new SharedArrayBuffer(
							manifest.compiler.workerSharedWorkspaceBytes
						),
						sharedStatusBuffer: new SharedArrayBuffer(WORKER_STATUS_BUFFER_BYTES)
					};
			let privateOutput = new Uint8Array(0);
			const readOutput = () =>
				threaded
					? readMirroredBitcode(threaded.sharedBitcodeBuffer)
					: {
							length: privateOutput.length,
							bytes: privateOutput,
							writeSequence: 0,
							overflowed: false
						};
			const workerResult = new Promise<SettledCompileWorkerMessage>((resolve, reject) => {
				const handleMessage = (event: MessageEvent<CompileWorkerMessage>) => {
					if (event.data.type === 'log') {
						recordAttemptCompileLog(event.data.message);
						return;
					}
					if (event.data.type === 'progress') {
						emitCompileProgress(
							event.data.progress.stage,
							attempt,
							event.data.progress
						);
						return;
					}
					worker.removeEventListener('message', handleMessage);
					worker.removeEventListener('error', handleError);
					if (
						privateCompiler &&
						event.data.type === 'result' &&
						event.data.artifactBytes !== undefined
					) {
						const output = event.data.artifactBytes;
						if (
							!(output instanceof Uint8Array) ||
							output.byteLength > manifest.compiler.workerSharedOutputBytes ||
							event.data.exitCode !== 0
						) {
							reject(new Error('invalid private rustc output'));
							return;
						}
						privateOutput = output;
					}
					resolve(event.data);
				};
				const handleError = (event: ErrorEvent) => {
					worker.removeEventListener('message', handleMessage);
					worker.removeEventListener('error', handleError);
					reject(
						new Error(
							`${describeWorkerErrorEvent(event)} [worker=${workerUrl.toString()}]`
						)
					);
				};
				worker.addEventListener('message', handleMessage);
				worker.addEventListener('error', handleError);
			});

			const common = {
				compilerWorkerUrl: workerUrl.toString(),
				...(executableGraph
					? {
							executableGraphFingerprint: executableGraph.fingerprint,
							verifiedExecutableModuleUrls: executableGraph.moduleUrls
						}
					: {}),
				runtimeBaseUrl: versionedRuntimeBaseUrl.toString(),
				manifest,
				request: workerRequest
			};
			if (threaded) {
				worker.postMessage(
					{
						type: 'compile',
						...common,
						...threaded,
						...(assetCacheService ? { assetCachePort: assetCacheService.port } : {}),
						...(moduleService ? { rustcModulePort: moduleService.port } : {})
					} satisfies CompileWorkerRequest,
					[
						...(moduleService ? [moduleService.port] : []),
						...(assetCacheService ? [assetCacheService.port] : [])
					]
				);
			} else {
				// All deliveries use the coordinator's own cache and budget. Transfer only verified
				// file bytes and the compiled capability to the private compiler worker.
				void workerResult.catch(() => undefined);
				const delivery = {
					signal: AbortSignal.timeout(compileTimeoutMs),
					...(deliveryBudget ? { deliveryBudget } : {})
				};
				const loadBytes = () =>
					fetchRuntimeAssetBytes(
						resolveVersionedAssetUrl(versionedRuntimeBaseUrl, rustcPath),
						'rustc.wasm',
						fetchImpl,
						true,
						(progress) =>
							emitCompileProgress('fetch-rustc', attempt, {
								completed: 0,
								total: 1,
								bytesCompleted: progress.loaded,
								bytesTotal: progress.total ?? progress.loaded
							}),
						delivery
					);
				const module = moduleService
					? obtainRustcThroughPort(
							moduleService.port,
							loadBytes,
							Math.max(120_000, compileTimeoutMs)
						).then((result) => result.module)
					: loadBytes().then(compileOwnedRustcModule);
				const files = targetConfig.sysrootPack
					? loadRuntimePackEntries(
							versionedRuntimeBaseUrl.toString(),
							targetConfig.sysrootPack,
							fetchImpl,
							(progress) =>
								emitCompileProgress('fetch-sysroot', attempt, {
									completed: 0,
									total: 1,
									bytesCompleted: progress.loaded,
									bytesTotal: progress.total ?? progress.loaded
								}),
							delivery
						)
					: Promise.all(
							(targetConfig.sysrootFiles ?? []).map(async (file) => ({
								runtimePath: file.runtimePath,
								bytes: await fetchRuntimeAssetBytes(
									resolveVersionedAssetUrl(versionedRuntimeBaseUrl, file.asset),
									file.asset,
									fetchImpl,
									true,
									undefined,
									delivery
								)
							}))
						);
				const [rustcModule, entries] = await Promise.all([module, files]);
				const sysroot = entries.map(({ runtimePath, bytes }) => {
					validateRuntimeAssetBytes(runtimePath, bytes);
					return { runtimePath, buffer: bytes.slice().buffer };
				});
				worker.postMessage(
					{
						type: 'compile-private',
						...common,
						rustcModule,
						sysroot
					} satisfies PrivateCompileWorkerRequest,
					sysroot.map((file) => file.buffer)
				);
			}
			recordAttemptCompileLog(
				`[wasm-rust] compile worker started attempt=${attempt}/${maxBrowserAttempts}`
			);
			emitCompileProgress('await-bitcode', attempt, {
				completed: 0,
				total: 1,
				message: `waiting for mirrored ${mirroredOutputName} attempt ${attempt}/${maxBrowserAttempts}`
			});

			const deadline = now() + compileTimeoutMs;
			let lastSequence = 0;
			let lastSequenceChange = now();
			let settledMessage: SettledCompileWorkerMessage | null = null;
			let workerResultConsumed = false;
			let workerBootstrapError: Error | null = null;
			let attemptResult: BrowserRustCompilerResult | null = null;
			let pendingHelperThreadFailure: string | null = null;
			let pendingHelperThreadFailureObservedAt = 0;
			let deferredWorkerError: Extract<
				SettledCompileWorkerMessage,
				{ type: 'error' }
			> | null = null;

			while (!settledMessage && !workerBootstrapError && now() < deadline) {
				const raced = await Promise.race([
					...(!workerResultConsumed
						? [
								workerResult
									.then((message) => ({ type: 'message' as const, message }))
									.catch((error) => ({ type: 'worker-error' as const, error }))
							]
						: []),
					sleep(250).then(() => ({ type: 'tick' as const }))
				]);
				if (raced.type === 'message') {
					workerResultConsumed = true;
					if (checkOnly) {
						settledMessage = raced.message;
						break;
					}
					const mirrored = readOutput();
					if (raced.message.type === 'error') {
						const workerFailureKind = classifyRetryableFailureKind(
							[raced.message.message || '', raced.message.stderr || ''].join('\n')
						);
						const shouldDeferWorkerFailure =
							mirrored.length === 0 &&
							!mirrored.overflowed &&
							mirrored.writeSequence > 0 &&
							(raced.message.failureKind === 'helper-thread' ||
								workerFailureKind === 'helper-thread');
						if (shouldDeferWorkerFailure) {
							deferredWorkerError = raced.message;
							pendingHelperThreadFailure =
								raced.message.stderr ||
								raced.message.message ||
								pendingHelperThreadFailure;
							pendingHelperThreadFailureObservedAt = now();
							continue;
						}
					}
					settledMessage = raced.message;
					break;
				}
				if (raced.type === 'worker-error') {
					workerBootstrapError =
						raced.error instanceof Error ? raced.error : new Error(String(raced.error));
					break;
				}
				if (!threaded) continue;
				const mirrored = readOutput();
				const helperThreadFailure =
					threaded && readWorkerFailure(threaded.sharedStatusBuffer);
				if (helperThreadFailure && !pendingHelperThreadFailure) {
					pendingHelperThreadFailure = helperThreadFailure;
					pendingHelperThreadFailureObservedAt = now();
				}
				if (deferredWorkerError && mirrored.writeSequence !== lastSequence) {
					pendingHelperThreadFailureObservedAt = now();
				}
				if (mirrored.length === 0 && pendingHelperThreadFailure) {
					if (
						now() - pendingHelperThreadFailureObservedAt >=
						helperThreadFailureGraceMs
					) {
						if (deferredWorkerError) {
							settledMessage = deferredWorkerError;
							deferredWorkerError = null;
							break;
						}
						stopWorker();
						attemptResult = makeFailure(pendingHelperThreadFailure);
						break;
					}
					if (checkOnly) {
						const failure = threaded && readWorkerFailure(threaded.sharedStatusBuffer);
						if (failure) {
							attemptResult = makeFailure(failure);
							break;
						}
						continue;
					}
				} else if (mirrored.length > 0) {
					pendingHelperThreadFailure = null;
					pendingHelperThreadFailureObservedAt = 0;
					deferredWorkerError = null;
				}
				if (mirrored.writeSequence !== lastSequence) {
					lastSequence = mirrored.writeSequence;
					lastSequenceChange = now();
					recordAttemptCompileLog(
						`[wasm-rust] mirrored artifact updated seq=${mirrored.writeSequence} bytes=${mirrored.length} overflowed=${mirrored.overflowed}`
					);
					continue;
				}
				if (
					mirrored.length > 0 &&
					now() - lastSequenceChange >= manifest.compiler.artifactIdleMs
				) {
					stopWorker();
					if (mirrored.overflowed) {
						attemptResult = makeFailure(
							`wasm-rust mirrored output buffer overflowed before ${outputFinalizationName}`
						);
						break;
					}
					recordAttemptCompileLog(
						integratedCompilerOutput
							? '[wasm-rust] mirrored linked WebAssembly artifact settled; finalizing integrated rustc output'
							: '[wasm-rust] mirrored bitcode settled; linking through llvm-wasm'
					);
					emitCompileProgress('await-bitcode', attempt, {
						completed: 1,
						total: 1,
						message: `mirrored ${mirroredOutputName} ready`
					});
					emitCompileProgress('link', attempt, {
						completed: 0,
						total: 1,
						message: `running ${outputFinalizationName}`
					});
					let artifact: NonNullable<BrowserRustCompilerResult['artifact']>;
					try {
						artifact = await (dependencies.linkBitcode || linkBitcodeWithLlvmWasm)(
							mirrored.bytes,
							manifest,
							targetConfig,
							versionedRuntimeBaseUrl.toString(),
							{
								fetchImpl,
								onProgress: (progress) =>
									emitCompileProgress(progress.stage, attempt, progress),
								...(deliveryBudget ? { deliveryBudget } : {})
							}
						);
					} catch (error) {
						recordAttemptCompileLog(
							`[wasm-rust] ${outputFinalizationName} failed after mirrored output: ${error instanceof Error ? error.message : String(error)}`,
							'error'
						);
						attemptResult = makeFailure(
							`browser rustc emitted ${mirroredOutputName} but ${outputFinalizationName} failed: ${error instanceof Error ? error.message : String(error)}`
						);
						break;
					}
					if (dwarfDebugDescriptorBase) {
						if (!artifact.wasm) {
							throw new Error(
								'wasm-rust LLDB compilation completed without WebAssembly module bytes'
							);
						}
						const moduleDigest = await globalThis.crypto.subtle.digest(
							'SHA-256',
							new Uint8Array(artifact.wasm)
						);
						artifact.debug = {
							...dwarfDebugDescriptorBase,
							moduleSha256: Array.from(new Uint8Array(moduleDigest), (byte) =>
								byte.toString(16).padStart(2, '0')
							).join('')
						};
					}
					flushAttemptCompileLogs(attemptCompileLogs);
					emitCompileProgress('done', attempt, {
						completed: 1,
						total: 1,
						message: 'compile artifact ready'
					});
					return attachCompileLogs(
						{
							success: true,
							artifact
						},
						readCompileLogs(),
						readCompileLogRecords()
					);
				}
			}

			if (checkOnly) {
				stopWorker();
				flushAttemptCompileLogs(attemptCompileLogs);
				const result: BrowserRustCheckResult =
					settledMessage?.type === 'result'
						? {
								success: settledMessage.exitCode === 0,
								stdout: settledMessage.stdout,
								stderr: settledMessage.stderr,
								...(settledMessage.diagnostics
									? { diagnostics: settledMessage.diagnostics }
									: {})
							}
						: {
								success: false,
								...(settledMessage?.stdout !== undefined
									? { stdout: settledMessage.stdout }
									: {}),
								...(settledMessage?.diagnostics
									? { diagnostics: settledMessage.diagnostics }
									: {}),
								stderr:
									attemptResult?.stderr ||
									workerBootstrapError?.message ||
									(settledMessage?.type === 'error'
										? settledMessage.stderr || settledMessage.message
										: 'browser rustc metadata check timed out')
							};
				emitCompileProgress('done', attempt, {
					completed: 1,
					total: 1,
					message: 'metadata check finished'
				});
				return attachCompileLogs(result, readCompileLogs(), readCompileLogRecords());
			}

			if (!attemptResult && workerBootstrapError) {
				stopWorker();
				recordAttemptCompileLog(
					`[wasm-rust] compile worker bootstrap failed ${workerBootstrapError.message}`,
					'debug'
				);
				attemptResult = makeFailure(workerBootstrapError.message);
			}

			if (!attemptResult && !settledMessage) {
				stopWorker();
				const mirrored = readOutput();
				if (mirrored.length > 0 && !mirrored.overflowed) {
					recordAttemptCompileLog(
						`[wasm-rust] compile timeout reached after mirrored ${mirroredOutputName} appeared; proceeding to ${outputFinalizationName}`,
						'debug'
					);
					emitCompileProgress('await-bitcode', attempt, {
						completed: 1,
						total: 1,
						message: `mirrored ${mirroredOutputName} ready after timeout`
					});
					emitCompileProgress('link', attempt, {
						completed: 0,
						total: 1,
						message: `running ${outputFinalizationName}`
					});
					let artifact: NonNullable<BrowserRustCompilerResult['artifact']>;
					try {
						artifact = await (dependencies.linkBitcode || linkBitcodeWithLlvmWasm)(
							mirrored.bytes,
							manifest,
							targetConfig,
							versionedRuntimeBaseUrl.toString(),
							{
								onProgress: (progress) =>
									emitCompileProgress(progress.stage, attempt, progress),
								...(deliveryBudget ? { deliveryBudget } : {})
							}
						);
					} catch (error) {
						recordAttemptCompileLog(
							`[wasm-rust] ${outputFinalizationName} failed after timeout fallback: ${error instanceof Error ? error.message : String(error)}`,
							'error'
						);
						attemptResult = makeFailure(
							`browser rustc emitted ${mirroredOutputName} but ${outputFinalizationName} failed: ${error instanceof Error ? error.message : String(error)}`
						);
						break;
					}
					if (dwarfDebugDescriptorBase) {
						if (!artifact.wasm) {
							throw new Error(
								'wasm-rust LLDB compilation completed without WebAssembly module bytes'
							);
						}
						const moduleDigest = await globalThis.crypto.subtle.digest(
							'SHA-256',
							new Uint8Array(artifact.wasm)
						);
						artifact.debug = {
							...dwarfDebugDescriptorBase,
							moduleSha256: Array.from(new Uint8Array(moduleDigest), (byte) =>
								byte.toString(16).padStart(2, '0')
							).join('')
						};
					}
					flushAttemptCompileLogs(attemptCompileLogs);
					emitCompileProgress('done', attempt, {
						completed: 1,
						total: 1,
						message: 'compile artifact ready'
					});
					return attachCompileLogs(
						{
							success: true,
							artifact
						},
						readCompileLogs(),
						readCompileLogRecords()
					);
				}
				if (mirrored.overflowed) {
					attemptResult = makeFailure(
						`wasm-rust mirrored output buffer overflowed before ${outputFinalizationName}`
					);
				} else {
					recordAttemptCompileLog(
						`[wasm-rust] compile timed out before mirrored ${mirroredOutputName} appeared`,
						'debug'
					);
					attemptResult = makeFailure(
						`browser rustc timed out before producing ${mirroredOutputName}`
					);
				}
			}

			if (!attemptResult && settledMessage) {
				stopWorker();
				const mirrored = readOutput();
				if (settledMessage.type === 'error') {
					if (mirrored.length > 0 && !mirrored.overflowed) {
						recordAttemptCompileLog(
							`[wasm-rust] worker errored with mirrored ${mirroredOutputName} present; proceeding to ${outputFinalizationName}`
						);
						emitCompileProgress('await-bitcode', attempt, {
							completed: 1,
							total: 1,
							message: `mirrored ${mirroredOutputName} ready after worker error`
						});
						emitCompileProgress('link', attempt, {
							completed: 0,
							total: 1,
							message: `running ${outputFinalizationName}`
						});
						try {
							const artifact = await (
								dependencies.linkBitcode || linkBitcodeWithLlvmWasm
							)(
								mirrored.bytes,
								manifest,
								targetConfig,
								versionedRuntimeBaseUrl.toString(),
								{
									onProgress: (progress) =>
										emitCompileProgress(progress.stage, attempt, progress),
									...(deliveryBudget ? { deliveryBudget } : {})
								}
							);
							if (dwarfDebugDescriptorBase) {
								if (!artifact.wasm) {
									throw new Error(
										'wasm-rust LLDB compilation completed without WebAssembly module bytes'
									);
								}
								const moduleDigest = await globalThis.crypto.subtle.digest(
									'SHA-256',
									new Uint8Array(artifact.wasm)
								);
								artifact.debug = {
									...dwarfDebugDescriptorBase,
									moduleSha256: Array.from(new Uint8Array(moduleDigest), (byte) =>
										byte.toString(16).padStart(2, '0')
									).join('')
								};
							}
							flushAttemptCompileLogs(attemptCompileLogs);
							emitCompileProgress('done', attempt, {
								completed: 1,
								total: 1,
								message: 'compile artifact ready'
							});
							return attachCompileLogs(
								{
									success: true,
									artifact,
									...(settledMessage.stdout !== undefined
										? { stdout: settledMessage.stdout }
										: {}),
									...(settledMessage.diagnostics
										? { diagnostics: settledMessage.diagnostics }
										: {})
								},
								readCompileLogs(),
								readCompileLogRecords()
							);
						} catch (error) {
							recordAttemptCompileLog(
								`[wasm-rust] ${outputFinalizationName} failed after worker error: ${error instanceof Error ? error.message : String(error)}`,
								'error'
							);
							attemptResult = makeFailure(
								`browser rustc emitted ${mirroredOutputName} but ${outputFinalizationName} failed: ${error instanceof Error ? error.message : String(error)}`,
								settledMessage.diagnostics,
								settledMessage.stdout
							);
						}
					} else if (mirrored.overflowed) {
						attemptResult = makeFailure(
							`wasm-rust mirrored output buffer overflowed before ${outputFinalizationName}`,
							undefined,
							settledMessage.stdout
						);
					} else {
						attemptResult = makeFailure(
							settledMessage.stderr || settledMessage.message,
							settledMessage.diagnostics,
							settledMessage.stdout
						);
					}
				} else if (mirrored.length > 0 && !mirrored.overflowed) {
					recordAttemptCompileLog(
						integratedCompilerOutput
							? '[wasm-rust] worker settled with mirrored linked WebAssembly artifact; finalizing integrated rustc output'
							: '[wasm-rust] worker settled with mirrored bitcode; linking through llvm-wasm'
					);
					emitCompileProgress('await-bitcode', attempt, {
						completed: 1,
						total: 1,
						message: `mirrored ${mirroredOutputName} ready after worker exit`
					});
					emitCompileProgress('link', attempt, {
						completed: 0,
						total: 1,
						message: `running ${outputFinalizationName}`
					});
					let artifact: NonNullable<BrowserRustCompilerResult['artifact']> | null = null;
					try {
						artifact = await (dependencies.linkBitcode || linkBitcodeWithLlvmWasm)(
							mirrored.bytes,
							manifest,
							targetConfig,
							versionedRuntimeBaseUrl.toString(),
							{
								onProgress: (progress) =>
									emitCompileProgress(progress.stage, attempt, progress),
								...(deliveryBudget ? { deliveryBudget } : {})
							}
						);
					} catch (error) {
						recordAttemptCompileLog(
							`[wasm-rust] ${outputFinalizationName} failed after worker settled: ${error instanceof Error ? error.message : String(error)}`,
							'error'
						);
						attemptResult = makeFailure(
							`browser rustc emitted ${mirroredOutputName} but ${outputFinalizationName} failed: ${error instanceof Error ? error.message : String(error)}`,
							settledMessage.diagnostics,
							settledMessage.stdout
						);
					}
					if (!attemptResult) {
						if (!artifact) {
							attemptResult = makeFailure(
								`browser rustc emitted ${mirroredOutputName} but ${outputFinalizationName} returned no wasm artifact`,
								settledMessage.diagnostics,
								settledMessage.stdout
							);
							continue;
						}
						if (dwarfDebugDescriptorBase) {
							if (!artifact.wasm) {
								throw new Error(
									'wasm-rust LLDB compilation completed without WebAssembly module bytes'
								);
							}
							const moduleDigest = await globalThis.crypto.subtle.digest(
								'SHA-256',
								new Uint8Array(artifact.wasm)
							);
							artifact.debug = {
								...dwarfDebugDescriptorBase,
								moduleSha256: Array.from(new Uint8Array(moduleDigest), (byte) =>
									byte.toString(16).padStart(2, '0')
								).join('')
							};
						}
						flushAttemptCompileLogs(attemptCompileLogs);
						emitCompileProgress('done', attempt, {
							completed: 1,
							total: 1,
							message: 'compile artifact ready'
						});
						return attachCompileLogs(
							{
								success: true,
								artifact,
								...(settledMessage.stdout !== undefined
									? { stdout: settledMessage.stdout }
									: {}),
								...(settledMessage.diagnostics
									? { diagnostics: settledMessage.diagnostics }
									: {})
							},
							readCompileLogs(),
							readCompileLogRecords()
						);
					}
				} else if (mirrored.overflowed) {
					attemptResult = makeFailure(
						`wasm-rust mirrored output buffer overflowed before ${outputFinalizationName}`,
						undefined,
						settledMessage.stdout
					);
				} else {
					attemptResult = makeFailure(
						settledMessage.stderr ||
							`browser rustc failed before emitting ${mirroredOutputName}`,
						settledMessage.diagnostics,
						settledMessage.stdout
					);
				}
			}

			if (!attemptResult) {
				attemptResult = makeFailure(
					`browser rustc failed before emitting ${mirroredOutputName}`
				);
			}

			lastFailure = attemptResult;
			flushAttemptCompileLogs(attemptCompileLogs);
			return attachCompileLogs(attemptResult, readCompileLogs(), readCompileLogRecords());
		}

		return attachCompileLogs(lastFailure, readCompileLogs(), readCompileLogRecords());
	} catch (error) {
		return makeFailure(error instanceof Error ? error.message : String(error));
	} finally {
		activeWorkerCleanup?.();
	}
}

export function compileRust(
	request: BrowserRustCompileRequest,
	dependencies: CompileRustDependencies = {}
) {
	return runRustCompiler(request, dependencies);
}

export async function checkRust(
	request: BrowserRustCheckRequest,
	dependencies: CompileRustDependencies = {}
): Promise<BrowserRustCheckResult> {
	// No debug artifact or code-generation profile can turn this into a link operation.
	const { artifact: _artifact, ...result } = await runRustCompiler(
		{ ...request, debugMode: 'none', optimizationProfile: 'interactive' },
		dependencies,
		true
	);
	return result;
}
