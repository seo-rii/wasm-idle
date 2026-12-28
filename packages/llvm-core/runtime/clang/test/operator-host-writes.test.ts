import { expect, it } from 'vitest';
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
