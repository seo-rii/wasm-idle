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
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
int main(int argc, char **argv) {
    int n;
    printf("number? ");
    fflush(stdout);
    if (scanf("%d", &n) != 1) return 2;
    if (n == -1) { for (;;) { } }
    if (n == -2) {
        char value[128], extra;
        fprintf(stderr, "value? ");
        if (scanf("%127s", value) != 1) return 4;
        printf("[%s] EOF? ", value);
        fflush(stdout);
        if (scanf(" %c", &extra) != EOF) return 5;
        fprintf(stderr, "done\\n");
        return 9;
    }
    if (n == -3 || n == -4) {
        char block[4096];
        memset(block, 'x', sizeof(block));
        block[sizeof(block) - 1] = '\\n';
        FILE *out = n == -3 ? stdout : stderr;
        for (int i = 0; i < 257; ++i) fwrite(block, 1, sizeof(block), out);
        return 0;
    }
    if (n == -5) {
        char cwd[256];
        struct stat dir;
        if (!getuid() || !getcwd(cwd, sizeof(cwd)) || argc != 1) return 5;
        puts(cwd);
        puts(argv[0]);
        if (stat("..", &dir) || dir.st_uid != 0 || dir.st_gid != getgid() ||
            (dir.st_mode & 07777) != 0710 || access("..", X_OK) || !access("..", W_OK)) return 11;
        if (stat(".", &dir) || dir.st_uid != 0 || (dir.st_mode & 07777) != 01777) return 12;
        if (access("Main", R_OK | X_OK) || !access("Main", W_OK) || !unlink("Main")) return 10;
        const char *vars[] = {"LANG", "LC_ALL", "ONLINE_JUDGE", "OMP_NUM_THREADS", "HOME", "XDG_CACHE_HOME",
                              "TMPDIR", "TMP", "TEMP", "TEMPDIR"};
        for (size_t i = 0; i < sizeof(vars) / sizeof(vars[0]); ++i) {
            const char *value = getenv(vars[i]);
            if (!value || (i >= 4 && access(value, W_OK))) return 6;
            if (i >= 4 && (stat(value, &dir) || dir.st_uid != getuid() ||
                dir.st_gid != getgid() || (dir.st_mode & 07777) != 0700)) return 13;
            puts(value);
        }
        FILE *file = fopen("marker", "wx");
        if (!file) return 7;
        return fclose(file);
    }
    if (getenv("ONLINE_JUDGE") || strcmp(argv[0], "/input/program.elf")) return 8;
    FILE *marker = fopen("/tmp/gcc-qualification-marker", "wx");
    if (!marker) return 3;
    fclose(marker);
    printf("result=%d\\n", n * 3);
    fprintf(stderr, "input=%d\\n", n);
    return 7;
}`;

let server, browser;
try {
	await build({
		configFile,
		base,
		build: { outDir, emptyOutDir: true },
		logLevel: 'warn',
		// Exercise the opt-in API from the same bundle without changing the example UI.
		plugins: [
			{
				name: 'verify-run-elf',
				buildStart() {
					this.emitFile({
						type: 'chunk',
						id: path.join(root, 'examples/gcc-cross/run-elf.js'),
						fileName: 'run-elf.js',
						preserveSignature: 'strict'
					});
				}
			}
		]
	});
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
	const context = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'Asia/Seoul' });
	await addBrowserTestCookies(context, origin + base);
	const page = await context.newPage();
	await page.goto(origin + base + 'examples/gcc-cross/');
	assert.deepEqual(await page.evaluate(() => [crossOriginIsolated, typeof SharedArrayBuffer]), [
		false,
		'undefined'
	]);
	await page.locator('#manifest').fill(origin + base + 'compiler-fixture/' + manifestName);
	await page.locator('#sha256').fill(digest(manifestBytes));
	await page.locator('#language').selectOption('c');
	await page.locator('#source').fill(source);

	async function compile(emit) {
		if (emit) await page.locator('#emit').selectOption(emit);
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
		assert.equal(await page.locator('#stdout').textContent(), `number? result=${input * 3}\n`);
		assert.equal(await page.locator('#stderr').textContent(), `input=${input}\n`);
	}

	await compile('executable');
	const standard = page.locator('#standard');
	const runId = page.locator('#run-id');
	assert(await standard.isHidden());
	assert(await runId.isHidden());
	const elf = await captureDownload();
	assert.equal(elf.subarray(0, 4).toString('hex'), '7f454c46');
	assert.equal(elf.readUInt16LE(16), 2);
	assert.equal(elf.readUInt16LE(18), 62);
	await run(17);
	await run(23); // The second guest must be able to create the same exclusive file.

	const profiles = await page.evaluate(async () => {
		const { runElf } = await import('../../run-elf.js');
		const response = await fetch(document.querySelector('#download').href);
		const program = new Uint8Array(await response.arrayBuffer());
		const probe = (aonohako) => runElf(program, '-5\n', { aonohako });
		for (const invalid of [
			null,
			[],
			{ env: {} },
			{ workRoot: '/work/../input' },
			{ runId: '1' },
			{ runId: 1.5 },
			{ runId: -1 },
			{ runId: 2 ** 32 }
		]) {
			try {
				await probe(invalid);
				throw new Error('Invalid workspace accepted');
			} catch (error) {
				if (!/^(Expected Aonohako options|Aonohako (runId|workRoot))/.test(error.message))
					throw error;
			}
		}
		const fixed = { workRoot: '/tmp', runId: 0 };
		return [await probe({}), await probe(fixed), await probe(fixed)];
	});
	for (const [i, result] of profiles.entries()) {
		assert.equal(result.exitCode, 0, result.stderr);
		const [cwd, executable, ...env] = result.stdout.trimEnd().split('\n');
		assert.match(
			cwd,
			i === 0
				? /^number\? \/work\/aonohako-run-\d+\/box$/
				: /^number\? \/tmp\/aonohako-run-0\/box$/
		);
		const dir = cwd.slice('number? '.length, -'/box'.length);
		assert.equal(executable, `${dir}/box/Main`);
		assert.deepEqual(env, [
			'C.UTF-8',
			'C.UTF-8',
			'1',
			'1',
			`${dir}/.home`,
			`${dir}/.cache`,
			...Array(4).fill(`${dir}/.tmp`)
		]);
	}

	async function waitForOutput(id, text) {
		await page.waitForFunction(
			({ id, text }) =>
				document.getElementById(id).textContent.includes(text) ||
				document.getElementById('cancel').disabled,
			{ id, text },
			{ timeout: 65_000 }
		);
		assert(
			(await page.locator('#' + id).textContent()).includes(text),
			await page.locator('#run-status').innerText()
		);
	}

	await page.locator('#interactive').check();
	await page.locator('#run').click();
	await waitForOutput('stdout', 'number? ');
	await page.locator('#cancel').click();
	await page.waitForFunction(() => document.querySelector('#cancel').disabled);
	assert.match(await page.locator('#run-status').innerText(), /cancel/i);

	await page.locator('#run').click();
	await waitForOutput('stdout', 'number? ');
	await page.locator('#stdin').fill('-2');
	await page.locator('#send-input').click();
	await waitForOutput('stderr', 'value? ');
	await page.locator('#stdin').fill('여름λ');
	await page.locator('#send-input').click();
	await waitForOutput('stdout', '[여름λ] EOF? ');
	await page.locator('#end-input').click();
	await page.waitForFunction(() => document.querySelector('#cancel').disabled);
	assert.match(await page.locator('#run-status').innerText(), /exited with code 9/i);
	assert.equal(await page.locator('#stderr').textContent(), 'value? done\n');
	await page.locator('#run').click();
	await waitForOutput('stdout', 'number? ');
	await page.locator('#stdin').fill('λ'.repeat(32 * 1024));
	await page.locator('#send-input').click(); // The final newline exceeds 64 KiB.
	await page.waitForFunction(() => document.querySelector('#cancel').disabled);
	assert.match(await page.locator('#run-status').innerText(), /input exceeds 64 KiB/);
	await page.locator('#interactive').uncheck();

	for (const [input, name] of [
		['-3', 'stdout'],
		['-4', 'stderr']
	]) {
		await page.locator('#stdin').fill(input);
		await page.locator('#run').click();
		await page.waitForFunction(() => document.querySelector('#cancel').disabled, undefined, {
			timeout: 65_000
		});
		assert.match(
			await page.locator('#run-status').innerText(),
			new RegExp(name + ' exceeds 1 MiB')
		);
	}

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
	if (manifest.provenance?.aonohakoHeaders) {
		async function checkStandards(language, defaultStandard) {
			const choices = await standard.evaluate((select) =>
				Array.from(select.options, (option) => option.value)
			);
			const driver = manifest.referenceDriver.languages[language];
			assert.deepEqual(choices.sort(), Object.keys(driver.standards).sort());
			assert.equal(await standard.inputValue(), defaultStandard);
		}
		await page.locator('#compiler').selectOption('aonohako');
		assert(await page.locator('#emit').isHidden());
		assert(await page.locator('#download').isHidden());
		await checkStandards('c', 'c11');
		await page.locator('#language').selectOption('cpp');
		await checkStandards('cpp', 'c++17');
		await standard.selectOption('c++20');
		await page.locator('#compile-id').fill('42');
		await page.locator('#epoch').fill('1797755304');
		await page.locator('#source-mtime').fill('0');
		await page.locator('#source').fill(`#include <bits/stdc++.h>
#include <zlib.h>
#include <unistd.h>
#if !__has_include(<testlib.h>) || !ONLINE_JUDGE || __cplusplus != 202002L
#error missing Aonohako settings
#endif
int main() {
    char dir[256];
    puts(__FILE__);
    puts(__DATE__ " " __TIME__);
    puts(__TIMESTAMP__);
    puts(ZLIB_VERSION);
    puts(getcwd(dir, sizeof(dir)));
}`);
		await compile();
		const cold = digest(await captureDownload());
		await page.locator('#prepare-header').click();
		await page.waitForFunction(() => document.querySelector('#cancel').disabled, undefined, {
			timeout: 120_000
		});
		assert.equal(await page.locator('#status').innerText(), 'Header ready for Aonohako C++20.');
		await compile();
		assert.equal(digest(await captureDownload()), cold);

		async function output() {
			await page.locator('#stdin').fill('');
			await page.locator('#run').click();
			await page.waitForFunction(
				() => document.querySelector('#cancel').disabled,
				undefined,
				{ timeout: 65_000 }
			);
			assert.match(await page.locator('#run-status').innerText(), /exited with code 0/i);
			return (await page.locator('#stdout').textContent()).trimEnd().split('\n');
		}
		// The build owns its work root. Each fresh guest can use a different run ID.
		await page.locator('#work-root').selectOption('/tmp');
		const href = await page.locator('#download').getAttribute('href');
		await runId.fill('4294967296');
		await page.locator('#run').click();
		assert(await runId.evaluate((input) => input.validity.rangeOverflow));
		assert(await page.locator('#cancel').isDisabled());
		for (const id of ['0', '4294967295']) {
			await runId.fill(id);
			assert.deepEqual(await output(), [
				'/work/aonohako-compile-42/Main.cpp',
				'Dec 20 2026 08:28:24',
				'Thu Jan  1 00:00:00 1970',
				'1.3.1',
				`/work/aonohako-run-${id}/box`
			]);
			assert.equal(await page.locator('#download').getAttribute('href'), href);
		}
		await runId.fill('');
		await page.locator('#compile-id').fill('');
		await page.locator('#epoch').fill('');
		await page.locator('#source-mtime').fill('');
		await page.locator('#language').selectOption('c');
		await checkStandards('c', 'c11');
		await page.locator('#source').fill(`#include <stdio.h>
#include <unistd.h>
#if !__has_include(<zlib.h>) || !ONLINE_JUDGE || __STDC_VERSION__ != 201112L
#error missing Aonohako defaults
#endif
int main(void) {
    char dir[256];
    puts(__BASE_FILE__);
    puts(__DATE__ " " __TIME__);
    puts(getcwd(dir, sizeof(dir)));
}`);
		const start = Math.floor(Date.now() / 1000) * 1000;
		await compile();
		const [file, clock, cwd] = await output();
		assert.match(file, /^\/tmp\/aonohako-compile-\d+\/Main\.c$/);
		const time = Date.parse(clock + ' UTC');
		assert(time >= start && time <= Date.now(), clock);
		assert.match(cwd, /^\/tmp\/aonohako-run-\d+\/box$/);
		await page.locator('#compiler').selectOption('gcc');
		assert(await page.locator('#emit').isVisible());
		assert(await standard.isHidden());
		assert(await page.locator('#run').isHidden());
		console.log('Passed Aonohako standards, PCH, clock replay and Unkernel run ID checks.');
	}
	console.log(
		`Passed GCC compile, Aonohako workspaces, preloaded and delayed UTF-8 guest stdin, EOF, live stdout/stderr, byte limits, exit, fresh runs, cancellation, hard timeout, download, and compile-only checks in Chromium ${browser.version()}.`
	);
} finally {
	await browser?.close();
	await server?.close();
	await fs.rm(temporary, { recursive: true, force: true });
}
