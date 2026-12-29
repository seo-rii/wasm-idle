// Each thread uses the original JS module and a single shared Wasm page.
// It writes 128 selected words across 64 cache lines and restores each one.
import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { edit } from './test-original-writer.mjs';

const file = new URL('./test-original-writer.mjs', import.meta.url);
const count = 128,
	writers = 4;
if (isMainThread) {
	const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
	const workers = Array.from(
		{ length: writers },
		(_, lane) => new Worker(new URL(import.meta.url), { workerData: { lane, memory } })
	);
	const ready = workers.map((w) => once(w, 'message'));
	try {
		await Promise.all(ready);
		const result = workers.map((w) => once(w, 'message'));
		for (const worker of workers) worker.postMessage('start');
		const rows = await Promise.all(result);
		for (const [lane, [observed]] of rows.entries()) {
			assert.deepEqual(
				observed,
				Array.from({ length: count }, (_, i) => {
					const p = (i * 8 + lane) * 4;
					return [p, 4, (lane + 1) * 100000 + i, 0, p, 4, 0, 0];
				}).flat()
			);
		}
		assert.equal(new Uint32Array(memory.buffer)[1023], 42);
		console.log(
			'Original module and shared page, 4 threads × 128 positions × 2 writes, no loader.'
		);
	} finally {
		await Promise.all(workers.map((w) => w.terminate()));
	}
} else {
	const { lane, memory } = workerData;
	const words = new Uint32Array(memory.buffer, 0, 1024);
	const original = edit;
	const { observeLoadedWrites } = await import('./node-write-breakpoints.mjs');
	const select = () => Array.from({ length: count }, (_, i) => (i * 8 + lane) * 4);
	await assert.rejects(
		observeLoadedWrites(new URL('./absent-file.mjs', file), select),
		/already loaded/
	);
	assert.equal(Object.hasOwn(globalThis, '__operatorCheckpoint'), false);
	const log =
		lane % 2 === 0
			? await observeLoadedWrites(file, select)
			: await observeLoadedWrites(file, () => [], {
					indexName: 'address',
					resolveIndex: (ranges, index) => ranges[0] + index * 4
				});
	assert(log.count > 1);
	const layout = Float64Array.of(0, 4096, 4);
	const start = once(parentPort, 'message');
	parentPort.postMessage('ready');
	await start;
	let rows;
	try {
		rows = log.observer(memory, layout, () => original(words, lane, count));
	} finally {
		await log.close();
		await log.close();
	}
	assert.equal(Object.hasOwn(globalThis, '__operatorCheckpoint'), false);
	assert.equal(original, edit);
	assert.deepEqual([...log.observer(memory, layout, () => original(words, lane, count))], []);
	parentPort.postMessage([...rows]);
}
