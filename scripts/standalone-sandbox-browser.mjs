import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { addBrowserTestCookies } from './browser-test-cookies.mjs';
import { syncStandaloneSandbox } from './build-standalone-sandbox.mjs';
import { parseRuntimeAssetLockSource } from './runtime-asset-lock-inputs.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'http://127.0.0.1:43210';
const remote = 'https://raw.githubusercontent.com';
const prefix = '/example/fixture/commit/static';
const sharedRoot = process.env.WASM_IDLE_TEST_SHARED_ASSET_ROOT || root + 'static';
const enabled = process.env.WASM_IDLE_RUN_STANDALONE_SANDBOX_BROWSER === '1';

export function testStandaloneSandbox(spec) {
	const language = spec.id.toLowerCase();
	const folder = 'wasm-' + language;
	const lock = async () =>
		parseRuntimeAssetLockSource(
			await readFile(root + 'packages/core/src/runtime-asset-lock.generated.ts', 'utf8')
		);
	test(spec.id + ' adapter matches source and delivery receipt', async () => {
		const receipt = await syncStandaloneSandbox(language, { check: true });
		assert.deepEqual((await lock()).assets[folder + '/sandbox.mjs'], {
			...receipt,
			mediaType: 'text/javascript'
		});
	});
	test(
		spec.id + ' runs in a page and a nested Worker',
		{ skip: !enabled, timeout: 360000 },
		async (t) => {
			const { bytes, sha256 } = (await lock()).assets[folder + '/sandbox.mjs'];
			const receipt = { bytes, sha256 };
			const client = await build({
				absWorkingDir: root,
				entryPoints: ['scripts/standalone-sandbox-client.mjs'],
				alias: {
					'@wasm-idle/core':
						process.env.WASM_IDLE_TEST_CORE_ENTRY || root + 'packages/core/src'
				},
				format: 'esm',
				bundle: true,
				write: false,
				tsconfigRaw: {}
			});
			const browser = await chromium.launch({
				executablePath: process.env.WASM_IDLE_CHROMIUM_EXECUTABLE || undefined,
				headless: true,
				args: ['--disable-dev-shm-usage']
			});
			try {
				for (const isolated of [false, true]) {
					const context = await browser.newContext();
					await addBrowserTestCookies(context, origin);
					const errors = [];
					await context.route('**/*', async (route) => {
						const url = new URL(route.request().url());
						const headers = { 'Access-Control-Allow-Origin': '*' };
						if (isolated) {
							headers['Cross-Origin-Opener-Policy'] = 'same-origin';
							headers['Cross-Origin-Embedder-Policy'] = 'require-corp';
						}
						if (url.origin === origin && url.pathname === '/')
							return route.fulfill({
								headers,
								contentType: 'text/html',
								body: '<!doctype html><link rel="icon" href="data:,">'
							});
						if (url.origin === origin && url.pathname === '/client.mjs')
							return route.fulfill({
								headers,
								contentType: 'text/javascript',
								body: client.outputFiles[0].text
							});
						const pathname =
							url.origin === remote && url.pathname.startsWith(prefix + '/')
								? url.pathname.slice(prefix.length)
								: url.pathname;
						const [, directory, file, extra] = pathname.split('/');
						const shared = url.origin === origin && directory === 'pyodide';
						const runtime =
							directory === folder ||
							(spec.id === 'TEAL' && directory === 'wasm-lua');
						if (
							(!shared && !(url.origin === remote && runtime)) ||
							extra ||
							!/^[\w+.-]+$/.test(file)
						) {
							errors.push('Unexpected request ' + url.pathname);
							return route.abort();
						}
						const asset = join(shared ? sharedRoot : root + 'static', directory, file);
						const body = await readFile(asset).catch(async (error) => {
							if (error.code !== 'ENOENT' || !shared) throw error;
							return gunzipSync(await readFile(asset + '.gz'));
						});
						const contentType = /\.m?js$/u.test(file)
							? shared
								? 'text/javascript'
								: 'text/plain; charset=utf-8'
							: 'application/octet-stream';
						// Exercise both bodies exposed by fetch() for the Lua .gz URL. A host
						// serving Content-Encoding: gzip delivers decoded bytes to the Worker.
						const decodedLua =
							isolated && directory === 'wasm-lua' && file === 'glue.wasm.gz';
						return route.fulfill({
							headers,
							contentType,
							body: decodedLua ? gunzipSync(body) : body
						});
					});
					const page = await context.newPage();
					page.on('pageerror', (error) => errors.push(error.message));
					await page.goto(origin);
					const result = await page.evaluate(
						async ({ options, isolated }) => {
							if (isolated !== crossOriginIsolated)
								throw new Error('Unexpected isolation policy');
							if (!isolated)
								return await (await import('/client.mjs')).exercise(options);
							const owner = new Worker('/client.mjs', { type: 'module' });
							try {
								return await new Promise((resolve, reject) => {
									owner.onmessage = (event) => resolve(event.data);
									owner.onerror = (event) => reject(new Error(event.message));
									owner.postMessage(options);
								});
							} finally {
								owner.terminate();
							}
						},
						{ options: { ...spec, receipt, rootUrl: remote + prefix }, isolated }
					);
					assert.deepEqual(errors, []);
					for (const execution of [result.valid, result.terminal]) {
						assert.equal(execution?.ok, true, JSON.stringify(result));
						assert.equal(execution.output.trim(), spec.output);
						assert.ok(
							execution.times.started >=
								(execution.times.prepared ?? execution.times.loaded)
						);
					}
					t.diagnostic(
						JSON.stringify({
							id: spec.id,
							isolated,
							preloaded: result.valid.times,
							terminal: result.terminal.times
						})
					);
					assert.equal(result.failure.ok, false, JSON.stringify(result.failure));
					await context.close();
				}
			} finally {
				await browser.close();
			}
		}
	);
}
