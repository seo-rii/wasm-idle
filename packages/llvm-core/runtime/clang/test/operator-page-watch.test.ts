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
