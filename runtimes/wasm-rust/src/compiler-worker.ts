import { createPrivateCompilerBuffer } from './shared-workspace.js';
import { runCooperativeRustc } from './cooperative-rustc.js';
import { resolveVersionedAssetUrl } from './asset-url.js';
import { obtainRustcThroughPort } from './rustc-module-service.js';
import { compileOwnedRustcModule } from './rustc-module.js';
import type { CompilerDiagnostic } from './types.js';
import type {
	CompileWorkerMessage,
	CompileWorkerRequest,
	PrivateCompileWorkerRequest,
	RustcThreadPoolInitRequest,
	RustcThreadWorkerLogMessage,
	SharedRuntimeAssetFile
} from './worker-protocol.js';
import { createModuleWorker } from './module-worker.js';
import { classifyRetryableFailureKind } from './retryable-failure-kind.js';
import {
	resolveBrowserRustDebugMode,
	resolveBrowserRustThreadPoolSize,
	resolveBrowserRustWorkerLimits
} from './compiler-support.js';
import {
	configureVerifiedRuntimeExecutableModuleUrls,
	isIntegratedCompilerOutput,
	registerRuntimeManifestAssetReceipts,
	resolveTargetManifest
} from './runtime-manifest.js';
import {
	buildPreopenedDirectories,
	instantiateRustcInstance,
	validateRuntimeAssetBytes,
	readMirroredBitcode
} from './rustc-runtime.js';
import { dispatchThreadPoolSlotAndWait, reserveIdleThreadPoolSlot } from './thread-startup.js';
import {
	createBudgetedThreadWorker,
	createThreadWorkerBudgetBuffer
} from './thread-worker-budget.js';
import { fetchRuntimeAssetBytes } from './runtime-asset.js';
import { createRuntimeAssetCacheClient } from './runtime-asset-cache-service.js';
import { withRuntimeAssetPersistentCache } from './runtime-asset-cache.js';
import { loadRuntimePackEntries } from './runtime-asset-store.js';
import {
	assertRuntimeAssetDeliveryBudgetAvailable,
	readRuntimeAssetDeliveryBudget,
	snapshotRuntimeAssetDeliveryBudget
} from './runtime-delivery-budget.js';

export { validateRuntimeAssetBytes } from './rustc-runtime.js';

export { fetchRuntimeAssetBytes };

export function buildRustcArguments(
	request: CompileWorkerRequest['request'],
	manifest: CompileWorkerRequest['manifest'],
	privateCompiler = false
) {
	const edition = request.edition || '2024';
	const debugMode = resolveBrowserRustDebugMode(request);
	const target = resolveTargetManifest(manifest, request.targetTriple);
	const integratedOutput = isIntegratedCompilerOutput(target.compile);
	const optLevel =
		request.checkOnly || debugMode !== 'none'
			? '0'
			: { interactive: '0', speed: '2', size: 's' }[
					request.optimizationProfile || 'interactive'
				];
	return [
		'rustc',
		'-Zthreads=1',
		'-Zcodegen-backend=llvm',
		...(edition === '2024' ? ['-Zunstable-options'] : []),
		'/work/main.rs',
		'--sysroot',
		'/sysroot',
		'--target',
		target.targetTriple,
		'--crate-type',
		request.crateType || 'bin',
		'--edition',
		edition,
		'-Cpanic=abort',
		'-Ccodegen-units=1',
		`-Copt-level=${optLevel}`,
		'-Coverflow-checks=yes',
		'-Cdebug-assertions=yes',
		...(debugMode === 'lldb'
			? ['-Cdebuginfo=2', '-Cstrip=none', '--remap-path-prefix=/work=/workspace']
			: []),
		...(request.checkOnly
			? ['--emit=metadata', '--error-format=json']
			: integratedOutput
				? ['--emit=link', ...(privateCompiler ? ['-Clink-arg=--threads=1'] : [])]
				: ['-Cno-prepopulate-passes', '-Csave-temps', '--emit=obj']),
		'-o',
		request.checkOnly
			? '/work/check.rmeta'
			: integratedOutput
				? '/work/main.wasm'
				: '/work/main.o'
	];
}

/** Decode rustc's own JSON diagnostics; non-diagnostic stderr remains available to the host. */
export function parseRustcCheckDiagnostics(stderr: string): CompilerDiagnostic[] {
	const diagnostics: CompilerDiagnostic[] = [];
	for (const line of stderr.split('\n')) {
		let record;
		try {
			record = JSON.parse(line);
		} catch {
			continue;
		}
		if (
			record?.$message_type !== 'diagnostic' ||
			typeof record.message !== 'string' ||
			!['error', 'warning'].includes(record.level)
		)
			continue;
		const spans = Array.isArray(record.spans) ? record.spans : [];
		const span = spans.find((candidate: any) => candidate?.is_primary) || spans[0];
		// rustc's final "aborting due to ..." summary has no location and duplicates the errors.
		if (!span && /^aborting due to \d+ previous error/u.test(record.message)) continue;
		diagnostics.push({
			lineNumber: Math.max(1, Number(span?.line_start) || 1),
			columnNumber: Math.max(1, Number(span?.column_start) || 1),
			severity: record.level,
			message: record.message
		});
	}
	return diagnostics;
}

function emitCompileWorkerLog(
	request: CompileWorkerRequest | PrivateCompileWorkerRequest,
	message: string
) {
	if (!request.request.log) {
		return;
	}
	postMessage({
		type: 'log',
		message
	} satisfies CompileWorkerMessage);
}

function emitCompileWorkerProgress(
	request: CompileWorkerRequest | PrivateCompileWorkerRequest,
	progress: Extract<CompileWorkerMessage, { type: 'progress' }>['progress']
) {
	const delivery = request.request.assetDeliveryBudget
		? readRuntimeAssetDeliveryBudget(request.request.assetDeliveryBudget)
		: undefined;
	postMessage({
		type: 'progress',
		progress: delivery ? { ...progress, delivery } : progress
	} satisfies CompileWorkerMessage);
}

async function compileRustInWorker(
	request: CompileWorkerRequest | PrivateCompileWorkerRequest,
	fetchImpl: typeof fetch = fetch
) {
	let actualWorkerUrl: string;
	try {
		actualWorkerUrl = new URL(globalThis.location.href).href;
	} catch (cause) {
		throw new Error('wasm-rust compiler worker location is unavailable', { cause });
	}
	if (new URL(request.compilerWorkerUrl).href !== actualWorkerUrl) {
		throw new Error('wasm-rust compiler worker URL does not match its activated topology');
	}
	if (
		(request.executableGraphFingerprint === undefined) !==
		(request.verifiedExecutableModuleUrls === undefined)
	) {
		throw new Error('wasm-rust compiler worker executable graph configuration is incomplete');
	}
	if (
		request.executableGraphFingerprint !== undefined &&
		request.verifiedExecutableModuleUrls !== undefined
	) {
		configureVerifiedRuntimeExecutableModuleUrls(
			request.verifiedExecutableModuleUrls,
			request.executableGraphFingerprint
		);
	}
	if (request.manifest.assetReceipts) {
		registerRuntimeManifestAssetReceipts(request.runtimeBaseUrl, request.manifest);
	}
	if (request.type === 'compile-private') {
		const compiler = request.manifest.compiler;
		const outputBuffer = createPrivateCompilerBuffer(
			16 + (request.request.checkOnly ? 0 : compiler.workerSharedOutputBytes)
		);
		const { fds, stdout, stderr } = await buildPreopenedDirectories(
			request.manifest,
			request.sysroot,
			request.request.code,
			outputBuffer,
			createPrivateCompilerBuffer(compiler.workerSharedWorkspaceBytes)
		);
		emitCompileWorkerProgress(request, {
			stage: 'rustc-main',
			completed: 0,
			total: 1,
			message: 'running private rustc'
		});
		const memory = new WebAssembly.Memory({
			initial: Math.min(256, compiler.rustcMemory.initialPages),
			maximum: compiler.rustcMemory.maximumPages
		});
		let exitCode: number;
		try {
			exitCode = await runCooperativeRustc(
				request.rustcModule,
				memory,
				buildRustcArguments(request.request, request.manifest, true),
				fds,
				resolveBrowserRustThreadPoolSize(
					resolveBrowserRustWorkerLimits(request.request.workerLimits)
				)
			);
		} catch (error) {
			const stderrText = stderr.getText();
			const message = error instanceof Error ? error.message : String(error);
			// This rustc aborts after printing JSON diagnostics for rejected metadata.
			postMessage({
				type: 'error',
				message,
				stderr: [stderrText, message].filter(Boolean).join('\n'),
				stdout: stdout.getText(),
				...(request.request.checkOnly
					? { diagnostics: parseRustcCheckDiagnostics(stderrText) }
					: {})
			} satisfies CompileWorkerMessage);
			return;
		}
		const stderrText = stderr.getText();
		const output = readMirroredBitcode(outputBuffer);
		if (output.overflowed)
			throw new Error('rustc output exceeds the configured artifact buffer');
		const artifactBytes =
			!request.request.checkOnly && exitCode === 0 ? output.bytes : undefined;
		postMessage(
			{
				type: 'result',
				exitCode,
				stdout: stdout.getText(),
				stderr: stderrText,
				...(request.request.checkOnly
					? { diagnostics: parseRustcCheckDiagnostics(stderrText) }
					: {}),
				...(artifactBytes ? { artifactBytes } : {})
			} satisfies CompileWorkerMessage,
			{ transfer: artifactBytes ? [artifactBytes.buffer] : [] }
		);
		return;
	}
	const deliveryBudget = request.request.assetDeliveryBudget
		? snapshotRuntimeAssetDeliveryBudget(request.request.assetDeliveryBudget)
		: undefined;
	if (deliveryBudget) assertRuntimeAssetDeliveryBudgetAvailable(deliveryBudget);
	const deliveryOptions = deliveryBudget ? { deliveryBudget } : {};
	const target = resolveTargetManifest(request.manifest, request.request.targetTriple);
	const workerLimits = resolveBrowserRustWorkerLimits(request.request.workerLimits);
	const threadPoolSize = resolveBrowserRustThreadPoolSize(workerLimits);
	const threadWorkerBudgetBuffer = workerLimits
		? createThreadWorkerBudgetBuffer(workerLimits.maxThreads)
		: undefined;
	emitCompileWorkerLog(
		request,
		`[wasm-rust:compiler-worker] start target=${target.targetTriple} timeout=${request.manifest.compiler.compileTimeoutMs}ms`
	);
	const rustcUrl = resolveVersionedAssetUrl(
		request.runtimeBaseUrl,
		request.manifest.compiler.rustcWasm
	);
	const sysrootPack = target.sysrootPack;
	const sysrootAssetTotal = sysrootPack?.fileCount || target.sysrootFiles?.length || 0;
	const packedSysrootEntriesPromise = sysrootPack
		? loadRuntimePackEntries(
				request.runtimeBaseUrl,
				sysrootPack,
				fetchImpl,
				(progress) =>
					emitCompileWorkerProgress(request, {
						stage: 'fetch-sysroot',
						completed: 0,
						total: sysrootAssetTotal,
						message: `fetching ${sysrootAssetTotal} sysroot assets from pack`,
						bytesCompleted: progress.loaded,
						bytesTotal: progress.total ?? sysrootPack.totalBytes
					}),
				deliveryOptions
			)
		: null;
	const loadRustcBytes = async () => {
		emitCompileWorkerProgress(request, {
			stage: 'fetch-rustc',
			completed: 0,
			total: 1,
			message: 'fetching rustc.wasm'
		});
		const rustcBytes = await fetchRuntimeAssetBytes(
			rustcUrl,
			'rustc.wasm',
			fetchImpl,
			true,
			(progress) =>
				emitCompileWorkerProgress(request, {
					stage: 'fetch-rustc',
					completed: 0,
					total: 1,
					message: 'fetching rustc.wasm',
					bytesCompleted: progress.loaded,
					bytesTotal: progress.total ?? progress.loaded
				}),
			deliveryOptions
		);
		emitCompileWorkerLog(
			request,
			`[wasm-rust:compiler-worker] rustc.wasm fetched bytes=${rustcBytes.byteLength}`
		);
		emitCompileWorkerProgress(request, {
			stage: 'fetch-rustc',
			completed: 1,
			total: 1,
			message: 'rustc.wasm ready',
			bytesCompleted: rustcBytes.byteLength,
			bytesTotal: rustcBytes.byteLength
		});
		return rustcBytes;
	};
	// With a module service, ask for the retained compiled rustc first: a warm compile then skips
	// reading, verifying, copying and transferring the 75 MB compiler from storage.
	const rustcModulePromise = request.rustcModulePort
		? obtainRustcThroughPort(
				request.rustcModulePort,
				loadRustcBytes,
				Math.max(120_000, request.manifest.compiler.compileTimeoutMs)
			).then(({ module, reused }) => {
				if (reused) {
					emitCompileWorkerLog(
						request,
						'[wasm-rust:compiler-worker] reused the retained rustc module'
					);
					emitCompileWorkerProgress(request, {
						stage: 'fetch-rustc',
						completed: 1,
						total: 1,
						message: 'rustc.wasm module reused'
					});
				}
				return module;
			})
		: loadRustcBytes().then(compileOwnedRustcModule);
	void rustcModulePromise.catch(() => undefined);
	let fetchedSysrootFiles = 0;
	let fetchedSysrootBytes = 0;
	let rustcModule: WebAssembly.Module;
	let sysrootAssets: SharedRuntimeAssetFile[];
	if (target.sysrootPack) {
		emitCompileWorkerProgress(request, {
			stage: 'fetch-sysroot',
			completed: 0,
			total: sysrootAssetTotal,
			message: `fetching ${sysrootAssetTotal} sysroot assets from pack`,
			bytesTotal: target.sysrootPack.totalBytes
		});
		const [compiledRustcModule, packedEntries] = await Promise.all([
			rustcModulePromise,
			packedSysrootEntriesPromise!
		]);
		rustcModule = compiledRustcModule;
		sysrootAssets = packedEntries.map((entry) => {
			validateRuntimeAssetBytes(entry.runtimePath, entry.bytes);
			const sharedBuffer = new SharedArrayBuffer(entry.bytes.byteLength);
			new Uint8Array(sharedBuffer).set(entry.bytes);
			fetchedSysrootFiles += 1;
			fetchedSysrootBytes += entry.bytes.byteLength;
			emitCompileWorkerProgress(request, {
				stage: 'fetch-sysroot',
				completed: fetchedSysrootFiles,
				total: sysrootAssetTotal,
				message: `fetched sysroot asset ${entry.runtimePath}`,
				bytesCompleted: fetchedSysrootBytes,
				...(target.sysrootPack ? { bytesTotal: target.sysrootPack.totalBytes } : {})
			});
			if (
				request.request.log &&
				(fetchedSysrootFiles === 1 ||
					fetchedSysrootFiles === sysrootAssetTotal ||
					fetchedSysrootFiles % 100 === 0)
			) {
				emitCompileWorkerLog(
					request,
					`[wasm-rust:compiler-worker] sysroot fetched ${fetchedSysrootFiles}/${sysrootAssetTotal} from pack`
				);
			}
			return {
				runtimePath: entry.runtimePath,
				buffer: sharedBuffer
			};
		});
	} else if (target.sysrootFiles) {
		emitCompileWorkerProgress(request, {
			stage: 'fetch-sysroot',
			completed: 0,
			total: sysrootAssetTotal,
			message: `fetching ${sysrootAssetTotal} sysroot assets`
		});
		sysrootAssets = await Promise.all(
			target.sysrootFiles.map(async (entry) => {
				const assetUrl = resolveVersionedAssetUrl(request.runtimeBaseUrl, entry.asset);
				const bytes = await fetchRuntimeAssetBytes(
					assetUrl,
					`wasm-rust sysroot asset ${entry.asset}`,
					fetchImpl,
					true,
					(progress) =>
						emitCompileWorkerProgress(request, {
							stage: 'fetch-sysroot',
							completed: fetchedSysrootFiles,
							total: sysrootAssetTotal,
							message: `fetching sysroot asset ${entry.runtimePath}`,
							bytesCompleted: fetchedSysrootBytes + progress.loaded,
							bytesTotal: fetchedSysrootBytes + (progress.total ?? progress.loaded)
						}),
					deliveryOptions
				);
				validateRuntimeAssetBytes(entry.asset, bytes);
				const sharedBuffer = new SharedArrayBuffer(bytes.byteLength);
				new Uint8Array(sharedBuffer).set(bytes);
				fetchedSysrootFiles += 1;
				fetchedSysrootBytes += bytes.byteLength;
				emitCompileWorkerProgress(request, {
					stage: 'fetch-sysroot',
					completed: fetchedSysrootFiles,
					total: sysrootAssetTotal,
					message: `fetched sysroot asset ${entry.runtimePath}`,
					bytesCompleted: fetchedSysrootBytes
				});
				if (
					request.request.log &&
					(fetchedSysrootFiles === 1 ||
						fetchedSysrootFiles === sysrootAssetTotal ||
						fetchedSysrootFiles % 100 === 0)
				) {
					emitCompileWorkerLog(
						request,
						`[wasm-rust:compiler-worker] sysroot fetched ${fetchedSysrootFiles}/${sysrootAssetTotal}`
					);
				}
				return {
					runtimePath: entry.runtimePath,
					buffer: sharedBuffer
				};
			})
		);
		rustcModule = await rustcModulePromise;
	} else {
		throw new Error(`missing sysroot assets for target ${target.targetTriple}`);
	}
	const memory = new WebAssembly.Memory({
		initial: request.manifest.compiler.rustcMemory.initialPages,
		maximum: request.manifest.compiler.rustcMemory.maximumPages,
		shared: true
	});
	emitCompileWorkerLog(
		request,
		`[wasm-rust:compiler-worker] shared memory created initial=${request.manifest.compiler.rustcMemory.initialPages} max=${request.manifest.compiler.rustcMemory.maximumPages}`
	);
	emitCompileWorkerProgress(request, {
		stage: 'prepare-fs',
		completed: 0,
		total: 1,
		message: 'preparing in-memory filesystem'
	});
	const { fds, stdout, stderr } = await buildPreopenedDirectories(
		request.manifest,
		sysrootAssets,
		request.request.code,
		request.sharedBitcodeBuffer,
		request.sharedWorkspaceBuffer
	);
	emitCompileWorkerLog(request, '[wasm-rust:compiler-worker] preopened directories ready');
	emitCompileWorkerProgress(request, {
		stage: 'prepare-fs',
		completed: 1,
		total: 1,
		message: 'in-memory filesystem ready'
	});
	const args = buildRustcArguments(request.request, request.manifest);
	const threadCounter = new Int32Array(new SharedArrayBuffer(4));
	const slotBuffers = Array.from({ length: threadPoolSize }, () => new SharedArrayBuffer(16));
	let initializedThreadPoolSlots = 0;
	let reportedThreadFailure = false;
	const reportThreadFailure = (message: string) => {
		if (reportedThreadFailure) return;
		reportedThreadFailure = true;
		postMessage({
			type: 'error',
			message,
			failureKind: 'helper-thread'
		} satisfies CompileWorkerMessage);
	};
	emitCompileWorkerProgress(request, {
		stage: 'init-thread-pool',
		completed: 0,
		total: threadPoolSize,
		message: `initializing ${threadPoolSize} helper threads`
	});
	const threadPool = await Promise.all(
		slotBuffers.map(async (slotBuffer, slotIndex) => {
			const slotState = new Int32Array(slotBuffer);
			Atomics.store(slotState, 0, -3);
			const threadWorkerUrl = resolveVersionedAssetUrl(
				import.meta.url,
				'./rustc-thread-worker.js'
			);
			const reservation = createBudgetedThreadWorker(threadWorkerBudgetBuffer, () =>
				createModuleWorker(threadWorkerUrl)
			);
			const worker = reservation.worker;
			worker.addEventListener(
				'message',
				(event: MessageEvent<RustcThreadWorkerLogMessage>) => {
					if (event.data?.type !== 'thread-log') {
						return;
					}
					if (event.data.phase === 'pool-error' || event.data.phase === 'error') {
						if (request.request.log) {
							emitCompileWorkerLog(
								request,
								`[wasm-rust:compiler-worker] thread=${event.data.threadId} phase=${event.data.phase}${event.data.detail ? ` detail=${event.data.detail}` : ''}`
							);
						}
						reportThreadFailure(
							event.data.detail ||
								`rustc browser helper thread ${event.data.threadId} failed`
						);
						return;
					}
					if (!request.request.log) {
						return;
					}
					emitCompileWorkerLog(
						request,
						`[wasm-rust:compiler-worker] thread=${event.data.threadId} phase=${event.data.phase}${event.data.detail ? ` detail=${event.data.detail}` : ''}`
					);
				}
			);
			worker.addEventListener('error', (event) => {
				emitCompileWorkerLog(
					request,
					`[wasm-rust:compiler-worker] pool=${slotIndex} worker error ${event.message}`
				);
				reportThreadFailure(event.message || `rustc thread pool slot ${slotIndex} failed`);
				Atomics.store(slotState, 0, -1);
				Atomics.notify(slotState, 0);
			});
			worker.addEventListener('messageerror', () => {
				emitCompileWorkerLog(
					request,
					`[wasm-rust:compiler-worker] pool=${slotIndex} worker messageerror during startup`
				);
				reportThreadFailure(
					`rustc thread pool slot ${slotIndex} messageerror during startup`
				);
				Atomics.store(slotState, 0, -1);
				Atomics.notify(slotState, 0);
			});
			try {
				worker.postMessage({
					type: 'thread-pool-init',
					rustcThreadWorkerUrl: threadWorkerUrl.toString(),
					runtimeBaseUrl: request.runtimeBaseUrl,
					manifest: request.manifest,
					sourceCode: request.request.code,
					log: Boolean(request.request.log),
					sharedBitcodeBuffer: request.sharedBitcodeBuffer,
					sharedWorkspaceBuffer: request.sharedWorkspaceBuffer,
					sharedStatusBuffer: request.sharedStatusBuffer,
					threadCounterBuffer: threadCounter.buffer as SharedArrayBuffer,
					sysrootAssets,
					rustcModule,
					memory,
					args,
					slotIndex,
					slotBuffer,
					poolBuffers: slotBuffers,
					...(threadWorkerBudgetBuffer ? { threadWorkerBudgetBuffer } : {})
				} satisfies RustcThreadPoolInitRequest);
			} catch (error) {
				worker.terminate();
				reservation.rollback();
				throw error;
			}
			const initStartedAt = Date.now();
			while (Atomics.load(slotState, 0) === -3 && Date.now() - initStartedAt < 120_000) {
				await new Promise<void>((resolve) => setTimeout(resolve, 25));
			}
			if (Atomics.load(slotState, 0) < 0) {
				throw new Error(`rustc thread pool slot ${slotIndex} failed to initialize`);
			}
			emitCompileWorkerLog(
				request,
				`[wasm-rust:compiler-worker] pool=${slotIndex} initialized`
			);
			initializedThreadPoolSlots += 1;
			emitCompileWorkerProgress(request, {
				stage: 'init-thread-pool',
				completed: initializedThreadPoolSlots,
				total: threadPoolSize,
				message: `initialized helper thread slot ${slotIndex + 1}/${threadPoolSize}`
			});
			return {
				slotIndex,
				slotState
			};
		})
	);
	const threadSpawner = (startArg: number) => {
		const threadId = Atomics.add(threadCounter, 0, 1) + 1;
		const slot = reserveIdleThreadPoolSlot(threadPool);
		if (!slot) {
			throw new Error('rustc browser thread pool exhausted');
		}
		emitCompileWorkerLog(
			request,
			`[wasm-rust:compiler-worker] assign thread=${threadId} startArg=${startArg} slot=${slot.slotIndex}`
		);
		dispatchThreadPoolSlotAndWait(
			slot.slotState,
			threadId,
			startArg,
			30_000,
			`rustc browser helper thread ${threadId} failed before entering wasi_thread_start`,
			`rustc browser helper thread ${threadId} timed out before entering wasi_thread_start`
		);
		return threadId;
	};
	const instantiated = await instantiateRustcInstance({
		rustcModule,
		memory,
		args,
		fds,
		threadSpawner
	});
	emitCompileWorkerLog(request, '[wasm-rust:compiler-worker] rustc instance ready');
	const instance = instantiated.instance as any;
	let exitCode: number | null = null;
	try {
		emitCompileWorkerLog(request, '[wasm-rust:compiler-worker] starting rustc main');
		emitCompileWorkerProgress(request, {
			stage: 'rustc-main',
			completed: 0,
			total: 1,
			message: 'running rustc frontend'
		});
		exitCode = instantiated.wasiInstance.start(instance);
	} catch (error) {
		const stderrText = stderr.getText();
		const combinedStderr =
			stderrText +
			(error instanceof Error ? `${stderrText ? '\n' : ''}${error.message}` : '');
		const diagnostics = request.request.checkOnly
			? parseRustcCheckDiagnostics(stderrText)
			: undefined;
		const failureKind = classifyRetryableFailureKind(combinedStderr);
		postMessage(
			failureKind
				? ({
						type: 'error',
						message:
							combinedStderr || 'browser rustc failed before producing LLVM bitcode',
						failureKind,
						exitCode,
						stdout: stdout.getText(),
						stderr: combinedStderr,
						...(diagnostics ? { diagnostics } : {})
					} satisfies CompileWorkerMessage)
				: ({
						type: 'result',
						exitCode,
						stdout: stdout.getText(),
						stderr: combinedStderr,
						...(diagnostics ? { diagnostics } : {})
					} satisfies CompileWorkerMessage)
		);
		return;
	}
	emitCompileWorkerLog(
		request,
		`[wasm-rust:compiler-worker] rustc main exited code=${String(exitCode)}`
	);
	emitCompileWorkerProgress(request, {
		stage: 'rustc-main',
		completed: 1,
		total: 1,
		message: `rustc frontend finished with exit code ${String(exitCode)}`
	});
	const stdoutText = stdout.getText();
	const stderrText = stderr.getText();
	const diagnostics = request.request.checkOnly
		? parseRustcCheckDiagnostics(stderrText)
		: undefined;
	const failureKind = exitCode === 0 ? null : classifyRetryableFailureKind(stderrText);
	postMessage(
		failureKind
			? ({
					type: 'error',
					message: stderrText || 'browser rustc failed before producing LLVM bitcode',
					failureKind,
					exitCode,
					stdout: stdoutText,
					stderr: stderrText,
					...(diagnostics ? { diagnostics } : {})
				} satisfies CompileWorkerMessage)
			: ({
					type: 'result',
					exitCode,
					stdout: stdoutText,
					stderr: stderrText,
					...(diagnostics ? { diagnostics } : {})
				} satisfies CompileWorkerMessage)
	);
}

let acceptedCompileRequest = false;

if (typeof globalThis.addEventListener === 'function') {
	globalThis.addEventListener(
		'message',
		(event: MessageEvent<CompileWorkerRequest | PrivateCompileWorkerRequest>) => {
			if (event.data?.type !== 'compile' && event.data?.type !== 'compile-private') {
				return;
			}
			if (acceptedCompileRequest) {
				postMessage({
					type: 'error',
					message: 'wasm-rust compiler worker accepts exactly one compile request'
				} satisfies CompileWorkerMessage);
				return;
			}
			acceptedCompileRequest = true;
			const assetCache =
				event.data.type === 'compile' && event.data.assetCachePort
					? createRuntimeAssetCacheClient(event.data.assetCachePort)
					: undefined;
			const fetchImpl = withRuntimeAssetPersistentCache(fetch, assetCache);
			void compileRustInWorker(event.data, fetchImpl)
				.catch((error) => {
					emitCompileWorkerLog(
						event.data,
						`[wasm-rust:compiler-worker] unhandled failure ${error instanceof Error ? error.message : String(error)}`
					);
					const message = error instanceof Error ? error.message : String(error);
					const failureKind = classifyRetryableFailureKind(message);
					postMessage({
						type: 'error',
						message,
						...(failureKind ? { failureKind } : {})
					} satisfies CompileWorkerMessage);
				})
				.finally(() => assetCache?.close());
		}
	);
}
