import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { testStandaloneSandbox } from './standalone-sandbox-browser.mjs';

testStandaloneSandbox({
	id: 'TEAL',
	path: 'main.tl',
	source: 'local n: integer = 2\nlocal line = io.read("l")\nprint("answer=" .. line .. n)',
	stdin: '4\n',
	output: 'answer=42',
	invalid: 'local n: integer = "bad"\nprint(n)'
});

test('pins both raw gzip and HTTP-decoded Lua Wasm bodies', async (t) => {
	const root = fileURLToPath(new URL('../', import.meta.url));
	const { outputFiles } = await build({
		absWorkingDir: root,
		entryPoints: ['scripts/standalone/teal/luaDialectAsset.ts'],
		alias: { '@wasm-idle/core': root + 'packages/core/src' },
		bundle: true,
		format: 'esm',
		write: false,
		tsconfigRaw: {}
	});
	const { fetchLuaWasm } = await import(
		'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
	);
	const gzip = await readFile(root + 'static/wasm-lua/glue.wasm.gz');
	const wasm = gunzipSync(gzip);
	let body = gzip;
	let encoded = false;
	const server = createServer((_req, res) => {
		if (encoded) res.setHeader('Content-Encoding', 'gzip');
		res.end(body);
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	t.after(() => server.close());
	const url = new URL('http://127.0.0.1:' + server.address().port + '/glue.wasm.gz');
	assert.deepEqual(await fetchLuaWasm(url), new Uint8Array(wasm));
	// The Lua Worker installs a cache that returns reconstructed responses without a URL.
	const network = globalThis.fetch.bind(globalThis);
	const cached = t.mock.method(globalThis, 'fetch', async (...args) => {
		const response = await network(...args);
		return new Response(response.body, { headers: response.headers });
	});
	await assert.rejects(fetchLuaWasm(url), /Expected a complete Lua Wasm response/);
	assert.deepEqual(
		await fetchLuaWasm(url, { assetPrefix: 'wasm-lua', fetch: network }),
		new Uint8Array(wasm)
	);
	cached.mock.restore();
	encoded = true;
	assert.deepEqual(await fetchLuaWasm(url), new Uint8Array(wasm));

	// Changing the gzip timestamp preserves the decoded payload but invalidates its delivery.
	encoded = false;
	body = Buffer.from(gzip);
	body[4] ^= 1;
	assert.deepEqual(gunzipSync(body), wasm);
	await assert.rejects(fetchLuaWasm(url), /SHA-256 mismatch/);
	body = Buffer.from(wasm);
	body[8] ^= 1;
	body = gzipSync(body);
	encoded = true;
	await assert.rejects(fetchLuaWasm(url), /SHA-256 mismatch/);
	encoded = false;
	body = Buffer.alloc(wasm.length + 1);
	await assert.rejects(fetchLuaWasm(url), /byte limit/);
});
