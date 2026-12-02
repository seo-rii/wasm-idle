import { BusyError, RuntimeConfigurationError } from './errors.js';
import {
	defineRuntimeWorkerLifetimePolicy,
	type RuntimeWorkerLifetimePolicy
} from './runtime-manifest.js';

export interface RuntimeWorkerLease<Worker> {
	readonly worker: Worker;
	release(options?: { readonly reusable?: boolean }): void;
}

export interface RuntimeWorkerLifetimeControllerOptions<Worker, Context = void> {
	readonly policy: RuntimeWorkerLifetimePolicy;
	readonly createWorker: (context: Context) => Worker | Promise<Worker>;
	readonly disposeWorker: (worker: Worker) => void;
	readonly runtimeId?: string;
}

interface WorkerEntry<Worker> {
	readonly worker: Worker;
	busy: boolean;
	idleTimer?: ReturnType<typeof setTimeout>;
}

export class RuntimeWorkerLifetimeController<Worker, Context = void> {
	readonly policy: RuntimeWorkerLifetimePolicy;
	private readonly entries: WorkerEntry<Worker>[] = [];
	private creating = 0;
	private disposed = false;

	constructor(private readonly options: RuntimeWorkerLifetimeControllerOptions<Worker, Context>) {
		this.policy = defineRuntimeWorkerLifetimePolicy(
			options.policy,
			options.runtimeId ?? 'runtime'
		);
	}

	get activeWorkers() {
		return this.entries.filter((entry) => entry.busy).length + this.creating;
	}

	get idleWorkers() {
		return this.entries.filter((entry) => !entry.busy).length;
	}

	get totalWorkers() {
		return this.entries.length + this.creating;
	}

	async acquire(
		...args: [Context] extends [void] ? [] : [context: Context]
	): Promise<RuntimeWorkerLease<Worker>> {
		this.requireActive();
		if (this.policy.mode !== 'per-run') {
			const idleEntry = this.entries.find((entry) => !entry.busy);
			if (idleEntry) {
				this.cancelIdleTimer(idleEntry);
				idleEntry.busy = true;
				return this.createLease(idleEntry);
			}
		}

		const maxWorkers =
			this.policy.mode === 'persistent'
				? 1
				: this.policy.mode === 'pool'
					? this.policy.maxWorkers
					: Number.POSITIVE_INFINITY;
		if (this.totalWorkers >= maxWorkers) {
			throw new BusyError(
				`Runtime worker capacity is exhausted for ${this.options.runtimeId ?? 'runtime'}`
			);
		}

		this.creating += 1;
		let worker: Worker;
		try {
			worker = await this.options.createWorker(args[0] as Context);
		} finally {
			this.creating -= 1;
		}
		if (this.disposed) {
			this.options.disposeWorker(worker);
			throw new RuntimeConfigurationError('Runtime worker lifetime controller is disposed', {
				phase: 'dispose',
				runtimeId: this.options.runtimeId
			});
		}
		const entry: WorkerEntry<Worker> = { worker, busy: true };
		this.entries.push(entry);
		return this.createLease(entry);
	}

	handleMemoryPressure() {
		if (this.policy.mode === 'per-run' || !this.policy.evictOnMemoryPressure) {
			return 0;
		}
		return this.evictIdle();
	}

	retireWorker(worker: Worker) {
		const entry = this.entries.find((candidate) => candidate.worker === worker);
		if (!entry) return false;
		this.removeAndDispose(entry);
		return true;
	}

	evictIdle() {
		const idleEntries = this.entries.filter((entry) => !entry.busy);
		this.disposeEntries(idleEntries);
		return idleEntries.length;
	}

	dispose() {
		if (this.disposed) return;
		this.disposed = true;
		this.disposeEntries([...this.entries]);
	}

	private disposeEntries(entries: WorkerEntry<Worker>[]) {
		const errors: unknown[] = [];
		for (const entry of entries) {
			try {
				this.removeAndDispose(entry);
			} catch (error) {
				errors.push(error);
			}
		}
		if (errors.length) throw new AggregateError(errors, 'Runtime worker cleanup failed');
	}

	private requireActive() {
		if (!this.disposed) return;
		throw new RuntimeConfigurationError('Runtime worker lifetime controller is disposed', {
			phase: 'dispose',
			runtimeId: this.options.runtimeId
		});
	}

	private createLease(entry: WorkerEntry<Worker>): RuntimeWorkerLease<Worker> {
		let released = false;
		return Object.freeze({
			worker: entry.worker,
			release: (options: { readonly reusable?: boolean } = {}) => {
				if (released) return;
				released = true;
				this.release(entry, options.reusable ?? true);
			}
		});
	}

	private release(entry: WorkerEntry<Worker>, reusable: boolean) {
		if (!this.entries.includes(entry)) return;
		entry.busy = false;
		if (!reusable || this.policy.mode === 'per-run') {
			this.removeAndDispose(entry);
			return;
		}
		entry.idleTimer = setTimeout(() => {
			entry.idleTimer = undefined;
			if (!entry.busy && this.entries.includes(entry)) {
				try {
					this.removeAndDispose(entry);
				} catch (error) {
					// Scheduled eviction can no longer report errors to the caller of release().
					console.error('Idle runtime worker cleanup failed', error);
				}
			}
		}, this.policy.idleTimeoutMs);
	}

	private cancelIdleTimer(entry: WorkerEntry<Worker>) {
		if (entry.idleTimer === undefined) return;
		clearTimeout(entry.idleTimer);
		entry.idleTimer = undefined;
	}

	private removeAndDispose(entry: WorkerEntry<Worker>) {
		const index = this.entries.indexOf(entry);
		if (index < 0) return;
		this.entries.splice(index, 1);
		this.cancelIdleTimer(entry);
		this.options.disposeWorker(entry.worker);
	}
}
