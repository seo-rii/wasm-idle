#!/usr/bin/env node
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import { addBrowserTestCookies } from './browser-test-cookies.mjs';
import { prepareOcamlBrowserWrapper } from './prepare-ocaml-browser-wrapper.mjs';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';

const pairs = Number(process.argv[2] ?? 4);
assert(Number.isSafeInteger(pairs) && pairs > 0 && pairs % 2 === 0, 'Use an even number of pairs');
const source = `type _ Effect.t += Inc : int -> int Effect.t
let next x = match Effect.perform (Inc x) with
| v -> v
| effect (Inc value), k -> Effect.Deep.continue k (value + 1)
let () =
  let n = ref 0 in
  for _ = 1 to 1000 do n := next !n done;
  print_int !n; print_newline ()`;

// Only serve the prepared release. Keep decompression outside the timed compilation.
async function assets() {
	const dir = await mkdtemp(path.join(tmpdir(), 'ocaml-effects-'));
	try {
		const root = path.join(dir, 'assets');
		await prepareOcamlBrowserWrapper({
			sourceRoot: path.resolve(import.meta.dirname, '../artifacts/ocaml-browser/5.5.2-6.5.0'),
			staticDir: root,
			versionModulePath: path.join(dir, 'version.ts'),
			temporaryParentDir: dir
		});
		const files = new Map([
			['/', Buffer.from('<!doctype html><link rel="icon" href="data:,">')]
		]);
		for (const file of await readdir(root, { recursive: true, withFileTypes: true })) {
			if (!file.isFile()) continue;
			const full = path.join(file.parentPath, file.name);
			const name = '/' + path.relative(root, full).split(path.sep).join('/');
			const bytes = await readFile(full);
			if (name.endsWith('.js.gz')) files.set(name.slice(0, -3), gunzipSync(bytes));
			else files.set(name, bytes);
		}
		return files;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

async function run({ effectsMode, warmup, source }) {
	if (
		crossOriginIsolated ||
		typeof SharedArrayBuffer !== 'undefined' ||
		typeof WebAssembly.Suspending !== 'function' ||
		typeof WebAssembly.promising !== 'function'
	)
		throw new Error('Expected a non-isolated Chromium page with JSPI');
	const base = '/wasm-of-js-of-ocaml/';
	const { compile, createBrowserWorkerSystemDispatcher } = await import(
		base + 'browser-native/src/index.js'
	);
	const manifest = await (
		await fetch(base + 'browser-native-bundle/browser-native-manifest.v1.json')
	).json();
	const dispatch = createBrowserWorkerSystemDispatcher({ manifest });
	const stages = {};
	const system = async (argv, context) => {
		const start = performance.now();
		const response = await dispatch(argv, context);
		stages[argv[0]] = performance.now() - start;
		return response;
	};
	const start = performance.now();
	const result = await compile(
		{
			files: { 'main.ml': source },
			entry: 'main.ml',
			target: 'wasm',
			effectsMode,
			wasmBinaryenMode: 'fast'
		},
		{ system, toolchainRoot: '/static/toolchain' }
	);
	const compileMs = performance.now() - start;
	if (!result.success) throw new Error(result.stderr);
	const js = result.artifacts.find((a) => a.kind === 'js').data;
	const wasm = result.artifacts.filter((a) => a.kind === 'wasm');
	// Each sample owns a fresh page. Serve the generated modules from memory.
	globalThis.fetch = async (input) => {
		const url = new URL(input, location.href);
		const asset = wasm.find((a) => a.path === '/workspace/_build' + url.pathname);
		if (!asset) throw new Error('Unexpected runtime request ' + url.pathname);
		return new Response(asset.data, { headers: { 'Content-Type': 'application/wasm' } });
	};
	let output = '';
	console.log = (value) => {
		output += value;
	};
	// Both generated loaders mention JSPI, so observe actual calls in untimed warmups.
	const calls = { Suspending: 0, promising: 0 };
	if (warmup) {
		for (const key of Object.keys(calls)) {
			const original = WebAssembly[key];
			WebAssembly[key] = new Proxy(original, {
				apply(fn, receiver, args) {
					calls[key]++;
					return Reflect.apply(fn, receiver, args);
				},
				construct(fn, args) {
					calls[key]++;
					return Reflect.construct(fn, args);
				}
			});
		}
	}
	const startedRun = performance.now();
	await new Function('return eval(arguments[0])')(js);
	const runMs = performance.now() - startedRun;
	return {
		effectsMode,
		warmup,
		output: output.trim(),
		compileMs,
		stages,
		runMs,
		wasmBytes: wasm.reduce((sum, a) => sum + a.data.byteLength, 0),
		jsBytes: new TextEncoder().encode(js).byteLength,
		...(warmup ? { calls } : {})
	};
}

const files = await assets();
const server = createServer((request, response) => {
	const file = files.get(request.url);
	if (!file) return response.writeHead(404).end();
	response.setHeader('Cache-Control', 'no-store');
	response.setHeader(
		'Content-Type',
		request.url.endsWith('.js')
			? 'text/javascript'
			: request.url === '/'
				? 'text/html'
				: 'application/octet-stream'
	);
	response.end(file);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
	const url = 'http://127.0.0.1:' + server.address().port;
	browser = await chromium.launch({
		executablePath: await resolveChromiumExecutable(process.env.WASM_IDLE_CHROMIUM_EXECUTABLE)
	});
	const context = await browser.newContext({ serviceWorkers: 'block' });
	await addBrowserTestCookies(context, url);
	console.log(JSON.stringify({ chromium: browser.version(), pairs }));
	for (let pair = 0; pair <= pairs; pair++) {
		for (const effectsMode of pair % 2 ? ['jspi', 'cps'] : ['cps', 'jspi']) {
			const page = await context.newPage();
			try {
				await page.goto(url);
				const result = await page.evaluate(run, {
					effectsMode,
					warmup: pair === 0,
					source
				});
				console.log(JSON.stringify(result));
				assert.equal(result.output, '1000');
				assert(result.wasmBytes > 0);
				if (result.warmup) {
					assert.equal(result.calls.Suspending > 0, effectsMode === 'jspi');
					assert.equal(result.calls.promising > 0, effectsMode === 'jspi');
				}
			} finally {
				await page.close();
			}
		}
	}
} finally {
	await browser?.close();
	server.close();
}
