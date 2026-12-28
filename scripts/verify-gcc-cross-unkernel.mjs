#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { build, preview } from 'vite';
import { addBrowserTestCookies } from './browser-test-cookies.mjs';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';

const { values, positionals: args } = parseArgs({
	options: {
		help: { type: 'boolean' },
		'time-zones': { type: 'boolean' },
		iconv: { type: 'boolean' }
	},
	allowPositionals: true
});
if (values.help || args.length !== 1) {
	console.log(
		'Usage: node scripts/verify-gcc-cross-unkernel.mjs /path/to/gcc-toolchain.v1.json [--time-zones] [--iconv]'
	);
	process.exit(values.help ? 0 : 1);
}

const manifestFile = await fs.realpath(args[0]);
const manifestBytes = await fs.readFile(manifestFile);
const manifest = JSON.parse(manifestBytes);
assert.equal(manifest.kind, 'gcc-x86_64-linux-gnu');
if (values['time-zones'] || values.iconv)
	assert(
		manifest.provenance?.aonohakoHeaders,
		'Use the Aonohako GCC bundle for guest data checks.'
	);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const root = fileURLToPath(new URL('../', import.meta.url));
const configFile = path.join(root, 'examples/gcc-cross/vite.config.mjs');
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'gcc-unkernel-qualification-'));
const outDir = path.join(temporary, 'dist');
const base = '/qualification/';
const source = `#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <locale.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>
#include <wchar.h>
static int proxy_env_matches(int judge) {
    const struct { const char *name, *value; } vars[] = {
        {"http_proxy", ""}, {"https_proxy", ""}, {"HTTP_PROXY", ""}, {"HTTPS_PROXY", ""},
        {"NO_PROXY", "*"}, {"no_proxy", "*"}
    };
    for (size_t i = 0; i < sizeof(vars) / sizeof(vars[0]); ++i) {
        const char *value = getenv(vars[i].name);
        if (judge) {
            if (!value || strcmp(value, vars[i].value)) return 0;
        } else if (value) return 0;
    }
    return !getenv("ALL_PROXY") && !getenv("all_proxy");
}
static __attribute__((noinline)) int stack_test(size_t size) {
    volatile unsigned char bytes[size];
    for (size_t i = 0; i < size; i += 4096) bytes[i] = 1;
    return bytes[size - 4096];
}
int main(int argc, char **argv) {
    int n;
    printf("number? ");
    fflush(stdout);
    if (scanf("%d", &n) != 1) return 2;
    if (n == -1) { for (;;) { } }
    if (n == -2) {
        char value[128], extra;
        struct stat input;
        if (fstat(0, &input) || S_ISREG(input.st_mode)) return 17;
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
        gid_t group;
        if (getgroups(1, &group) != 1 || group != getgid()) return 31;
        if (getuid() != 65532 || getgid() != 65532 || !getcwd(cwd, sizeof(cwd)) || argc != 1) return 5;
        if (lstat("Main", &dir) || !S_ISREG(dir.st_mode) || (dir.st_mode & 0777) != 0555 || dir.st_uid != 0) return 14;
        if (fstat(0, &dir) || !S_ISREG(dir.st_mode) || (dir.st_mode & 0777) != 0400 ||
            dir.st_size != 3 || (fcntl(0, F_GETFL) & O_ACCMODE) != O_RDONLY) return 15;
        for (int fd = 1; fd <= 2; ++fd) {
            if (fstat(fd, &dir) || !S_ISFIFO(dir.st_mode) || (dir.st_mode & 07777) != 0600 ||
                dir.st_uid != 0 || dir.st_gid != 0 || (fcntl(fd, F_GETFL) & O_ACCMODE) != O_WRONLY)
                return 22;
        }
        char *data = mmap(NULL, 3, PROT_READ, MAP_PRIVATE, 0, 0);
        char digit;
        if (data == MAP_FAILED || memcmp(data, "-5\\n", 3) || munmap(data, 3) ||
            pread(0, &digit, 1, 1) != 1 || digit != '5' || fseek(stdin, 0, SEEK_SET) ||
            scanf("%d", &n) != 1 || n != -5) return 16;
        struct rlimit limit;
        if (getrlimit(RLIMIT_NOFILE, &limit) || limit.rlim_cur != 64 ||
            getrlimit(RLIMIT_FSIZE, &limit) || limit.rlim_cur != 134217728 || limit.rlim_max != 134217728 ||
            getrlimit(RLIMIT_MEMLOCK, &limit) || limit.rlim_cur || limit.rlim_max ||
            getrlimit(RLIMIT_MSGQUEUE, &limit) || limit.rlim_cur || limit.rlim_max) return 18;
        if (strcmp(getenv("GOMAXPROCS"), "1") || strcmp(getenv("OPENBLAS_NUM_THREADS"), "1") ||
            access(getenv("GOMODCACHE"), W_OK) || access(getenv("IMG_OUT_DIR"), W_OK)) return 19;
        if (!proxy_env_matches(1)) return 27;
        puts(cwd);
        puts(argv[0]);
        if (getrlimit(RLIMIT_AS, &limit)) return 21;
        // Reserve virtual space without touching any pages. Only the 512 MiB job should fail.
        const size_t bytes = 520u << 20;
        void *area = mmap(NULL, bytes, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
        if (area == MAP_FAILED) {
            if (errno != ENOMEM) return 23;
        } else if (munmap(area, bytes)) return 24;
        printf("cpus=%ld as=%lld/%lld mmap=%s\\n", sysconf(_SC_NPROCESSORS_ONLN),
               (long long)limit.rlim_cur, (long long)limit.rlim_max,
               area == MAP_FAILED ? "ENOMEM" : "ok");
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
    if (n == -11) {
        struct rlimit limit;
        if (argc != 1 || getrlimit(RLIMIT_FSIZE, &limit) || limit.rlim_cur != 7 || limit.rlim_max != 7)
            return 28;
        int fd = open("tiny", O_WRONLY | O_CREAT | O_EXCL, 0600);
        if (fd < 0 || signal(SIGXFSZ, SIG_IGN) == SIG_ERR || write(fd, "12345678", 8) != 7 ||
            write(fd, "x", 1) != -1 || errno != EFBIG || close(fd)) return 29;
        if (signal(SIGXFSZ, SIG_DFL) == SIG_ERR) return 30;
        puts("limited");
        return 0;
    }
    if (n == -9 || n == -10) {
        // Leave space for the emulator, its stack and the translation cache within 512 MiB.
        const size_t size = (n == -9 ? 384u : 480u) << 20;
        void *area = mmap(NULL, size, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
        if (area == MAP_FAILED) return 25;
        printf("stack=%d\\n", stack_test((n == -9 ? 10u : 4u) << 20));
        return munmap(area, size) != 0;
    }
    if (n == -6) {
        wchar_t c;
        if (!setlocale(LC_ALL, "") || scanf(" %lc", &c) != 1) return 20;
        printf("U+%04X stack=%d\\n", (unsigned)c, stack_test(10u << 20));
        return 0;
    }
    if (n == -7) {
        fputs("\\xef\\xbb\\xbfOK\\xef\\xbf\\xbd\\xff" "ignored", stderr);
        return 0;
    }
    if (n == -8) {
        // Reserve a region larger than the default guest RAM. Touch only two pages.
        const size_t size = 448u << 20;
        volatile unsigned char *bytes = mmap(NULL, size, PROT_READ | PROT_WRITE,
                                             MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
        if (bytes == MAP_FAILED) return 26;
        bytes[0] = 10;
        bytes[size - 1] = 32;
        printf("mapped=%d\\n", bytes[0] + bytes[size - 1]);
        return munmap((void *)bytes, size) != 0;
    }
    if (getenv("ONLINE_JUDGE") || strcmp(argv[0], "/input/program.elf")) return 8;
    if (!proxy_env_matches(0)) return 27;
    FILE *marker = fopen("/tmp/gcc-qualification-marker", "wx");
    if (!marker) return 3;
    fclose(marker);
    printf("result=%d\\n", n * 3);
    fprintf(stderr, "input=%d\\n", n);
    return 7;
}`;

function previewOrigin(server) {
	const address = server.httpServer.address();
	assert(address && typeof address === 'object');
	return `http://127.0.0.1:${address.port}`;
}

let server, browser;
try {
	await build({
		configFile,
		base,
		build: { outDir, emptyOutDir: true },
		logLevel: 'warn',
		// Exercise the package API from the same bundle without changing the example UI.
		plugins: [
			{
				name: 'verify-unkernel-package',
				buildStart() {
					this.emitFile({
						type: 'chunk',
						id: path.join(root, 'packages/unkernel/src/index.ts'),
						fileName: 'unkernel.js',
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
	const packs = manifest.sysrootPacks;
	for (const asset of [...Object.values(manifest.assets), ...Object.values(packs ?? {})]) {
		assert.equal(path.basename(asset.path), asset.path);
		const file = await fs.realpath(path.join(bundleDir, asset.path));
		assert.equal(path.dirname(file), bundleDir);
		await fs.symlink(file, path.join(fixture, asset.path));
	}

	const previewOptions = {
		configFile,
		base,
		build: { outDir },
		preview: { host: '127.0.0.1', port: 0 }
	};
	server = await preview(previewOptions);
	const origin = previewOrigin(server);
	browser = await chromium.launch({
		executablePath: await resolveChromiumExecutable(process.env.WASM_IDLE_CHROMIUM_EXECUTABLE)
	});
	const context = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'Asia/Seoul' });
	await addBrowserTestCookies(context, origin + base);
	await context.addInitScript(() => {
		globalThis.startUnkernel = async (options = {}) => {
			const { createUnkernelRunner } = await import(new URL('../../unkernel.js', location));
			return createUnkernelRunner({
				assetBaseUrl: new URL('../../unkernel/', location),
				...options
			});
		};
	});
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

	// Guest RAM is a runner setting. Restores must still have room for the large mapping.
	const mapped = await page.evaluate(async (encoded) => {
		const runner = await startUnkernel({ memoryMiB: 640 });
		try {
			const program = await runner.load(Uint8Array.fromBase64(encoded), {
				aonohako: { addressSpaceMiB: 1088 }
			});
			const run = () => program.run({ stdin: '-8\n' });
			return [await run(), await run()];
		} finally {
			runner.dispose();
		}
	}, elf.toString('base64'));
	for (const result of mapped) {
		assert.equal(result.exitCode, 0, result.stderr);
		assert.equal(result.stdout, 'number? mapped=42\n');
	}

	const profiles = await page.evaluate(async () => {
		const runner = await startUnkernel();
		const response = await fetch(document.querySelector('#download').href);
		const program = new Uint8Array(await response.arrayBuffer());
		const probe = (aonohako) => runner.run(program, { stdin: '-5\n', aonohako });
		for (const invalid of [
			null,
			[],
			{ env: {} },
			{ workRoot: '/work/../input' },
			{ runId: '1' },
			{ runId: 1.5 },
			{ runId: -1 },
			{ runId: 2 ** 32 },
			{ cpus: '2' },
			{ cpus: 0 },
			{ cpus: 1.5 },
			{ cpus: 17 },
			{ addressSpaceMiB: '512' },
			{ addressSpaceMiB: 511 },
			{ addressSpaceMiB: 512.5 },
			{ addressSpaceMiB: 4161 },
			{ stackReserveMiB: 7 },
			{ stackReserveMiB: 129 },
			{ translationCacheMiB: 0 },
			{ translationCacheMiB: 129 },
			{ fileSizeBytes: -1 },
			{ fileSizeBytes: (1 << 30) + 1 },
			{ stdinBytes: 0 },
			{ stdoutBytes: 1.5 },
			{ stderrBytes: 64 * 1024 * 1024 + 1 }
		]) {
			try {
				await probe(invalid);
				throw new Error('Invalid workspace accepted');
			} catch (error) {
				if (
					!/^(Expected Aonohako options|Aonohako (runId|workRoot|cpus|addressSpaceMiB|stackReserveMiB|translationCacheMiB|fileSizeBytes|std\w+Bytes))/.test(
						error.message
					)
				)
					throw error;
			}
		}
		try {
			await probe({ cpus: 2 });
			throw new Error('Silently accepted an unavailable CPU count');
		} catch (error) {
			if (!/cross-origin isolation/i.test(error.message)) throw error;
		}
		const fixed = { workRoot: '/tmp', runId: 0 };
		const results = [
			await probe({}),
			await probe({ ...fixed, cpus: 1, addressSpaceMiB: 4160 }),
			await probe(fixed)
		];
		// Every run of a loaded program starts from the same guest: before and after its snapshot
		// has the translated code, and after a cancelled run. The program creates its marker
		// exclusively, so a reused guest would fail.
		const loaded = await runner.load(program, { aonohako: fixed });
		for (let i = 0; i < 3; i++) results.push(await loaded.run({ stdin: '-5\n' }));
		const controller = new AbortController();
		const spinning = loaded.run({
			stdin: '-1\n',
			signal: controller.signal,
			onStdout: () => controller.abort(new Error('Stop spinning'))
		});
		const error = await spinning.then(
			() => undefined,
			(reason) => reason
		);
		if (error?.message !== 'Stop spinning') throw error ?? new Error('Ignored a cancellation');
		results.push(await loaded.run({ stdin: '-5\n' }));
		runner.dispose();
		return results;
	});
	// Run the same ELF with real SMP workers and the minimum supported address-space limit.
	const isolatedServer = await preview({ ...previewOptions, mode: 'isolated' });
	try {
		const isolatedBase = previewOrigin(isolatedServer) + base;
		await addBrowserTestCookies(context, isolatedBase);
		const isolated = await context.newPage();
		await isolated.goto(isolatedBase + 'examples/gcc-cross/');
		assert(await isolated.evaluate(() => crossOriginIsolated));
		const result = await isolated.evaluate(async (encoded) => {
			const runner = await startUnkernel();
			const loaded = await runner.load(Uint8Array.fromBase64(encoded), {
				aonohako: { workRoot: '/tmp', runId: 0, cpus: 2, addressSpaceMiB: 512 }
			});
			const results = [];
			for (let i = 0; i < 3; i++) results.push(await loaded.run({ stdin: '-5\n' }));
			runner.dispose();
			return results;
		}, elf.toString('base64'));
		profiles.push(...result);
		await isolated.close();
	} finally {
		await isolatedServer.close();
	}
	const resources = [
		'cpus=1 as=-1/-1 mmap=ok',
		'cpus=1 as=4362076160/4362076160 mmap=ok',
		...Array(5).fill('cpus=1 as=-1/-1 mmap=ok'),
		...Array(3).fill('cpus=2 as=536870912/536870912 mmap=ENOMEM')
	];
	assert.equal(profiles.length, resources.length);
	for (const [i, result] of profiles.entries()) {
		assert.equal(result.exitCode, 0, result.stderr);
		const [cwd, executable, limits, ...env] = result.stdout.trimEnd().split('\n');
		assert.equal(limits, resources[i]);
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

	const streams = await page.evaluate(async () => {
		const runner = await startUnkernel();
		const response = await fetch(document.querySelector('#download').href);
		const program = new Uint8Array(await response.arrayBuffer());
		const probe = (stdin, aonohako = {}) => runner.run(program, { stdin, aonohako });
		const interactive = new ReadableStream({
			start(controller) {
				controller.enqueue('-2\n여름\n');
				controller.close();
			}
		});
		const failures = [];
		let prefix = '';
		for (const options of [{ stdinBytes: 4 }, { stdoutBytes: 3 }]) {
			try {
				await runner.run(program, {
					stdin: '-6 가',
					aonohako: options,
					onStdout: (text) => (prefix += text)
				});
			} catch (error) {
				failures.push(error.message);
			}
		}
		let forwarded = '';
		const captured = await runner.run(program, {
			stdin: '-3',
			aonohako: { stdoutCaptureBytes: 9 },
			onStdout: (text) => (forwarded += text)
		});
		// Even the emulator's optional record of translated blocks exceeds this limit.
		const tiny = await runner.load(program, { aonohako: { fileSizeBytes: 7 } });
		// The input writer must still be able to preload more than seven bytes.
		const files = [await tiny.run({ stdin: '-11' }), await tiny.run({ stdin: '       -11' })];
		tiny.dispose();
		return {
			files,
			failures,
			prefix,
			captured,
			forwarded,
			// The final byte of this character is one byte past 64 KiB.
			bulk: await probe('-6 ' + ' '.repeat(65531) + '가'),
			stream: await probe(interactive),
			clipped: await probe('-4', { stderrBytes: 9 }),
			capped: await probe('-4', { stdoutBytes: 8, stderrBytes: 9 }),
			silent: await probe('-4', { stderrBytes: 0 }),
			shortStack: await probe('-9', { addressSpaceMiB: 512, stackReserveMiB: 16 }),
			minimalStack: await probe('-10', {
				addressSpaceMiB: 512,
				stackReserveMiB: 8,
				translationCacheMiB: 1
			}),
			smallCache: await probe('-9', {
				addressSpaceMiB: 512,
				stackReserveMiB: 80,
				translationCacheMiB: 16
			}),
			invalid: await probe('-7')
		};
	});
	assert.deepEqual(streams.failures, [
		'Standard input exceeds 4 bytes.',
		'Guest stdout exceeds 3 bytes.'
	]);
	assert.equal(streams.prefix, 'num');
	for (const run of streams.files) {
		assert.equal(run.exitCode, 0, run.stderr);
		assert.equal(run.stdout, 'number? limited\n');
	}
	assert.equal(streams.captured.exitCode, 0, streams.captured.stderr);
	assert.equal(streams.captured.stdout, 'number? x');
	assert.equal(streams.captured.stdoutTruncated, true);
	assert.equal(streams.forwarded, streams.captured.stdout);
	assert.equal(streams.bulk.exitCode, 0, streams.bulk.stderr);
	assert.equal(streams.bulk.stdout, 'number? U+AC00 stack=1\n');
	assert.equal(streams.stream.exitCode, 9);
	assert.equal(streams.stream.stdout, 'number? [여름] EOF? ');
	assert.equal(streams.silent.exitCode, 0);
	assert.equal(streams.silent.stderr, '');
	assert.equal(streams.silent.stderrTruncated, true);
	assert.equal(streams.capped.exitCode, 0);
	assert.equal(streams.capped.stdout, 'number? ');
	assert.equal(streams.capped.stderr, 'x'.repeat(8));
	assert.equal(streams.capped.stderrTruncated, true);
	assert.equal(streams.clipped.exitCode, 0);
	assert.equal(streams.clipped.stderr, 'x'.repeat(9));
	assert.equal(streams.clipped.stderrTruncated, true);
	for (const run of [streams.shortStack, streams.minimalStack, streams.smallCache]) {
		assert.equal(run.exitCode, 0, run.stderr);
		assert.equal(run.stdout, 'number? stack=1\n');
	}
	assert.equal(streams.invalid.stderr, '\ufeffOK\ufffd');
	assert.equal(streams.invalid.stderrTruncated, true);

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
		async function diagnostic(code, expected) {
			await page.locator('#source').fill(code);
			await page.locator('#compile').click();
			await page.waitForFunction(
				() => !document.querySelector('#compile').disabled,
				undefined,
				{
					timeout: 120_000
				}
			);
			assert.match(await page.locator('#status').innerText(), /Compilation failed/);
			const output = await page.locator('#diagnostics').textContent();
			for (const text of expected) assert(output.includes(text), output.slice(0, 1024));
		}
		const longLine = 'int main() { /* ' + '0'.repeat(160) + ' */ return 없는_식별자; }';
		const quoted = `#error "don't change 'x'"`;
		const badSource = quoted + '\n' + longLine;
		async function checkStandards(language, defaultStandard) {
			const choices = await standard.evaluate((select) =>
				Array.from(select.options, (option) => option.value)
			);
			const driver = manifest.referenceDriver.languages[language];
			assert.deepEqual(choices.sort(), Object.keys(driver.standards).sort());
			assert.equal(await standard.inputValue(), defaultStandard);
		}
		await page.locator('#compiler').selectOption('aonohako');
		// Switching profiles discards the ordinary compiler. Count only Aonohako
		// loads, with HTTP caching disabled so duplicate worker fetches are visible.
		const packRequests = [];
		if (packs)
			await context.route('**/compiler-fixture/sysroot-*.tar*', (route) => {
				packRequests.push(path.basename(new URL(route.request().url()).pathname));
				return route.continue();
			});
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
#include <zstd.h>
#include <zstd_errors.h>
#include <sys/resource.h>
#include <unistd.h>
#if !__has_include(<testlib.h>) || !__has_include(<c++/14/vector>) || !ONLINE_JUDGE || __cplusplus != 202002L
#error missing Aonohako settings
#endif
#if !__has_include(".tmp/../Main.cpp") || !__has_include("/lib/x86_64-linux-gnu/libm.a")
#error missing job or library paths
#endif
#if !__has_include("/usr/lib/x86_64-linux-gnu/libpthread.a") || !__has_include("/usr/lib/gcc/x86_64-linux-gnu/16/libstdc++exp.a")
#error missing optional archives
#endif
#if __has_include("/tmp/program.s")
#error unexpected compiler temporary
#endif
int main() {
    char dir[256];
    puts(__FILE__);
    puts(__DATE__ " " __TIME__);
    puts(__TIMESTAMP__);
    puts(ZLIB_VERSION);
    puts(ZSTD_VERSION_STRING);
    puts(getcwd(dir, sizeof(dir)));
    struct rlimit limit;
    if (getrlimit(RLIMIT_AS, &limit)) return 1;
    printf("%lld\\n", (long long)limit.rlim_cur);
    // Keep the reservations alive together. Destroy them all before the second pass.
    for (int pass = 0; pass < 2; ++pass) {
        std::vector<unsigned char> blocks[9];
        size_t held = 0;
        for (auto &block : blocks) {
            try {
                block.reserve(64u << 20);
            } catch (const std::bad_alloc&) {
                break;
            }
            block.push_back(1);
            held += block.front();
        }
        // The emulator also uses address space, so the exact cutoff can vary.
        if (held < 2) return 2;
        puts(held == std::size(blocks) ? "reserved" : "limited");
    }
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
		const addressSpace = page.locator('#run-address-space');
		assert(await page.locator('#run-cpus').isDisabled());
		assert(await page.locator('#cpu-hint').isVisible());
		for (const [id, mib] of [
			['0', '512'],
			['4294967295', '']
		]) {
			await runId.fill(id);
			await addressSpace.fill(mib);
			assert.deepEqual(await output(), [
				'/work/aonohako-compile-42/Main.cpp',
				'Dec 20 2026 08:28:24',
				'Thu Jan  1 00:00:00 1970',
				'1.3.1',
				'1.5.7',
				`/work/aonohako-run-${id}/box`,
				mib ? '536870912' : '-1',
				...Array(2).fill(mib ? 'limited' : 'reserved')
			]);
			assert.equal(await page.locator('#download').getAttribute('href'), href);
		}
		await runId.fill('');
		if (packs) {
			// Neither stdc++.h nor its PCH nor __has_include above reads deferred bytes.
			assert.deepEqual(packRequests, []);
			const header = `#warning checking-legacy-header
#define LEGACY(name) <c++/14/name>
#include LEGACY(climits)
static_assert(CHAR_BIT == 8);
`;
			await page.locator('#source').fill(header + 'int main() {}');
			await compile();
			assert.deepEqual(packRequests, [packs.gcc14.path]);
			const warnings = await page.locator('#diagnostics').textContent();
			assert.equal(warnings.match(/warning: #warning checking-legacy-header/g)?.length, 1);

			// Force a read in GNU as, including a /lib path to a deduplicated archive.
			// Each replay must preserve prior stages and report its own warning once.
			async function readArchive(file, count) {
				await page.locator('#source').fill(
					header +
						`extern "C" const char magic[];
asm(R"(
.pushsection .rodata
.warning "checking-archive"
magic:
.incbin "${file}", 0, ${count}
.byte 0
.popsection
)");
int main() { __builtin_puts(magic); }`
				);
				await compile();
				const diagnostics = await page.locator('#diagnostics').textContent();
				assert.equal(
					diagnostics.match(/warning: #warning checking-legacy-header/g)?.length,
					1
				);
				assert.equal(diagnostics.match(/checking-archive/g)?.length, 1);
				return output();
			}
			const pthread = '/lib/x86_64-linux-gnu/libpthread.a';
			const experimental = '/usr/lib/gcc/x86_64-linux-gnu/16/libstdc++exp.a';
			assert.deepEqual(await readArchive(pthread, 8), ['!<arch>']);
			assert.deepEqual(packRequests, [packs.gcc14.path, packs.libraries.path]);
			assert.deepEqual(await readArchive(experimental, 9), ['!<arch>', '/']);
			const first = digest(await captureDownload());
			assert.deepEqual(await readArchive(experimental, 9), ['!<arch>', '/']);
			assert.equal(digest(await captureDownload()), first);
			assert.deepEqual(packRequests, [
				packs.gcc14.path,
				packs.libraries.path,
				packs.stdcxxexp.path
			]);
			packRequests.length = 0;
			console.log('Passed deferred sysroot reads, alias, diagnostics and reuse checks.');
		}
		await diagnostic(badSource, [quoted, longLine, '‘없는_식별자’']);
		assert(await page.locator('#run').isHidden());
		await page.locator('#compile-id').fill('');
		await page.locator('#epoch').fill('');
		await page.locator('#source-mtime').fill('');
		await page.locator('#language').selectOption('c');
		await checkStandards('c', 'c11');
		await page.locator('#source').fill(`#include <stdio.h>
#include <unistd.h>
#include <bzlib.h>
#include <lzma.h>
#include <libpng/png.h>
#include <openjpeg-2.1/openjpeg.h>
#include <jpeglib.h>
#include <crypt.h>
#include <ffi.h>
#define PCRE2_CODE_UNIT_WIDTH 8
#include <pcre2.h>
#include <unicode/uversion.h>
#include <asm/errno.h>
#if !__has_include(<zlib.h>) || !ONLINE_JUDGE || __STDC_VERSION__ != 201112L
#error missing Aonohako defaults
#endif
#if !__has_include(".home/../Main.c") || __has_include(".missing/../Main.c") || __has_include(<sqlite3.h>) || __has_include(<openssl/ssl.h>) || __has_include("/tmp/program.s")
#error incorrect include search
#endif
#if __has_include("/usr/include/stdc-predef.h/${'a'.repeat(256)}")
#error looked through a regular file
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
		await diagnostic(badSource, [quoted, longLine, '‘없는_식별자’']);
		await diagnostic('extern int missing(void); int main(void) { return missing(); }', [
			'/usr/bin/ld: /tmp/aonohako-compile-',
			'/.tmp/cc',
			'undefined reference to',
			'collect2: error: ld returned 1 exit status'
		]);
		for (const [name, error] of [
			['가'.repeat(86), 'File name too long'],
			[
				'/lib/../../'.repeat(41) + 'usr/include/stdc-predef.h',
				'Too many levels of symbolic links'
			],
			['/usr/share/common-licenses/GPL-2', 'Permission denied'],
			['/usr/share/doc/../../include/zlib.h', 'Permission denied'],
			['/usr/share/doc/' + 'a'.repeat(256), 'Permission denied']
		])
			await diagnostic('#if __has_include("' + name + '")\n#endif\nint main(void){}', [
				'cc1: fatal error:',
				error
			]);
		const index = await fs.readFile(path.join(bundleDir, 'sysroot-files.json'));
		assert.equal(digest(index), manifest.provenance.inventory.sha256);
		const names = JSON.parse(index)
			.filter(({ path }) => path.startsWith('usr/include/') && path.endsWith('.h'))
			.slice(0, 61);
		assert.equal(names.length, 61);
		const probes = names.map(
			({ path }) => '#if !__has_include("/' + path + '")\n#error missing\n#endif\n'
		);
		const many = probes.join('') + 'int main(void) { return 0; }';
		await diagnostic(many, [
			'cc1: fatal error: /' + names.at(-1).path + ': Too many open files'
		]);
		await page.locator('#language').selectOption('cpp');
		await page.locator('#source').fill(many);
		await compile(); // The captured C++ driver pipes assembly and has one more fd.
		assert.deepEqual(packRequests, []); // The new C/C++ worker required no deferred reads.
		async function checkData(name, options, expected) {
			const file = path.join(root, 'producers/unkernel-guest/check', name + '.cpp');
			await page.locator('#source').fill(await fs.readFile(file, 'utf8'));
			await compile();
			const result = await page.evaluate(
				async ({ encoded, options }) => {
					const runner = await startUnkernel(options);
					try {
						return await runner.run(Uint8Array.fromBase64(encoded), {
							aonohako: { runId: 42 },
							timeoutMs: 120_000
						});
					} finally {
						runner.dispose();
					}
				},
				{ encoded: (await captureDownload()).toString('base64'), options }
			);
			assert.equal(result.exitCode, 0, result.stderr);
			assert.deepEqual(result.stdout.trimEnd().split('\n'), expected);
		}
		if (values['time-zones']) {
			await checkData('time-zones', { timeZones: true }, [
				'Asia/Seoul 1970-01-01 09:00:00 +0900 KST 0',
				'Asia/Tokyo 2024-01-01 09:00:00 +0900 JST 0',
				'Europe/London 2024-07-01 01:00:00 +0100 BST 1',
				'America/New_York 2024-03-10 01:59:59 -0500 EST 0',
				'America/New_York 2024-03-10 03:00:00 -0400 EDT 1',
				'Etc/UTC 1970-01-01 00:00:00 +0000 UTC 0',
				'KST-9 1970-01-01 09:00:00 +0900 KST 0'
			]);
			console.log('Passed named time zones and daylight saving transitions.');
		}
		if (values.iconv) {
			await checkData('iconv', { iconv: true }, [
				'ed959ceab880',
				'8141',
				'errno=84 left=3',
				'41003dd800de5cd5',
				'00f60100',
				'c3b8',
				'errno=22 left=1',
				'errno=7 left=6'
			]);
			console.log('Passed glibc character conversions, invalid input and short buffers.');
		}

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
