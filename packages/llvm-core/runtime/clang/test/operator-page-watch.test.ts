import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { expect, it } from 'vitest';
import { writeJournal, type OperatorPageObserver } from '../src/debug/operator-writes.js';

const nativeFile = new URL(
	'../../../node_modules/.cache/operator-page-watch/capture.node',
	import.meta.url
);
const enabled = process.platform === 'win32' && process.arch === 'x64' && existsSync(nativeFile);
function pages(): OperatorPageObserver {
	return createRequire(import.meta.url)(
		'../../../node_modules/.cache/operator-page-watch/capture.node'
	).observeHostPages;
}
function start(memory: WebAssembly.Memory, capture: OperatorPageObserver, signal?: AbortSignal) {
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	return writeJournal(
		{
			current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
		},
		false,
		capture,
		signal
	);
}
function history(memory: WebAssembly.Memory, log: ReturnType<typeof writeJournal>) {
	const d = new DataView(memory.buffer);
	log.writes(3, 0, 0);
	const entries = [];
	for (let p = log.writes(7, 16, 0); p; p = log.writes(7, 16, 0)) {
		entries.push([p, d.getBigUint64(16, true), d.getBigUint64(24, true)]);
	}
	return entries;
}

it('only activates the page adapter at registered host calls and restores normal imports', () => {
	const m = new WebAssembly.Memory({ initial: 8 });
	const original = new Int32Array(m.buffer);
	let calls = 0;
	const log = start(m, (memory, layout, invoke) => {
		expect(memory).toBe(m);
		expect([...layout]).toEqual([4096, 404096, 4]);
		calls++;
		invoke();
		return Uint32Array.of(399148, 4, original[99787], 0);
	});
	const ns = {
		host: {
			run(i: number) {
				return ++original[i];
			},
			mem: m
		}
	};
	const mod = log.imports(ns)!.host;
	const run = mod.run as (i: number) => number;
	try {
		expect(mod.mem).toBe(m);
		expect(run(99787)).toBe(1);
		log.writes(20, 4096, 400000);
		expect(run(99787)).toBe(2);
		expect(history(m, log)).toEqual([[399148, 2n, 2n ** 42n + 8n]]);
		log.writes(20, 4096, 0);
		expect(run(99787)).toBe(3);
		expect(calls).toBe(1);
	} finally {
		log.close();
	}
});
it('declines concurrent page writers before accessing any shared backing store', () => {
	const memory = new WebAssembly.Memory({ initial: 8, maximum: 8, shared: true });
	const log = start(memory, () => {
		throw new Error('adapter invoked');
	});
	log.writes(20, 4096, 400000);
	const run = log.imports({ a: { run() {} } })!.a.run as () => void;
	try {
		expect(run).toThrow(/private Wasm/);
	} finally {
		log.close();
	}
});

it.skipIf(!enabled)(
	'captures original index writes, immediate restoration, partial and 64-bit values with no source edits',
	() => {
		const memory = new WebAssembly.Memory({ initial: 8, maximum: 9 });
		const old = new Uint32Array(memory.buffer, 4096);
		const alias = old.subarray(98760);
		const wide = new BigUint64Array(memory.buffer, 450000, 1);
		const savedSet = Uint8Array.prototype.set;
		const log = start(memory, pages());
		const target = 4096 + 98763 * 4;
		function ordinary() {
			alias[3] = 51;
			++old[98763];
			old[98763] = 0;
			alias[3] = 0;
			const sub = new Uint8Array(memory.buffer, target + 2, 1);
			sub[0] = 7;
			wide[0] = 0xfedcba9876543210n;
			// Same protected page beyond the live interval.
			old[100001] = 55;
			return old[98763];
		}
		try {
			log.writes(20, 4096, 400000);
			log.writes(24, 450000, 8);
			const run = log.imports({ a: { ordinary } })!.a.ordinary as () => number;
			expect(run()).toBe(7 << 16);
			expect(Uint8Array.prototype.set).toBe(savedSet);
			expect(ArrayBuffer.isView(alias)).toBe(true);
			const id = 2n ** 42n + 8n;
			expect(history(memory, log)).toEqual([
				...[51n, 52n, 0n, 0n, 7n << 16n].map((v) => [target, v, id]),
				[450000, 0xfedcba9876543210n, id]
			]);
			expect(old[100001]).toBe(55);
			old[98763] = 123;
			expect(history(memory, log)).toEqual([]);
		} finally {
			log.close();
		}
	}
);

it.skipIf(!enabled)(
	'restores protection on exceptions, nested use, invalid ranges and growth',
	() => {
		const m = new WebAssembly.Memory({ initial: 2, maximum: 3 });
		const capture = pages();
		const layout = Float64Array.of(4096, 8192, 4);
		const v = new Uint32Array(m.buffer);
		const log = start(m, capture);
		const fail = new Error('callback');
		log.writes(20, 4096, 4096);
		try {
			const run = log.imports({
				a: {
					run() {
						v[1234] = 7;
						throw fail;
					}
				}
			})!.a.run as () => void;
			expect(run).toThrow(fail);
			expect(history(m, log)).toEqual([[4936, 7n, 2n ** 42n + 8n]]);
			v[1234] = 8;
			expect(() => capture(m, Float64Array.of(0, 999999, 8), () => {})).toThrow(/range/i);
			expect(() => capture(m, layout, () => capture(m, layout, () => {}))).toThrow(/arm/i);
			v[1234] = 9;
			expect(() => capture(m, layout, () => m.grow(1))).toThrow(/grew/);
			const current = new Uint32Array(m.buffer);
			current[1234] = 33;
			expect([
				...capture(m, layout, () => {
					current[1234] = 44;
				})
			]).toEqual([4936, 4, 44, 0]);
		} finally {
			log.close();
		}
	}
);

it.skipIf(!enabled)(
	'keeps sparse final values after overflowing the native history',
	() => {
		const memory = new WebAssembly.Memory({ initial: 8 });
		const v = new Uint8Array(memory.buffer, 4096, 500000);
		const log = start(memory, pages());
		log.writes(17, 4096, v.length);
		try {
			const run = log.imports({
				h: {
					bulk() {
						v.fill(7, 0, 131072);
						v[300000] = 11;
						v[400000] = 22;
						v[300000] = 33;
					}
				}
			})!.h.bulk as () => void;
			run();
			log.writes(3, 0, 0);
			expect(log.writes(8, 0, 0)).toBeGreaterThanOrEqual(3);
			const d = new DataView(memory.buffer);
			for (const [i, value] of [
				[400000, 22],
				[300000, 33],
				[131071, 7]
			]) {
				expect(log.writes(4, 0, 0)).toBe(4096 + i);
				log.writes(5, 16, 0);
				expect(d.getUint32(16, true)).toBe(value);
			}
		} finally {
			log.close();
		}
	},
	60000
);

it('keeps a deferred adapter active until fulfillment or rejection and never double-drains', async () => {
	const m = new WebAssembly.Memory({ initial: 2 });
	let armed = false,
		drains = 0;
	const capture: OperatorPageObserver = () => {
		throw new Error('Unexpected synchronous fallback');
	};
	capture.begin = (memory, layout) => {
		expect(memory).toBe(m);
		expect([...layout]).toEqual([4096, 8192, 4]);
		armed = true;
		return () => {
			armed = false;
			++drains;
			return Uint32Array.of(4096, 4, drains, 0);
		};
	};
	const log = start(m, capture);
	log.writes(20, 4096, 4096);
	const failure = new Error('reject');
	const run = log.imports({
		native: {
			async edit(ok: boolean) {
				expect(armed).toBe(true);
				await Promise.resolve();
				expect(armed).toBe(true);
				if (!ok) throw failure;
				return 81;
			}
		}
	})!.native.edit as (ok: boolean) => Promise<number>;
	try {
		const pending = run(true);
		expect(() => run(true)).toThrow(/nested/i);
		await expect(pending).resolves.toBe(81);
		expect(armed).toBe(false);
		await expect(run(false)).rejects.toBe(failure);
		expect(armed).toBe(false);
		expect(history(m, log).map((row) => row[1])).toEqual([1n, 2n]);
		expect(drains).toBe(2);
	} finally {
		log.close();
	}
});

it.skipIf(!enabled)(
	'restores pending page scopes on cancellation and rejects stale finish handles',
	async () => {
		const m = new WebAssembly.Memory({ initial: 2 });
		const v = new Uint32Array(m.buffer);
		const capture = pages();
		const layout = Float64Array.of(4096, 8192, 4);
		const log = start(m, capture);
		log.writes(20, 4096, 4096);
		let resume!: () => void;
		const wait = new Promise<void>((resolve) => {
			resume = resolve;
		});
		const suspended = log.imports({
			h: {
				async run() {
					v[1234] = 11;
					await wait;
					v[1234] = 22;
				}
			}
		})!.h.run as () => Promise<void>;
		const pending = suspended();
		log.close();
		const previous = capture.begin!(m, layout);
		v[1234] = 33;
		expect([...previous()]).toEqual([4936, 4, 33, 0]);
		const current = capture.begin!(m, layout);
		expect(previous).toThrow(/ended/);
		try {
			resume();
			await pending;
			v[1234] = 44;
		} finally {
			expect([...current()]).toEqual([4936, 4, 22, 0, 4936, 4, 44, 0]);
		}
	}
);

it.skipIf(!enabled)(
	'cleans up an armed worker independently of another Node isolate',
	async () => {
		const { Worker } = await import('node:worker_threads');
		const { fileURLToPath } = await import('node:url');
		const { once } = await import('node:events');
		const m = new WebAssembly.Memory({ initial: 2 });
		const v = new Uint32Array(m.buffer);
		const finish = pages().begin!(m, Float64Array.of(4096, 8192, 4));
		const worker = new Worker(
			`
	    const {parentPort,workerData}=require('node:worker_threads');
	    const {observeHostPages}=require(workerData);
	    const m=new WebAssembly.Memory({initial:2});
	    const v=new Uint32Array(m.buffer);
	    const close=observeHostPages.begin(m,Float64Array.of(4096,8192,4));
	    v[1234]=19;
	    parentPort.on('message',()=>close());
	    parentPort.postMessage(v[1234]);
	`,
			{ eval: true, workerData: fileURLToPath(nativeFile) }
		);
		try {
			expect(await once(worker, 'message')).toEqual([19]);
			v[1234] = 88;
		} finally {
			await worker.terminate();
			v[1234] = 99;
			expect([...finish()]).toEqual([4936, 4, 88, 0, 4936, 4, 99, 0]);
		}
	},
	15000
);

it.skipIf(!enabled)(
	'cancels one never-settling import without releasing another memory on the same thread',
	async () => {
		const first = new WebAssembly.Memory({ initial: 2 });
		const second = new WebAssembly.Memory({ initial: 2 });
		const controller = new AbortController();
		const capture = pages();
		const a = start(first, capture, controller.signal);
		const b = start(second, capture);
		const left = new Uint32Array(first.buffer);
		const right = new Uint32Array(second.buffer);
		a.writes(20, 4096, 4096);
		b.writes(20, 4096, 4096);
		let release!: () => void;
		const wait = new Promise<void>((resolve) => {
			release = resolve;
		});
		const standby = a.imports({
			h: {
				edit() {
					return new Promise<never>(() => {});
				}
			}
		})!.h.edit as () => Promise<void>;
		const other = b.imports({
			h: {
				async edit() {
					right[1234] = 45;
					await wait;
					right[1234] = 46;
				}
			}
		})!.h.edit as () => Promise<void>;
		try {
			const hung = standby();
			const running = other();
			left[1234] = 1;
			controller.abort(new Error('cancel stalled host'));
			await expect(hung).rejects.toThrow(/cancel stalled host/);
			const separate = capture.begin!(first, Float64Array.of(4096, 8192, 4));
			left[1234] = 77;
			expect([...separate()]).toEqual([4936, 4, 77, 0]);
			release();
			await running;
			expect(history(second, b).map((r) => r[1])).toEqual([45n, 46n]);
			expect(history(first, a).map((r) => r[1])).toEqual([1n]);
		} finally {
			release();
			a.close();
			b.close();
		}
	}
);

it.skipIf(!enabled)(
	'partitions one backing store between disjoint page owners and closes them in either order',
	async () => {
		const memory = new WebAssembly.Memory({ initial: 8 });
		const words = new Uint32Array(memory.buffer);
		const begin = pages().begin!;
		const side = Float64Array.of(0, 4096, 4, 126 * 4096, 127 * 4096, 4);
		const middle = Float64Array.of(63 * 4096, 64 * 4096, 4);
		const i = 63 * 1024 + 43,
			j = 126 * 1024 + 33;
		const saved = words.subarray(i);
		for (const sideFirst of [false, true]) {
			const finishSide = begin(memory, side);
			const finishMiddle = begin(memory, middle);
			let a: Uint32Array | undefined, b: Uint32Array | undefined;
			try {
				expect(() => begin(memory, Float64Array.of(i * 4, i * 4 + 4, 4))).toThrow(/arm/);
				expect(() => begin(memory, Float64Array.of(4096, 8192, 4))).toThrow(/arm/);
				words[13] = 1;
				saved[0] = 2;
				await Promise.resolve();
				words[j] = 3;
				words[15 * 1024] = 4;
				if (sideFirst) a = finishSide();
				else b = finishMiddle();
				words[13] = 5;
				saved[0] = 6;
			} finally {
				a ??= finishSide();
				b ??= finishMiddle();
			}
			expect([...a]).toEqual([
				52,
				4,
				1,
				0,
				j * 4,
				4,
				3,
				0,
				...(sideFirst ? [] : [52, 4, 5, 0])
			]);
			expect([...b]).toEqual([i * 4, 4, 2, 0, ...(sideFirst ? [i * 4, 4, 6, 0] : [])]);
			expect(words[15 * 1024]).toBe(4);
		}
	}
);

it.skipIf(!enabled)(
	'holds original foreign-realm views until their own promises settle',
	async () => {
		const { runInNewContext } = await import('node:vm');
		const memory = new WebAssembly.Memory({ initial: 8 });
		const log = start(memory, pages());
		log.writes(20, 4096, 400000);
		const p = 4096 + 4 * 98763;
		const foreign = runInNewContext(
			`(() => {
		const saved=new Uint32Array(buffer,4096);
		return async function edit(fail){
			await 0;
			saved[98763]=123;
			await 0;
			saved[98763]=7;
			if(fail) throw new Error('foreign rejection');
			return 52;
		};
	})()`,
			{ buffer: memory.buffer }
		) as (fail: boolean) => Promise<number>;
		const edit = log.imports({ native: { foreign } })!.native.foreign as typeof foreign;
		try {
			await expect(edit(false)).resolves.toBe(52);
			await expect(edit(true)).rejects.toThrow('foreign rejection');
			const tag = 2n ** 42n + 8n;
			expect(history(memory, log)).toEqual([
				[p, 123n, tag],
				[p, 7n, tag],
				[p, 123n, tag],
				[p, 7n, tag]
			]);
		} finally {
			log.close();
		}
	}
);

it.skipIf(!enabled)(
	'passes ordinary reference results through without reading promise-like properties',
	() => {
		const memory = new WebAssembly.Memory({ initial: 2 });
		const log = start(memory, pages());
		log.writes(20, 4096, 4000);
		const ref = {
			get [Symbol.toStringTag]() {
				throw new Error('unexpected tag read');
			},
			get then() {
				throw new Error('unexpected then read');
			}
		};
		const get = log.imports({ native: { get: () => ref } })!.native.get as () => unknown;
		try {
			expect(get() === ref).toBe(true);
		} finally {
			log.close();
		}
	}
);

function sharedObserver(name: 'observeHostLines' | 'observeHostWords'): OperatorPageObserver {
	return createRequire(import.meta.url)(
		'../../../node_modules/.cache/operator-page-watch/capture.node'
	)[name];
}

it.skipIf(!enabled)(
	'records multiple writers to one shared Wasm page including the same address',
	async () => {
		const { Worker } = await import('node:worker_threads');
		const { fileURLToPath } = await import('node:url');
		const { once } = await import('node:events');
		const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
		const workers = Array.from(
			{ length: 3 },
			(_, i) =>
				new Worker(
					`
        const {parentPort,workerData}=require('node:worker_threads');
        const {file,memory,i}=workerData;
        const {observeHostWords}=require(file);
        const v=new Int32Array(memory.buffer);
        const done=observeHostWords.begin(memory,Float64Array.of(4096+i*4,4100+i*4,4,4108,4116,4));
        if(Atomics.add(v,0,1)===2)Atomics.notify(v,0);
        for(let n;(n=Atomics.load(v,0))<3;) {
            if(Atomics.wait(v,0,n,4000)==='timed-out')throw Error('start barrier');
        }
        for(let j=0;j<512;j++) {
            v[1024+i]=j;
            Atomics.add(v,1027,1);
            v[1028]=1000*(i+1)+j;
        }
        parentPort.postMessage(done());
    `,
					{ eval: true, workerData: { file: fileURLToPath(nativeFile), memory, i } }
				)
		);
		try {
			const results = await Promise.all(workers.map((w) => once(w, 'message')));
			for (const [i, [records]] of results.entries()) {
				let cursor = 0;
				for (let j = 0; j < 512; j++) {
					expect([...records.slice(cursor, cursor + 4)]).toEqual([4096 + i * 4, 4, j, 0]);
					cursor += 4;
					// One Atomics.add can run several compare-exchange
					// attempts on x64. Each is a real data breakpoint hit.
					do {
						expect([...records.slice(cursor, cursor + 2)]).toEqual([4108, 4]);
						expect(records[cursor + 2]).toBeGreaterThanOrEqual(1);
						expect(records[cursor + 2]).toBeLessThanOrEqual(1536);
						cursor += 4;
					} while (records[cursor] === 4108);
					// Both plain indexed stores must each hit exactly once.
					expect([...records.slice(cursor, cursor + 2)]).toEqual([4112, 4]);
					expect(records[cursor + 2]).toBeGreaterThanOrEqual(1000);
					expect(records[cursor + 2]).toBeLessThanOrEqual(3511);
					cursor += 4;
				}
				expect(cursor).toBe(records.length);
			}
			expect(new Int32Array(memory.buffer)[1027]).toBe(1536);
		} finally {
			await Promise.all(workers.map((w) => w.terminate()));
		}
	},
	15000
);

it.skipIf(!enabled)(
	'keeps word hits distinct from page faults and refuses misaligned layouts',
	() => {
		const capture = sharedObserver('observeHostWords');
		const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
		const v = new BigUint64Array(memory.buffer);
		for (const bad of [
			[4097, 4101, 4],
			[4096, 4098, 0]
		]) {
			expect(() => capture.begin!(memory, Float64Array.from(bad))).toThrow(/aligned/);
		}
		const log = start(memory, capture);
		try {
			log.writes(24, 4096, 8);
			const run = log.imports({
				a: {
					run() {
						v[512] = 0xaaaaaaaabbbbbbbbn;
						v[512] = 0n;
						v[512] = 0n;
					}
				}
			})!.a.run as () => void;
			run();
			const source = 2n ** 52n + 8n;
			expect(history(memory, log)).toEqual([
				[4096, 0xaaaaaaaabbbbbbbbn, source],
				[4096, 0n, source],
				[4096, 0n, source]
			]);
			expect(() =>
				capture(memory, Float64Array.of(4096, 4104, 8), () => {
					throw Error('body');
				})
			).toThrow('body');
			run();
			expect(history(memory, log)).toHaveLength(3);
		} finally {
			log.close();
		}
	}
);

it.skipIf(!enabled)(
	'drains immediate stores on all newly armed lines across restarts',
	({ skip }) => {
		const capture = sharedObserver('observeHostLines');
		const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
		const selected = Math.min(
			4,
			(capture as OperatorPageObserver & { lineCapacity: number }).lineCapacity
		);
		const layout = Float64Array.of(4096, 4096 + 64 * selected, 4);
		const original = new Uint32Array(memory.buffer, 4096, 80);
		for (let round = 1; round <= 12; round++) {
			let finish: () => Uint32Array;
			try {
				finish = capture.begin!(memory, layout);
			} catch (e) {
				if (round === 1 && String(e).includes('WAITPKG unavailable')) return skip();
				throw e;
			}
			// Neither the first store nor shutdown waits for a timer or a writer handshake.
			for (let i = 0; i <= selected; i++) original[i * 16 + round] = round + i;
			const out = finish();
			expect(out.length).toBe(selected * 4);
			const rows = Array.from({ length: selected }, (_, i) =>
				Array.from(out.subarray(i * 4, i * 4 + 4))
			);
			expect(rows.sort((a, b) => a[0] - b[0])).toEqual(
				Array.from({ length: selected }, (_, i) => [
					4096 + i * 64 + round * 4,
					4,
					round + i,
					0
				])
			);
			expect(finish).toThrow(/ended/);
		}
	}
);

it.skipIf(!enabled)(
	'observes a raw, nonparticipating worker via a hardware line and keeps the restored intermediate value',
	async ({ skip }) => {
		const capture = sharedObserver('observeHostLines');
		const memory = new WebAssembly.Memory({ initial: 8, maximum: 8, shared: true });
		try {
			capture.begin!(memory, Float64Array.of(4096, 4100, 4))();
		} catch (e) {
			if (String(e).includes('WAITPKG unavailable')) return skip();
			throw e;
		}
		const { lineCapacity } = capture as OperatorPageObserver & { lineCapacity: number };
		expect(lineCapacity).toBeGreaterThan(0);
		const selected = Math.min(lineCapacity, 12);
		const stop = capture.begin!(memory, Float64Array.of(4096, 4096 + selected * 64, 4));
		const view = new Uint32Array(memory.buffer, 4096, selected * 16);
		for (let i = 0; i < selected; i++) view[i * 16 + 5] = 100 + i;
		const results = stop();
		expect(results.length).toBe(4 * selected);
		expect(
			Array.from({ length: selected }, (_, i) => results[4 * i + 2]).sort((a, b) => a - b)
		).toEqual(Array.from({ length: selected }, (_, i) => 100 + i));
		expect(() =>
			capture.begin!(memory, Float64Array.of(4096, 4096 + (lineCapacity + 1) * 64, 4))
		).toThrow(/processor budget/);
		const { Worker } = await import('node:worker_threads');
		const { once } = await import('node:events');
		const log = start(memory, capture);
		try {
			log.writes(20, 399104, 64);
			const run = log.imports({
				a: {
					async run() {
						const worker = new Worker(
							`
                const {workerData}=require('node:worker_threads');
                const v=new Int32Array(workerData.buffer);
                v[99787]=123;
                v[99795]=42;
                setTimeout(()=>{v[99787]=0;},180);
            `,
							{ eval: true, workerData: memory }
						);
						expect(await once(worker, 'exit')).toEqual([0]);
					}
				}
			})!.a.run as () => Promise<void>;
			await run();
			expect(history(memory, log)).toEqual([
				[399148, 123n, 2n ** 52n],
				[399148, 0n, 2n ** 52n]
			]);
		} finally {
			log.close();
		}
	},
	15000
);
it('selects live cache lines or words from sparse ranges before entering native code', async () => {
	const { selectHostWrites } = await import('../../../scripts/select-host-writes.mjs');
	const memory = new WebAssembly.Memory({ initial: 2 });
	const seen: number[][] = [];
	const native = Object.assign(
		(_memory: WebAssembly.Memory, r: Float64Array, invoke: () => void) => {
			seen.push([...r]);
			invoke();
			return new Uint32Array();
		},
		{ mode: 'lines' }
	);
	const r = Float64Array.of(4104, 4128, 4, 4140, 5000, 4, 6000, 6400, 8);
	const call = (mode: string, points: number[]) =>
		selectHostWrites(Object.assign(native, { mode }), () => points)(memory, r, () => {});
	call('lines', [6100, 4122, 4105, 4141]);
	call('words', [6100, 4122, 4123, 4141]);
	call('lines', []);
	expect(seen).toEqual([
		[4104, 4128, 4, 4140, 4160, 4, 6080, 6144, 8],
		[4120, 4124, 4, 4140, 4144, 4, 6096, 6104, 8]
	]);
	call('words', [4104, 4108, 4112, 4116, 4120]);
	expect(seen.at(-1)).toHaveLength(15);
	expect(() => call('words', [4128])).toThrow(/outside/);
});

it.skipIf(!enabled)(
	'drains concurrent Worker breakpoints into one live journal and retires stale ports',
	async () => {
		const { Worker } = await import('node:worker_threads');
		const { fileURLToPath } = await import('node:url');
		const { once } = await import('node:events');
		const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
		const log = writeJournal({
			current: {
				exports: {
					memory,
					__wi_watching: new WebAssembly.Global({ value: 'i32', mutable: true }, 0)
				}
			} as WebAssembly.Instance
		});
		log.writes(20, 4096, 64);
		const ports = [log.host.worker(4096, 64), log.host.worker(4096, 64)];
		const workers = ports.map(
			(port, i) =>
				new Worker(
					`
        const {parentPort,workerData}=require('node:worker_threads');
        const {file,memory,i,port}=workerData;
        const {observeHostWords}=require(file);
        const v=new Int32Array(memory.buffer);
        const close=observeHostWords.begin(memory,Float64Array.of(4096+i*4,4100+i*4,4,4108,4112,4),port);
        if(Atomics.add(v,0,1)===1)Atomics.notify(v,0);
        else if(Atomics.wait(v,0,1,4000)==='timed-out')throw Error('start barrier');
        for(let n=0;n<128;n++){
            v[1024+i]=n;
            v[1027]=i+1;
        }
        parentPort.once('message',()=>{
            v[1024+i]=999;
            parentPort.postMessage(close().length);
        });
        parentPort.postMessage('active');
    `,
					{ eval: true, workerData: { file: fileURLToPath(nativeFile), memory, i, port } }
				)
		);
		try {
			await Promise.all(workers.map((w) => once(w, 'message')));
			const hits = history(memory, log);
			expect(hits.length).toBe(512);
			for (const [i, port] of ports.entries()) {
				const source = 2n ** 52n + BigInt(port.writer * 4);
				const local = hits.filter((e) => e[2] === source);
				expect(local.length).toBe(256);
				for (let n = 0; n < 128; n++) {
					expect(local[2 * n]).toEqual([4096 + 4 * i, BigInt(n), source]);
					expect(local[2 * n + 1][0]).toBe(4108);
					expect([1n, 2n]).toContain(local[2 * n + 1][1]);
				}
			}
			log.writes(20, 4096, 0);
			log.writes(20, 4096, 64);
			const ended = workers.map((w) => once(w, 'message'));
			for (const w of workers) w.postMessage('retired');
			expect(await Promise.all(ended)).toEqual([[0], [0]]);
			expect(history(memory, log)).toEqual([]);
		} finally {
			log.close();
			await Promise.all(workers.map((w) => w.terminate()));
		}
	},
	15000
);

it.skipIf(!enabled)(
	'rejects expired, incompatible, out-of-range and aliased writer ports before arming',
	() => {
		const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
		const log = writeJournal({
			current: {
				exports: {
					memory,
					__wi_watching: new WebAssembly.Global({ value: 'i32', mutable: true }, 0)
				}
			} as WebAssembly.Instance
		});
		log.writes(20, 4096, 64);
		const port = log.host.worker(4096, 64);
		const { observeHostWords } = createRequire(import.meta.url)(
			'../../../node_modules/.cache/operator-page-watch/capture.node'
		);
		const start = (p: unknown, at = 4096) =>
			observeHostWords.begin(memory, Float64Array.of(at, at + 4, 4), p);
		try {
			expect(() => start(port, 4100 + 64)).toThrow(/port/);
			expect(() => start({ ...port, live: new Int32Array(memory.buffer, 0, 2) })).toThrow(
				/port/
			);
			expect(() => start({ ...port, queue: new Int32Array(32) })).toThrow(/port/);
			log.writes(20, 4096, 0);
			expect(() => start(port)).toThrow(/port/);
		} finally {
			log.close();
		}
	}
);
it.skipIf(!enabled)(
	'publishes sparse selections immediately and keeps dirty blocks after the history fills',
	async () => {
		const { selectHostWrites } = await import('../../../scripts/select-host-writes.mjs');
		const memory = new WebAssembly.Memory({ initial: 8, maximum: 8, shared: true });
		const log = writeJournal({
			current: {
				exports: {
					memory,
					__wi_watching: new WebAssembly.Global({ value: 'i32', mutable: true }, 0)
				}
			} as WebAssembly.Instance
		});
		const native = sharedObserver('observeHostWords');
		const base = 4096,
			end = 404096;
		const at = base + 98763 * 4,
			other = base + 13 * 4;
		const selected = selectHostWrites(native, () => [at + 1, at + 2, other]);
		log.writes(20, base, end - base);
		const port = log.host.worker(base, end - base);
		const finish = selected.begin(memory, Float64Array.of(base, end, 4), port);
		const values = new Int32Array(memory.buffer, base);
		try {
			values[98763] = 138;
			values[98763] = 7;
			values[5000] = 3;
			const tag = 2n ** 52n + BigInt(port.writer * 4);
			expect(history(memory, log)).toEqual([
				[at, 138n, tag],
				[at, 7n, tag]
			]);
			for (let i = 2; i < 131073; i++) values[98763] = i;
			values[13] = 42;
			log.writes(3, 0, 0);
			expect(log.writes(8, 0, 0)).toBe(2);
			const seen = new Map<number, bigint>();
			const out = new DataView(memory.buffer);
			for (let p = log.writes(4, 0, 0); p; p = log.writes(4, 0, 0)) {
				log.writes(5, 16, 0);
				seen.set(p, out.getBigUint64(16, true));
			}
			expect(seen.get(at)).toBe(131072n);
			expect(seen.get(other)).toBe(42n);
			expect(seen.has(base + 5000 * 4)).toBe(false);
			expect(seen.size).toBeLessThanOrEqual(2048);
		} finally {
			const tail = finish();
			log.close();
			expect(tail.length).toBe(0);
		}
	},
	20000
);

it.skipIf(!enabled)(
	'restores an active Worker breakpoint session on termination',
	async () => {
		const { Worker } = await import('node:worker_threads');
		const { fileURLToPath } = await import('node:url');
		const { once } = await import('node:events');
		const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
		const worker = new Worker(
			`
        const {parentPort,workerData}=require('node:worker_threads');
        const {file,memory}=workerData;
        const {observeHostWords}=require(file);
        const end=observeHostWords.begin(memory,Float64Array.of(4096,4100,4));
        parentPort.on('message',()=>end());
        parentPort.postMessage('armed');
    `,
			{ eval: true, workerData: { file: fileURLToPath(nativeFile), memory } }
		);
		try {
			expect(await once(worker, 'message')).toEqual(['armed']);
		} finally {
			await worker.terminate();
		}
		const capture = sharedObserver('observeHostWords');
		const v = new Uint32Array(memory.buffer);
		const entries = capture(memory, Float64Array.of(4096, 4100, 4), () => {
			v[1024] = 73;
		});
		expect([...entries]).toEqual([4096, 4, 73, 0]);
	},
	15000
);
it.skipIf(!enabled)(
	'uses sparse private pages after the fourth selected address and preserves provenance',
	async () => {
		const { selectHostWrites } = await import('../../../scripts/select-host-writes.mjs');
		const memory = new WebAssembly.Memory({ initial: 8 });
		const points = Array.from({ length: 32 }, (_, i) => 4096 + i * 8192 + 4 * (i % 11));
		const view = new Uint32Array(memory.buffer);
		const capture = selectHostWrites(sharedObserver('observeHostWords'), () =>
			points.toReversed()
		);
		const log = start(memory, capture);
		log.writes(20, 4096, 300000);
		try {
			const run = log.imports({
				m: {
					edit() {
						for (const p of points) {
							view[p / 4] = p;
							view[p / 4] = 0;
							view[p / 4 + 1] = 42;
						}
					}
				}
			})!.m.edit as () => void;
			run();
			const entries = history(memory, log);
			expect(entries).toEqual(
				points.flatMap((p) => [
					[p, BigInt(p), 2n ** 42n + 8n],
					[p, 0n, 2n ** 42n + 8n]
				])
			);
			const byPage = selectHostWrites(pages(), () => points);
			const raw = byPage(memory, Float64Array.of(4096, 304096, 4), () => {
				view[points[22] / 4] = 12;
			});
			expect([...raw]).toEqual([points[22], 4, 12, 0]);
		} finally {
			log.close();
		}
	}
);

it.skipIf(!enabled)(
	'uses anonymous line changes for more than four words on one shared backing store',
	async ({ skip }) => {
		const { selectHostWrites } = await import('../../../scripts/select-host-writes.mjs');
		const capture = sharedObserver('observeHostWords');
		const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
		const words = new Uint32Array(memory.buffer, 4096);
		const range = Float64Array.of(4096, 4128, 4);
		const run = () => {
			for (let i = 0; i < 8; i++) words[i] = i + 10;
		};
		let rows: Uint32Array;
		try {
			rows = capture(memory, range, run);
		} catch (e) {
			if (String(e).includes('WAITPKG unavailable')) return skip();
			throw e;
		}
		expect(rows).toHaveProperty('lineObserved', true);
		expect(rows).not.toHaveProperty('pageObserved');
		expect(rows.length).toBe(32);
		const ends = capture.begin as (
			m: WebAssembly.Memory,
			r: Float64Array,
			p: unknown
		) => () => Uint32Array;
		expect(() => ends(memory, range, {})).toThrow(/shared word port/);
		const host = start(memory, capture);
		try {
			host.writes(20, 4096, 64);
			const port = host.host.worker(4096, 64);
			const done = ends(memory, range, port);
			for (let i = 0; i < 8; i++) words[i] = i + 31;
			expect(done()).toHaveLength(0);
			expect(history(memory, host).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual(
				Array.from({ length: 8 }, (_, i) => [4096 + 4 * i, BigInt(i + 31), 2n ** 52n])
			);
			const retired = ends(memory, range, port);
			host.writes(20, 4096, 0);
			words[0] = 135;
			retired();
			expect(history(memory, host)).toEqual([]);
		} finally {
			host.close();
		}
		const selected = selectHostWrites(capture, () => [4096, 4104, 4108, 4116, 4120, 4124]);
		const log = start(memory, selected);
		log.writes(20, 4096, 64);
		try {
			const edit = log.imports({
				a: {
					edit() {
						for (let i = 0; i < 16; i++) words[i] = i + 100;
					}
				}
			})!.a.edit as () => void;
			edit();
			expect(history(memory, log).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual(
				[0, 2, 3, 5, 6, 7].map((i) => [4096 + 4 * i, BigInt(i + 100), 2n ** 52n])
			);
		} finally {
			log.close();
		}
	}
);

it('does not claim that a shared fallback sampled the calling writer', () => {
	const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
	const capture = Object.assign(
		(_memory: WebAssembly.Memory, _ranges: Float64Array, run: () => void) => {
			run();
			return Object.assign(Uint32Array.of(4096, 4, 123, 0), { lineObserved: true });
		},
		{ mode: 'words' as const }
	);
	const log = start(memory, capture);
	log.writes(20, 4096, 64);
	try {
		const edit = log.imports({
			a: {
				edit() {
					new Uint32Array(memory.buffer)[1024] = 123;
				}
			}
		})!.a.edit as () => void;
		edit();
		expect(history(memory, log)).toEqual([[4096, 123n, 2n ** 52n]]);
	} finally {
		log.close();
	}
});

it.skipIf(!enabled)(
	'keeps anonymous changes from eight selected words per Worker on one shared virtual line',
	async ({ skip }) => {
		const { Worker } = await import('node:worker_threads');
		const { once } = await import('node:events');
		const { fileURLToPath } = await import('node:url');
		const memory = new WebAssembly.Memory({ initial: 2, maximum: 2, shared: true });
		const capture = sharedObserver('observeHostWords');
		try {
			capture.begin!(memory, Float64Array.of(4096, 4160, 4))();
		} catch (e) {
			if (String(e).includes('WAITPKG unavailable')) return skip();
			throw e;
		}
		const log = start(memory, capture);
		log.writes(20, 4096, 64);
		const workers = [0, 1].map(
			(lane) =>
				new Worker(
					`
			const {parentPort,workerData}=require('node:worker_threads');
			const {file,memory,port,lane}=workerData;
			const words=new Uint32Array(memory.buffer,4096,16);
			const selected=[];
			for(let i=lane;i<16;i+=2)selected.push(4096+4*i,4100+4*i,4);
			const stop=require(file).observeHostWords.begin(memory,Float64Array.from(selected),port);
			parentPort.once('message',()=>{
				for(let i=lane;i<16;i+=2)words[i]=200+i;
				parentPort.postMessage(stop().length);
			});
			parentPort.postMessage('ready');
		`,
					{
						eval: true,
						workerData: {
							file: fileURLToPath(nativeFile),
							memory,
							port: log.host.worker(4096, 64),
							lane
						}
					}
				)
		);
		try {
			await Promise.all(workers.map((w) => once(w, 'message')));
			const pending = workers.map((w) => once(w, 'message'));
			for (const w of workers) w.postMessage('start');
			expect(await Promise.all(pending)).toEqual([[0], [0]]);
			const rows = history(memory, log).sort((a, b) => Number(a[0]) - Number(b[0]));
			expect(rows).toEqual(
				Array.from({ length: 16 }, (_, i) => [4096 + 4 * i, BigInt(200 + i), 2n ** 52n])
			);
		} finally {
			await Promise.all(workers.map((w) => w.terminate()));
			log.close();
		}
	},
	20000
);
