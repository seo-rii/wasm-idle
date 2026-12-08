#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build, preview } from 'vite';
import { addBrowserTestCookies } from './browser-test-cookies.mjs';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';

const args = process.argv.slice(2);
if (args.includes('--help') || args.length !== 1) {
	console.log('Usage: node scripts/verify-gcc-cross-unkernel.mjs /path/to/gcc-toolchain.v1.json');
	process.exit(args.includes('--help') ? 0 : 1);
}

const manifestFile = await fs.realpath(args[0]);
const manifestBytes = await fs.readFile(manifestFile);
const manifest = JSON.parse(manifestBytes);
assert.equal(manifest.kind, 'gcc-x86_64-linux-gnu');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const root = fileURLToPath(new URL('../', import.meta.url));
const configFile = path.join(root, 'examples/gcc-cross/vite.config.mjs');
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'gcc-unkernel-qualification-'));
const outDir = path.join(temporary, 'dist');
const base = '/qualification/';
const source = `#include <stdio.h>
#include <unistd.h>
int main(void) {
    int n;
    if (scanf("%d", &n) != 1) return 2;
    if (n < 0) { for (;;) { } }
    FILE *marker = fopen("/tmp/gcc-qualification-marker", "wx");
    if (!marker) return 3;
    fclose(marker);
    printf("result=%d\\n", n * 3);
    fprintf(stderr, "input=%d\\n", n);
    return 7;
}`;

let server, browser;
try {
	await build({ configFile, base, build: { outDir, emptyOutDir: true }, logLevel: 'warn' });
	const bundleDir = path.dirname(manifestFile);
	const fixture = path.join(outDir, 'compiler-fixture');
	await fs.mkdir(fixture);
	const manifestName = path.basename(manifestFile);
	await fs.writeFile(path.join(fixture, manifestName), manifestBytes);
	for (const asset of Object.values(manifest.assets)) {
		assert.equal(path.basename(asset.path), asset.path);
		const file = await fs.realpath(path.join(bundleDir, asset.path));
		assert.equal(path.dirname(file), bundleDir);
		await fs.symlink(file, path.join(fixture, asset.path));
	}

	server = await preview({
		configFile,
		base,
		build: { outDir },
		preview: { host: '127.0.0.1', port: 0 }
	});
	const address = server.httpServer.address();
	assert(address && typeof address === 'object');
	const origin = `http://127.0.0.1:${address.port}`;
	browser = await chromium.launch({
		executablePath: await resolveChromiumExecutable(process.env.WASM_IDLE_CHROMIUM_EXECUTABLE)
	});
	const context = await browser.newContext({ serviceWorkers: 'block' });
	await addBrowserTestCookies(context, origin + base);
	const page = await context.newPage();
	await page.goto(origin + base + 'examples/gcc-cross/');
	assert.deepEqual(await page.evaluate(() => [crossOriginIsolated, typeof SharedArrayBuffer]), [false, 'undefined']);
	await page.locator('#manifest').fill(origin + base + 'compiler-fixture/' + manifestName);
	await page.locator('#sha256').fill(digest(manifestBytes));
	await page.locator('#language').selectOption('c');
	await page.locator('#source').fill(source);

	async function compile(emit) {
		await page.locator('#emit').selectOption(emit);
		await page.locator('#compile').click();
		await page.waitForFunction(() => !document.querySelector('#compile').disabled, undefined, {
			timeout: 120_000
		});
		assert(
			await page.locator('#download').isVisible(),
			await page.locator('#status').innerText()
		);
	}
	async function captureDownload() {
		const [download] = await Promise.all([
			page.waitForEvent('download'),
			page.locator('#download').click()
		]);
		return fs.readFile(await download.path());
	}
	async function run(input) {
		await page.locator('#stdin').fill(input + '\n');
		await page.locator('#run').click();
		await page.waitForFunction(() => document.querySelector('#cancel').disabled, undefined, {
			timeout: 120_000
		});
		assert.match(await page.locator('#run-status').innerText(), /exited with code 7/i);
		assert.equal(await page.locator('#stdout').textContent(), `result=${input * 3}\n`);
		assert.equal(await page.locator('#stderr').textContent(), `input=${input}\n`);
	}

	await compile('executable');
	const elf = await captureDownload();
	assert.equal(elf.subarray(0, 4).toString('hex'), '7f454c46');
	assert.equal(elf.readUInt16LE(16), 2);
	assert.equal(elf.readUInt16LE(18), 62);
	await run(17);
	await run(23); // The second guest must be able to create the same exclusive file.

	await page.locator('#stdin').fill('-1\n');
	await page.locator('#run').click();
	await page.waitForFunction(() =>
		document.querySelector('#run-status').textContent.includes('Running the executable')
	);
	await page.locator('#cancel').click();
	await page.waitForFunction(() => document.querySelector('#cancel').disabled);
	assert.match(await page.locator('#run-status').innerText(), /cancel/i);
	await page.locator('#run').click();
	await page.waitForFunction(() => document.querySelector('#cancel').disabled, undefined, {
		timeout: 90_000
	});
	assert.match(await page.locator('#run-status').innerText(), /timed out/i);
	await run(5);
	assert.equal(
		digest(await captureDownload()),
		digest(elf),
		'Running changed the downloadable ELF'
	);

	for (const emit of ['object', 'assembly']) {
		await compile(emit);
		const button = page.locator('#run');
		assert(
			(await button.isHidden()) || (await button.isDisabled()),
			`Run was available for ${emit}`
		);
	}
	console.log(
		`Passed GCC compile, guest stdin/stdout/stderr/exit, fresh runs, cancellation, hard timeout, download, and compile-only checks in Chromium ${browser.version()}.`
	);
} finally {
	await browser?.close();
	await server?.close();
	await fs.rm(temporary, { recursive: true, force: true });
}
