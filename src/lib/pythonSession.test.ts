import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PythonSessionDisplayEvent, PythonSessionStreamEvent } from './pythonSession';

type SessionRequest = Record<string, any>;

const workers: SessionWorker[] = [];
/** Scripts the worker side of the session protocol; return nothing to leave a request pending. */
let respond: (worker: SessionWorker, request: SessionRequest) => void;
let loadError: string | undefined;

class SessionWorker {
	onmessage: ((event: MessageEvent) => void) | null = null;
	onerror: ((event: ErrorEvent) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	terminate = vi.fn();
	postMessage = vi.fn((message: Record<string, any>) => {
		queueMicrotask(() => {
			if (message.load) this.emit(loadError ? { error: loadError } : { load: true });
			else if (message.session) respond(this, message.session);
		});
	});
	constructor() {
		workers.push(this);
	}
	emit(data: unknown) {
		this.onmessage?.({ data } as MessageEvent);
	}
	reply(request: SessionRequest, message: Record<string, unknown>) {
		this.emit({ session: { id: request.id, ...message } });
	}
	requests(type: string): SessionRequest[] {
		return this.postMessage.mock.calls
			.map(([message]) => message.session)
			.filter((request) => request?.type === type);
	}
}

import { createPythonSession } from './pythonSession';
import Hy from './playground/hy';

const settle = async () => {
	for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

beforeEach(() => {
	vi.stubGlobal('Worker', SessionWorker);
	workers.length = 0;
	loadError = undefined;
	respond = (worker, request) => {
		if (request.type === 'execute') worker.reply(request, { done: { status: 'ok' } });
	};
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('createPythonSession', () => {
	it('runs cells through one worker and routes their events', async () => {
		const sessionStreams: PythonSessionStreamEvent[] = [];
		const displays: PythonSessionDisplayEvent[] = [];
		const session = await createPythonSession({
			runtimeAssets: '/assets/',
			maxDisplayBytes: 4096,
			workspaceLimits: { maxFileBytes: 64 },
			onStream: (event) => sessionStreams.push(event),
			onDisplay: (event) => displays.push(event)
		});
		expect(workers).toHaveLength(1);
		expect(session.executionCount).toBe(0);
		respond = (worker, request) => {
			worker.reply(request, { event: 'stream', name: 'stdout', text: 'out' });
			worker.reply(request, { event: 'stream', name: 'stderr', text: 'err' });
			worker.reply(request, {
				event: 'display',
				type: 'display_data',
				data: { 'text/html': '<b>x</b>' },
				metadata: { note: 1 }
			});
			worker.reply(request, {
				event: 'display',
				type: 'execute_result',
				data: { 'text/plain': '2' },
				metadata: {}
			});
			// Events of another request never reach this execute.
			worker.emit({ session: { id: -1, event: 'stream', name: 'stdout', text: 'stray' } });
			worker.reply(request, { done: { status: 'ok', error: null } });
		};
		const first = await session.execute('1 + 1', {
			cellId: 'cell-a',
			stdin: 'input',
			workspaceFiles: [{ path: 'data\\input.txt', content: 'x' }]
		});
		expect(first).toEqual({
			status: 'ok',
			executionCount: 1,
			cellId: 'cell-a',
			stateLost: false
		});
		expect(sessionStreams).toEqual([
			{ name: 'stdout', text: 'out', cellId: 'cell-a' },
			{ name: 'stderr', text: 'err', cellId: 'cell-a' }
		]);
		expect(displays).toEqual([
			{
				type: 'display_data',
				data: { 'text/html': '<b>x</b>' },
				metadata: { note: 1 },
				cellId: 'cell-a'
			},
			{
				type: 'execute_result',
				data: { 'text/plain': '2' },
				metadata: {},
				cellId: 'cell-a',
				executionCount: 1
			}
		]);
		const [request] = workers[0].requests('execute');
		expect(request).toMatchObject({
			type: 'execute',
			code: '1 + 1',
			executionCount: 1,
			stdin: 'input',
			workspaceFiles: [{ path: 'data/input.txt', content: 'x' }],
			workspaceLimits: { maxFileBytes: 64 },
			maxDisplayBytes: 4096
		});
		expect(request.interrupt).toBeInstanceOf(SharedArrayBuffer);

		// Per-execute handlers replace the session handlers; cells without an id carry none.
		const cellStreams: PythonSessionStreamEvent[] = [];
		const second = await session.execute('2', { onStream: (event) => cellStreams.push(event) });
		expect(second).toEqual({ status: 'ok', executionCount: 2, stateLost: false });
		expect(cellStreams).toEqual([
			{ name: 'stdout', text: 'out' },
			{ name: 'stderr', text: 'err' }
		]);
		expect(sessionStreams).toHaveLength(2);
		expect(displays).toHaveLength(4);
		expect(session.executionCount).toBe(2);
		expect(workers).toHaveLength(1);
		expect(workers[0].terminate).not.toHaveBeenCalled();
		await session.dispose();
		expect(workers[0].terminate).toHaveBeenCalledOnce();
	});

	it('resolves Python errors, rejects runtime failures, and keeps the worker for both', async () => {
		const session = await createPythonSession();
		const error = { ename: 'ValueError', evalue: 'bad', traceback: ['ValueError: bad'] };
		respond = (worker, request) => worker.reply(request, { done: { status: 'error', error } });
		await expect(session.execute('raise ValueError("bad")')).resolves.toEqual({
			status: 'error',
			executionCount: 1,
			error,
			stateLost: false
		});
		respond = (worker, request) => worker.reply(request, { failed: 'Package download failed' });
		await expect(session.execute('import numpy')).rejects.toThrow('Package download failed');
		respond = (worker, request) => worker.reply(request, { done: { status: 'unknown' } });
		await expect(session.execute('1')).rejects.toThrow('Invalid Python session result');
		respond = (worker, request) => worker.reply(request, { done: { status: 'ok' } });
		await expect(session.execute('1')).resolves.toMatchObject({
			status: 'ok',
			executionCount: 4
		});
		expect(workers).toHaveLength(1);
		expect(workers[0].terminate).not.toHaveBeenCalled();
		await session.dispose();
	});

	it('rejects invalid arguments before dispatch and a second operation as busy', async () => {
		const session = await createPythonSession({ workspaceLimits: { maxFileBytes: 4 } });
		await expect(session.execute(1 as never)).rejects.toMatchObject({
			code: 'runtime-configuration'
		});
		await expect(session.execute('1', { stdin: 1 as never })).rejects.toThrow('stdin');
		await expect(session.execute('1', { timeoutMs: 0 })).rejects.toThrow('timeoutMs');
		for (const path of ['/abs.txt', '../up.txt', 'a/../b.txt', '']) {
			await expect(
				session.execute('1', { workspaceFiles: [{ path, content: '' }] })
			).rejects.toMatchObject({ name: 'WorkspaceValidationError', code: 'invalid-path' });
			await expect(session.readFile(path)).rejects.toMatchObject({ code: 'invalid-path' });
			await expect(session.writeFiles([{ path, content: '' }])).rejects.toMatchObject({
				code: 'invalid-path'
			});
		}
		await expect(session.listFiles('/tmp')).rejects.toMatchObject({ code: 'invalid-path' });
		await expect(session.listFiles('../up')).rejects.toMatchObject({ code: 'invalid-path' });
		await expect(
			session.writeFiles([{ path: 'big.txt', content: '12345' }])
		).rejects.toMatchObject({ code: 'file-size-limit' });
		await expect(session.readFile('a.txt', { maxBytes: -1 })).rejects.toThrow('maxBytes');
		expect(workers[0].postMessage).toHaveBeenCalledTimes(1);
		expect(session.executionCount).toBe(0);

		respond = () => {};
		const pending = session.execute('while True: pass');
		await settle();
		for (const operation of [
			() => session.execute('2'),
			() => session.readFile('a.txt'),
			() => session.listFiles(),
			() => session.writeFiles([])
		]) {
			await expect(operation()).rejects.toMatchObject({ name: 'BusyError', code: 'busy' });
		}
		const [request] = workers[0].requests('execute');
		workers[0].reply(request, { done: { status: 'ok' } });
		await expect(pending).resolves.toMatchObject({ status: 'ok', executionCount: 1 });
		await session.dispose();
		await expect(createPythonSession({ maxDisplayBytes: 0 })).rejects.toThrow(
			'maxDisplayBytes'
		);
		await expect(createPythonSession({ interruptGraceMs: 1.5 })).rejects.toThrow(
			'interruptGraceMs'
		);
	});

	it('interrupts through the shared buffer and keeps interpreter state', async () => {
		const onStateLost = vi.fn();
		const session = await createPythonSession({ onStateLost });
		expect(session.interrupt()).toBe(false);
		respond = () => {};
		const pending = session.execute('while True: pass', { cellId: 'loop' });
		await settle();
		const [request] = workers[0].requests('execute');
		const signal = new Uint8Array(request.interrupt);
		workers[0].reply(request, { event: 'started' });
		expect(signal[0]).toBe(0);
		expect(session.interrupt()).toBe(true);
		// SIGINT for running bytecode, and a message for a cell that is waiting in an await.
		expect(signal[0]).toBe(2);
		expect(workers[0].requests('interrupt')).toHaveLength(1);
		expect(session.interrupt()).toBe(true);
		expect(workers[0].requests('interrupt')).toHaveLength(1);
		const error = { ename: 'KeyboardInterrupt', evalue: '', traceback: ['KeyboardInterrupt'] };
		workers[0].reply(request, { done: { status: 'interrupted', error } });
		await expect(pending).resolves.toEqual({
			status: 'interrupted',
			executionCount: 1,
			cellId: 'loop',
			error,
			interruptReason: 'interrupt',
			stateLost: false
		});
		expect(workers[0].terminate).not.toHaveBeenCalled();
		expect(onStateLost).not.toHaveBeenCalled();

		// The signal of a finished execute is cleared before the next request.
		signal[0] = 2;
		respond = (worker, next) => {
			expect(new Uint8Array(next.interrupt)[0]).toBe(0);
			// The code raised KeyboardInterrupt itself: no host reason is attached.
			worker.reply(next, { done: { status: 'interrupted' } });
		};
		await expect(session.execute('raise KeyboardInterrupt')).resolves.toEqual({
			status: 'interrupted',
			executionCount: 2,
			stateLost: false
		});
		// A cell that finished before the interrupt landed keeps its own status.
		respond = () => {};
		const finished = session.execute('1');
		await settle();
		session.interrupt();
		workers[0].reply(workers[0].requests('execute')[2], { done: { status: 'ok' } });
		await expect(finished).resolves.toEqual({
			status: 'ok',
			executionCount: 3,
			stateLost: false
		});
		expect(workers).toHaveLength(1);
		await session.dispose();
	});

	it('withholds the signal while packages install and sends it once the code starts', async () => {
		const session = await createPythonSession();
		respond = () => {};
		const pending = session.execute('import numpy\nwhile True: pass');
		await settle();
		const [request] = workers[0].requests('execute');
		const signal = new Uint8Array(request.interrupt);
		session.interrupt();
		// Raising KeyboardInterrupt inside the package installer would leave it half done.
		expect(signal[0]).toBe(0);
		expect(workers[0].requests('interrupt')).toHaveLength(1);
		// The cancellation arrived too late to skip the code: signal it now.
		workers[0].reply(request, { event: 'started' });
		expect(signal[0]).toBe(2);
		workers[0].reply(request, { done: { status: 'interrupted' } });
		await expect(pending).resolves.toMatchObject({
			status: 'interrupted',
			interruptReason: 'interrupt',
			stateLost: false
		});
		await session.dispose();
	});

	it.each([
		['interrupt', {}],
		['timeout', { timeoutMs: 500 }],
		['abort', {}]
	] as const)(
		'terminates an unresponsive worker after the grace period: %s',
		async (reason, executeOptions) => {
			vi.useFakeTimers();
			const onStateLost = vi.fn();
			const session = await createPythonSession({ interruptGraceMs: 300, onStateLost });
			await session.execute('kept = 1');
			respond = () => {};
			const controller = new AbortController();
			const pending = session.execute('while True: pass', {
				...executeOptions,
				signal: controller.signal
			});
			await settle();
			if (reason === 'interrupt') session.interrupt();
			else if (reason === 'abort') controller.abort();
			else await vi.advanceTimersByTimeAsync(500);
			await vi.advanceTimersByTimeAsync(299);
			expect(workers[0].terminate).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(workers[0].terminate).toHaveBeenCalledOnce();
			await expect(pending).resolves.toEqual({
				status: 'interrupted',
				executionCount: 2,
				interruptReason: reason,
				stateLost: true
			});
			expect(onStateLost).toHaveBeenCalledExactlyOnceWith({ reason });
			expect(session.executionCount).toBe(0);

			// The next execute transparently starts a fresh interpreter.
			respond = (worker, request) => worker.reply(request, { done: { status: 'ok' } });
			await expect(session.execute('1')).resolves.toEqual({
				status: 'ok',
				executionCount: 1,
				stateLost: false
			});
			expect(workers).toHaveLength(2);
			expect(workers[1].postMessage.mock.calls[0][0]).toMatchObject({ load: true });
			expect(onStateLost).toHaveBeenCalledOnce();
			await session.dispose();
		}
	);

	it('falls back to termination when shared memory is unavailable', async () => {
		vi.stubGlobal('crossOriginIsolated', false);
		vi.useFakeTimers();
		const session = await createPythonSession({ interruptGraceMs: 100 });
		respond = () => {};
		const pending = session.execute('while True: pass');
		await settle();
		const [request] = workers[0].requests('execute');
		expect(request.interrupt).toBeInstanceOf(ArrayBuffer);
		workers[0].reply(request, { event: 'started' });
		session.interrupt();
		// A copied buffer cannot signal the worker; a waiting cell can still be cancelled.
		expect(new Uint8Array(request.interrupt)[0]).toBe(0);
		expect(workers[0].requests('interrupt')).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(100);
		await expect(pending).resolves.toMatchObject({ status: 'interrupted', stateLost: true });
		expect(workers[0].terminate).toHaveBeenCalledOnce();
		await session.dispose();
	});

	it('does not dispatch an execute whose signal is already aborted', async () => {
		const session = await createPythonSession();
		await expect(
			session.execute('1', { signal: AbortSignal.abort(), cellId: 'skipped' })
		).resolves.toEqual({
			status: 'interrupted',
			executionCount: 0,
			cellId: 'skipped',
			interruptReason: 'abort',
			stateLost: false
		});
		expect(workers[0].requests('execute')).toHaveLength(0);
		await expect(session.execute('1')).resolves.toMatchObject({
			status: 'ok',
			executionCount: 1
		});
		await session.dispose();
	});

	it('restarts with a fresh worker and settles a running execute', async () => {
		const onStateLost = vi.fn();
		const session = await createPythonSession({ onStateLost });
		await session.execute('value = 1');
		respond = () => {};
		const pending = session.execute('while True: pass');
		await settle();
		const restarting = session.restart();
		expect(session.restart()).toBe(restarting);
		await expect(session.execute('1')).rejects.toMatchObject({ code: 'busy' });
		await restarting;
		await expect(pending).resolves.toEqual({
			status: 'interrupted',
			executionCount: 2,
			interruptReason: 'interrupt',
			stateLost: true
		});
		// An explicit restart is not reported as lost state.
		expect(onStateLost).not.toHaveBeenCalled();
		expect(workers).toHaveLength(2);
		expect(workers[0].terminate).toHaveBeenCalledOnce();
		expect(session.executionCount).toBe(0);
		respond = (worker, request) => worker.reply(request, { done: { status: 'ok' } });
		await expect(session.execute('1')).resolves.toMatchObject({ executionCount: 1 });
		expect(workers[1].requests('execute')).toHaveLength(1);

		// An idle restart, and a failed one that the next call recovers from.
		await session.restart();
		expect(workers).toHaveLength(3);
		loadError = 'startup failed';
		await expect(session.restart()).rejects.toThrow('startup failed');
		loadError = undefined;
		await expect(session.execute('1')).resolves.toMatchObject({ executionCount: 1 });
		expect(onStateLost).not.toHaveBeenCalled();
		await session.dispose();
	});

	it('reads, lists and writes files in the working directory', async () => {
		const session = await createPythonSession({ workspaceLimits: { maxFiles: 2 } });
		const bytes = new Uint8Array([1, 2, 3]);
		const listing = {
			entries: [{ path: 'out/a.txt', type: 'file', size: 3 }],
			truncated: false
		};
		respond = (worker, request) => {
			if (request.type === 'readFile') {
				worker.reply(
					request,
					request.path === 'missing' ? { failed: 'No such file' } : { done: bytes }
				);
			} else if (request.type === 'listFiles') worker.reply(request, { done: listing });
			else worker.reply(request, { done: true });
		};
		await expect(session.readFile('out\\a.txt', { maxBytes: 10 })).resolves.toBe(bytes);
		expect(workers[0].requests('readFile')[0]).toMatchObject({
			path: 'out/a.txt',
			maxBytes: 10
		});
		await expect(session.readFile('missing')).rejects.toThrow('No such file');
		await expect(session.listFiles()).resolves.toEqual(listing);
		await expect(session.listFiles('out', { recursive: true, maxEntries: 5 })).resolves.toEqual(
			listing
		);
		expect(workers[0].requests('listFiles')).toMatchObject([
			{ directory: undefined, recursive: false, maxEntries: 1000 },
			{ directory: 'out', recursive: true, maxEntries: 5 }
		]);
		await session.writeFiles([{ path: 'in/data.csv', content: 'a,b' }]);
		expect(workers[0].requests('writeFiles')[0]).toMatchObject({
			files: [{ path: 'in/data.csv', content: 'a,b' }],
			workspaceLimits: { maxFiles: 2 }
		});
		// File requests do not count as executes and never cost the interpreter.
		expect(session.executionCount).toBe(0);
		expect(workers[0].terminate).not.toHaveBeenCalled();

		respond = () => {};
		const pending = session.readFile('out/a.txt');
		await settle();
		await session.restart();
		await expect(pending).rejects.toThrow('restarted or disposed');
		await session.dispose();
	});

	it.each(['restart', 'dispose'] as const)(
		'cancels a file request replaced by %s before reaching the worker',
		async (replace) => {
			const session = await createPythonSession();
			const pending = session.readFile('output.txt');
			const cancelled = expect(pending).rejects.toThrow('restarted or disposed');
			await session[replace]();
			await cancelled;
			expect(workers.flatMap((worker) => worker.requests('readFile'))).toEqual([]);
			await session.dispose();
		}
	);

	it('reports a crashed worker and recovers on the next call', async () => {
		const onStateLost = vi.fn();
		const session = await createPythonSession({ onStateLost });
		await session.execute('value = 1');
		respond = (worker) => worker.onerror?.({ message: 'out of memory' } as ErrorEvent);
		await expect(session.execute('grow()')).rejects.toThrow('out of memory');
		expect(onStateLost).toHaveBeenCalledExactlyOnceWith({ reason: 'crash' });
		expect(session.executionCount).toBe(0);
		respond = (worker, request) => worker.reply(request, { done: { status: 'ok' } });
		await expect(session.execute('1')).resolves.toMatchObject({ executionCount: 1 });
		expect(workers).toHaveLength(2);

		// A failure while idle is noticed by the next call.
		workers[1].onerror?.({ message: 'idle failure' } as ErrorEvent);
		const listing = { entries: [], truncated: false };
		respond = (worker, request) => worker.reply(request, { done: listing });
		await expect(session.listFiles()).resolves.toEqual(listing);
		expect(onStateLost).toHaveBeenCalledTimes(2);
		expect(workers).toHaveLength(3);
		await session.dispose();
	});

	it('finishes the execute before rejecting with a handler error', async () => {
		const session = await createPythonSession();
		const failure = new Error('render failed');
		respond = (worker, request) => {
			worker.reply(request, { event: 'stream', name: 'stdout', text: 'a' });
			worker.reply(request, { event: 'stream', name: 'stdout', text: 'b' });
			worker.reply(request, { done: { status: 'ok' } });
		};
		const onStream = vi.fn(() => {
			throw failure;
		});
		await expect(session.execute('print("ab")', { onStream })).rejects.toBe(failure);
		expect(onStream).toHaveBeenCalledTimes(2);
		expect(workers[0].terminate).not.toHaveBeenCalled();
		await expect(session.execute('1')).resolves.toMatchObject({
			status: 'ok',
			executionCount: 2
		});
		await session.dispose();
	});

	it('settles pending work on dispose and rejects later calls', async () => {
		const onStateLost = vi.fn();
		const session = await createPythonSession({ onStateLost });
		respond = () => {};
		const pending = session.execute('while True: pass');
		await settle();
		const disposal = session.dispose();
		expect(session.dispose()).toBe(disposal);
		await disposal;
		await expect(pending).resolves.toMatchObject({ status: 'interrupted', stateLost: true });
		expect(onStateLost).not.toHaveBeenCalled();
		expect(workers[0].terminate).toHaveBeenCalledOnce();
		await expect(session.execute('1')).rejects.toThrow('disposed');
		await expect(session.readFile('a')).rejects.toThrow('disposed');
		await expect(session.restart()).rejects.toThrow('disposed');
		expect(() => session.interrupt()).toThrow('disposed');
		expect(workers).toHaveLength(1);
	});

	it('releases the worker when startup fails or is aborted', async () => {
		loadError = 'Pyodide failed to load';
		await expect(createPythonSession()).rejects.toThrow('Pyodide failed to load');
		expect(workers[0].terminate).toHaveBeenCalledOnce();
		loadError = undefined;
		const reason = new Error('navigated away');
		await expect(createPythonSession({ signal: AbortSignal.abort(reason) })).rejects.toBe(
			reason
		);
		expect(workers).toHaveLength(1);
	});

	it('is not available for other languages of the shared Pyodide worker', async () => {
		const sandbox = new Hy();
		await expect(sandbox.sessionRequest({ type: 'execute' })).rejects.toMatchObject({
			name: 'RuntimeConfigurationError'
		});
		expect(sandbox.sessionInterrupt()).toBe(false);
		await sandbox.dispose();
	});
});
