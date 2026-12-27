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

function isStream(input: UnkernelInput): input is ReadableStream<string | Uint8Array> {
	return typeof (input as { getReader?: unknown })?.getReader === 'function';
}

function checkInput(stdin: UnkernelInput = '', job?: JudgeJob) {
	return isStream(stdin) ? stdin : inputBytes(stdin, job?.stdinBytes ?? maxStdinBytes);
}

function createProgram(
	elf: Uint8Array,
	{ aonohako }: UnkernelLoadOptions,
	once: boolean
): GuestProgram {
	assertProgram(elf);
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

	start(assetBaseUrl: string, signal?: AbortSignal) {
		return this.#enqueue({ signal }, async (controller) => {
			this.#guests = await Guests.create(assetBaseUrl, controller.signal);
		});
	}

	async load(elf: Uint8Array, options: UnkernelLoadOptions = {}): Promise<UnkernelProgram> {
		const program = createProgram(elf, options, false);
		await this.#enqueue(options, ({ signal }) => this.#guests!.load(program, signal));
		let disposed = false;
		return {
			run: async (options = {}) => {
				if (disposed) throw new Error('The program is disposed.');
				const input = checkInput(options.stdin, program.job);
				return this.#enqueue(options, (controller) =>
					this.#run(program, input, options, controller)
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
		const input = checkInput(options.stdin, program.job);
		try {
			return await this.#enqueue(options, async (controller) => {
				await this.#guests!.load(program, controller.signal);
				return this.#run(program, input, options, controller);
			});
		} finally {
			this.#release(program);
		}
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
		return new Promise<T>((resolve, reject) => {
			const controller = new AbortController();
			const { signal } = controller;
			const signals = [caller, this.#disposal.signal];
			const forward = () =>
				controller.abort(signals.find((signal) => signal?.aborted)?.reason);
			// A caller that gives up does not have to wait for its turn.
			signal.addEventListener('abort', () => reject(signal.reason), { once: true });
			for (const signal of signals) {
				if (signal?.aborted) return forward();
				signal?.addEventListener('abort', forward, { once: true });
			}
			this.#queue = this.#queue.then(async () => {
				const timer = setTimeout(
					() =>
						controller.abort(
							new Error(`Execution timed out after ${timeoutMs / 1000} seconds.`)
						),
					timeoutMs
				);
				try {
					if (!signal.aborted) resolve(await action(controller));
				} catch (error) {
					reject(error);
				} finally {
					clearTimeout(timer);
					for (const signal of signals) signal?.removeEventListener('abort', forward);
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
		const reader = input instanceof Uint8Array ? undefined : input.getReader();
		let remaining = maxStdinBytes;
		try {
			return await this.#guests!.run(
				program,
				reader ? null : (input as Uint8Array),
				async (event, thread) => {
					try {
						if (event.type === 'started') onStarted?.();
						else if (event.type === 'stdout') onStdout?.(event.text);
						else if (event.type === 'stderr') onStderr?.(event.text);
						else {
							const { done, value } = await reader!.read();
							const bytes = done ? null : inputBytes(value, maxStdinBytes, remaining);
							remaining -= bytes?.byteLength ?? 0;
							thread.sendInput(bytes);
						}
					} catch (error) {
						// A callback threw or the input stream failed.
						controller.abort(error);
					}
				},
				signal
			);
		} finally {
			if (reader) {
				void reader.cancel().catch(() => {});
				reader.releaseLock();
			}
		}
	}
}

/**
 * Boot a guest. Do it early, for example while the compiler runs: loading a program then only
 * waits for the program itself.
 */
export async function createUnkernelRunner({
	assetBaseUrl,
	signal
}: UnkernelRunnerOptions): Promise<UnkernelRunner> {
	const base = new URL(assetBaseUrl, globalThis.document?.baseURI ?? globalThis.location?.href);
	if (!base.pathname.endsWith('/')) base.pathname += '/';
	const runner = new Runner();
	try {
		await runner.start(base.href, signal);
		return runner;
	} catch (error) {
		runner.dispose();
		throw error;
	}
}
