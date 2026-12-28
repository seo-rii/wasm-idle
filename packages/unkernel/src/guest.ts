import type { JudgeJob } from './aonohako.js';
import { unkernelAssets } from './asset-lock.js';
import { loadGuestFiles } from './assets.js';
import { GuestThread } from './guest-thread.js';
import type { Bytes, GuestEvent, GuestFiles } from './protocol.js';
import type { UnkernelRunnerOptions, UnkernelRunResult } from './types.js';

/** Above this, keeping a copy costs more memory than starting the program again costs time. */
const maxSnapshotBytes = 128 * 1024 * 1024;

/**
 * Has a saved guest. While a thread reads it, the promise is pending. It resolves without a
 * snapshot if the thread failed.
 */
interface Saved {
	snapshot?: Promise<Bytes | undefined>;
}

/** `snapshot` is the guest with the program stopped at its checkpoint. */
export interface GuestProgram extends Saved {
	elf: Bytes;
	job?: JudgeJob;
	/** The program runs only once. Keep nothing for later. */
	once: boolean;
	/** The snapshot also holds the code that a run needed, or cannot. */
	warmed: boolean;
	disposed: boolean;
}

/** A guest that waits for its next use. Without a program, it is clean. */
interface Spare {
	thread: GuestThread;
	cpus: number;
	program?: GuestProgram;
	/** Whether the guest can be used. */
	ready: Promise<boolean>;
}

/**
 * Every run gets a pristine guest in its own thread. Booting, starting the emulator and
 * translating a program happen once, and snapshots carry the result over.
 */
export class Guests {
	#assetBaseUrl: string;
	#memoryMiB?: number;
	#files: GuestFiles;
	#modules = new Map<'single' | 'smp', WebAssembly.Module>();
	/** The clean guest for each number of CPUs. */
	#bases = new Map<number, Saved>();
	/** A transferred snapshot can still be on its way back after cancellation. */
	#readers = new Map<Saved, GuestThread>();
	#timedOut = new WeakSet<AbortSignal>();
	#spare?: Spare;
	/** Loads what every guest needs, so that the next one starts sooner. */
	#blank?: GuestThread;
	#threads = new Set<GuestThread>();
	#disposed = false;

	private constructor(options: UnkernelRunnerOptions, files: GuestFiles) {
		this.#assetBaseUrl = String(options.assetBaseUrl);
		this.#memoryMiB = options.memoryMiB;
		this.#files = files;
	}

	static async create(options: UnkernelRunnerOptions, signal: AbortSignal) {
		const { memoryMiB } = options;
		if (
			memoryMiB !== undefined &&
			(!Number.isInteger(memoryMiB) || memoryMiB < 384 || memoryMiB > 2048)
		)
			throw new TypeError('memoryMiB must be an integer from 384 to 2048.');
		const guests = new Guests(options, await loadGuestFiles({ ...options, signal }));
		try {
			await guests.#use(guests.#createThread(), signal, async (thread) => {
				await guests.#open(thread, 1);
				guests.#keep({ thread, cpus: 1, ready: Promise.resolve(true) });
			});
		} catch (error) {
			guests.disposeAll();
			throw error;
		}
		return guests;
	}

	/** Bring a program from a clean guest to its checkpoint. */
	async load(program: GuestProgram, signal: AbortSignal) {
		const thread = await this.#start(program, signal);
		this.#keep({
			thread,
			cpus: program.job?.cpus ?? 1,
			program,
			ready: Promise.resolve(true)
		});
	}

	async run(
		program: GuestProgram,
		input: Uint8Array | null,
		onEvent: (event: GuestEvent, thread: GuestThread) => void,
		signal: AbortSignal
	): Promise<UnkernelRunResult> {
		const guest =
			(await this.#takeSpare(program, signal)) ?? (await this.#start(program, signal));
		return this.#use(guest, signal, async (thread) => {
			const { job, warmed } = program;
			// The runner has already copied preloaded input for this run.
			const running = thread.request(
				'run',
				{ input, job },
				(event) => onEvent(event, thread),
				input ? [input.buffer as ArrayBuffer] : []
			);
			// Another thread can already restore the next guest.
			if (warmed) this.#prepare(program);
			const result = await running;
			if (warmed || !program.snapshot) this.#end(thread);
			else this.#prepare(program, thread);
			if (this.#files.durante === undefined) return result;
			const { measuredRun } = await import('./durante.js');
			return measuredRun(result, this.#files.durante);
		});
	}

	/** A caller may abort with any reason, even an earlier timeout error. */
	timeOut(signal: AbortSignal) {
		this.#timedOut.add(signal);
	}

	dispose(program: GuestProgram) {
		program.disposed = true;
		this.#readers.get(program)?.discardSnapshot();
		program.snapshot = undefined;
		if (this.#spare?.program === program) this.#keep(undefined);
	}

	disposeAll() {
		this.#disposed = true;
		for (const reader of this.#readers.values()) reader.discardSnapshot();
		for (const thread of this.#threads) this.#end(thread);
	}

	#createThread() {
		let thread = this.#blank;
		if (!thread?.alive) {
			// It failed on its own, for example while the network was down.
			if (thread) this.#end(thread);
			thread = this.#createBlank();
		}
		try {
			this.#blank = this.#createBlank();
		} catch {
			// The current thread is usable even when the browser refuses another one.
			this.#blank = undefined;
		}
		return thread;
	}

	#createBlank() {
		if (this.#disposed) throw new Error('The guests are disposed.');
		const thread = new GuestThread(this.#files);
		this.#threads.add(thread);
		return thread;
	}

	#end(thread: GuestThread, reason?: unknown) {
		thread.terminate(reason);
		this.#threads.delete(thread);
	}

	/** Ends the thread when the signal aborts or the action fails. */
	async #use<T>(
		thread: GuestThread,
		signal: AbortSignal,
		action: (thread: GuestThread) => Promise<T>
	) {
		const abort = () => {
			if (this.#timedOut.has(signal)) thread.discardSnapshot();
			this.#end(thread, signal.reason);
		};
		signal.addEventListener('abort', abort, { once: true });
		try {
			signal.throwIfAborted();
			return await action(thread);
		} catch (error) {
			this.#end(thread);
			throw error;
		} finally {
			signal.removeEventListener('abort', abort);
		}
	}

	#keep(spare: Spare | undefined) {
		if (this.#spare) this.#end(this.#spare.thread);
		this.#spare = spare;
	}

	/** Boot, or restore the program's checkpoint or a clean guest. */
	async #open(thread: GuestThread, cpus: number, program?: GuestProgram) {
		const kind = cpus > 1 ? 'smp' : 'single';
		let base = this.#bases.get(cpus);
		if (!base) this.#bases.set(cpus, (base = {}));
		const saved = program ?? base;
		// Only a thread that is about to read the snapshot may take it.
		await thread.prepared;
		const snapshot = await Promise.race([available(saved), thread.ended]);
		if (program && !snapshot) throw new Error('The saved program is gone.');
		const { opened, returned } = thread.open({
			kernelUrl: new URL(unkernelAssets.kernel.path, this.#assetBaseUrl).href,
			cpus,
			memoryMiB: this.#memoryMiB,
			module: this.#modules.get(kind),
			snapshot,
			// A judge program runs from its copy in the box and must not find another one.
			elf: program?.job ? undefined : program?.elf
		});
		if (snapshot) {
			this.#readers.set(saved, thread);
			saved.snapshot = returned.finally(() => this.#readers.delete(saved));
		}
		const guest = await opened;
		this.#modules.set(kind, guest.module);
		if (guest.snapshot) base.snapshot = Promise.resolve(guest.snapshot);
	}

	async #takeSpare(program: GuestProgram | undefined, signal: AbortSignal, cpus?: number) {
		const spare = this.#spare;
		if (!spare || spare.program !== program || (cpus && spare.cpus !== cpus)) return;
		const usable = await abortable(spare.ready, signal).catch((error) => {
			// Do not make every subsequent run wait for the same stalled preparation.
			if (this.#timedOut.has(signal) && this.#spare === spare) {
				spare.thread.discardSnapshot();
				this.#keep(undefined);
			}
			throw error;
		});
		if (this.#spare !== spare) return;
		this.#spare = undefined;
		if (usable && spare.thread.alive) return spare.thread;
		this.#end(spare.thread);
	}

	/** A guest with the program at its checkpoint. */
	async #start(program: GuestProgram, signal: AbortSignal) {
		const cpus = program.job?.cpus ?? 1;
		let waitingFor: Saved | undefined = program;
		try {
			const saved = await abortable(available(program), signal);
			if (!saved) waitingFor = this.#bases.get(cpus);
			const clean = saved ? undefined : await this.#takeSpare(undefined, signal, cpus);
			return await this.#use(clean ?? this.#createThread(), signal, async (thread) => {
				if (saved) await this.#open(thread, cpus, program);
				else {
					if (!clean) await this.#open(thread, cpus);
					const { elf, job, once } = program;
					this.#save(program, await thread.request('load', { elf, job, once }));
					program.warmed = false;
				}
				return thread;
			});
		} catch (error) {
			// A previously cancelled thread may still own the snapshot we waited for.
			if (waitingFor && this.#timedOut.has(signal))
				this.#readers.get(waitingFor)?.discardSnapshot();
			throw error;
		}
	}

	#save(program: GuestProgram, snapshot: Bytes | undefined) {
		if (snapshot && !program.disposed && snapshot.byteLength <= maxSnapshotBytes)
			program.snapshot = Promise.resolve(snapshot);
	}

	/**
	 * Restore the program for its next run. After its first run, `finished` still knows the
	 * code that the run translated. Translate it now, so that later runs start with it.
	 */
	#prepare(program: GuestProgram, finished?: GuestThread) {
		if (!program.snapshot) return;
		const cpus = program.job?.cpus ?? 1;
		let thread: GuestThread;
		try {
			thread = this.#createThread();
		} catch {
			// Preparing the next run must not fail the current one.
			if (finished) this.#end(finished);
			return;
		}
		const prepare = async () => {
			const [blocks] = await Promise.all([
				finished?.request('blocks', {}),
				this.#open(thread, cpus, program)
			]);
			if (!finished) return true;
			this.#end(finished);
			const snapshot = blocks?.byteLength && (await thread.request('warm', { blocks }));
			program.warmed = true;
			if (!snapshot) return !blocks?.byteLength;
			this.#save(program, snapshot);
			return true;
		};
		// The next run restores the last good snapshot itself and reports what fails then.
		// The spare may be discarded while the finished guest is still reading blocks.
		const ready = Promise.race([prepare(), thread.ended]).catch(() => {
			if (finished) this.#end(finished);
			return false;
		});
		this.#keep({ thread, cpus, program, ready });
	}
}

/** The snapshot, once no thread reads it. */
async function available(saved: Saved) {
	for (;;) {
		const promise = saved.snapshot;
		const snapshot = await promise;
		// Another guest may have taken it in the meantime.
		if (saved.snapshot !== promise) continue;
		if (!snapshot) saved.snapshot = undefined;
		return snapshot;
	}
}

/** Stop waiting when the signal aborts. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal) {
	return new Promise<T>((resolve, reject) => {
		const abort = () => reject(signal.reason);
		if (signal.aborted) return abort();
		signal.addEventListener('abort', abort, { once: true });
		promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
	});
}
