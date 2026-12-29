// A classic script loaded before the recorder saves a native alias. Verify
// first in a normal tab, then on statement boundaries in a dedicated session.
import { strict as assert } from 'node:assert';
import { chromium } from 'playwright-core';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';
import { installWriteBreakpoints } from '../packages/llvm-core/scripts/browser-write-breakpoints.mjs';

const original = `
const words = new Uint32Array(new ArrayBuffer(4 * 100000));
const alias = words.subarray(98000);
const previous = Object.getPrototypeOf(words);
function edit(i) {
    alias[i] = 123;
    words[98000 + i] = 7;
    words[99111] = 42;
    words[62123] = 23;
}
const saved = edit;
`;
const origin = 'http://localhost';
const browser = await chromium.launch({
	headless: true,
	executablePath: await resolveChromiumExecutable(process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || '')
});
try {
	const page = await browser.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(error.message));
	let reads = 0;
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url());
		if (url.origin !== origin) return route.abort();
		if (url.pathname === '/')
			return route.fulfill({
				contentType: 'text/html',
				body: '<script src="/writer.js"></script>'
			});
		if (url.pathname === '/writer.js') {
			reads++;
			return route.fulfill({ contentType: 'text/javascript', body: original });
		}
		if (url.pathname === '/observer.mjs')
			return route.fulfill({
				contentType: 'text/javascript',
				path: process.argv[2] || 'packages/llvm-core/scripts/browser-write-checkpoints.mjs'
			});
		return route.abort();
	});
	await page.goto(origin);
	await page.evaluate(async () => {
		const { observeBrowserWrites } = await import('/observer.mjs');
		const state = globalThis;
		const capture = observeBrowserWrites((ranges, [index]) => [
			ranges[0] + index * 4,
			99111 * 4
		]);
		state.release = capture.expose();
		state.run = () => {
			words[98763] = 7;
			words[99111] = 7;
			const end = capture.begin(words, Float64Array.of(0, words.byteLength, 4), [98763]);
			saved(763);
			if (
				saved !== edit ||
				!ArrayBuffer.isView(alias) ||
				words.buffer !== alias.buffer ||
				previous !== Object.getPrototypeOf(words) ||
				words[62123] !== 23
			)
				throw Error('Original view changed');
			return Array.from(end());
		};
	});
	const plain = await page.evaluate(() => globalThis.run());
	const last = [99111 * 4, 4, 42, 0];
	const both = [98763 * 4, 4, 123, 0, 98763 * 4, 4, 7, 0, ...last];
	assert.deepEqual(plain, last);
	const session = await page.context().newCDPSession(page);
	const stops = await installWriteBreakpoints(session, origin + '/writer.js');
	let during;
	try {
		during = await page.evaluate(() => globalThis.run());
		assert.deepEqual(during, both);
		assert.deepEqual(await page.evaluate(() => globalThis.run()), both);
	} finally {
		await stops.remove();
		await stops.remove();
		await session.detach();
	}
	assert.deepEqual(await page.evaluate(() => globalThis.run()), last);
	await page.evaluate(() => {
		globalThis.release();
	});
	assert.equal(
		await page.evaluate(() => Object.hasOwn(globalThis, '__operatorCheckpoint')),
		false
	);
	assert.deepEqual(errors, []);
	assert.equal(reads, 1);
	console.log({ reads, breakpoints: stops.count, plain, during });
} finally {
	await browser.close();
}
