import { runKotlinWasiProgram } from './program.js';

// Internal probe Worker, deliberately absent from the public language registry.
const worker = self as unknown as DedicatedWorkerGlobalScope;
let started = false;
interface PendingStdin {
	requestId: string;
	generation: number;
	resolve: (bytes: Uint8Array | null) => void;
	reject: (error: Error) => void;
}
let pending: PendingStdin | undefined;
worker.onmessage = async ({ data }: MessageEvent<unknown>) => {
	// Each Worker accepts one request. Errors, traps and deadlines require a new one.
	if (started) {
		if (!pending || !data || typeof data !== 'object') return;
		const message = data as Record<string, unknown>;
		if (message.requestId !== pending.requestId || message.generation !== pending.generation)
			return;
		const waiter = pending;
		pending = undefined;
		if (
			Object.keys(message).length !== 3 ||
			!(message.stdin === null || message.stdin instanceof Uint8Array)
		) {
			waiter.reject(new Error('Invalid Kotlin stdin reply'));
		} else {
			waiter.resolve(message.stdin);
		}
		return;
	}
	started = true;
	try {
		if (data === null || typeof data !== 'object') throw new Error('Invalid program request');
		const request = data as Record<string, unknown>;
		if (
			Object.keys(request).some(
				(key) =>
					!['requestId', 'generation', 'bytes', 'stdin', 'maxOutputBytes'].includes(key)
			) ||
			typeof request.requestId !== 'string' ||
			!request.requestId ||
			request.requestId.length > 128 ||
			!Number.isSafeInteger(request.generation) ||
			(request.generation as number) < 0 ||
			!(request.bytes instanceof ArrayBuffer) ||
			(request.stdin !== undefined && !(request.stdin instanceof Uint8Array)) ||
			!Number.isSafeInteger(request.maxOutputBytes) ||
			(request.maxOutputBytes as number) < 0 ||
			(request.maxOutputBytes as number) > 1024 * 1024
		) {
			throw new Error('Invalid program request');
		}
		const requestId = request.requestId;
		const generation = request.generation as number;
		const live = request.stdin === undefined;
		const result = await runKotlinWasiProgram({
			bytes: new Uint8Array(request.bytes),
			stdin: request.stdin ?? new Uint8Array(),
			...(live
				? {
						readStdin: () =>
							new Promise<Uint8Array | null>((resolve, reject) => {
								pending = { requestId, generation, resolve, reject };
								worker.postMessage({ requestId, generation, stdinRequest: true });
							}),
						onOutput: (stream: 'stdout' | 'stderr', text: string) => {
							worker.postMessage({ requestId, generation, stream, text });
						}
					}
				: {}),
			maxProgramBytes: 8 * 1024 * 1024,
			maxStdinBytes: 8 * 1024 * 1024,
			maxOutputBytes: request.maxOutputBytes as number
		});
		worker.postMessage({
			requestId: request.requestId,
			generation: request.generation,
			result
		});
	} catch (cause) {
		worker.postMessage({ fatal: cause instanceof Error ? cause.message : String(cause) });
	}
};
