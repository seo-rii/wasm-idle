import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { instrumentHostWrites } from '../../../scripts/instrument-host-writes.mjs';
import { writeJournal } from '../src/debug/operator-writes.js';

async function compile(source: string, name = 'writer.ts') {
	const js = instrumentHostWrites(source, name);
	const specifier = 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
	return import(/* @vite-ignore */ specifier);
}

it('captures raw indexed stores and restorations in an actual compiled host module without exposing any window', async () => {
	const mod = await compile(`
	export function writer(buffer:SharedArrayBuffer, i:number){
		const original=new Int32Array(buffer, 4096);
		const box={words:original};
		const alias=original.subarray(i-2);
		const data=new DataView(buffer,4096);
		const first=(box.words[i]=51);
		const old=alias[2]++;
		const next=++(original[i]);
		new Int32Array(buffer)[i+1024]+=7;
		data.setInt32(i*4,17,true);
		Atomics.store(original,i,0);
		new Int32Array(4)[1]=41;
		return [first,old,next,ArrayBuffer.isView(original), original[i]];
	}`);
	const memory = new WebAssembly.Memory({ initial: 8, maximum: 8, shared: true });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal({
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	});
	log.writes(20, 4096, 400000);
	const stop = mod.observeHostWrites(log.host);
	expect(log.host.buffer()).toBe(memory.buffer);
	expect(mod.writer(log.host.buffer(), 98763)).toEqual([51, 51, 53, true, 0]);
	log.writes(3, 0, 0);
	const data = new DataView(memory.buffer);
	const history = [];
	for (let p = log.writes(7, 16, 0); p; p = log.writes(7, 16, 0)) {
		expect(p).toBe(4096 + 98763 * 4);
		history.push(data.getInt32(16, true));
	}
	expect(history).toEqual([51, 52, 53, 60, 17, 0]);
	stop();
	mod.writer(memory.buffer, 98762);
	log.writes(3, 0, 0);
	expect(log.writes(4, 0, 0)).toBe(0);
	log.close();
});
it('keeps native results, getter order, failed stores and non-view assignments intact', async () => {
	const mod = await compile(
		`
	export function run(a, log){
		const __wi_host=99;
		const box={ get slots(){log.push('get');return a;} };
		const key=()=>{ log.push('key'); return 1; };
		const rhs=()=>{ log.push('rhs'); return 259; };
		const result=(box.slots[key()]=rhs());
		const old=a['1']++;
		a[1]+=2;
		a[-1]=55;
		a[101]=55;
		a['01']=31;
		const obj={set x(n){log.push(n)}};
		obj['x']=1;
		const data={get setUint32(){log.push('method');return function(){log.push(this===data)}}};
		data.setUint32(key(),rhs());
		try {new BigInt64Array(1)[0]=2;} catch(e){log.push(e.name);}
		try {new DataView(a.buffer).setUint32(-1,22);} catch(e){log.push(e.name);}
		return [result,old,a[1],__wi_host];
	}`,
		'example.js'
	);
	const calls: any[] = [];
	const stop = mod.observeHostWrites({
		wrote: (view: Uint8Array, i: number, n: number) => calls.push([i, n, view[i]])
	});
	const log: any[] = [];
	expect(mod.run(new Uint8Array(4), log)).toEqual([259, 3, 6, 99]);
	expect(log).toEqual([
		'get',
		'key',
		'rhs',
		1,
		'method',
		'key',
		'rhs',
		true,
		'TypeError',
		'RangeError'
	]);
	expect(calls).toEqual([
		[1, 1, 3],
		[1, 1, 4],
		[1, 1, 6]
	]);
	stop();
});
it('isolates suspended activation temporaries and nested assignment results', async () => {
	const mod = await compile(`
	export const put=async (view,key)=>view[await key]=view[0]=42;
	`);
	const a = new Uint16Array(4),
		b = new Uint16Array(4);
	const offsets: any[] = [];
	const stop = mod.observeHostWrites({
		wrote: (view: Uint16Array, i: number, n: number) => offsets.push([view === a, i, n])
	});
	let resume!: (v: number) => void;
	const stalled = mod.put(
		a,
		new Promise((resolve) => {
			resume = resolve;
		})
	);
	expect(await mod.put(b, 2)).toBe(42);
	resume(3);
	expect(await stalled).toBe(42);
	expect(offsets).toEqual([
		[false, 0, 2],
		[false, 4, 2],
		[true, 0, 2],
		[true, 6, 2]
	]);
	expect([a[3], b[2]]).toEqual([42, 42]);
	stop();
});
it('refuses broken input and a colliding public observer export', () => {
	expect(() => instrumentHostWrites('const x=;')).toThrow(SyntaxError);
	expect(() => instrumentHostWrites('export function observeHostWrites(){}')).toThrow(/reserved/);
});
it('reports only the destination of native bulk methods, including negative indices', async () => {
	const mod = await compile(`
	export function run(a:Uint16Array) {
		a.set([7,4],3);
		a.fill(6,-4,-3).copyWithin(1,3,5);
		const same=a.subarray(1,4);
		same.reverse().sort();
		return ArrayBuffer.isView(same);
	}`);
	const events: number[][] = [];
	const a = new Uint16Array(new ArrayBuffer(200), 50, 10);
	mod.observeHostWrites({
		wrote(view: Uint16Array, off: number, len: number) {
			events.push([view.byteOffset + off, len]);
		}
	});
	expect(mod.run(a)).toBe(true);
	expect(events).toEqual([
		[56, 4],
		[62, 2],
		[52, 4],
		[52, 6],
		[52, 6]
	]);
	expect([...a]).toEqual([0, 4, 7, 7, 4, 0, 6, 0, 0, 0]);
});
it('observes native methods on pre-existing aliases without rewriting the writer and restores builtins', () => {
	const memory = new WebAssembly.Memory({ initial: 8, maximum: 8, shared: true });
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const instance = {
		current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
	};
	const p = 399148;
	const words = new Int32Array(memory.buffer, p, 4);
	const bytes = new DataView(memory.buffer, p);
	const arraySet = words.set,
		dataSet = bytes.setInt32,
		store = Atomics.store;
	function external() {
		words.set([17], 0);
		words.subarray(0, 2).fill(33, 0, 1);
		bytes.setInt32(0, 51, true);
		Atomics.store(words, 0, 99);
		expect(Atomics.compareExchange(words, 0, 77, 12)).toBe(99);
		expect(Atomics.compareExchange(words, 0, 99, 23)).toBe(99);
		expect(Atomics.add(words, 0, 2)).toBe(23);
		words.copyWithin(0, 1, 2);
		expect(() => bytes.setInt32(-1, 99)).toThrow(RangeError);
	}
	const raw = writeJournal(instance, true);
	const values = [];
	try {
		raw.writes(20, 4096, 400000);
		expect(ArrayBuffer.isView(words)).toBe(true);
		expect(() => writeJournal(instance, true)).toThrow(/already active/);
		external();
		raw.host.track(words).fill(7, 0, 1);
		raw.write(p, Uint8Array.of(8, 0, 0, 0));
		raw.writes(3, 0, 0);
		const data = new DataView(memory.buffer);
		for (let at = raw.writes(7, 16, 0); at; at = raw.writes(7, 16, 0)) {
			expect(at).toBe(p);
			values.push(data.getUint32(16, true));
		}
		// No scan is implied by the option. Pure indexed assignments
		// in an already loaded script do not invoke a built-in method.
		words[0] = 21;
		words[0] = 8;
		raw.writes(3, 0, 0);
		expect(raw.writes(7, 16, 0)).toBe(0);
	} finally {
		raw.close();
	}
	expect(values).toEqual([17, 33, 51, 99, 23, 25, 0, 7, 8]);
	expect(words.set).toBe(arraySet);
	expect(bytes.setInt32).toBe(dataSet);
	expect(Atomics.store).toBe(store);
});

it('loads unbuilt TypeScript and JavaScript writers from disk without changing their source', async () => {
	const { mkdtemp, writeFile, readFile, readdir, rm } = await import('node:fs/promises');
	const { tmpdir } = await import('node:os');
	const { join } = await import('node:path');
	// Exercise the real Node module loader outside Vite's virtual resolver.
	const { loadHostWriter } = createRequire(import.meta.url)(
		'../../../scripts/instrument-host-writes.mjs'
	);
	const folder = await mkdtemp(join(tmpdir(), 'operator-host-'));
	try {
		await writeFile(join(folder, 'dep.mjs'), 'export const value=15;');
		for (const ext of ['ts', 'mjs']) {
			const name = join(folder, 'source.' + ext);
			const source = `import {value} from './dep.mjs';
				export function run(x${ext === 'ts' ? ':Int32Array' : ''}){
					x[80125]=value;
					x[80125]++;
					x[80125]=0;
				}`;
			await writeFile(name, source);
			const writer = await loadHostWriter(name);
			const memory = new WebAssembly.Memory({ initial: 6 });
			const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
			const log = writeJournal({
				current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance
			});
			const detach = writer.observeHostWrites(log.host);
			try {
				log.writes(20, 4096, 350000);
				writer.run(new Int32Array(memory.buffer));
				log.writes(3, 0, 0);
				const data = new DataView(memory.buffer);
				for (const v of [15, 16, 0]) {
					expect(log.writes(7, 16, 0)).toBe(80125 * 4);
					expect(data.getUint32(16, true)).toBe(v);
				}
				expect(log.writes(7, 16, 0)).toBe(0);
			} finally {
				detach();
				log.close();
			}
			expect(await readFile(name, 'utf8')).toBe(source);
		}
		expect((await readdir(folder)).sort()).toEqual(['dep.mjs', 'source.mjs', 'source.ts']);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
});

it('reports only taken logical assignments through an existing raw alias and keeps observers isolated', async () => {
	const mod = await compile(`
        export async function edit(v:Uint16Array,index:()=>number){
            const first=v[index()] ||= await Promise.resolve(19);
            const again=v[index()] ||= 99;
            const step=v[index()] &&= 7;
            const last=v[index()] ??= 0;
            return [first,again,step,last];
        }`);
	const view = new Uint16Array(6);
	const calls: number[] = [];
	const host = {
		wrote: (a: Uint16Array, p: number, n: number) => {
			expect(a).toBe(view);
			expect([p, n]).toEqual([4, 2]);
			calls.push(a[2]);
		}
	};
	const release = mod.observeHostWrites(host);
	release();
	const close = mod.observeHostWrites(host);
	release();
	let keys = 0;
	expect(
		await mod.edit(view, () => {
			keys++;
			return 2;
		})
	).toEqual([19, 19, 7, 7]);
	expect(keys).toBe(4);
	expect(calls).toEqual([19, 7]);
	close();
});
it('accepts pre-existing closures over raw views and sees changes on import return', async () => {
	const { observeBrowserWrites } = await import('../../../scripts/browser-write-checkpoints.mjs');
	const memory = new WebAssembly.Memory({ initial: 3, maximum: 4 });
	const v = new Uint32Array(memory.buffer, 4096, 30000);
	const alias = v.subarray(12000);
	function original(index: number) {
		alias[index] = 19;
		v[222] = 51;
	}
	const capture = observeBrowserWrites((r: Float64Array, [i]: number[]) => [
		r[0] + (12000 + i) * 4 + 1,
		r[0] + (12000 + i) * 4
	]);
	const gate = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
	const log = writeJournal(
		{ current: { exports: { memory, __wi_watching: gate } } as WebAssembly.Instance },
		false,
		capture
	);
	const addr = 4096 + 4 * 12002;
	const host = log.imports({
		m: {
			original,
			async restore(i: number) {
				alias[i] = 5;
				await Promise.resolve();
				alias[i] = 11;
				throw Error('stop');
			}
		}
	})!.m;
	try {
		log.writes(20, 4096, v.byteLength);
		(host.original as CallableFunction)(2);
		expect(v[222]).toBe(51);
		await expect((host.restore as CallableFunction)(2)).rejects.toThrow('stop');
		log.writes(3, 0, 0);
		const data = new DataView(memory.buffer);
		for (const value of [19, 11]) {
			expect(log.writes(7, 16, 0)).toBe(addr);
			expect(data.getUint32(16, true)).toBe(value);
			expect(data.getBigUint64(24, true)).toBe(2n ** 42n);
		}
		expect(log.writes(7, 16, 0)).toBe(0);
		expect(log.writes(4, 0, 0)).toBe(addr);
		log.writes(5, 16, 0);
		expect(data.getUint32(16, true)).toBe(11);
		expect(log.writes(4, 0, 0)).toBe(0);
	} finally {
		log.close();
	}
});
it('checks only selected scalar offsets, preserves 64-bit payloads and releases stale checkpoints', async () => {
	const { observeBrowserWrites } = await import('../../../scripts/browser-write-checkpoints.mjs');
	const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 });
	const layout = Float64Array.of(0, 4, 1, 8, 12, 2, 16, 24, 8);
	const capture = observeBrowserWrites(() => [1, 8, 23]);
	const finish = capture.begin(memory, layout);
	expect(() => capture.begin(memory, layout)).toThrow(/already/);
	new Uint8Array(memory.buffer)[1] = 7;
	new DataView(memory.buffer).setUint16(8, 0xbafe, true);
	new DataView(memory.buffer).setBigUint64(16, 0xf001122334455667n, true);
	expect(capture.checkpoint()).toBe(false);
	capture.checkpoint();
	memory.grow(1);
	new Uint8Array(memory.buffer)[1] = 0;
	expect([...finish()]).toEqual([
		1, 1, 7, 0, 8, 2, 0xbafe, 0, 16, 8, 0x34455667, 0xf0011223, 1, 1, 0, 0
	]);
	const end = capture.begin(memory, layout);
	expect(finish).toThrow(/ended/);
	expect([...end()]).toEqual([]);
	const stop = capture.expose();
	try {
		expect(() => capture.expose()).toThrow(/unused/);
		expect(capture.checkpoint()).toBe(false);
	} finally {
		stop();
		stop();
	}
	const release = capture.expose();
	try {
		stop();
		expect(() => capture.expose()).toThrow(/unused/);
	} finally {
		release();
	}
	expect(() => observeBrowserWrites(() => [4]).begin(memory, layout)).toThrow(/outside/);
	expect(() => observeBrowserWrites(() => []).begin(memory, Float64Array.of(1, 3, 4))).toThrow(
		/range/
	);
});

it('follows one computed destination, releases the previous one and coalesces fixed locations', async () => {
	const { observeBrowserWrites } = await import('../../../scripts/browser-write-checkpoints.mjs');
	const memory = new WebAssembly.Memory({ initial: 64, maximum: 65 });
	const layout = Float64Array.of(4096, 4096 + 1000000 * 4, 4);
	const addresses: number[] = [];
	const observer = observeBrowserWrites(() => [4100], {
		resolveIndex: (ranges: Float64Array, index: number, [first]: number[]) => {
			addresses.push(index);
			return index < 0 ? undefined : ranges[0] + (first + index) * 4;
		}
	});
	const finish = observer.begin(memory, layout, [1]);
	layout[0] = 0;
	const v = new Uint32Array(memory.buffer, 4096);
	observer.checkpoint(999998);
	v[999999] = 12;
	observer.checkpoint(999998);
	v[999999] = 0;
	observer.checkpoint(0);
	v[999999] = 11;
	v[1] = 44;
	observer.checkpoint(5);
	v[6] = 91;
	observer.checkpoint(-1);
	v[6] = 0;
	memory.grow(1);
	observer.checkpoint(2);
	new Uint32Array(memory.buffer, 4096)[3] = 42;
	expect([...finish()]).toEqual([
		4004092, 4, 12, 0, 4004092, 4, 0, 0, 4100, 4, 44, 0, 4120, 4, 91, 0, 4108, 4, 42, 0
	]);
	expect(addresses).toEqual([999998, 999998, 0, 5, -1, 2]);
});
it('fails the import if a conditional breakpoint could not sample a requested index', async () => {
	const { observeBrowserWrites } = await import('../../../scripts/browser-write-checkpoints.mjs');
	const memory = new WebAssembly.Memory({ initial: 1 });
	const observer = observeBrowserWrites(() => [], {
		resolveIndex: (_: Float64Array, i: number) => 4 * i
	});
	const finish = observer.begin(memory, Float64Array.of(0, 16, 4));
	expect(observer.checkpoint(5)).toBe(false);
	expect(finish).toThrow(/sample/);
	expect([...observer.begin(memory, Float64Array.of(0, 16, 4))()]).toEqual([]);
});

it('installs distinct statement locations and restores them on partial setup errors', async () => {
	const { installWriteBreakpoints } =
		await import('../../../scripts/browser-write-breakpoints.mjs');
	const url = 'https://lesson.example/writer.js';
	const calls: string[] = [];
	let report: ((script: object) => void) | undefined;
	const session = {
		on(_: string, f: (script: object) => void) {
			report = f;
		},
		off() {
			report = undefined;
		},
		async send(method: string, options: { breakpointId?: string; condition?: string }) {
			calls.push(method);
			switch (method) {
				case 'Debugger.enable':
					report!({ scriptId: '9', url, hasSourceURL: true });
					report!({
						scriptId: '4',
						url,
						startLine: 1,
						startColumn: 0,
						endLine: 6,
						endColumn: 1
					});
					return {};
				case 'Debugger.getPossibleBreakpoints':
					return {
						locations: [1, 2, 2, 3, 4].map((lineNumber) => ({
							lineNumber,
							columnNumber: 0
						}))
					};
				case 'Debugger.setBreakpoint':
					expect(options.condition).toContain('typeof pos');
					if (calls.filter((m) => m === method).length > 1) throw Error('test failure');
					return { breakpointId: 'first' };
				case 'Debugger.removeBreakpoint':
					expect(options.breakpointId).toBe('first');
					return {};
				default:
					throw Error(method);
			}
		}
	};
	for (const invalid of ['i + 1', 'array[i]', 'x(),foo', 'a.b', 'xyz\n', '1']) {
		await expect(installWriteBreakpoints(session, url, { indexName: invalid })).rejects.toThrow(
			/Invalid/
		);
	}
	expect(calls).toEqual([]);
	await expect(
		installWriteBreakpoints(session, url, { indexName: 'pos', startLine: 2, endLine: 4 })
	).rejects.toThrow('test failure');
	expect(report).toBeUndefined();
	expect(calls).toEqual([
		'Debugger.enable',
		'Debugger.getPossibleBreakpoints',
		'Debugger.setBreakpoint',
		'Debugger.setBreakpoint',
		'Debugger.removeBreakpoint'
	]);
});
