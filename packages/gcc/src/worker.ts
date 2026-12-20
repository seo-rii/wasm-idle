import { GccStdinReader, defaultStreamInputLimit } from './wasi-stdin.js';
import { gccWorkspaceInputs } from './plan.js';
import { snapshotWasiGccLinkInputs } from './wasm-link-inputs.js';
import type {
	CreateCrossGccCompilerOptions,
	CreateGccCompilerOptions,
	CrossGccCompileRequest,
	CrossGccCompileResult,
	CrossGccIdentity,
	CrossGccManifest,
	CrossGccPrecompileRequest,
	CrossGccPrecompileResult,
	CrossGccWorker,
	WasiGccArtifact,
	WasiGccCompileRequest,
	WasiGccCompileResult,
	WasiGccIdentity,
	WasiGccManifest,
	WasiGccRunOptions,
	WasiGccRunResult,
	WasiGccWorker
} from './types.js';

type WorkerMessage =
	| {
			id: number;
			type: 'ready';
			manifest: CrossGccManifest | WasiGccManifest;
			identity: CrossGccIdentity | WasiGccIdentity;
	  }
	| { id: number; type: 'result'; result: CrossGccCompileResult | WasiGccCompileResult }
	| { id: number; type: 'output'; stream: 'stdout' | 'stderr'; text: string }
	| { id: number; type: 'run-result'; result: WasiGccRunResult }
	| { id: number; type: 'precompiled'; result: CrossGccPrecompileResult }
	| { id: number; type: 'error'; message: string };

type GccWorkerOptions = Omit<CreateGccCompilerOptions, 'fetchImpl'>;
export function createGccWorker(
	options: GccWorkerOptions & { target: 'x86_64-linux-gnu' }
): Promise<CrossGccWorker>;
export function createGccWorker(
	options: GccWorkerOptions & { target: 'wasm32-wasi' }
): Promise<WasiGccWorker>;
export function createGccWorker(options: GccWorkerOptions): Promise<CrossGccWorker | WasiGccWorker>;
/** Owns a dedicated Worker. Cancellation invalidates it and requests asynchronous termination. */
export async function createGccWorker(
	options: GccWorkerOptions
): Promise<CrossGccWorker | WasiGccWorker> {
	if (options.target !== 'x86_64-linux-gnu' && options.target !== 'wasm32-wasi')
		throw new Error('GCC requires an explicit supported output target');
	options.signal?.throwIfAborted();
	const worker = new Worker(new URL('./worker-entry.js', import.meta.url), {
		type: 'module',
		name: `gcc-${options.target}-compiler`
	});
	let onRunOutput: WasiGccRunOptions['onOutput'];
	let disposed = false,
		busy = false,
		nextId = 0;
	const pending = new Map<
		number,
		{
			expected: WorkerMessage['type'];
			resolve(message: WorkerMessage): void;
			reject(error: unknown): void;
			cleanup(): void;
		}
	>();
	function stop(error: Error) {
		if (disposed) return;
		disposed = true;
		worker.terminate();
		for (const request of pending.values()) {
			request.cleanup();
			request.reject(error);
		}
		pending.clear();
	}
	worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
		if (disposed) return;
		if (
			!data ||
			typeof data !== 'object' ||
			!Number.isSafeInteger(data.id) ||
			data.id < 0 ||
			!['ready', 'result', 'run-result', 'precompiled', 'error', 'output'].includes(data.type)
		) {
			stop(new Error('GCC Worker returned an invalid response'));
			return;
		}
		const request = pending.get(data.id);
		if (!request) return;
		if (data.type === 'output') {
			if (
				request.expected !== 'run-result' ||
				!onRunOutput ||
				!['stdout', 'stderr'].includes(data.stream) ||
				typeof data.text !== 'string'
			) {
				stop(new Error('GCC Worker returned an invalid output message'));
				return;
			}
			try {
				onRunOutput(data.stream, data.text);
			} catch (error) {
				stop(error instanceof Error ? error : new Error(String(error)));
			}
			return;
		}
		if (
			(data.type !== 'error' && data.type !== request.expected) ||
			(data.type === 'error' && typeof data.message !== 'string') ||
			(data.type === 'ready' && (!data.manifest || !data.identity)) ||
			((data.type === 'result' ||
				data.type === 'run-result' ||
				data.type === 'precompiled') &&
				(!data.result || typeof data.result !== 'object'))
		) {
			stop(new Error('GCC Worker returned an invalid response'));
			return;
		}
		pending.delete(data.id);
		request.cleanup();
		if (data.type === 'error') request.reject(new Error(data.message));
		else request.resolve(data);
	};
	worker.onerror = (event) => stop(new Error(`GCC Worker failed: ${event.message}`));
	worker.onmessageerror = () => stop(new Error('GCC Worker returned an unreadable response'));
	function send(
		message: {
			type: 'initialize' | 'compile' | 'run' | 'precompileHeader';
			[key: string]: unknown;
		},
		signal?: AbortSignal,
		transfer: Transferable[] = []
	): Promise<WorkerMessage> {
		if (disposed) return Promise.reject(new Error('GCC Worker is disposed'));
		signal?.throwIfAborted();
		const id = nextId++;
		return new Promise((resolve, reject) => {
			const abort = () => stop(new DOMException('GCC compilation cancelled', 'AbortError'));
			const cleanup = () => signal?.removeEventListener('abort', abort);
			const expected =
				message.type === 'initialize'
					? 'ready'
					: message.type === 'compile'
						? 'result'
						: message.type === 'precompileHeader'
							? 'precompiled'
							: 'run-result';
			pending.set(id, { expected, resolve, reject, cleanup });
			signal?.addEventListener('abort', abort, { once: true });
			try {
				worker.postMessage({ ...message, id }, transfer);
			} catch (error) {
				pending.delete(id);
				cleanup();
				reject(error);
			}
		});
	}
	try {
		const ready = await send(
			{
				type: 'initialize',
				options: {
					target: options.target,
					manifestUrl: options.manifestUrl.toString(),
					manifestSha256: options.manifestSha256,
					...(options.aonohako === undefined ? {} : { aonohako: options.aonohako }),
					...(options.lazyTools === true ? { lazyTools: true } : {}),
					...(options.streamingTools === true ? { streamingTools: true } : {}),
					...(options.maxAssetBytes === undefined
						? {}
						: { maxAssetBytes: options.maxAssetBytes })
				}
			},
			options.signal
		);
		if (ready.type !== 'ready')
			throw new Error('GCC Worker returned an invalid initialization response');
		if (ready.identity.target !== options.target)
			throw new Error('GCC Worker returned a different output target');
		const compiler = {
			manifest: ready.manifest,
			identity: ready.identity,
			async compile(
				request: CrossGccCompileRequest | WasiGccCompileRequest,
				{ signal }: { signal?: AbortSignal } = {}
			) {
				if (busy) throw new Error('GCC Worker is busy');
				busy = true;
				try {
					if (disposed) throw new Error('GCC Worker is disposed');
					signal?.throwIfAborted();
					const { code, files } = gccWorkspaceInputs(request);
					const snapshot = {
						...request,
						code,
						...(options.target === 'wasm32-wasi' && 'linkInputs' in request
							? { linkInputs: snapshotWasiGccLinkInputs(request.linkInputs) }
							: {})
					};
					const transfer: ArrayBuffer[] = [];
					if (files) {
						// Structured clone shares SABs and clones the full backing store of a slice.
						snapshot.files = files.map(({ path, contents }) => {
							if (typeof contents === 'string') return { path, contents };
							const buffer = contents.buffer;
							if (
								contents.byteLength !== buffer.byteLength ||
								Object.prototype.toString.call(buffer) ===
									'[object SharedArrayBuffer]'
							) {
								// Only these private snapshots can move without detaching caller data.
								const copy = Uint8Array.from(contents);
								transfer.push(copy.buffer);
								return { path, contents: copy };
							}
							return { path, contents };
						});
					}
					const response = await send(
						{ type: 'compile', request: snapshot },
						signal,
						transfer
					);
					if (response.type !== 'result')
						throw new Error('GCC Worker returned an invalid compile response');
					return response.result;
				} finally {
					busy = false;
				}
			},
			...(options.target === 'x86_64-linux-gnu'
				? {
						async precompileHeader(
							request: CrossGccPrecompileRequest = {},
							{ signal }: { signal?: AbortSignal } = {}
						) {
							if (busy) throw new Error('GCC Worker is busy');
							busy = true;
							try {
								const response = await send(
									{ type: 'precompileHeader', request },
									signal
								);
								if (response.type !== 'precompiled')
									throw new Error(
										'GCC Worker returned an invalid precompile response'
									);
								return response.result;
							} finally {
								busy = false;
							}
						}
					}
				: {}),
			...(options.target === 'wasm32-wasi'
				? {
						async run(
							artifact: WasiGccArtifact,
							{
								signal,
								onOutput,
								...runOptions
							}: WasiGccRunOptions & { signal?: AbortSignal } = {}
						) {
							if (busy) throw new Error('GCC Worker is busy');
							if (onOutput !== undefined && typeof onOutput !== 'function')
								throw new TypeError('Invalid GCC WASI output callback');
							busy = true;
							let input: GccStdinReader | undefined;
							try {
								if (disposed) throw new Error('GCC Worker is disposed');
								signal?.throwIfAborted();
								const transfer: Transferable[] = [];
								if (
									typeof ReadableStream !== 'undefined' &&
									runOptions.stdin instanceof ReadableStream
								) {
									// Retain control of the caller's source when a blocked Worker is terminated.
									const reader = new GccStdinReader(
										runOptions.stdin,
										runOptions.maxStdinBytes ?? defaultStreamInputLimit
									);
									input = reader;
									const stream = new ReadableStream<Uint8Array>(
										{
											async pull(controller) {
												const bytes = await reader.next();
												if (bytes === null) controller.close();
												else controller.enqueue(bytes);
											},
											cancel: () => reader.close()
										},
										{ highWaterMark: 0 }
									);
									runOptions.stdin = stream;
									transfer.push(stream);
								}
								onRunOutput = onOutput;
								const response = await send(
									{
										type: 'run',
										artifact,
										options: runOptions,
										...(onOutput ? { reportOutput: true } : {})
									},
									signal,
									transfer
								);
								if (response.type !== 'run-result')
									throw new Error('GCC Worker returned an invalid run response');
								return response.result;
							} finally {
								input?.close();
								onRunOutput = undefined;
								busy = false;
							}
						}
					}
				: {}),
			cancel: () => stop(new DOMException('GCC compilation cancelled', 'AbortError')),
			dispose: () => stop(new DOMException('GCC Worker disposed', 'AbortError'))
		};
		return compiler as CrossGccWorker | WasiGccWorker;
	} catch (error) {
		stop(new Error('GCC Worker initialization failed'));
		throw error;
	}
}

/** Backward-compatible GCC 13 x86 Worker API. */
export function createCrossGccWorker(
	options: Omit<CreateCrossGccCompilerOptions, 'fetchImpl'>
): Promise<CrossGccWorker> {
	return createGccWorker({ ...options, target: 'x86_64-linux-gnu' });
}
