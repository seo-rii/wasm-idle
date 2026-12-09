import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const { values, positionals } = parseArgs({
	options: { shim: { type: 'string' } },
	allowPositionals: true
});
if (positionals.length !== 3) {
	throw Error(
		'Usage: node scripts/probe-haskell-browser-worker.mjs [--shim SHIM_INDEX_JS] ASSET_DIR TARGET_LIBDIR UPSTREAM_HELLO_HS'
	);
}
const [directory, targetLibdir, helloPath] = positionals;
const repo = fileURLToPath(new URL('../', import.meta.url));
const {
	outputFiles: [worker]
} = await build({
	absWorkingDir: repo,
	entryPoints: ['src/lib/playground/worker/haskell.ts'],
	write: false,
	bundle: true,
	format: 'esm',
	target: 'es2022',
	alias: {
		$lib: './src/lib',
		'@wasm-idle/core/sync-worker-channel': './packages/core/src/sync-worker-channel.ts',
		'@wasm-idle/core': './packages/core/src/index.ts',
		'@wasm-idle/llvm-core': './packages/llvm-core/runtime/core/src/wasi-extraction-quota.ts',
		'@bjorn3/browser_wasi_shim': values.shim
			? resolve(values.shim)
			: createRequire(import.meta.url).resolve('@bjorn3/browser_wasi_shim')
	}
});
const files = new Map(
	['dyld.mjs', 'rootfs.tar.zst', 'bsdtar.wasm'].map((name) => [name, resolve(directory, name)])
);
const integrity = {};
for (const [name, path] of files) {
	const hash = createHash('sha256');
	let bytes = 0;
	for await (const chunk of createReadStream(path)) {
		bytes += chunk.length;
		hash.update(chunk);
	}
	integrity[name] = { bytes, sha256: hash.digest('hex') };
}
const server = createServer((req, res) => {
	if (req.url === '/') {
		res.setHeader(
			'Content-Security-Policy',
			"default-src 'self'; script-src 'self' blob: 'unsafe-eval' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob:"
		);
		res.writeHead(200, { 'Content-Type': 'text/html' }).end(
			'<!doctype html><title>GHC worker probe</title>'
		);
	} else if (req.url === '/worker.mjs') {
		res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(worker.contents);
	} else {
		const name = req.url.slice(1);
		if (!files.has(name)) return res.writeHead(404).end();
		res.writeHead(200, {
			'Content-Type': name.endsWith('.mjs') ? 'text/javascript' : 'application/octet-stream',
			'Content-Length': integrity[name].bytes
		});
		createReadStream(files.get(name))
			.on('error', (error) => res.destroy(error))
			.pipe(res);
	}
});
const tests = [
	{
		name: 'integer',
		code: 'import GHC.Num.Backend (backendName)\nmain = do\n  putStrLn backendName\n  print (((2^(257::Int)+17) * (2^(129::Int)+33)) `div` (97::Integer))',
		ghcArgs: '-package ghc-bignum',
		expected: 'native\n' + String(((2n ** 257n + 17n) * (2n ** 129n + 33n)) / 97n)
	},
	{
		name: 'parser',
		code: await readFile(helloPath, 'utf8'),
		ghcArgs: '-package ghc',
		expected: 'main = putStrLn "hello world"'
	},
	{
		name: 'stdin',
		code: 'main = do\n  n <- readLn :: IO Integer\n  putStrLn ("main=" ++ show (n+5))',
		stdin: '68\n',
		expected: 'main=73'
	},
	{ name: 'type error', code: 'main = print (True + (1 :: Int))', invalid: true },
	{ name: 'recovery', code: 'main = print (6*7)', expected: '42' }
];
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
	const origin = 'http://127.0.0.1:' + server.address().port;
	browser = await chromium.launch({
		executablePath: process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || undefined
	});
	const context = await browser.newContext();
	await context.route('**/*', (route) =>
		new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
	);
	const page = await context.newPage();
	page.on('console', (message) => {
		if (message.text().startsWith('GHC worker progress')) console.log(message.text());
	});
	await page.goto(origin);
	await page.evaluate(() => {
		const worker = new Worker('/worker.mjs', { type: 'module' });
		window.command = (request, marker) =>
			new Promise((resolve, reject) => {
				const output = [],
					diagnostics = [];
				let lastProgress;
				const timer = setTimeout(() => {
					worker.terminate();
					reject(Error('Timed out waiting for ' + marker));
				}, 360_000);
				worker.onerror = (e) => {
					clearTimeout(timer);
					reject(Error(e.message));
				};
				worker.onmessage = ({ data }) => {
					if (
						data.progress &&
						[5, 75, 90, 100].includes(data.progress.percent) &&
						data.progress.percent !== lastProgress
					) {
						lastProgress = data.progress.percent;
						console.log('GHC worker progress', lastProgress);
					}
					if (data.output) output.push(data.output);
					if (data.diagnostic) diagnostics.push(data.diagnostic);
					if (data.error || data[marker]) {
						clearTimeout(timer);
						resolve({ error: data.error, output: output.join(''), diagnostics });
					}
				};
				worker.postMessage(request);
			});
	});
	console.log('Chromium', browser.version());
	const start = performance.now();
	const load = await page.evaluate(
		({ origin, integrity, targetLibdir }) =>
			window.command(
				{
					load: true,
					moduleUrl: origin + '/dyld.mjs',
					rootfsUrl: origin + '/rootfs.tar.zst',
					bsdtarUrl: origin + '/bsdtar.wasm',
					integrity,
					maxAssetBytes: 128 * 1024 * 1024,
					searchDirs: ['/tmp/clib', targetLibdir]
				},
				'load'
			),
		{ origin, integrity, targetLibdir }
	);
	assert.ok(!load.error, load.error);
	console.log('Worker ready in', Math.round(performance.now() - start), 'ms');
	for (const { name, code, stdin = '', ghcArgs = '', invalid, expected } of tests) {
		const result = await page.evaluate((request) => window.command(request, 'results'), {
			code,
			stdin,
			ghcArgs,
			activePath: 'Main.hs'
		});
		console.log(name, JSON.stringify(result));
		if (invalid) {
			assert.ok(result.error && result.diagnostics.some((d) => d.severity === 'error'));
		} else {
			assert.ok(!result.error, result.error);
			assert.ok(result.output.includes(expected), 'Unexpected output for ' + name);
			assert.doesNotMatch(result.output, /-Wmissed-extra-shared-lib|loadDLLs failed/);
		}
	}
} finally {
	await browser?.close();
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
}
