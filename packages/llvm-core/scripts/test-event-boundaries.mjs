import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	createEventLog,
	observeBrowserWrites,
	watchViewEvents
} from './browser-write-checkpoints.mjs';

const events = (target) => [{ target, type: 'input' }];
const change = (target) => target.dispatchEvent(new Event('input'));

test('records only selected aliases and leaves ordinary writes silent between events', () => {
	const target = new EventTarget();
	const words = new BigUint64Array(8192);
	const alias = words.subarray(7999);
	const close = watchViewEvents(alias, [1, 1], events(target));
	words[8001] = 91n;
	words[8000] = 0x123456789abcdef0n;
	assert.deepEqual([...close.takeRecords()], []);
	change(target);
	assert.deepEqual([...close.takeRecords()], [64000, 8, 0x9abcdef0, 0x12345678]);
	words[8000] = 0n;
	alias[1] = 0x123456789abcdef0n;
	change(target);
	assert.deepEqual([...close()], []);
	assert.throws(close, /ended/);
	words[8000] = 10n;
	change(target);
	assert.equal(close.takeRecords().length, 0);
});

test('detaches on host error, validates selections and propagates consumer errors on close', () => {
	const target = new EventTarget(),
		words = new Uint16Array(100);
	const evt = events(target);
	assert.throws(() => watchViewEvents(words, [100], evt), /outside/);
	assert.throws(() => watchViewEvents(words, [], evt), /least/);
	assert.throws(() => watchViewEvents(words, [1], []), /least/);
	assert.throws(() => watchViewEvents(words, [1], [...evt, {}]), /event target/);
	assert.throws(() => watchViewEvents(new DataView(words.buffer), [1], evt), /typed array/);
	const capture = observeBrowserWrites(() => [0], { events: evt });
	const layout = Float64Array.of(0, 200, 2);
	assert.throws(
		() =>
			capture(words, layout, () => {
				throw new Error('host');
			}),
		/host/
	);
	assert.deepEqual(
		[
			...capture(words, layout, () => {
				words[0] = 88;
				change(target);
				words[0] = 0;
			})
		],
		[0, 2, 88, 0, 0, 2, 0, 0]
	);
	const stop = watchViewEvents(words, [0], evt, () => {
		throw new Error('consumer');
	});
	words[0] = 23;
	change(target);
	assert.throws(stop, (e) => e.cause?.message === 'consumer');
	const clean = watchViewEvents(words, [0], evt);
	change(target);
	assert.equal(clean().length, 0);
});

test('handles growth at an existing event and captures bits without re-reading all memory', () => {
	const target = new EventTarget();
	const memory = new WebAssembly.Memory({ initial: 1, maximum: 4 });
	const capture = observeBrowserWrites(() => [16], { events: events(target) });
	const finish = capture.begin(memory, Float64Array.of(0, 65536, 4));
	memory.grow(1);
	new Float32Array(memory.buffer)[4] = -0;
	change(target);
	new Float32Array(memory.buffer)[4] = 1.5;
	assert.deepEqual([...finish()], [16, 4, 0x80000000, 0, 16, 4, 0x3fc00000, 0]);
});

test('awaits the one queued event task, cancels it at close and never schedules idle probes', async () => {
	const target = new EventTarget(),
		words = new Uint8Array(new SharedArrayBuffer(65536));
	let count = 0,
		last = 0;
	const settled = Promise.withResolvers();
	const stop = watchViewEvents(words, [777], events(target), (rows) => {
		++count;
		last = rows[2];
		settled.resolve();
	});
	change(target);
	queueMicrotask(() => {
		words[777] = 33;
	});
	await settled.promise;
	assert.equal(count, 1);
	assert.equal(last, 33);
	change(target);
	stop();
	words[777] = 97;
	change(target);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(count, 1);
});

test('exports observed changes across file blocks without assigning a process or writer', async () => {
	const log = createEventLog();
	assert.throws(() => log.append([1, 2, 3, 4]), /Invalid/);
	assert.throws(() => log.append(Uint32Array.of(4, 1, 256, 0)), /Invalid/);
	for (let i = 0; i < 5000; i++) log.append(Uint32Array.of(24, 8, i, 0xabc12345));
	const bytes = new DataView(await log.seal().arrayBuffer());
	assert.equal(bytes.byteLength, 48 + 24 * 5000);
	assert.equal(bytes.getBigUint64(16, true), 0n);
	assert.equal(bytes.getBigUint64(24, true), 6n);
	for (const i of [0, 2047, 2048, 4095, 4096, 4999]) {
		const pos = 32 + 24 * i;
		assert.equal(bytes.getBigUint64(pos, true), 24n);
		assert.equal(bytes.getBigUint64(pos + 8, true), 0xabc1234500000000n + BigInt(i));
		assert.equal(bytes.getUint32(pos + 20, true), 6);
	}
	assert.equal(bytes.getBigUint64(bytes.byteLength - 8, true), 5000n);
	assert.throws(() => log.seal(), /closed/);
	assert.throws(() => log.append(Uint32Array.of(4, 2, 7, 0)), /closed/);
});
