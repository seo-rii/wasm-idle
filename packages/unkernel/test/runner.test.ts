import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getEventListeners } from 'node:events';
import { assertProgram } from '../src/elf.js';
import type { GuestRequest, GuestResponse } from '../src/protocol.js';
import { createUnkernelRunner } from '../src/runner.js';
import type { UnkernelRunResult } from '../src/types.js';
import { elfFixture } from './fixtures.js';

type Reply = (response: GuestResponse) => void;
const result: UnkernelRunResult = { exitCode: 0, signal: null, stdout: '', stderr: '' };
const bytes = (text: string) => new TextEncoder().encode(text);

/**
 * Stands in for guest-worker.ts and records what each guest is asked to do. A snapshot holds the
 * name of its state. Real programs run in scripts/verify-gcc-cross-unkernel.mjs.
 */
class FixtureWorker {
	static guests: FixtureWorker[] = [];
	/** Handles a request in place of the default answer when it returns true. */
	static intercept?: (
		request: GuestRequest,
		reply: Reply,
		guest: FixtureWorker
	) => boolean | void;
	onmessage?: (event: { data: GuestResponse }) => void;
	onerror?: (event: { message: string }) => void;
	requests: GuestRequest[] = [];
	/** The snapshot that the guest started from. */
	from?: string;
	alive = true;
	constructor() {
		FixtureWorker.guests.push(this);
	}
	async postMessage(request: GuestRequest, transfer: ArrayBuffer[] = []) {
		request = structuredClone(request, { transfer });
		const reply: Reply = (data) => this.alive && this.onmessage?.({ data });
		if (request.type === 'prepare') {
			await undefined;
			if (!FixtureWorker.intercept?.(request, reply, this)) reply({ type: 'prepared' });
			return;
		}
		this.requests.push(request);
		const snapshot = request.type === 'open' && request.source.snapshot;
		if (request.type === 'open')
			this.from = snapshot ? new TextDecoder().decode(snapshot) : 'boot';
		await undefined;
		if (FixtureWorker.intercept?.(request, reply, this)) return;
		if (snapshot) reply({ type: 'returned', snapshot });
		const answers = {
			open: { module: {}, ...(this.from === 'boot' && { snapshot: bytes('base') }) },
			load: request.type === 'load' && request.once ? undefined : bytes('program'),
			run: result,
			blocks: new Uint8Array([1]),
			warm: bytes('warm')
		};
		if (request.type !== 'input')
			reply({ type: 'done', result: answers[request.type] as typeof result });
	}
	terminate() {
		this.alive = false;
	}
	/** What happened in this guest, for example `base: load run blocks`. */
	get history() {
		const names = this.requests.map(({ type }) => type).filter((type) => type !== 'open');
		return `${this.from}: ${names.join(' ')}`.trim();
	}
}

const guests = () => FixtureWorker.guests.filter(({ from }) => from);
const histories = () => guests().map(({ history }) => history);
const parked = () => guests().filter(({ alive }) => alive);
const intercept = (handle?: (typeof FixtureWorker)['intercept']) =>
	(FixtureWorker.intercept = handle);
const elf = elfFixture();
const start = () => createUnkernelRunner({ assetBaseUrl: 'https://example.test/unkernel' });

beforeEach(() => {
	FixtureWorker.guests = [];
	intercept();
	vi.stubGlobal('Worker', FixtureWorker);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response('asset'))
	);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('runner options', () => {
	it('honors an inherited abort signal before fetching any assets', async () => {
		class Options {
			assetBaseUrl = 'https://example.test/unkernel';
			get signal() {
				return AbortSignal.abort(new Error('left the page'));
			}
		}
		await expect(createUnkernelRunner(new Options())).rejects.toThrow('left the page');
		expect(fetch).not.toHaveBeenCalled();
		expect(FixtureWorker.guests).toHaveLength(0);
	});

	it('reads guest data and memory from getters', async () => {
		class Options {
			assetBaseUrl = 'https://example.test/unkernel';
			get timeZones() {
				return true;
			}
			get iconv() {
				return true;
			}
			get memoryMiB() {
				return 640;
			}
		}
		const archive = gzipSync(new Uint8Array(1024));
		vi.stubGlobal('fetch', async () => new Response(archive));
		const prepared = vi.fn();
		intercept((request) => {
			if (request.type === 'prepare') prepared(request.files);
		});
		const runner = await createUnkernelRunner(new Options());
		try {
			const open = guests()[0].requests.find((r) => r.type === 'open');
			expect(open?.source.memoryMiB).toBe(640);
			expect(prepared).toHaveBeenCalledWith(
				expect.objectContaining({ zoneinfo: expect.any(Blob), gconv: expect.any(Blob) })
			);
		} finally {
			runner.dispose();
		}
	});
});

describe('startup timeout', () => {
	const assetBaseUrl = 'https://example.test/unkernel';

	it('rejects an invalid timeout before requesting assets', async () => {
		await expect(createUnkernelRunner({ assetBaseUrl, timeoutMs: 0 })).rejects.toThrow(
			'timeoutMs'
		);
		expect(fetch).not.toHaveBeenCalled();
	});

	it('aborts pending downloads before creating a worker', async () => {
		vi.useFakeTimers();
		let pending: AbortSignal | undefined;
		vi.stubGlobal('fetch', async (_url: string, { signal }: { signal: AbortSignal }) => {
			if (pending) return new Response('asset');
			pending = signal;
			return new Promise((_, reject) => {
				signal.addEventListener('abort', () => reject(signal.reason), { once: true });
			});
		});
		const boot = expect(createUnkernelRunner({ assetBaseUrl, timeoutMs: 500 })).rejects.toThrow(
			'Execution timed out after 0.5 seconds.'
		);
		await vi.advanceTimersByTimeAsync(500);
		await boot;
		expect(pending?.aborted).toBe(true);
		expect(FixtureWorker.guests).toHaveLength(0);
	});

	it.each(['prepare', 'open'])('ends all workers when %s times out', async (stage) => {
		vi.useFakeTimers();
		intercept((request) => request.type === stage);
		const boot = expect(createUnkernelRunner({ assetBaseUrl, timeoutMs: 500 })).rejects.toThrow(
			'Execution timed out after 0.5 seconds.'
		);
		await vi.advanceTimersByTimeAsync(499);
		expect(FixtureWorker.guests.some(({ alive }) => alive)).toBe(true);
		await vi.advanceTimersByTimeAsync(1);
		await boot;
		expect(FixtureWorker.guests.some(({ alive }) => alive)).toBe(false);
	});

	it('allows a slow boot without changing the load timeout', async () => {
		vi.useFakeTimers();
		class Options {
			assetBaseUrl = assetBaseUrl;
			get timeoutMs() {
				return 90_000;
			}
		}
		intercept((request, reply) => {
			if (request.type !== 'prepare') return request.type === 'load';
			setTimeout(() => reply({ type: 'prepared' }), 70_000);
			return true;
		});
		const [runner] = await Promise.all([
			createUnkernelRunner(new Options()),
			vi.advanceTimersByTimeAsync(70_000)
		]);
		try {
			const load = expect(runner.load(elf)).rejects.toThrow(
				'Execution timed out after 60 seconds.'
			);
			await vi.advanceTimersByTimeAsync(60_000);
			await load;
		} finally {
			runner.dispose();
		}
	});
});

describe('guest memory', () => {
	it.each([null, '640', 0, 383, 384.5, 2049, NaN, Infinity])(
		'rejects %j before downloading or starting a guest',
		async (memoryMiB) => {
			await expect(
				createUnkernelRunner({
					assetBaseUrl: 'https://example.test/unkernel/',
					memoryMiB: memoryMiB as number
				})
			).rejects.toThrow(/memoryMiB/);
			expect(fetch).not.toHaveBeenCalled();
			expect(FixtureWorker.guests).toHaveLength(0);
		}
	);

	it.each([undefined, 384, 640, 2048])(
		'keeps the memory setting %s on boot and restore',
		async (memoryMiB) => {
			const runner = await createUnkernelRunner({
				assetBaseUrl: 'https://example.test/unkernel/',
				memoryMiB
			});
			try {
				await runner.run(elf);
				await runner.run(elf, { aonohako: { addressSpaceMiB: 512 } });
				expect(histories()).toEqual(['boot: load run', 'base: load run']);
				for (const guest of guests()) {
					const request = guest.requests.find((r) => r.type === 'open');
					expect(request?.source.memoryMiB).toBe(memoryMiB);
				}
			} finally {
				runner.dispose();
			}
		}
	);
});

describe('guest reuse', () => {
	it('boots once and gives every run its own guest from a snapshot', async () => {
		const runner = await start();
		const program = await runner.load(elf);
		await program.run();
		// The first run records the code that it translated. The next guest translates it ahead.
		await vi.waitFor(() =>
			expect(histories()).toEqual(['boot: load run blocks', 'program: warm'])
		);
		await program.run();
		await program.run();
		await vi.waitFor(() =>
			expect(histories()).toEqual([
				'boot: load run blocks',
				'program: warm run',
				'warm: run',
				'warm:'
			])
		);
		await runner.run(elf, { aonohako: {} });
		// A program that runs once leaves nothing to prepare.
		expect(histories().slice(4)).toEqual(['base: load run']);
		expect(histories().filter((history) => history.startsWith('boot'))).toHaveLength(1);
	});

	it('frees every guest after its use', async () => {
		const runner = await start();
		const program = await runner.load(elf);
		for (let i = 0; i < 5; i++) await program.run();
		await vi.waitFor(() => expect(parked().map(({ history }) => history)).toEqual(['warm:']));
		program.dispose();
		await vi.waitFor(() => expect(parked()).toEqual([]));
		await expect(program.run()).rejects.toThrow('The program is disposed.');
		runner.dispose();
		expect(FixtureWorker.guests.filter(({ alive }) => alive)).toEqual([]);
	});

	it('transfers a private copy of preloaded input and keeps the original bytes usable', async () => {
		const runner = await start();
		const sent = vi.spyOn(FixtureWorker.prototype, 'postMessage');
		try {
			const bytes = Uint8Array.of(1, 2, 3, 4);
			const running = runner.run(elf, { stdin: bytes.subarray(1, 3), aonohako: {} });
			bytes[1] = 9;
			await expect(running).resolves.toEqual(result);
			const request = sent.mock.calls
				.map(([message]) => message)
				.find((m) => m.type === 'run');
			const received = guests()[0].requests.find((m) => m.type === 'run');
			expect(request?.input?.byteLength).toBe(0);
			expect(received?.input).toEqual(Uint8Array.of(2, 3));
			expect(bytes).toEqual(Uint8Array.of(1, 9, 3, 4));
		} finally {
			sent.mockRestore();
			runner.dispose();
		}
	});

	it('gives a restored guest the file that its snapshot still maps, except in a job', async () => {
		const runner = await start();
		for (const aonohako of [undefined, { runId: 7 }]) {
			const program = await runner.load(elf, { aonohako });
			const count = guests().length;
			await program.run();
			await vi.waitFor(() => expect(guests()).toHaveLength(count + 1));
			const [open] = guests().at(-1)!.requests;
			const file = open.type === 'open' ? open.source.elf : undefined;
			if (aonohako) expect(file).toBeUndefined();
			else expect(file).toEqual(elf);
		}
	});

	it('keeps the loaded checkpoint when the first run records no translated blocks', async () => {
		intercept((request, reply) => {
			if (request.type !== 'blocks') return;
			reply({ type: 'done', result: new Uint8Array() });
			return true;
		});
		const runner = await start();
		try {
			const program = await runner.load(elf);
			for (let i = 0; i < 3; i++) await expect(program.run()).resolves.toEqual(result);
			// No warm request, no second recording, and a fresh guest for each run.
			await vi.waitFor(() =>
				expect(histories()).toEqual([
					'boot: load run blocks',
					'program: run',
					'program: run',
					'program:'
				])
			);
		} finally {
			runner.dispose();
		}
	});

	it('restores the last good snapshot when translating ahead fails', async () => {
		intercept((request, reply) => {
			if (request.type !== 'warm') return;
			reply({ type: 'done', result: undefined });
			return true;
		});
		const runner = await start();
		const program = await runner.load(elf);
		for (let i = 0; i < 3; i++) await expect(program.run()).resolves.toEqual(result);
		await vi.waitFor(() =>
			expect(histories()).toEqual([
				'boot: load run blocks',
				'program: warm',
				'program: run',
				'program: run',
				'program:'
			])
		);
	});

	it('takes a snapshot back from a guest that is cancelled while it reads', async () => {
		const runner = await start();
		const program = await runner.load(elf);
		await program.run();
		await vi.waitFor(() => expect(histories()[1]).toBe('program: warm'));
		// Another program takes the place of the prepared guest.
		await runner.load(elf);
		let giveBack: (() => void) | undefined;
		intercept((request, reply) => {
			if (request.type !== 'open' || giveBack) return;
			const snapshot = request.source.snapshot!;
			giveBack = () => reply({ type: 'returned', snapshot });
			return true;
		});
		const controller = new AbortController();
		const cancelled = program.run({ signal: controller.signal });
		await vi.waitFor(() => expect(giveBack).toBeDefined());
		const reader = guests().at(-1)!;
		controller.abort(new Error('cancelled'));
		await expect(cancelled).rejects.toThrow('cancelled');
		const next = program.run();
		await new Promise((resolve) => setTimeout(resolve));
		expect(reader.alive).toBe(true);
		giveBack!();
		expect(reader.alive).toBe(false);
		await expect(next).resolves.toEqual(result);
		expect(histories()).toContain('warm: run');
	});

	it('takes back the snapshot from a spare replaced by another program', async () => {
		const runner = await start();
		try {
			const program = await runner.load(elf);
			let giveBack: (() => void) | undefined;
			intercept((request, reply) => {
				if (request.type !== 'open' || giveBack) return;
				const snapshot = request.source.snapshot!;
				giveBack = () => reply({ type: 'returned', snapshot });
				return true;
			});
			await program.run();
			await vi.waitFor(() => expect(giveBack).toBeDefined());
			const reader = guests().at(-1)!;
			await runner.load(elf);
			expect(reader.alive).toBe(true);
			giveBack!();
			expect(reader.alive).toBe(false);
			await expect(program.run()).resolves.toEqual(result);
			expect(histories()).toContain('program: run blocks');
		} finally {
			runner.dispose();
		}
	});

	it.each(['timeout', 'program disposal', 'runner disposal'])(
		'stops a cancelled reader that never returns a snapshot on %s',
		async (finish) => {
			const runner = await start();
			try {
				const program = await runner.load(elf);
				// Force the next run to restore the program in the foreground.
				await runner.load(elf);
				let reading!: () => void;
				const opened = new Promise<void>((resolve) => (reading = resolve));
				intercept((request) => {
					if (request.type !== 'open') return;
					reading();
					return true;
				});
				const controller = new AbortController();
				const run = program.run({ signal: controller.signal });
				await opened;
				const reader = guests().at(-1)!;
				controller.abort(new Error('cancelled'));
				await expect(run).rejects.toThrow('cancelled');
				expect(reader.alive).toBe(true);
				intercept();

				if (finish === 'timeout') {
					vi.useFakeTimers();
					const waiting = expect(program.run({ timeoutMs: 500 })).rejects.toThrow(
						'timed out'
					);
					await Promise.all([waiting, vi.advanceTimersByTimeAsync(500)]);
					expect(reader.alive).toBe(false);
					const retry = expect(program.run({ timeoutMs: 500 })).resolves.toEqual(result);
					await Promise.all([retry, vi.advanceTimersByTimeAsync(500)]);
				} else {
					if (finish === 'program disposal') program.dispose();
					else runner.dispose();
					await vi.waitFor(() => expect(reader.alive).toBe(false));
				}
			} finally {
				runner.dispose();
			}
		}
	);

	it('keeps the snapshot when the thread that needs it never gets ready', async () => {
		const runner = await start();
		// The threads that load the SDK from now on hang.
		intercept((request) => request.type === 'prepare');
		const program = await runner.load(elf);
		await program.run();
		await expect(runner.load(elf, { timeoutMs: 20 })).rejects.toThrow('timed out');
		intercept();
		// One more was started before the network came back.
		await expect(runner.load(elf, { timeoutMs: 20 })).rejects.toThrow('timed out');
		await expect(runner.load(elf)).resolves.toBeDefined();
		await expect(program.run()).resolves.toEqual(result);
		expect(histories().filter((history) => history.startsWith('boot'))).toHaveLength(1);
	});

	it('replaces threads that failed while nobody used them', async () => {
		let online = false;
		intercept((request, reply, guest) => {
			if (request.type !== 'prepare' || online || guest === FixtureWorker.guests[0]) return;
			reply({ type: 'error', message: 'Could not load the unkernel SDK' });
			return true;
		});
		const runner = await start();
		const first = await runner.load(elf);
		online = true;
		await expect(runner.load(elf)).resolves.toBeDefined();
		expect(histories()).toEqual(['boot: load', 'base: load']);
		// The guest that waits with the second program crashes.
		guests()[1].onerror?.({ message: 'out of memory' });
		const third = await runner.load(elf);
		guests()[2].onerror?.({ message: 'out of memory' });
		await expect(third.run()).resolves.toEqual(result);
		await expect(first.run()).resolves.toEqual(result);
	});

	it('starts a program again when a crash loses its snapshot', async () => {
		const runner = await start();
		const program = await runner.load(elf);
		let crashes = 0;
		intercept((request, _reply, guest) => {
			if (request.type !== 'open' || crashes++) return;
			guest.onerror?.({ message: 'out of memory' });
			return true;
		});
		await program.run();
		await expect(program.run()).resolves.toEqual(result);
		expect(histories().slice(0, 3)).toEqual([
			'boot: load run blocks',
			'program:',
			'base: load run blocks'
		]);
	});

	it.each([2, 3, 4])('still runs when creating worker %i fails', async (failAt) => {
		let attempts = 0;
		vi.stubGlobal(
			'Worker',
			class extends FixtureWorker {
				constructor() {
					if (++attempts === failAt) throw new Error('worker limit');
					super();
				}
			}
		);
		const runner = await start();
		try {
			const program = await runner.load(elf);
			for (let i = 0; i < 3; i++) await expect(program.run()).resolves.toEqual(result);
			expect(attempts).toBeGreaterThan(failAt);
		} finally {
			runner.dispose();
		}
		expect(FixtureWorker.guests.filter(({ alive }) => alive)).toEqual([]);
	});

	it('reports a worker limit only when the run needs another worker', async () => {
		let blocked = true;
		vi.stubGlobal(
			'Worker',
			class extends FixtureWorker {
				constructor() {
					if (blocked && FixtureWorker.guests.length) throw new Error('worker limit');
					super();
				}
			}
		);
		const runner = await start();
		try {
			const program = await runner.load(elf);
			await expect(program.run()).resolves.toEqual(result);
			expect(parked()).toEqual([]);
			await expect(program.run()).rejects.toThrow('worker limit');
			blocked = false;
			await expect(program.run()).resolves.toEqual(result);
			expect(histories()).toContain('program: run blocks');
		} finally {
			runner.dispose();
		}
	});

	it('terminates the worker if sending prepare throws', async () => {
		vi.stubGlobal(
			'Worker',
			class extends FixtureWorker {
				postMessage(request: GuestRequest, transfer?: ArrayBuffer[]) {
					if (request.type === 'prepare') throw new Error('could not send');
					return super.postMessage(request, transfer);
				}
			}
		);
		await expect(start()).rejects.toThrow('could not send');
		expect(FixtureWorker.guests.filter(({ alive }) => alive)).toEqual([]);
	});

	it('can restore a snapshot after sending open throws', async () => {
		let fail = false;
		vi.stubGlobal(
			'Worker',
			class extends FixtureWorker {
				postMessage(request: GuestRequest, transfer?: ArrayBuffer[]) {
					if (fail && request.type === 'open') {
						fail = false;
						throw new Error('could not send');
					}
					return super.postMessage(request, transfer);
				}
			}
		);
		const runner = await start();
		try {
			const program = await runner.load(elf);
			await runner.load(elf);
			fail = true;
			await expect(program.run()).rejects.toThrow('could not send');
			vi.useFakeTimers();
			const retry = expect(program.run({ timeoutMs: 500 })).resolves.toEqual(result);
			await Promise.all([retry, vi.advanceTimersByTimeAsync(500)]);
			expect(histories()).toContain('program: run blocks');
		} finally {
			runner.dispose();
		}
		expect(FixtureWorker.guests.filter(({ alive }) => alive)).toEqual([]);
	});

	it('starts a program again when its snapshot is too large to keep', async () => {
		const large = new Uint8Array((128 << 20) + 1);
		intercept((request, reply) => {
			if (request.type !== 'load') return;
			reply({ type: 'done', result: large });
			return true;
		});
		const runner = await start();
		const program = await runner.load(elf);
		await program.run();
		await program.run();
		expect(histories()).toEqual(['boot: load run', 'base: load run']);
	});
});

describe('operations', () => {
	it('accepts ELF files up to 32 MiB for judge jobs and 64 MiB for ordinary runs', () => {
		const padded = new Uint8Array((64 << 20) + 1);
		padded.set(elf);
		// Validate views without copying the padding into a worker.
		assertProgram(padded.subarray(0, 32 << 20), true);
		assertProgram(padded.subarray(0, 64 << 20), false);
		expect(() => assertProgram(padded, false)).toThrow('64 MiB');
	});

	it.each(['load', 'run'] as const)(
		'rejects a judge ELF over 32 MiB before %s reaches the guest',
		async (method) => {
			const runner = await start();
			try {
				const padded = new Uint8Array((32 << 20) + 1);
				padded.set(elf);
				await expect(runner[method](padded, { aonohako: {} })).rejects.toThrow('32 MiB');
				expect(histories()).toEqual(['boot:']);
			} finally {
				runner.dispose();
			}
		}
	);

	it('accepts preloaded judge input beyond 8 MiB unless the caller sets a lower limit', async () => {
		const runner = await start();
		try {
			const stdin = new Uint8Array((8 << 20) + 1);
			await expect(runner.run(elf, { aonohako: {}, stdin })).resolves.toEqual(result);
			await expect(
				runner.run(elf, { aonohako: { stdinBytes: 8 << 20 }, stdin })
			).rejects.toThrow('exceeds 8388608 bytes');
			await expect(
				runner.run(elf, { aonohako: {}, stdin: new Uint8Array((64 << 20) + 1) })
			).rejects.toThrow('exceeds 67108864 bytes');
			expect(histories()).toEqual(['boot: load run']);
		} finally {
			runner.dispose();
		}
	});

	it('checks programs, options and input before it uses a guest', async () => {
		const runner = await start();
		await expect(runner.load(elf.subarray(0, 20))).rejects.toThrow('Expected an ELF');
		await expect(runner.load(elf, { aonohako: { cpus: 0 } })).rejects.toThrow('cpus');
		await expect(runner.load(elf, { timeoutMs: 0 })).rejects.toThrow('timeoutMs');
		const program = await runner.load(elf);
		await expect(program.run({ stdin: 'x'.repeat(65537) })).rejects.toThrow('exceeds 64 KiB');
		await expect(program.run({ stdin: 'λ'.repeat(32769) })).rejects.toThrow('exceeds 64 KiB');
		await expect(program.run({ stdin: 1 as never })).rejects.toThrow('text or Uint8Array');
		const job = await runner.load(elf, { aonohako: { stdinBytes: 3 } });
		await expect(job.run({ stdin: 'abcd' })).rejects.toThrow('exceeds 3 bytes');
		expect(histories()).toEqual(['boot: load', 'base: load']);
	});

	function captureInput() {
		const inputs: (Uint8Array | null)[] = [];
		intercept((request, reply) => {
			if (request.type === 'input') {
				inputs.push(request.bytes);
				reply(request.bytes ? { type: 'read' } : { type: 'done', result });
			} else if (request.type === 'run') reply({ type: 'read' });
			else return;
			return true;
		});
		return inputs;
	}

	const stream = (...chunks: (string | Uint8Array)[]) =>
		new ReadableStream<string | Uint8Array>({
			pull(controller) {
				const chunk = chunks.shift();
				if (chunk === undefined) controller.close();
				else controller.enqueue(chunk);
			}
		});

	it('reads a stream only when the guest asks, and limits its total', async () => {
		const inputs = captureInput();
		const runner = await start();
		const program = await runner.load(elf);
		await expect(program.run({ stdin: stream('a\n', 'b\n') })).resolves.toEqual(result);
		expect(inputs).toEqual([new Uint8Array([97, 10]), new Uint8Array([98, 10]), null]);
		await expect(program.run({ stdin: stream('x'.repeat(65536), 'y') })).rejects.toThrow(
			'exceeds 64 KiB'
		);
		const failing = new ReadableStream<string>({
			pull() {
				throw new Error('The terminal closed.');
			}
		});
		await expect(program.run({ stdin: failing })).rejects.toThrow('The terminal closed.');
	});

	it.each(['abort', 'early exit', 'exit with data in flight'])(
		'stops a pending stream read on %s',
		async (stop) => {
			let finish!: () => void;
			const inputs: (Uint8Array | null)[] = [];
			intercept((request, reply) => {
				if (request.type === 'run') {
					finish = () => reply({ type: 'done', result });
					reply({ type: 'read' });
				} else if (request.type === 'input') {
					inputs.push(request.bytes);
					if (inputs.length === 1) reply({ type: 'read' });
				} else return;
				return true;
			});

			let reading!: () => void;
			let enqueue!: () => void;
			const pending = new Promise<void>((resolve) => (reading = resolve));
			const cancel = vi.fn(() => new Promise<void>(() => {}));
			const stdin = new ReadableStream<string>(
				{
					start(controller) {
						controller.enqueue('X\ud83d');
						enqueue = () => controller.enqueue('\ude00');
					},
					pull: reading,
					cancel
				},
				{ highWaterMark: 0 }
			);
			const runner = await start();
			try {
				const program = await runner.load(elf);
				const controller = new AbortController();
				const run = program.run({ stdin, signal: controller.signal });
				await pending;
				if (stop === 'abort') {
					const reason = new Error('cancelled');
					controller.abort(reason);
					const locked = stdin.locked;
					await expect(run).rejects.toBe(reason);
					expect(locked).toBe(false);
					expect(cancel).toHaveBeenCalledWith(reason);
				} else {
					if (stop === 'exit with data in flight') enqueue();
					finish();
					await expect(run).resolves.toEqual(result);
				}
				expect(stdin.locked).toBe(false);
				expect(cancel).toHaveBeenCalledOnce();
				expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
				// Neither a pending surrogate nor a completed read belongs to the finished guest.
				await new Promise((resolve) => setTimeout(resolve));
				expect(inputs).toEqual([bytes('X')]);
				intercept();
				await expect(program.run()).resolves.toEqual(result);
			} finally {
				runner.dispose();
			}
		}
	);

	it('encodes split surrogate pairs as one character and flushes unpaired ones', async () => {
		const inputs = captureInput();
		const runner = await start();
		const program = await runner.load(elf, { aonohako: {} });
		async function run(...parts: (string | Uint8Array)[]) {
			inputs.length = 0;
			await program.run({ stdin: stream(...parts) });
			expect(inputs.at(-1)).toBeNull();
			return Uint8Array.from(inputs.flatMap((part) => (part ? [...part] : [])));
		}

		expect(await run('A\ud83d', '', '\ude00B')).toEqual(bytes('A😀B'));
		expect(inputs[0]).toEqual(bytes('A'));
		expect(await run('\ud83c', '\udf3b\ud83d', '\ude03')).toEqual(bytes('🌻😃'));
		expect(await run('\ud83d', new Uint8Array(), '\ude00')).toEqual(bytes('😀'));
		expect(await run('한\ud83d')).toEqual(bytes('한�'));
		expect(await run('\ud83d', '\ud83d', '\ude00')).toEqual(bytes('�😀'));
		const raw = Uint8Array.of(0, 255);
		expect(await run('\ud83d', raw, '\ude00')).toEqual(
			Uint8Array.of(...bytes('�'), 0, 255, ...bytes('�'))
		);
		expect(raw.byteLength).toBe(2);

		const nearLimit = 'a'.repeat(65532);
		expect((await run(nearLimit + '\ud83d', '\ude00')).byteLength).toBe(65536);
		await expect(run(nearLimit + 'a\ud83d', '\ude00')).rejects.toThrow('exceeds 64 KiB');
		const oversized = new ReadableStream<string>({
			start(controller) {
				controller.enqueue('x'.repeat(65534) + '\ud83d');
				// Even a replacement character would overflow. Do not wait for another chunk.
			}
		});
		await expect(program.run({ stdin: oversized, timeoutMs: 1500 })).rejects.toThrow(
			'exceeds 64 KiB'
		);
		expect(await run('ok')).toEqual(bytes('ok'));
	});

	it.each(['runner', 'program'])(
		'captures %s callbacks before queueing a run',
		async (target) => {
			intercept((request, reply) => {
				if (request.type !== 'run') return;
				reply({ type: 'started' });
				reply({ type: 'stdout', text: 'out' });
				reply({ type: 'stderr', text: 'err' });
			});
			const runner = await start();
			try {
				const program = await runner.load(elf);
				const first = vi.fn();
				const second = vi.fn();
				class Options {
					handler = first;
					get onStarted() {
						return this.handler;
					}
					get onStdout() {
						return this.handler;
					}
					get onStderr() {
						return this.handler;
					}
				}
				const options = new Options();
				const run = () =>
					target === 'program' ? program.run(options) : runner.run(elf, options);
				const queued = run();
				options.handler = second;
				await Promise.all([queued, run()]);
				for (const handler of [first, second])
					expect(handler.mock.calls).toEqual([[], ['out'], ['err']]);
			} finally {
				runner.dispose();
			}
		}
	);

	it('skips callback getters for cancelled calls and a disposed runner', async () => {
		const runner = await start();
		const program = await runner.load(elf);
		const reason = new Error('cancelled');
		const options = {
			signal: AbortSignal.abort(reason),
			get onStarted(): () => void {
				throw new Error('read a callback');
			}
		};
		await expect(program.run(options)).rejects.toBe(reason);
		runner.dispose();
		options.signal = new AbortController().signal;
		await expect(runner.run(elf, options)).rejects.toThrow('The unkernel runner is disposed.');
	});

	it('forwards output and stops the run when a callback throws', async () => {
		intercept((request, reply) => {
			if (request.type !== 'run') return;
			reply({ type: 'started' });
			reply({ type: 'stdout', text: 'out' });
			reply({ type: 'stderr', text: 'err' });
			return true;
		});
		const runner = await start();
		const calls: string[] = [];
		const run = runner.run(elf, {
			onStarted: () => calls.push('started'),
			onStdout: (text) => calls.push(text),
			onStderr() {
				throw new RangeError('from the caller');
			}
		});
		await expect(run).rejects.toThrow(RangeError);
		expect(calls).toEqual(['started', 'out']);
		expect(guests()[0].alive).toBe(false);
	});

	it('cancels a run or a queued call and keeps the program', async () => {
		let running!: () => void;
		const started = new Promise<void>((resolve) => (running = resolve));
		intercept((request) => {
			if (request.type !== 'run' || request.input?.length) return;
			running();
			return true;
		});
		const runner = await start();
		const program = await runner.load(elf);
		const [first, second] = [new AbortController(), new AbortController()];
		const active = program.run({ signal: first.signal });
		const waiting = program.run({ stdin: 'a', signal: second.signal });
		const last = program.run({ stdin: 'b' });
		await started;
		second.abort(new Error('not needed'));
		await expect(waiting).rejects.toThrow('not needed');
		first.abort(new Error('cancelled'));
		await expect(active).rejects.toThrow('cancelled');
		await expect(last).resolves.toEqual(result);
		expect(histories().slice(0, 2)).toEqual(['boot: load run', 'program: run blocks']);
		expect(guests()[0].alive).toBe(false);
	});

	it('removes caller abort listeners immediately on disposal and leaves none on later calls', async () => {
		const runner = await start();
		const program = await runner.load(elf);
		const { signal } = new AbortController();
		const waiting = expect(program.run({ signal })).rejects.toThrow('runner is disposed');
		runner.dispose();
		const remaining = getEventListeners(signal, 'abort');
		await waiting;
		expect(remaining).toHaveLength(0);
		await expect(runner.load(elf, { signal })).rejects.toThrow('runner is disposed');
		await expect(program.run({ signal })).rejects.toThrow('runner is disposed');
		await expect(runner.run(elf, { signal })).rejects.toThrow('runner is disposed');
		expect(getEventListeners(signal, 'abort')).toHaveLength(0);
	});

	it('skips cancelled jobs before starting their timers and keeps queued runs in order', async () => {
		const runner = await start();
		const timers = vi.spyOn(globalThis, 'setTimeout');
		try {
			const program = await runner.load(elf);
			const controller = new AbortController();
			const options = { signal: controller.signal, timeoutMs: 1234 };
			const cancelled = [
				runner.run(elf, options),
				program.run(options),
				runner.load(elf, options)
			];
			const last = program.run({ stdin: 'last' });
			program.dispose();
			const reason = new Error('skip');
			controller.abort(reason);
			for (const call of cancelled) await expect(call).rejects.toBe(reason);
			await expect(last).resolves.toEqual(result);
			expect(timers.mock.calls.some(([, ms]) => ms === options.timeoutMs)).toBe(false);
			expect(guests()[0].requests.filter((r) => r.type === 'run')).toHaveLength(1);
		} finally {
			timers.mockRestore();
			runner.dispose();
		}
	});

	it('leaves the guest that is being prepared to the next caller', async () => {
		let finish!: () => void;
		intercept((request, reply) => {
			if (request.type !== 'warm') return;
			finish = () => reply({ type: 'done', result: bytes('warm') });
			return true;
		});
		const runner = await start();
		const program = await runner.load(elf);
		await program.run();
		await vi.waitFor(() => expect(finish).toBeDefined());
		const controller = new AbortController();
		const waiting = program.run({ signal: controller.signal });
		await new Promise((resolve) => setTimeout(resolve));
		controller.abort(new Error('cancelled'));
		await expect(waiting).rejects.toThrow('cancelled');
		const next = program.run();
		finish();
		await expect(next).resolves.toEqual(result);
		expect(histories()[1]).toBe('program: warm run');
	});

	it.each(['prepare', 'blocks', 'open', 'warm'])(
		'can run again after a timeout waiting for %s',
		async (stage) => {
			// The first worker records the blocks. The spare handles everything else.
			intercept(
				(request, _reply, guest) =>
					request.type === stage &&
					guest === FixtureWorker.guests[stage === 'blocks' ? 0 : 1]
			);
			const runner = await start();
			try {
				const program = await runner.load(elf, { aonohako: { runId: 7 } });
				vi.useFakeTimers();
				await program.run();
				const expired = expect(program.run({ timeoutMs: 500 })).rejects.toThrow(
					'Execution timed out after 0.5 seconds.'
				);
				await Promise.all([expired, vi.advanceTimersByTimeAsync(500)]);
				expect(parked()).toEqual([]);
				expect(FixtureWorker.guests[1].alive).toBe(false);

				intercept();
				const retry = expect(program.run({ timeoutMs: 500 })).resolves.toEqual(result);
				await Promise.all([retry, vi.advanceTimersByTimeAsync(500)]);
				// A stalled open lost the snapshot. Other stages can reuse it.
				expect(histories()).toContain(
					stage === 'open' ? 'base: load run blocks' : 'program: run blocks'
				);
			} finally {
				runner.dispose();
			}
		}
	);

	it('warms a fresh load again after losing a warmed snapshot', async () => {
		const runner = await start();
		try {
			const program = await runner.load(elf);
			await program.run();
			await vi.waitFor(() => expect(histories()[1]).toBe('program: warm'));
			intercept((request) => request.type === 'open');
			vi.useFakeTimers();
			await program.run();
			const expired = expect(program.run({ timeoutMs: 500 })).rejects.toThrow('timed out');
			await Promise.all([expired, vi.advanceTimersByTimeAsync(500)]);
			intercept();
			await expect(program.run()).resolves.toEqual(result);
			await vi.waitFor(() =>
				expect(histories().slice(-2)).toEqual(['base: load run blocks', 'program: warm'])
			);
		} finally {
			runner.dispose();
		}
	});

	it('treats a timeout from another operation as an ordinary cancellation reason', async () => {
		const runner = await start();
		try {
			const program = await runner.load(elf);
			intercept((request) => request.type === 'run');
			vi.useFakeTimers();
			const stopped = program.run({ timeoutMs: 500 }).catch((error) => error);
			await vi.advanceTimersByTimeAsync(500);
			const reason = await stopped;
			expect(reason.message).toContain('timed out');

			let ready!: () => void;
			intercept((request, reply) => {
				if (request.type !== 'warm') return;
				ready = () => reply({ type: 'done', result: bytes('warm') });
				return true;
			});
			await program.run();
			await vi.advanceTimersByTimeAsync(0);
			const controller = new AbortController();
			const waiting = program.run({ signal: controller.signal });
			await vi.advanceTimersByTimeAsync(0);
			controller.abort(reason);
			await expect(waiting).rejects.toBe(reason);
			ready();
			await expect(program.run()).resolves.toEqual(result);
			expect(histories()).toContain('program: warm run');
		} finally {
			runner.dispose();
		}
	});

	it('ends the recording guest when the program is disposed before blocks arrive', async () => {
		const runner = await start();
		try {
			const program = await runner.load(elf);
			intercept((request) => request.type === 'blocks');
			await program.run();
			await vi.waitFor(() =>
				expect(histories()).toEqual(['boot: load run blocks', 'program:'])
			);
			program.dispose();
			await vi.waitFor(() => expect(parked()).toEqual([]));
		} finally {
			runner.dispose();
		}
	});

	it('ends a guest at its time limit', async () => {
		const runner = await start();
		const program = await runner.load(elf);
		vi.useFakeTimers();
		intercept((request) => request.type === 'run');
		const run = expect(program.run({ timeoutMs: 500 })).rejects.toThrow(
			'Execution timed out after 0.5 seconds.'
		);
		await vi.advanceTimersByTimeAsync(500);
		await run;
		expect(guests()[0].alive).toBe(false);
		intercept();
		await expect(program.run()).resolves.toEqual(result);
	});

	it('recovers when a guest crashes', async () => {
		let crash = true;
		intercept((request, _reply, guest) => {
			if (!crash || request.type !== 'run') return;
			crash = false;
			guest.onerror?.({ message: 'out of memory' });
			return true;
		});
		const runner = await start();
		const program = await runner.load(elf);
		await expect(program.run()).rejects.toThrow('out of memory');
		await expect(program.run()).resolves.toEqual(result);
	});

	it('rejects everything unfinished when disposed', async () => {
		intercept((request) => request.type === 'run');
		const runner = await start();
		const program = await runner.load(elf);
		const runs = [program.run(), program.run()].map((run) =>
			expect(run).rejects.toThrow('The unkernel runner is disposed.')
		);
		runner.dispose();
		await Promise.all(runs);
		await expect(program.run()).rejects.toThrow('The unkernel runner is disposed.');
		await vi.waitFor(() =>
			expect(FixtureWorker.guests.filter(({ alive }) => alive)).toEqual([])
		);
	});

	it('gives up and ends every guest while a snapshot is out', async () => {
		const runner = await start();
		const program = await runner.load(elf);
		await program.run();
		await vi.waitFor(() => expect(histories()[1]).toBe('program: warm'));
		await runner.load(elf);
		const giveBack: (() => void)[] = [];
		intercept((request, reply) => {
			if (request.type !== 'open') return;
			const snapshot = request.source.snapshot!;
			giveBack.push(() => reply({ type: 'returned', snapshot }));
			return true;
		});
		const controller = new AbortController();
		const reading = program.run({ signal: controller.signal });
		await vi.waitFor(() => expect(giveBack).toHaveLength(1));
		controller.abort(new Error('cancelled'));
		await expect(reading).rejects.toThrow('cancelled');
		// The next run waits for the snapshot. It must not hold up the queue once it ends.
		await expect(program.run({ timeoutMs: 20 })).rejects.toThrow('timed out');
		await expect(runner.run(elf, { timeoutMs: 20 })).rejects.toThrow('timed out');
		const last = expect(program.run()).rejects.toThrow('disposed');
		await new Promise((resolve) => setTimeout(resolve));
		runner.dispose();
		await last;
		for (const give of giveBack) give();
		await new Promise((resolve) => setTimeout(resolve));
		expect(FixtureWorker.guests.filter(({ alive }) => alive)).toEqual([]);
	});

	it('leaves nothing behind when it cannot start', async () => {
		intercept((request, reply) => {
			if (request.type !== 'open') return;
			reply({ type: 'error', message: 'No JSPI' });
			return true;
		});
		await expect(start()).rejects.toThrow('No JSPI');
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('', { status: 404 }))
		);
		await expect(start()).rejects.toThrow('HTTP 404');
		const signal = AbortSignal.abort(new Error('left the page'));
		await expect(
			createUnkernelRunner({ assetBaseUrl: 'https://example.test/', signal })
		).rejects.toThrow('left the page');
		expect(FixtureWorker.guests.filter(({ alive }) => alive)).toEqual([]);
	});
});

describe('preloaded UTF-8 input', () => {
	it('bounds encoder buffers even when every code unit needs three bytes', async () => {
		const runner = await start();
		const stdinBytes = 7;
		const program = await runner.load(elf, { aonohako: { stdinBytes } });
		// Observe buffer sizes without requiring a particular encoding strategy.
		const encode = vi.spyOn(TextEncoder.prototype, 'encode');
		const encodeInto = vi.spyOn(TextEncoder.prototype, 'encodeInto');
		try {
			await expect(program.run({ stdin: '한'.repeat(stdinBytes) })).rejects.toThrow(
				'exceeds 7 bytes'
			);
			for (const output of encode.mock.results)
				if (output.type === 'return')
					expect(output.value.buffer.byteLength).toBeLessThanOrEqual(stdinBytes);
			for (const [, destination] of encodeInto.mock.calls)
				expect(destination.buffer.byteLength).toBeLessThanOrEqual(stdinBytes);
		} finally {
			encode.mockRestore();
			encodeInto.mockRestore();
			runner.dispose();
		}
	});

	it('keeps a surrogate pair together at the end of a 64 KiB chunk', async () => {
		const runner = await start();
		const stdin = 'a'.repeat(65535) + '😀';
		const input = bytes(stdin);
		let sent: Uint8Array | null | undefined;
		intercept((request) => {
			if (request.type === 'run') sent = request.input;
		});
		try {
			await runner.run(elf, { stdin, aonohako: { stdinBytes: input.length } });
			expect(sent).toEqual(input);
			await expect(
				runner.run(elf, { stdin, aonohako: { stdinBytes: input.length - 1 } })
			).rejects.toThrow('exceeds 65538 bytes');
		} finally {
			runner.dispose();
		}
	});

	it('rejects UTF-8 overflow and sends valid input without padding', async () => {
		const runner = await start();
		const inputs: (Uint8Array | null)[] = [];
		intercept((request) => {
			if (request.type === 'run') inputs.push(request.input);
		});
		try {
			const program = await runner.load(elf, { aonohako: { stdinBytes: 7 } });
			for (const stdin of ['12345한', '1234😀', '12345\ud800', '한😀!'])
				await expect(program.run({ stdin })).rejects.toThrow('exceeds 7 bytes');
			expect(inputs).toEqual([]);

			for (const stdin of ['한😀', '😀\ud800', '\udc00한', 'abcd'])
				await program.run({ stdin });
			expect(inputs).toEqual([
				bytes('한😀'),
				bytes('😀\ufffd'),
				bytes('\ufffd한'),
				bytes('abcd')
			]);
			for (const input of inputs) expect(input!.buffer.byteLength).toBe(input!.byteLength);
		} finally {
			runner.dispose();
		}
	});
});
