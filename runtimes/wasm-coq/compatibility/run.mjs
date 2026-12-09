import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { 'local-build': { type: 'string' } } });
const localBuild = values['local-build'];
const { chromium } = createRequire(import.meta.url)('playwright-core');
const source = 'https://e8cc5111.rocqweb.pages.dev/rocq/full/';
const binary = 'https://rocq-wasm.rboud.com/5bed999247442524/rocq/full/lsp_worker.wasm';
const session = await readFile(new URL('session.mjs', import.meta.url));
const lockFile = new URL('assets.json', import.meta.url);
const pins = JSON.parse(await readFile(lockFile, 'utf8'));
const pending = new Map();
const assetErrors = new Set();

async function asset(name) {
	if (!Object.hasOwn(pins, name)) throw Error('Unpinned asset: ' + name);
	if (localBuild) return readFile(resolve(localBuild, name));
	const url = name === 'lsp_worker.wasm' ? binary : new URL(name, source);
	const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
	if (!response.ok) throw Error(response.status + ' ' + url);
	const bytes = Buffer.from(await response.arrayBuffer());
	const hash = createHash('sha256').update(bytes).digest('hex');
	assert.equal(hash, pins[name], 'Asset changed: ' + name);
	return bytes;
}

const launcher = `const base = new URL('/full/', self.location.href).href;
self.Module = { rocqWebAssets: base, locateFile: name => base + name,
  onAbort: reason => self.postMessage({ rocqWebAbort: String(reason) }) };
importScripts('/full/lsp_worker.js');`;
const server = createServer(async (req, res) => {
	try {
		const url = new URL(req.url, 'http://localhost');
		if (url.pathname === '/' && url.searchParams.has('isolated')) {
			res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
			res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
		}
		res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
		if (url.pathname === '/worker.js')
			res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
		let payload;
		if (url.pathname === '/') {
			res.setHeader('Content-Type', 'text/html');
			payload = '<!doctype html><title>Rocq compatibility probe</title>';
		} else if (url.pathname === '/worker.js' || url.pathname === '/session.mjs') {
			res.setHeader('Content-Type', 'text/javascript');
			payload = url.pathname === '/worker.js' ? launcher : session;
		} else if (url.pathname.startsWith('/full/')) {
			const name = url.pathname.slice('/full/'.length);
			if (!pending.has(name)) pending.set(name, asset(name));
			payload = await pending.get(name);
			res.setHeader(
				'Content-Type',
				name.endsWith('.wasm')
					? 'application/wasm'
					: name.endsWith('.js')
						? 'text/javascript'
						: 'application/octet-stream'
			);
		} else {
			res.writeHead(404).end();
			return;
		}
		res.end(payload);
	} catch (error) {
		assetErrors.add(error.message);
		console.error(error.message);
		res.writeHead(502).end();
	}
});

await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
let browser;
try {
	browser = await chromium.launch({
		executablePath: process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || undefined
	});
	console.log('Chromium', browser.version());
	for (const isolated of [false, true]) {
		const context = await browser.newContext();
		try {
			const page = await context.newPage();
			page.on('console', (msg) => {
				if (msg.type() === 'error') console.error(msg.text());
			});
			await page.goto(
				'http://127.0.0.1:' + server.address().port + (isolated ? '/?isolated' : '/')
			);
			const result = await page.evaluate(
				async (candidate) => (await import('/session.mjs')).probe(candidate),
				Boolean(localBuild)
			);
			assert.deepEqual([...assetErrors], []);
			assert.equal(result.isolated, isolated);
			console.log(JSON.stringify(result, null, 2));
		} finally {
			await context.close();
		}
	}
	const fetched = await Promise.all(pending.values());
	console.log(
		localBuild ? 'Read from local build' : 'Verified',
		fetched.length,
		'assets,',
		fetched.reduce((sum, bytes) => sum + bytes.length, 0),
		'bytes'
	);
} finally {
	await browser?.close();
	server.closeAllConnections();
	await new Promise((ok) => server.close(ok));
}
