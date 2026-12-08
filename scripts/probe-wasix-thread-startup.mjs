import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { addBrowserTestCookies } from './browser-test-cookies.mjs';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';

const staticRoot = new URL('../static/', import.meta.url);
const load = (path) => readFile(new URL(path, staticRoot));
const { hostHash } = JSON.parse(await load('container-app/page-config.json'));
assert.match(hostHash, /^[a-f0-9]{64}$/);
const distribution = JSON.parse(await load('container-app/distribution.json'));
const sdkAsset = distribution.packages
	.find((pkg) => pkg.id === 'shell')
	.assets.find((asset) => asset.id === 'sdk');
const sdkWasm = `container-app/objects/${sdkAsset.delivery.sha256}/sdk.wasm`;
const threadEntry = `wasix-shell-thread-${hostHash}.mjs`;
const sdkDirectory = `container-app/host/${hostHash}/sdk`;
const sdkIndex = `${sdkDirectory}/index.mjs`;
const files = new Map(
	await Promise.all(
		[threadEntry, sdkIndex, `${sdkDirectory}/worker.mjs`, sdkWasm].map(async (name) => [
			name,
			await load(name)
		])
	)
);
// The actual SDK init message has no acknowledgement. This test entry observes
// completion of the installed listener, including native ThreadPoolWorker construction.
files.set(
	'acknowledge.mjs',
	`
	import './${threadEntry}';
	const initialize = self.onmessage;
	self.onmessage = async (event) => {
		await initialize.call(self, event);
		self.postMessage('initialized');
	};
`
);

const requestCounts = { retiring: 0, missing: 0, healthy: 0 };
const server = createServer((request, response) => {
	const [, scenario, ...parts] = new URL(request.url, 'http://localhost').pathname.split('/');
	const name = parts.join('/');
	const headers = {
		'Cross-Origin-Opener-Policy': 'same-origin',
		'Cross-Origin-Embedder-Policy': 'require-corp',
		'Content-Security-Policy':
			"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'",
		'Cache-Control': 'no-store',
		'Content-Type': !name
			? 'text/html'
			: name.endsWith('.wasm')
				? 'application/wasm'
				: 'text/javascript'
	};
	if (!name)
		return response
			.writeHead(200, headers)
			.end('<!doctype html><title>WASIX worker startup</title>');
	if (name === sdkIndex && Object.hasOwn(requestCounts, scenario)) {
		requestCounts[scenario]++;
		if (scenario === 'retiring') {
			server.emit('pending-sdk', response, headers);
			return;
		}
		if (scenario === 'missing') return response.writeHead(404, headers).end();
	}
	response.writeHead(files.has(name) ? 200 : 404, headers).end(files.get(name));
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
	browser = await chromium.launch({
		executablePath: await resolveChromiumExecutable(process.env.WASM_IDLE_CHROMIUM_EXECUTABLE)
	});
	const context = await browser.newContext({ serviceWorkers: 'block' });
	await addBrowserTestCookies(context, origin);
	const page = await context.newPage();
	const pageErrors = [];
	page.on('pageerror', (error) => pageErrors.push(error.message));
	await page.goto(origin);
	const init = await page.evaluateHandle(async (wasmPath) => {
		if (!crossOriginIsolated)
			throw new Error('Expected cross-origin isolation for the WASIX thread');
		return {
			type: 'init',
			id: 1,
			module: await WebAssembly.compileStreaming(fetch(wasmPath)),
			memory: new WebAssembly.Memory({ initial: 35, maximum: 16384, shared: true })
		};
	}, `/healthy/${sdkWasm}`);
	const [[response, headers], retired] = await Promise.all([
		once(server, 'pending-sdk', { signal: AbortSignal.timeout(15_000) }).catch((cause) => {
			throw new Error('The WASIX worker did not request its SDK before init', { cause });
		}),
		page.evaluateHandle((entry) => {
			const worker = new Worker(entry, { type: 'module' });
			const errors = [];
			worker.onerror = (event) => errors.push(event.message);
			return { worker, errors };
		}, `/retiring/${threadEntry}`)
	]);
	await page.evaluate(
		({ retired, init, index }) => {
			retired.worker.postMessage({ ...init, sdkUrl: new URL(index, location.href).href });
			retired.worker.terminate();
		},
		{ retired, init, index: `/retiring/${sdkIndex}` }
	);
	response.writeHead(503, headers).end();

	// An unavailable dependency on a live worker must still reach its error listener.
	const broken = await page.evaluateHandle((entry) => {
		const worker = new Worker(entry, { type: 'module' });
		const record = { worker, failed: false };
		worker.onerror = (event) => {
			event.preventDefault();
			record.failed = true;
		};
		return record;
	}, `/missing/${threadEntry}`);
	await page.waitForFunction((record) => record.failed, broken, { timeout: 15_000 });
	await broken.evaluate(({ worker }) => worker.terminate());

	const healthy = await page.evaluateHandle(
		({ init, index }) => {
			const worker = new Worker('/healthy/acknowledge.mjs', { type: 'module' });
			const record = { worker, message: null };
			worker.onmessage = (event) => {
				record.message = event.data;
			};
			worker.postMessage({ ...init, sdkUrl: new URL(index, location.href).href });
			return record;
		},
		{ init, index: `/healthy/${sdkIndex}` }
	);
	await page.waitForFunction((record) => record.message === 'initialized', healthy, {
		timeout: 15_000
	});
	await healthy.evaluate(({ worker }) => worker.terminate());
	assert.deepEqual(await retired.evaluate((record) => record.errors), []);
	assert.deepEqual(pageErrors, []);
	assert.deepEqual(requestCounts, { retiring: 1, missing: 1, healthy: 1 });
	console.log(
		`Chromium ${browser.version()} verified WASIX thread retirement, an observable missing SDK, and successful native initialization.`
	);
} finally {
	try {
		await browser?.close();
	} finally {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	}
}
