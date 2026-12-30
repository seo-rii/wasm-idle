// Run from the workspace root with a built llvm-core and staged Clang assets.
// An already loaded classic script writes to a real C++ vector, bypassing the loader.
import { strict as assert } from 'node:assert';
import { installWriteBreakpoints } from '../packages/llvm-core/scripts/browser-write-breakpoints.mjs';
import { resolve, sep } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';

const { outputFiles } = await build({
	entryPoints: ['@wasm-idle/llvm-core/clang/operators'],
	format: 'esm',
	platform: 'browser',
	bundle: true,
	write: false,
	external: ['fs'] // Unreachable Node branch of WABT.
});
const js = 'text/javascript';
const root = resolve('static/clang');
const browser = await chromium.launch({
	headless: true,
	executablePath: await resolveChromiumExecutable(process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || '')
});
const original = `
let saved;
function edit() {
    const direct = saved.subarray(98000);
    for (let i = 0; i < 128; i++) {
        const at = 7 + 8*i;
        direct[at] = 1000 + i;
        saved[98000 + at] = 7;
    }
    saved[99111] = 42;
}
const old = edit;`;
try {
	const page = await browser.newPage();
	const origin = 'http://localhost';
	let reads = 0;
	await page.route('**/*', async (route) => {
		const url = new URL(route.request().url());
		if (url.origin !== origin) return route.abort();
		const path = url.pathname;
		if (path === '/')
			return route.fulfill({
				contentType: 'text/html',
				body: '<script src="/writer.js"></script>'
			});
		if (path === '/writer.js') {
			reads++;
			return route.fulfill({ contentType: js, body: original });
		}
		if (path === '/observer.mjs')
			return route.fulfill({
				contentType: js,
				path: process.argv[2] || 'packages/llvm-core/scripts/browser-write-checkpoints.mjs'
			});
		if (path === '/operators.js')
			return route.fulfill({ contentType: js, body: outputFiles[0].text });
		if (path.startsWith('/clang/')) {
			const asset = resolve(root, path.slice(7));
			if (asset.startsWith(root + sep)) return route.fulfill({ path: asset });
		}
		return route.abort();
	});
	await page.goto(origin);
	const session = await page.context().newCDPSession(page);
	const stops = await installWriteBreakpoints(session, origin + '/writer.js', {
		indexName: 'at'
	});
	try {
		const result = await page.evaluate(async () => {
			const { observeBrowserWrites } = await import('/observer.mjs');
			const { recordClangOperators } = await import('/operators.js');
			const runtimeBaseUrl = location.origin + '/clang/';
			const manifest = await (
				await fetch(runtimeBaseUrl + 'runtime-manifest.v1.json')
			).json();
			const code = `#include <vector>
#include "external.h"
int main(){
    std::vector<int> v(100000,7);
    finish(v.data());
}`;
			const observation = observeBrowserWrites((ranges) => [ranges[0] + 4 * 99111], {
				resolveIndex: (ranges, index) => ranges[0] + 4 * (98000 + index)
			});
			const release = observation.expose();
			try {
				const trace = await recordClangOperators(
					{ runtimeBaseUrl, manifest },
					{
						code,
						language: 'CPP',
						observeHostPages: observation,
						workspaceFiles: [
							{ path: 'external.h', content: 'void finish(int*);' },
							{
								path: 'external.cpp',
								content: `extern "C" __attribute__((import_module("native"),import_name("save"))) void save(int*);
extern "C" __attribute__((import_module("native"),import_name("edit"))) void update();
void finish(int* p){save(p);update();}`
							}
						],
						hostImports(_, host) {
							return {
								native: {
									save(p) {
										saved = new Int32Array(host.buffer(), p, 100000);
									},
									edit: old
								}
							};
						}
					}
				);
				const hit = trace.events.find(
					(e) => code.slice(e.start, e.end) === 'finish(v.data())'
				);
				return {
					exit: trace.exitCode,
					original: old === edit && ArrayBuffer.isView(saved),
					items: hit?.writes?.map((w) => [
						w.target,
						w.value,
						w.checkpointObserved,
						w.exact,
						w.ordered,
						w.writer
					]),
					changes: hit?.elementChanges,
					stats: trace.pages.stats
				};
			} finally {
				release();
			}
		});
		assert.equal(result.exit, 0);
		assert.equal(result.original, true);
		assert.equal(reads, 1);
		assert.equal(result.items?.length, 257);
		for (let i = 0; i < 128; ++i) {
			const name = 'v[' + (98007 + 8 * i) + ']';
			assert.deepEqual(result.items[2 * i], [name, 1000 + i, true, false, false, 0]);
			assert.deepEqual(result.items[2 * i + 1], [name, 7, true, false, false, 0]);
		}
		assert.deepEqual(result.items[256], ['v[99111]', 42, true, false, false, 0]);
		assert.deepEqual(result.changes, ['v[99111] 7 → 42']);
		assert.equal(result.stats.visited, 100000);
		assert.equal(result.stats.candidates, 129);
		assert.equal(result.stats.transmitted, 1);
		console.log({
			reads,
			breakpoints: stops.count,
			observed: result.items.length,
			changes: result.changes,
			stats: result.stats
		});
	} finally {
		await stops.remove();
		await session.detach();
	}
} finally {
	await browser.close();
}
