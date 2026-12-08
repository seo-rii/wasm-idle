import { runPrivateLldb } from './private-lldb.js';
import type { DebugWorkerInboundMessage, LldbWorkerInitializeMessage } from '../types.js';
import {
	createByteOutput,
	compiledModuleFactoryOptions,
	createEmscriptenAssetUrls,
	createTransportBindings,
	loadEmscriptenModuleFactory,
	mountDebugFiles,
	postWorkerError,
	postWorkerMessage,
	startLinearMemoryTelemetry,
	validateDebugSessionGeneration
} from './module-loader.js';

let activeGeneration: string | undefined;
let disposed = false;
let privateSession: AbortController | undefined;
let finishActiveLifecycle: (() => void) | undefined;
let revokeActiveAssetUrls: (() => void) | undefined;

function revokeActiveLldbAssets() {
	const revoke = revokeActiveAssetUrls;
	revokeActiveAssetUrls = undefined;
	try {
		revoke?.();
	} catch {
		// Blob cleanup must not prevent transport shutdown or worker termination.
	}
}

function closeActiveLldbTransports() {
	const transport = globalThis.__wasmIdleDebugTransport;
	for (const queue of [
		transport?.dapInput,
		transport?.dapOutput,
		transport?.rspInput,
		transport?.rspOutput
	]) {
		try {
			queue?.close();
		} catch {
			// Continue releasing worker state when one shared queue is stale.
		}
	}
	globalThis.__wasmIdleDebugTransport = undefined;
	globalThis.wasmLldbSharedRingV1 = undefined;
}

async function initialize(message: LldbWorkerInitializeMessage) {
	validateDebugSessionGeneration(message.generation);
	if (activeGeneration) throw new Error('LLDB worker is already initialized');
	activeGeneration = message.generation;
	let lifecycleSettled = false;
	let resolveLifecycle!: () => void;
	let rejectLifecycle!: (error: Error) => void;
	const lifecycle = new Promise<void>((resolve, reject) => {
		resolveLifecycle = resolve;
		rejectLifecycle = reject;
	});
	const finishLifecycle = () => {
		if (lifecycleSettled) return;
		lifecycleSettled = true;
		resolveLifecycle();
	};
	const failLifecycle = (error: Error) => {
		if (lifecycleSettled) return;
		lifecycleSettled = true;
		rejectLifecycle(error);
	};
	finishActiveLifecycle = finishLifecycle;
	const transport = createTransportBindings({
		generation: message.generation,
		rspInput: message.rspInput,
		rspOutput: message.rspOutput,
		dapInput: message.dapInput,
		dapOutput: message.dapOutput
	});
	globalThis.__wasmIdleDebugTransport = transport;
	const connectionBase =
		Array.from(message.generation).reduce(
			(hash, character) => Math.imul(hash ^ character.charCodeAt(0), 16_777_619),
			2_166_136_261
		) & 0x1fffffff;
	const registry = {
		protocol: 'shared-ring-v1' as const,
		sessions: {
			[message.generation]: {
				dap: {
					connectionId: connectionBase * 2 + 1,
					rx: message.dapInput,
					tx: message.dapOutput
				},
				rsp: {
					connectionId: connectionBase * 2 + 2,
					rx: message.rspInput,
					tx: message.rspOutput
				}
			}
		}
	};
	globalThis.wasmLldbSharedRingV1 = registry;
	const emitOutput = (channel: 'stdout' | 'stderr') =>
		createByteOutput((data) =>
			postWorkerMessage({
				type: 'output',
				channel,
				data,
				generation: message.generation
			})
		);
	const assetUrls = createEmscriptenAssetUrls(message.assets, {
		rewritePthreadMainModuleImport: './lldb-web-dap.js'
	});
	let assetUrlsRevoked = false;
	const revokeAssetUrls = () => {
		if (assetUrlsRevoked) return;
		assetUrlsRevoked = true;
		assetUrls.revoke();
	};
	revokeActiveAssetUrls = revokeAssetUrls;
	try {
		const factory = await loadEmscriptenModuleFactory(assetUrls.js);
		if (disposed) return;
		const module = await factory({
			...compiledModuleFactoryOptions(message.compiledModule),
			noInitialRun: true,
			wasmLldbSharedRingV1: registry,
			mainScriptUrlOrBlob: assetUrls.worker,
			locateFile: (path: string) => {
				if (path.endsWith('.wasm')) return assetUrls.wasm;
				if (path.endsWith('.pthread.mjs')) return assetUrls.worker;
				throw new Error(`LLDB requested an unverified runtime asset: ${path}`);
			},
			stdout: emitOutput('stdout'),
			stderr: emitOutput('stderr'),
			onAbort: (reason: unknown) => {
				if (!disposed) failLifecycle(new Error(`LLDB aborted: ${String(reason)}`));
			},
			onExit: (exitCode: unknown) => {
				if (disposed) {
					finishLifecycle();
					return;
				}
				const suffix =
					typeof exitCode === 'number' && Number.isSafeInteger(exitCode)
						? ` (exit code ${exitCode})`
						: '';
				failLifecycle(new Error(`LLDB debug adapter exited unexpectedly${suffix}`));
			}
		});
		if (disposed) return;
		mountDebugFiles(module, message.module, message.sources);
		const stopMemoryTelemetry = startLinearMemoryTelemetry(module, 'lldb', message.generation);
		try {
			postWorkerMessage({
				type: 'ready',
				worker: 'lldb',
				generation: message.generation
			});
			await module.callMain([message.generation]);
			await lifecycle;
		} finally {
			stopMemoryTelemetry();
			if (finishActiveLifecycle === finishLifecycle) finishActiveLifecycle = undefined;
		}
	} finally {
		if (revokeActiveAssetUrls === revokeAssetUrls) revokeActiveAssetUrls = undefined;
		revokeAssetUrls();
	}
}

export function handleLldbWorkerMessage(message: DebugWorkerInboundMessage) {
	if (message.type === 'initialize-lldb' || message.type === 'initialize-lldb-private') {
		if (activeGeneration) {
			if (message.generation !== activeGeneration) {
				postWorkerError(
					'lldb',
					message.generation,
					new Error('LLDB worker is already initialized')
				);
			}
			return;
		}
		let start: Promise<void>;
		if (message.type === 'initialize-lldb-private') {
			validateDebugSessionGeneration(message.generation);
			activeGeneration = message.generation;
			privateSession = new AbortController();
			start = runPrivateLldb(message, privateSession.signal);
		} else {
			start = initialize(message);
		}
		void start.catch((error) => {
			if (disposed) return;
			closeActiveLldbTransports();
			if (activeGeneration === message.generation) activeGeneration = undefined;
			finishActiveLifecycle = undefined;
			postWorkerError('lldb', message.generation, error);
		});
		return;
	}
	if (!activeGeneration || message.generation !== activeGeneration) return;
	if (message.type === 'dispose') {
		disposed = true;
		privateSession?.abort();
		finishActiveLifecycle?.();
		finishActiveLifecycle = undefined;
		revokeActiveLldbAssets();
		closeActiveLldbTransports();
	}
}

const workerScope = globalThis as typeof globalThis & {
	addEventListener?: (
		type: 'message',
		listener: (event: MessageEvent<DebugWorkerInboundMessage>) => void
	) => void;
};
workerScope.addEventListener?.('message', (event) => handleLldbWorkerMessage(event.data));
