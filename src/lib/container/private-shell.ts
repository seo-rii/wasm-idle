import type { BashProfileConfiguration } from './bash-profile.js';
import type { MemoryFileSystem } from '@wasm-idle/container';
import {
	applyShellChanges,
	containerFiles,
	readShellTree,
	shellChanges,
	type ShellEntry
} from './private-shell-files.js';
import type { PrivateShellEvent, PrivateShellRequest } from './private-shell-protocol.js';

const encoder = new TextEncoder();
const roots = ['/workspace'];
type Control = Extract<PrivateShellRequest, { type: 'control' }>;
export class PrivateContainerShell {
	private worker?: Worker;
	private readonly ready = Promise.withResolvers<void>();
	private readonly pending = new Map<
		number,
		Pick<PromiseWithResolvers<void>, 'resolve' | 'reject'>
	>();
	private fsGeneration = -1;
	private previous = new Map<string, ShellEntry>();
	private interruptTimer?: ReturnType<typeof setTimeout>;
	private sequence = 0;
	private waiting = true;
	private closed = false;
	private inputClosed = false;
	private cwd = '/workspace';
	private generation = 0;
	private resizeGeneration = 0;
	private requestedCwd: string | null = null;
	constructor(
		private readonly settings: {
			root: string;
			fs: MemoryFileSystem;
			languages: readonly string[];
			commands: readonly string[];
			loadToolchain: () => Promise<BashProfileConfiguration>;
			output: (stream: 'stdout' | 'stderr', bytes: Uint8Array) => void;
		}
	) {
		void this.ready.promise.catch(() => {});
	}
	private send(m: PrivateShellRequest) {
		this.worker?.postMessage(m);
	}
	private finish(error?: Error, reported = true) {
		if (this.closed) return;
		this.closed = true;
		clearTimeout(this.interruptTimer);
		this.worker?.terminate();
		this.worker = undefined;
		const cause = error ?? new Error('Shell has exited');
		this.ready.reject(cause);
		for (const { reject } of this.pending.values()) reject(cause);
		this.pending.clear();
		if (reported)
			this.settings.output(
				'stderr',
				encoder.encode(
					'\n' +
						(error ? error.message : 'Shell exited; reload to open a new shell.') +
						'\n'
				)
			);
	}
	private onEvent(m: PrivateShellEvent) {
		switch (m.type) {
			case 'toolchain':
				void this.settings.loadToolchain().then(
					(config) => this.send({ type: 'toolchain', config }),
					(error) => this.send({ type: 'toolchain', error: String(error) })
				);
				break;
			case 'output':
				this.settings.output(m.stream, m.bytes);
				break;
			case 'error':
				this.finish(new Error(m.message));
				break;
			case 'exit':
				this.finish();
				break;
			case 'interrupted':
				clearTimeout(this.interruptTimer);
				break;
			case 'ready':
				this.waiting = false;
				this.generation++;
				this.ready.resolve();
				break;
			case 'control':
				this.cwd = m.cwd;
				this.pending.get(m.id)?.resolve();
				break;
			case 'sync': {
				const fs = containerFiles(this.settings.fs);
				const current =
					this.settings.fs.generation === this.fsGeneration
						? this.previous
						: readShellTree(fs, roots);
				const claimed = new Map(this.previous);
				for (const c of m.changes) {
					if (c.after) claimed.set(c.path, c.after);
					else claimed.delete(c.path);
				}
				this.previous = applyShellChanges(fs, current, m.changes, roots);
				this.fsGeneration = this.settings.fs.generation;
				this.send({ type: 'sync', changes: shellChanges(claimed, this.previous) });
				break;
			}
		}
	}
	private async control(command: Omit<Control, 'id' | 'type'>, signal: AbortSignal) {
		if (!this.worker || this.closed || this.inputClosed) return;
		signal.throwIfAborted();
		const id = ++this.sequence;
		const { promise, resolve, reject } = Promise.withResolvers<void>();
		this.pending.set(id, { resolve, reject });
		const abort = () => {
			this.send({ type: 'cancel', id });
			reject(signal.reason);
		};
		signal.addEventListener('abort', abort, { once: true });
		this.send({ type: 'control', id, ...command });
		try {
			await promise;
		} finally {
			signal.removeEventListener('abort', abort);
			this.pending.delete(id);
		}
	}
	inspect() {
		return {
			running: !!this.worker && !this.closed,
			closed: this.closed,
			control: {
				ready: !this.waiting && !this.closed,
				cwd: this.cwd,
				pendingCwd: this.requestedCwd,
				disposed: this.closed,
				generation: this.generation,
				appliedGeneration: this.generation,
				resizeGeneration: this.resizeGeneration,
				appliedResizeGeneration: this.resizeGeneration,
				error: null
			}
		};
	}
	async call(method: string, args: unknown[], signal: AbortSignal) {
		if (method === 'shellStart') {
			if (this.closed)
				throw new Error('Bash has exited. Reload this workspace to open a fresh shell.');
			if (!this.worker) {
				const c = args[0] as
					| {
							cwd?: string;
							env?: Record<string, string>;
							columns?: number;
							rows?: number;
					  }
					| undefined;
				const cwd = c?.cwd ?? '/workspace';
				if (
					cwd !== '/workspace' &&
					!this.settings.languages.some((l) => cwd === '/workspace/' + l)
				)
					throw new Error('Invalid shell directory');
				this.cwd = cwd;
				this.settings.fs.mkdir(cwd, { recursive: true });
				this.previous = readShellTree(containerFiles(this.settings.fs), roots);
				this.fsGeneration = this.settings.fs.generation;
				const worker = new Worker(new URL('./private-shell-worker.js', import.meta.url), {
					type: 'module',
					name: 'GNU Bash terminal'
				});
				this.worker = worker;
				worker.onmessage = ({ data }: MessageEvent<PrivateShellEvent>) => {
					try {
						this.onEvent(data);
					} catch (e) {
						this.finish(new Error(String(e)));
					}
				};
				worker.onerror = (e) => this.finish(new Error(e.message));
				this.send({
					type: 'start',
					root: this.settings.root,
					cwd,
					env: c?.env ?? {},
					files: [...this.previous.values()],
					commands: this.settings.commands,
					columns: c?.columns ?? 80,
					rows: c?.rows ?? 24
				});
			}
			return await this.ready.promise;
		}
		if (method === 'shellDispose') {
			this.finish(undefined, false);
			return;
		}
		if (!this.worker || this.closed) return;
		if (method === 'shellWrite') {
			if (this.inputClosed) throw new Error('Shell input is closed');
			const text = args[0];
			this.send({
				type: 'input',
				bytes:
					typeof text === 'string'
						? encoder.encode(text.replace(/\r\n?/g, '\n'))
						: (text as Uint8Array)
			});
			return;
		}
		if (method === 'shellEof') {
			this.inputClosed = true;
			this.send({ type: 'eof' });
			return;
		}
		if (method === 'shellInterrupt') {
			this.send({ type: 'interrupt' });
			clearTimeout(this.interruptTimer);
			// A compute-only builtin never reaches a JSPI import. Retire just its worker.
			this.interruptTimer = setTimeout(
				() => this.finish(new Error('Shell interrupted; reload to open a new shell.')),
				750
			);
			return;
		}
		if (method === 'shellSetDirectory') {
			const name = String(args[0]);
			if (!this.settings.languages.includes(name)) throw new Error('Unknown shell directory');
			const cwd = '/workspace/' + name;
			this.settings.fs.mkdir(cwd, { recursive: true });
			this.requestedCwd = cwd;
			try {
				await this.control({ action: 'directory', cwd }, signal);
				this.generation++;
			} finally {
				this.requestedCwd = null;
			}
		} else if (method === 'shellResize') {
			const [columns, rows] = args as number[];
			if (![columns, rows].every((n) => Number.isInteger(n) && n > 0 && n <= 65535))
				throw new Error('Invalid shell dimensions');
			await this.control({ action: 'resize', columns, rows }, signal);
			this.resizeGeneration++;
		} else if (method === 'shellSuspend' || method === 'shellResume') {
			try {
				await this.control(
					{ action: method === 'shellSuspend' ? 'suspend' : 'resume' },
					AbortSignal.any([signal, AbortSignal.timeout(2000)])
				);
			} catch (e) {
				if ((e as Error)?.name === 'TimeoutError')
					throw new Error('Finish the current shell command before running a program.');
				throw e;
			}
		}
	}
	dispose() {
		this.finish(undefined, false);
	}
}
