// Run from the workspace root with a built llvm-core and staged Clang assets.
// Serve only local fixtures to a stock Chromium tab and dedicated Worker.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { resolve, sep } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';

const require = createRequire(import.meta.url);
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
const offline = process.argv[2];
const browser = await chromium.launch({
	headless: true,
	executablePath: await resolveChromiumExecutable(process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || '')
});
try {
	const page = await browser.newPage();
	const origin = 'http://localhost';
	await page.route('**/*', async (route) => {
		const url = new URL(route.request().url());
		if (url.origin !== origin) return route.abort();
		const path = url.pathname;
		if (path === '/')
			return route.fulfill({
				contentType: 'text/html',
				body: '<script src="/ts.js"></script>'
			});
		if (path === '/ts.js')
			return route.fulfill(
				offline
					? { contentType: js, body: '// Offline build includes its own compiler.' }
					: { contentType: js, path: require.resolve('typescript') }
			);
		if (path === '/loader.js')
			return route.fulfill({
				contentType: js,
				path: offline || 'packages/llvm-core/scripts/browser-host-writes.mjs'
			});
		if (path === '/operators.js')
			return route.fulfill({ contentType: js, body: outputFiles[0].text });
		if (path === '/module/value.js')
			return route.fulfill({ contentType: js, body: 'export const first = 123' });
		if (path === '/module/write.ts')
			return route.fulfill({
				contentType: js,
				body: `
            import {first} from './value.js';
            export function edit(v:Int32Array){
                const same=v.subarray(98760);
                same[3]=first;
                v[98763]=7;
                v[99111] &&= 42;
                return import.meta.url;
            }
        `
			});
		if (path.startsWith('/clang/')) {
			const asset = resolve(root, path.slice(7));
			if (asset.startsWith(root + sep)) return route.fulfill({ path: asset });
		}
		return route.abort();
	});
	await page.goto(origin);
	const tab = await page.evaluate(async () => {
		const { loadBrowserWriter } = await import('/loader.js');
		const memory = new WebAssembly.Memory({ initial: 8 });
		const v = new Int32Array(memory.buffer);
		v.fill(7);
		const original = v;
		const edits = [];
		const host = {
			wrote(view, at, n) {
				const p = view.byteOffset + at;
				edits.push([
					p / 4,
					n,
					v[p / 4],
					view.buffer === original.buffer,
					ArrayBuffer.isView(view)
				]);
			}
		};
		const file = new File(['export const run=(a: Int32Array)=>a[2]++;'], 'example.ts');
		const mod = await loadBrowserWriter(file);
		const stop = mod.observeHostWrites(host);
		const old = mod.run(v);
		stop();
		const loaded = await loadBrowserWriter(new URL('/module/write.ts', location.href));
		const close = loaded.observeHostWrites(host);
		const uri = loaded.edit(v);
		close();
		loaded.edit(v);
		return { edits, old, uri, same: original === v };
	});
	assert.deepEqual(tab, {
		edits: [
			[2, 4, 8, true, true],
			[98763, 4, 123, true, true],
			[98763, 4, 7, true, true],
			[99111, 4, 42, true, true]
		],
		old: 7,
		uri: origin + '/module/write.ts',
		same: true
	});

	const result = await page.evaluate(async () => {
		async function run() {
			try {
				const base = 'http://localhost/';
				importScripts(base + 'ts.js');
				const { loadBrowserWriter } = await import(base + 'loader.js');
				const { recordClangOperators } = await import(base + 'operators.js');
				const mod = await loadBrowserWriter(new URL(base + 'module/write.ts'));
				const runtimeBaseUrl = base + 'clang/';
				const manifest = await (
					await fetch(runtimeBaseUrl + 'runtime-manifest.v1.json')
				).json();
				const code = `#include <vector>
#include "external.h"
int main(){
    std::vector<int> v(100000,7);
    remember(v.data());
    finish(v.data());
}`;
				const workspaceFiles = [
					{ path: 'external.h', content: 'void remember(int*); void finish(int*);' },
					{
						path: 'external.cpp',
						content: `extern "C" __attribute__((import_module("native"),import_name("save"))) void save(int*);
extern "C" __attribute__((import_module("native"),import_name("edit"))) void edit();
void remember(int* p){save(p);}
void finish(int*){edit();}`
					}
				];
				let saved, stop;
				const trace = await recordClangOperators(
					{ runtimeBaseUrl, manifest },
					{
						code,
						language: 'CPP',
						workspaceFiles,
						hostImports(_write, host) {
							stop = mod.observeHostWrites(host);
							return {
								native: {
									save(p) {
										saved = new Int32Array(host.buffer(), p, 100000);
									},
									edit() {
										mod.edit(saved);
									}
								}
							};
						}
					}
				);
				stop?.();
				const hit = trace.events.find(
					(e) => code.slice(e.start, e.end) === 'finish(v.data())'
				);
				postMessage({
					exit: trace.exitCode,
					items: hit?.writes?.map((w) => [w.target, w.value]),
					changes: hit?.elementChanges,
					stats: trace.pages.stats
				});
			} catch (e) {
				postMessage({ error: String(e) + ' ' + e.stack });
			}
		}
		const url = URL.createObjectURL(
			new Blob(['(' + run.toString() + ')()'], { type: 'text/javascript' })
		);
		const worker = new Worker(url);
		try {
			return await new Promise((resolve, reject) => {
				worker.onerror = (e) => reject(Error(e.message));
				worker.onmessage = (e) => resolve(e.data);
			});
		} finally {
			worker.terminate();
			URL.revokeObjectURL(url);
		}
	});
	if (result.error) throw Error(result.error);
	assert.equal(result.exit, 0);
	assert.deepEqual(result.items, [
		['v[98763]', 123],
		['v[98763]', 7],
		['v[99111]', 42]
	]);
	assert.deepEqual(result.changes, ['v[99111] 7 → 42']);
	assert.equal(result.stats.visited, 100000);
	assert.equal(result.stats.candidates, 2);
	assert.equal(result.stats.transmitted, 1);
	console.log(JSON.stringify({ tab, result }));
} finally {
	await browser.close();
}
