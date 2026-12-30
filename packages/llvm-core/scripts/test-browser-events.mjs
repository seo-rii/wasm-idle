// Serve this directory over localhost and open test-browser-events.html.
// No debugger protocol, loader, patched API, timer or repeated checking.
import { createEventLog, watchViewEvents } from './browser-write-checkpoints.mjs';

if (typeof document === 'undefined') {
	await import('./test-window-assignments.js');
	self.addEventListener('message', ({ data }) => {
		if (data !== 'start') return;
		watchViewEvents(self.currentView(), [97001], [{ target: self, type: 'message' }], (rows) =>
			self.postMessage([...rows])
		);
	});
	self.postMessage('loaded');
}

function assert(value, label) {
	if (!value) throw new Error(label);
}

export async function verifyBrowserEvents(save) {
	const { saved, words, assign } = window.original;
	const button = document.querySelector('button');
	const position = saved.byteOffset + 4 * 999;
	const log = createEventLog();
	const events = ['click', 'change', 'input'].map((type) => ({ target: button, type }));
	const end = watchViewEvents(saved, [999, 999], events);
	for (let i = 1; i <= 256; ++i) {
		button.value = String(i % 2 ? i : 0);
		button.click();
	}
	const hits = end.takeRecords();
	log.append(hits);
	assert(hits.length === 4 * 256, 'click changes');
	for (let i = 0; i < 256; i++) {
		assert(
			hits[i * 4] === position &&
				hits[i * 4 + 1] === 4 &&
				hits[i * 4 + 2] === (i % 2 ? 0 : i + 1) &&
				hits[i * 4 + 3] === 0,
			'unexpected click value'
		);
	}
	button.dispatchEvent(new Event('change'));
	assert(!end().length, 'an overwrite and restoration inside a single callback are invisible');
	const microtask = Promise.withResolvers();
	const stop = watchViewEvents(saved, [999], events, microtask.resolve);
	button.dispatchEvent(new Event('input'));
	const last = await microtask.promise;
	log.append(last);
	assert(last[0] === position && last[2] === 97 && stop().length === 0, 'stopped event');
	button.value = '109';
	button.click();
	assert(
		words[501] === 45 &&
			saved[999] === 109 &&
			!end.takeRecords().length &&
			window.original.assign === assign &&
			ArrayBuffer.isView(saved) &&
			words.buffer === saved.buffer,
		'teardown or alias'
	);
	const worker = new Worker(new URL('./test-browser-events.mjs', import.meta.url), {
		type: 'module'
	});
	const replies = [];
	try {
		await new Promise((resolve, reject) => {
			worker.onerror = (e) => reject(new Error(e.message));
			worker.onmessage = ({ data }) => {
				if (data === 'loaded') worker.postMessage('start');
				else if (data === 'ready') {
					for (let i = 1; i <= 128; i++) worker.postMessage(i % 2 ? i : 0);
				} else {
					replies.push(data);
					if (replies.length === 128) resolve();
				}
			};
		});
	} finally {
		worker.terminate();
	}
	for (const [i, row] of replies.entries()) {
		assert(
			row.length === 4 &&
				row[0] === 4 * 98001 &&
				row[1] === 4 &&
				row[2] === (i % 2 ? 0 : i + 1) &&
				row[3] === 0,
			'worker observation'
		);
	}
	assert(log.count === 257, 'saved event count');
	if (save) save(log.seal());
	return {
		bytes: words.byteLength,
		selected: 1,
		clicks: hits.length / 4,
		worker: replies.length,
		microtask: last[2],
		hiddenRestorations: 1
	};
}
