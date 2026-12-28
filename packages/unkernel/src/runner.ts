import { judgeJob, type JudgeJob } from './aonohako.js';
import { assertProgram } from './elf.js';
import { Guests, type GuestProgram } from './guest.js';
import type {
	UnkernelInput,
	UnkernelLoadOptions,
	UnkernelOperationOptions,
	UnkernelProgram,
	UnkernelRunner,
	UnkernelRunnerOptions,
	UnkernelRunOptions
} from './types.js';

const maxStdinBytes = 64 * 1024;
const defaultTimeoutMs = 60_000;

/** Text or bytes that are checked against the limit before anything runs. */
function inputBytes(value: unknown, limit: number, remaining = limit) {
	if (typeof value !== 'string' && !(value instanceof Uint8Array))
		throw new TypeError('Standard input must contain text or Uint8Array chunks.');
	const size = limit === maxStdinBytes ? '64 KiB' : `${limit} bytes`;
	if (value.length > remaining) throw new Error(`Standard input exceeds ${size}.`);
	if (typeof value !== 'string') return new Uint8Array(value);

	const encoder = new TextEncoder();
	// One UTF-16 code unit can take three bytes. If the input might overflow, check
	// it in bounded pieces before allocating the exact buffer for the worker.
	if (value.length * 3 > remaining) {
		const scratch = new Uint8Array(Math.min(maxStdinBytes, remaining));
		let offset = 0;
		while (offset < value.length) {
			// encodeInto stops before a character that would only partly fit.
			const part = value.slice(offset, offset + scratch.length);
			const { read, written } = encoder.encodeInto(part, scratch);
			if (!read || written > remaining) throw new Error(`Standard input exceeds ${size}.`);
			remaining -= written;
			offset += read;
		}
	}
	return encoder.encode(value);
}

/** Hold only a trailing high surrogate. Complete text must reach interactive programs at once. */
async function* streamInput(reader: ReadableStreamDefaultReader<string | Uint8Array>) {
	let remaining = maxStdinBytes;
	let pending = '';
	function take(value: string | Uint8Array, reserve = 0) {
		const bytes = inputBytes(value, maxStdinBytes, remaining - reserve);
		remaining -= bytes.byteLength;
		return bytes;
	}

	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (typeof value !== 'string') {
			// Copy the caller's bytes before yielding any pending text.
			const bytes = take(value);
			if (pending && bytes.length) {
				yield take(pending);
				pending = '';
			}
			yield bytes;
			continue;
		}
		if (value.length > remaining) throw new Error('Standard input exceeds 64 KiB.');
		const text = pending + value;
		const last = text.charCodeAt(text.length - 1);
		pending = last >= 0xd800 && last <= 0xdbff ? text.slice(-1) : '';
		// The pending character will need four bytes as a pair or three as U+FFFD.
		yield pending ? take(text.slice(0, -1), 3) : take(text);
	}
	if (pending) yield take(pending);
	return null;
}

function isStream(input: UnkernelInput): input is ReadableStream<string | Uint8Array> {
	return typeof (input as { getReader?: unknown })?.getReader === 'function';
}

function createProgram(
	elf: Uint8Array,
	{ aonohako }: UnkernelLoadOptions,
	once: boolean
): GuestProgram {
	assertProgram(elf, aonohako !== undefined);
	const job = judgeJob(aonohako);
	return {
		// Later changes to the caller's bytes have no effect.
		elf: new Uint8Array(elf),
		job,
		once,
		warmed: false,
		disposed: false
	};
}

/** One operation outside the queue. Aborting its controller ends the guest. */
type Action<T> = (controller: AbortController) => Promise<T>;

class Runner implements UnkernelRunner {
	#guests?: Guests;
	#queue: Promise<unknown> = Promise.resolve();
	#disposal = new AbortController();

	start(options: UnkernelRunnerOptions) {
		return this.#enqueue(options, async (controller) => {
			this.#guests = await Guests.create(options, controller.signal);
		});
	}

	/** The caller can reuse its options as soon as the run is queued. */
	#captureRun(options: UnkernelRunOptions, job?: JudgeJob) {
		const { signal } = options;
		signal?.throwIfAborted();
		this.#disposal.signal.throwIfAborted();
		const { stdin = '', timeoutMs, onStarted, onStdout, onStderr } = options;
		const input = isStream(stdin) ? stdin : inputBytes(stdin, job?.stdinBytes ?? maxStdinBytes);
		return {
			input,
			operation: { signal, timeoutMs },
			callbacks: { onStarted, onStdout, onStderr }
		};
	}

	async load(elf: Uint8Array, options: UnkernelLoadOptions = {}): Promise<UnkernelProgram> {
		const program = createProgram(elf, options, false);
		await this.#enqueue(options, ({ signal }) => this.#guests!.load(program, signal));
		let disposed = false;
		return {
			run: async (options = {}) => {
				if (disposed) throw new Error('The program is disposed.');
				const { input, operation, callbacks } = this.#captureRun(options, program.job);
				return this.#enqueue(operation, (controller) =>
					this.#run(program, input, callbacks, controller)
				);
			},
			dispose: () => {
				if (disposed) return;
				disposed = true;
				this.#release(program);
			}
		};
	}

	async run(elf: Uint8Array, options: UnkernelLoadOptions & UnkernelRunOptions = {}) {
		const program = createProgram(elf, options, true);
		const { input, operation, callbacks } = this.#captureRun(options, program.job);
		return this.#enqueue(operation, async (controller) => {
			const guests = this.#guests!;
			try {
				await guests.load(program, controller.signal);
				return await this.#run(program, input, callbacks, controller);
			} finally {
				// No other queued call can use a one-shot program.
				guests.dispose(program);
			}
		});
	}

	dispose() {
		this.#disposal.abort(new Error('The unkernel runner is disposed.'));
		this.#guests?.disposeAll();
	}

	#release(program: GuestProgram) {
		// Runs that are queued before this call still need the program.
		this.#queue = this.#queue.then(() => this.#guests?.dispose(program));
	}

	/** One operation at a time, in the order of the calls. */
	#enqueue<T>(
		{ signal: caller, timeoutMs = defaultTimeoutMs }: UnkernelOperationOptions,
		action: Action<T>
	): Promise<T> {
		if (!(timeoutMs > 0) || timeoutMs > 0x7fffffff)
			throw new TypeError('timeoutMs must be a positive number of milliseconds.');
		// A queued action owns its input and may also hold a copy of the ELF.
		let pending: Action<T> | undefined = action;
		return new Promise<T>((resolve, reject) => {
			const controller = new AbortController();
			const { signal } = controller;
			const signals = [caller, this.#disposal.signal];
			const forward = () =>
				controller.abort(signals.find((signal) => signal?.aborted)?.reason);
			const detach = () => {
				for (const source of signals) source?.removeEventListener('abort', forward);
			};
			const cancel = () => {
				pending = undefined;
				detach();
				reject(signal.reason);
			};
			signal.addEventListener('abort', cancel, { once: true });
			if (signals.some((source) => source?.aborted)) return forward();
			for (const source of signals)
				source?.addEventListener('abort', forward, { once: true });
			this.#queue = this.#queue.then(async () => {
				if (!pending) return;
				const timer = setTimeout(() => {
					this.#guests?.timeOut(signal);
					controller.abort(
						new Error(`Execution timed out after ${timeoutMs / 1000} seconds.`)
					);
				}, timeoutMs);
				try {
					resolve(await pending(controller));
				} catch (error) {
					reject(error);
				} finally {
					clearTimeout(timer);
					detach();
				}
			});
		});
	}

	async #run(
		program: GuestProgram,
		input: Uint8Array | ReadableStream<string | Uint8Array>,
		{ onStarted, onStdout, onStderr }: UnkernelRunOptions,
		controller: AbortController
	) {
		const { signal } = controller;
		let reader = input instanceof Uint8Array ? undefined : input.getReader();
		const chunks = reader && streamInput(reader);
		const closeInput = () => {
			if (!reader) return;
			signal.removeEventListener('abort', closeInput);
			// An underlying source may never finish cancelling. Release the lock now.
			void reader.cancel(signal.reason).catch(() => {});
			reader.releaseLock();
			reader = undefined;
		};
		if (reader) signal.addEventListener('abort', closeInput, { once: true });
		try {
			signal.throwIfAborted();
			return await this.#guests!.run(
				program,
				reader ? null : (input as Uint8Array),
				async (event, thread) => {
					try {
						if (event.type === 'started') onStarted?.();
						else if (event.type === 'stdout') onStdout?.(event.text);
						else if (event.type === 'stderr') onStderr?.(event.text);
						else thread.sendInput((await chunks!.next()).value);
					} catch (error) {
						// A callback threw or the input stream failed.
						controller.abort(error);
					}
				},
				signal
			);
		} finally {
			closeInput();
		}
	}
}

/**
 * Boot a guest. Do it early, for example while the compiler runs: loading a program then only
 * waits for the program itself.
 */
export async function createUnkernelRunner({
	assetBaseUrl,
	memoryMiB,
	timeZones,
	iconv,
	durante,
	signal,
	timeoutMs
}: UnkernelRunnerOptions): Promise<UnkernelRunner> {
	const base = new URL(assetBaseUrl, globalThis.document?.baseURI ?? globalThis.location?.href);
	if (!base.pathname.endsWith('/')) base.pathname += '/';
	const runner = new Runner();
	try {
		await runner.start({
			assetBaseUrl: base.href,
			memoryMiB,
			timeZones,
			iconv,
			durante:
				typeof durante === 'object' && durante
					? { workBudget: durante.workBudget }
					: durante,
			signal,
			timeoutMs
		});
		return runner;
	} catch (error) {
		runner.dispose();
		throw error;
	}
}
