import { BrowserMessageReader, BrowserMessageWriter } from './jsonrpc.js';
import { waitForLanguageServerStartup } from './lifecycle.js';
import { isProgressValue, nextFallbackProgress, progressRatio } from './progress.js';
import type { EditorLanguageServerHandle, EditorLanguageServerRuntimeOptions } from './types.js';
import type { MessageReader } from 'vscode-jsonrpc';
import { resolveRuntimeAssetCacheOptions } from '@wasm-idle/core';

export type LanguageServerStatus =
	| { state: 'disabled' }
	| { state: 'loading'; stage?: string; loaded?: number; total?: number }
	| { state: 'ready' }
	| { state: 'error'; message: string };

export interface LanguageServerProgressUpdate {
	stage?: string;
	loaded?: number;
	total?: number;
}

export interface WorkerLanguageServerClientOptions {
	createWorker: () => Worker;
	initOptions?: unknown;
	initTransfer?: readonly Transferable[];
	onStatus?: (status: LanguageServerStatus) => void;
	lifecycle?: Pick<
		EditorLanguageServerRuntimeOptions,
		'signal' | 'startupTimeoutMs' | 'persistentCache' | 'rootUrl' | 'currentUrl'
	>;
}

interface WorkerControlMessage {
	type?: 'ready' | 'error' | 'progress';
	message?: string;
	stage?: string;
	loaded?: number;
	total?: number;
}

export function createLanguageServerProgressReporter(
	onStatus?: (status: LanguageServerStatus) => void
) {
	let fallbackLoaded = 0;
	const loading = (stage = 'startup') => {
		fallbackLoaded = 0;
		onStatus?.({ state: 'loading', stage, loaded: 0, total: 1 });
	};
	const progress = ({ stage, loaded, total }: LanguageServerProgressUpdate = {}) => {
		if (isProgressValue(loaded) && isProgressValue(total) && total > 0) {
			fallbackLoaded = Math.max(fallbackLoaded, progressRatio(loaded, total, 0.92));
			onStatus?.({
				state: 'loading',
				...(stage ? { stage } : {}),
				loaded,
				total
			});
			return;
		}
		fallbackLoaded = nextFallbackProgress(fallbackLoaded, stage, 0.92);
		onStatus?.({
			state: 'loading',
			...(stage ? { stage } : {}),
			loaded: fallbackLoaded,
			total: 1
		});
	};

	return {
		loading,
		progress,
		ready: () => onStatus?.({ state: 'ready' }),
		error: (message: string) => onStatus?.({ state: 'error', message }),
		disabled: () => onStatus?.({ state: 'disabled' })
	};
}

export async function createWorkerLanguageServerClient(
	options: WorkerLanguageServerClientOptions
): Promise<EditorLanguageServerHandle> {
	const status = createLanguageServerProgressReporter(options.onStatus);
	status.loading();
	let worker: Worker | undefined;
	let cleanup = () => {};
	try {
		await waitForLanguageServerStartup(
			() =>
				new Promise<void>((resolve, reject) => {
					const activeWorker = options.createWorker();
					worker = activeWorker;
					const handleMessage = (event: MessageEvent<WorkerControlMessage>) => {
						switch (event.data?.type) {
							case 'progress':
								try {
									status.progress({
										stage: event.data.stage,
										loaded: event.data.loaded,
										total: event.data.total
									});
								} catch (error) {
									cleanup();
									reject(error);
								}
								return;
							case 'ready':
								cleanup();
								resolve();
								return;
							case 'error':
								cleanup();
								reject(
									new Error(
										event.data.message || 'Language server failed to initialize'
									)
								);
						}
					};
					const handleError = (event: ErrorEvent) => {
						cleanup();
						reject(
							event.error ||
								new Error(event.message || 'Language server worker failed')
						);
					};
					cleanup = () => {
						activeWorker.removeEventListener('message', handleMessage);
						activeWorker.removeEventListener('error', handleError);
					};
					activeWorker.addEventListener('message', handleMessage);
					activeWorker.addEventListener('error', handleError);
					const initMessage = {
						type: 'init',
						options: options.initOptions,
						persistentAssets: {
							persistentCache: resolveRuntimeAssetCacheOptions(
								options.lifecycle?.persistentCache
							),
							assetRoot: options.lifecycle?.rootUrl
								? new URL(
										options.lifecycle.rootUrl,
										options.lifecycle.currentUrl || globalThis.location?.href
									).href
								: undefined
						}
					};
					if (options.initTransfer?.length) {
						activeWorker.postMessage(initMessage, [...options.initTransfer]);
					} else {
						activeWorker.postMessage(initMessage);
					}
				}),
			{
				signal: options.lifecycle?.signal,
				timeoutMs: options.lifecycle?.startupTimeoutMs
			}
		);
		options.lifecycle?.signal?.throwIfAborted();
		if (!worker) throw new Error('Language server worker did not start');
		const handle = createWorkerHandle(worker, status);
		try {
			status.ready();
			options.lifecycle?.signal?.throwIfAborted();
			return handle;
		} catch (error) {
			worker = undefined;
			handle.dispose();
			throw error;
		}
	} catch (error) {
		worker?.terminate();
		const message = error instanceof Error ? error.message : String(error);
		status.error(message);
		throw error;
	} finally {
		cleanup();
	}
}

function createWorkerHandle(
	activeWorker: Worker,
	status: ReturnType<typeof createLanguageServerProgressReporter>
): EditorLanguageServerHandle {
	const reader = new BrowserMessageReader(activeWorker);
	const filteredReader: MessageReader = {
		onError: reader.onError,
		onClose: reader.onClose,
		onPartialMessage: reader.onPartialMessage,
		listen(callback) {
			return reader.listen((message) => {
				const record = message as { jsonrpc?: unknown } | null;
				if (record && typeof record === 'object' && record.jsonrpc === '2.0') {
					callback(message);
				}
			});
		},
		dispose() {
			reader.dispose();
		}
	};
	const writer = new BrowserMessageWriter(activeWorker);
	let disposed = false;
	return {
		transport: { reader: filteredReader, writer },
		dispose: () => {
			if (disposed) return;
			disposed = true;
			activeWorker.terminate();
			reader.dispose();
			writer.dispose();
			status.disabled();
		}
	};
}
