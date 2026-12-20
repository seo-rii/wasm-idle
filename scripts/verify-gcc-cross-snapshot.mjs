#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';

const args = process.argv.slice(2);
const aonohako = args[2] === '--aonohako';
if (aonohako) args.splice(2, 1);
if (args.includes('--help') || args.length !== 2) {
	console.log(
		'Usage: node scripts/verify-gcc-cross-snapshot.mjs FIXTURE_DIR DEBIAN_EROFS [--aonohako]'
	);
	process.exit(args.includes('--help') ? 0 : 1);
}
const fixture = await realpath(args[0]);
const hasCompressedKernel = (await readdir(fixture)).includes('kernel.wasm.gz');
const disk = await realpath(args[1]);
const hash = createHash('sha256');
for await (const chunk of createReadStream(disk)) hash.update(chunk);
assert.equal(
	hash.digest('hex'),
	'3287d779063081d036e1e616ef0b41c601736ad46ad778ad048644a26eaa7450',
	'Expected the Debian image for unkernel 0.3.0-261130-3ef745b'
);

const example = fileURLToPath(new URL('../examples/gcc-cross/', import.meta.url));
const root = await mkdtemp(path.join(os.tmpdir(), 'gcc-isolated-compilation-'));
let server, browser, timer, timedOutStep;
try {
	const publicDir = path.join(root, 'dist');
	await mkdir(publicDir);
	if (aonohako) {
		const dist = path.join(publicDir, 'packages/gcc/dist');
		await mkdir(dist, { recursive: true });
		await symlink(
			await realpath(path.join(example, '../../packages/gcc/dist/aonohako.js')),
			path.join(dist, 'aonohako.js')
		);
	}
	for (const [url, file] of [
		['compiler.index', path.join(fixture, 'compiler.index')],
		['compiler.payload', path.join(fixture, 'compiler.payload')],
		['debian.erofs', disk],
		['sdk', path.join(example, 'public/unkernel/sdk/dist')],
		['isolated-compiler.mjs', path.join(example, 'isolated-compiler.mjs')]
	]) {
		await symlink(await realpath(file), path.join(publicDir, url));
	}
	if (hasCompressedKernel) {
		await symlink(
			await realpath(path.join(fixture, 'kernel.wasm.gz')),
			path.join(publicDir, 'kernel.wasm.gz')
		);
	}
	await writeFile(
		path.join(publicDir, 'index.html'),
		'<!doctype html><title>GCC snapshot check</title>'
	);
	server = await preview({
		root,
		configFile: false,
		logLevel: 'error',
		preview: {
			host: '127.0.0.1',
			port: 0,
			headers: {
				'Cross-Origin-Opener-Policy': 'same-origin',
				'Cross-Origin-Embedder-Policy': 'require-corp'
			}
		}
	});
	const address = server.httpServer.address();
	assert(address && typeof address === 'object');
	browser = await chromium.launch({
		executablePath: await resolveChromiumExecutable(process.env.WASM_IDLE_CHROMIUM_EXECUTABLE)
	});
	const page = await browser.newPage();
	function startStep(label) {
		clearTimeout(timer);
		timer = setTimeout(() => {
			timedOutStep = label;
			void page.close().catch(() => {});
		}, 240_000);
	}
	await page.exposeFunction('startVerificationStep', startStep);
	startStep('loading the fixture');
	await page.goto(`http://127.0.0.1:${address.port}/`);
	const settings = { hasCompressedKernel, aonohako };
	const result = await page.evaluate(async ({ hasCompressedKernel, aonohako }) => {
		const sdk = await import('/sdk/web.mjs');
		const { createIsolatedCppCompiler, compileFreshCpp } =
			await import('/isolated-compiler.mjs');
		if (!crossOriginIsolated)
			throw new Error('The snapshot check needs cross-origin isolation');
		const support = await sdk.checkSupport();
		if (!support.ok) throw new Error(support.problems.join('\n'));
		const mounts = new Map([
			['tool', new sdk.MemoryFs()],
			['sysroot', new sdk.MemoryFs()]
		]);
		const [index, payload] = await Promise.all([
			fetch('/compiler.index').then((r) => r.json()),
			fetch('/compiler.payload').then((r) => r.arrayBuffer())
		]);
		for (const [name, filename, start, length, mode] of index) {
			const fs = mounts.get(name);
			if (!fs) throw new Error('Unknown fixture mount: ' + name);
			fs.writeFile(filename, new Uint8Array(payload, start, length), { mode });
		}
		const options = {
			sdk,
			...(aonohako
				? {
						aonohako: {
							compileId: 42,
							epochSeconds: 1797755304,
							sourceMtimeSeconds: 1797755303
						},
						standard: 'c++20'
					}
				: {}),
			prefix: '#include <array>\nusing A = std::array<int, 1>;\n',
			guestOptions: {
				kernel: hasCompressedKernel
					? new URL('/kernel.wasm.gz', location.href)
					: sdk.bundledKernelUrl,
				worker: false,
				cpus: 1,
				memoryMiB: 384,
				distro: new URL('/debian.erofs', location.href).href,
				mounts: {
					'/tool': { fs: mounts.get('tool'), readOnly: true },
					'/sysroot': { fs: mounts.get('sysroot'), readOnly: true }
				}
			}
		};
		const checks = aonohako
			? `
#if !__has_include(<testlib.h>) || !__has_include(<zlib.h>) || !ONLINE_JUDGE
#error missing judge headers or define
#endif
#include <zlib.h>
#include <source_location>
static_assert(__cplusplus == 202002L);
static_assert(__builtin_strcmp(ZLIB_VERSION, "1.3.1") == 0);
#define EXPECTED "/work/aonohako-compile-42/Main.cpp"
static_assert(__builtin_strcmp(__FILE__, EXPECTED) == 0);
static_assert(__builtin_strcmp(__BASE_FILE__, EXPECTED) == 0);
static_assert(__builtin_strcmp(std::source_location::current().file_name(), EXPECTED) == 0);
static_assert(__builtin_strcmp(__DATE__ " " __TIME__, "Dec 20 2026 08:28:24") == 0);
static_assert(__builtin_strcmp(__TIMESTAMP__, "Sun Dec 20 08:28:23 2026") == 0);
`
			: '';
		await globalThis.startVerificationStep('capturing the compiler');
		const compiler = await createIsolatedCppCompiler(options);
		const restoredCases = [];
		for (const value of [17, 43]) {
			const padding = value === 43 ? '/*' + 'x'.repeat(150 * 1024) + '*/\n' : '';
			const body =
				padding + checks + `extern "C" int value(){ A a{${value}}; return a[0]; }\n`;
			await globalThis.startVerificationStep(`restoring input ${value}`);
			const start = performance.now();
			const restored = await compiler.compile(body);
			const restoredMs = Math.round(performance.now() - start);
			restoredCases.push({ value, body, restored, restoredMs });
			if (restoredCases.length === 1) {
				await globalThis.startVerificationStep('checking compiler diagnostics');
				let rejected = false;
				try {
					await compiler.compile('#error snapshot_recovery_test\n');
				} catch (error) {
					if (!String(error).includes('snapshot_recovery_test')) throw error;
					rejected = true;
				}
				if (!rejected) throw new Error('Invalid C++ was accepted');
			}
		}
		const kernelUrl = options.guestOptions.kernel.href;
		const kernelLoads = performance
			.getEntriesByType('resource')
			.filter(({ name }) => name === kernelUrl || name === sdk.bundledKernelUrl.href);
		if (kernelLoads.length !== 1 || kernelLoads[0].name !== kernelUrl)
			throw new Error(
				`Expected one load of ${kernelUrl} across capture and restores, got ${kernelLoads.map(({ name }) => name)}`
			);

		const runs = [];
		for (const { value, body, restored, restoredMs } of restoredCases) {
			await globalThis.startVerificationStep(`compiling input ${value} in a fresh guest`);
			const start = performance.now();
			const fresh = await compileFreshCpp(options, body);
			const freshMs = Math.round(performance.now() - start);
			if (
				fresh !== restored ||
				!restored.includes('value:') ||
				!new RegExp('movl\\s+\\$' + value + ',\\s*%eax').test(restored)
			)
				throw new Error(`Unexpected assembly compiling input ${value}`);
			runs.push({ value, freshMs, restoredMs });
		}
		return {
			aonohako,
			snapshotBytes: compiler.snapshotBytes,
			kernelRequests: kernelLoads.length,
			kernelPath: new URL(kernelUrl).pathname,
			kernelEncodedBytes: kernelLoads[0].encodedBodySize,
			runs
		};
	}, settings);
	console.log(JSON.stringify({ chromium: browser.version(), ...result }, null, 2));
} catch (error) {
	if (timedOutStep)
		throw new Error(`Snapshot check timed out while ${timedOutStep}`, { cause: error });
	throw error;
} finally {
	clearTimeout(timer);
	await browser?.close();
	await server?.close();
	await rm(root, { recursive: true, force: true });
}
