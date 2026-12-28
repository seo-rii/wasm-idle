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
function start(memory: WebAssembly.Memory, capture: OperatorPageObserver) {
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	return writeJournal(
		{
			current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
		},
		false,
		capture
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
