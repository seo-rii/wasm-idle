// Run the pinned WAMR GDB server on a plain HTTP origin with no service worker.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { addBrowserTestCookies } from './browser-test-cookies.mjs';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';

const root = new URL('../', import.meta.url);
const worker = await build({
	entryPoints: [
		fileURLToPath(new URL('packages/llvm-core/runtime/debug/src/worker/target-worker.ts', root))
	],
	bundle: true,
	format: 'esm',
	target: 'es2022',
	write: false
});
const sources = new Map([
	['/', ['text/html', '<!doctype html><title>Private WAMR</title>']],
	['/worker.js', ['text/javascript', worker.outputFiles[0].contents]],
	[
		'/wamr.js.bin',
		[
			'application/octet-stream',
			await readFile(new URL('static/wasm-debug-private/wamr-private.js.bin', root))
		]
	],
	[
		'/wamr.wasm.gz',
		[
			'application/gzip',
			await readFile(new URL('static/wasm-debug-private/wamr-private.wasm.gz', root))
		]
	]
]);
// The first guest writes a prompt, reads one WASI iovec, and echoes it. The
// second loops indefinitely. Both start with five nop instructions for GDB.
const fixtures = {
	stdio: 'AGFzbQEAAAABDAJgBH9/f38Bf2AAAAJEAhZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxB2ZkX3JlYWQAABZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxCGZkX3dyaXRlAAADAgEBBQMBAAEHEwIGbWVtb3J5AgAGX3N0YXJ0AAIKSAFGAAEBAQEBQQhB0AA2AgBBDEEHNgIAQQFBCEEBQRQQARpBCEHkADYCAEEMQRQ2AgBBAEEIQQFBDBAAGkEBQQhBAUEUEAEaCwsOAQBB0AALB0lucHV0PyA=',
	spin: 'AGFzbQEAAAABBQFgAAF/AwIBAAUDAQABBxECBm1lbW9yeQIABG1haW4AAAoQAQ4AAQEBAQEDQAwAC0EACw=='
};
const server = createServer((request, response) => {
	const asset = sources.get(request.url);
	response.writeHead(asset ? 200 : 404, {
		'Content-Type': asset?.[0] || 'text/plain',
		'Cache-Control': 'no-store'
	});
	response.end(asset?.[1]);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
	browser = await chromium.launch({
		headless: true,
		executablePath: await resolveChromiumExecutable()
	});
	const context = await browser.newContext({ serviceWorkers: 'block' });
	await addBrowserTestCookies(context, origin);
	const page = await context.newPage();
	await page.goto(origin);
	for (const [mode, encoded] of Object.entries(fixtures)) {
		const result = await page.evaluate(
			async ({ mode, encoded }) => {
				if (crossOriginIsolated || typeof SharedArrayBuffer !== 'undefined')
					throw new Error('probe requires an ordinary page');
				const worker = new Worker('/worker.js', { type: 'module' });
				const rsp = new MessageChannel(),
					stdin = new MessageChannel(),
					events = [],
					pending = new Set();
				const decoder = new TextDecoder(),
					encoder = new TextEncoder();
				// A short receive window forces WAMR to suspend in the real RSP write import.
				rsp.port1.postMessage({ type: 'credit', count: 4 });
				let wire = '';
				const wake = () => {
					for (const fn of [...pending]) fn();
				};
				const wait = (condition, label) =>
					new Promise((resolve, reject) => {
						const timer = setTimeout(
							() => finish(new Error('WAMR timeout during ' + label)),
							10_000
						);
						function finish(error) {
							clearTimeout(timer);
							pending.delete(check);
							if (error) reject(error);
							else resolve();
						}
						function check() {
							const trouble = events.find((event) => event.type === 'error');
							if (trouble) finish(new Error(trouble.message));
							else if (condition()) finish();
						}
						pending.add(check);
						check();
					});
				const send = (s) =>
					rsp.port1.postMessage({ type: 'bytes', bytes: encoder.encode(s) });
				const command = async (s) => {
					const offset = wire.length,
						sum = Array.from(s).reduce((n, c) => n + c.charCodeAt(0), 0) & 255;
					send('$' + s + '#' + sum.toString(16).padStart(2, '0'));
					await wait(() => /\$[^#]*#[0-9a-f]{2}/.test(wire.slice(offset)), s);
					send('+');
					return /\$([^#]*)#/.exec(wire.slice(offset))[1];
				};
				worker.onmessage = (event) => {
					events.push(event.data);
					wake();
				};
				worker.onerror = (event) => {
					events.push({ type: 'error', message: event.message });
					wake();
				};
				rsp.port1.onmessage = ({ data }) => {
					if (data.type === 'bytes') {
						wire += decoder.decode(data.bytes);
						rsp.port1.postMessage({ type: 'credit', count: data.bytes.length });
					}
					wake();
				};
				try {
					const js = await (await fetch('/wamr.js.bin')).arrayBuffer();
					const wasm = await new Response(
						(await fetch('/wamr.wasm.gz')).body.pipeThrough(
							new DecompressionStream('gzip')
						)
					).arrayBuffer();
					worker.postMessage(
						{
							type: 'initialize-target-private',
							generation: 'probe',
							module: Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)),
							workspaceFiles: [],
							assets: { js, wasm },
							rspPort: rsp.port2,
							stdinPort: stdin.port2
						},
						[rsp.port2, stdin.port2]
					);
					await wait(() => events.some((e) => e.type === 'ready'), 'startup');
					const supported = await command('qSupported'),
						start = await command('?');
					const thread = /thread:([a-f0-9]+)/.exec(start)[1];
					const pc = (reply) => BigInt('0x' + /thread-pcs:([a-f0-9]+)/.exec(reply)[1]);
					const address = (pc(start) + 2n).toString(16);
					if ((await command('Z0,' + address + ',1')) !== 'OK')
						throw Error('set breakpoint failed');
					const hit = await command('c');
					if (!hit.includes('reason:breakpoint') || pc(hit) !== BigInt('0x' + address))
						throw Error(hit);
					if ((await command('z0,' + address + ',1')) !== 'OK')
						throw Error('remove breakpoint failed');
					const step = await command('vCont;s:' + thread);
					if (!step.includes('reason:trace') || pc(step) <= pc(hit)) throw Error(step);
					let stopped = false;
					const end = command('c').then((reply) => {
						stopped = true;
						return reply;
					});
					if (mode === 'spin') {
						await new Promise((r) => setTimeout(r, 75));
						if (stopped) throw Error('running guest stopped before interrupt');
						send('\u0003');
						const pause = await end;
						if (!/^T0[25]/.test(pause)) throw Error(pause);
						return { supported, paused: true };
					}
					await wait(
						() => events.some((e) => e.type === 'output' && e.data === 'Input? '),
						'stdin prompt'
					);
					stdin.port1.postMessage({ type: 'bytes', bytes: encoder.encode('한글42\n') });
					const termination = await end;
					await wait(() => events.some((e) => e.type === 'exit'), 'target exit');
					return {
						supported,
						termination,
						stdout: events
							.filter((e) => e.type === 'output' && e.channel === 'stdout')
							.map((e) => e.data)
							.join(''),
						exitCode: events.find((e) => e.type === 'exit').exitCode
					};
				} finally {
					worker.terminate();
					rsp.port1.close();
					stdin.port1.close();
				}
			},
			{ mode, encoded }
		);
		assert.match(result.supported, /qXfer:libraries:read\+/);
		if (mode === 'spin') assert.equal(result.paused, true);
		else {
			assert.equal(result.stdout, 'Input? 한글42\n');
			assert.equal(result.termination, 'W00');
			assert.equal(result.exitCode, 0);
		}
		console.log(`WAMR ${mode} passed`);
	}
} finally {
	await browser?.close();
	await new Promise((r) => server.close(r));
}
