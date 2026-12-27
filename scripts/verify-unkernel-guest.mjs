#!/usr/bin/env node
// Runs the programs in producers/unkernel-guest/check on this processor and in the guest, and
// compares what they print. The isolation and signal exit checks run only in the guest and
// have known answers. Run this script after a change to the emulator or to guest-run.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';

const [firstSeed = 1, seeds = 60] = process.argv.slice(2).map(Number);
assert(
	process.arch === 'x64' && Number.isInteger(firstSeed) && Number.isInteger(seeds),
	'Usage, on x86-64: node scripts/verify-unkernel-guest.mjs [FIRST_SEED [SEEDS]]'
);
const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = await mkdtemp(path.join(os.tmpdir(), 'unkernel-guest-check-'));

function compile(name) {
	const output = path.join(temporary, name);
	const source = path.join(root, 'producers/unkernel-guest/check', name + '.cpp');
	// The checked longjmp of glibc refuses to leave a signal handler on another stack.
	const flags = ['-std=c++20', '-O2', '-static', '-U_FORTIFY_SOURCE'];
	execFileSync(process.env.CXX ?? 'g++', [...flags, '-o', output, source], { stdio: 'inherit' });
	return output;
}

let server, browser;
try {
	const instructions = compile('instructions');
	const system = compile('system');
	const isolation = compile('isolation');
	const processes = compile('processes');
	const threadSignals = compile('thread-signals');
	const signalExit = compile('signal-exit');
	server = await createServer({
		configFile: path.join(root, 'examples/gcc-cross/vite.config.mjs'),
		mode: 'isolated', // Allows more than one guest CPU
		server: { port: 0 },
		logLevel: 'warn'
	});
	await server.listen();
	browser = await chromium.launch({
		executablePath: await resolveChromiumExecutable(process.env.WASM_IDLE_CHROMIUM_EXECUTABLE)
	});
	const { port } = server.httpServer.address();

	async function run(program, stdin, aonohako) {
		const page = await browser.newPage();
		await page.goto(`http://127.0.0.1:${port}/examples/gcc-cross/`);
		const result = await page.evaluate(
			async ({ elf, stdin, aonohako }) => {
				const { createUnkernelRunner } = await import('/packages/unkernel/src/index.ts');
				const runner = await createUnkernelRunner({ assetBaseUrl: '/unkernel/' });
				const options = { stdin, aonohako, timeoutMs: 300_000 };
				return runner.run(Uint8Array.fromBase64(elf), options);
			},
			{ elf: await readFile(program, 'base64'), stdin, aonohako }
		);
		await page.close();
		return result;
	}

	// After FLD1, a faulting MMX store can report TOP 0 on the host or leave
	// it at 7 as on the judge. Both stores must agree and preserve the tags.
	function mmxStores(top) {
		return `mmx movq store signal 11 top/tags ${top}/80\nmmx movd store signal 11 top/tags ${top}/80\n`;
	}

	async function check(program, stdin, aonohako, expected) {
		const options = { input: stdin, encoding: 'utf8', timeout: 60_000 };
		expected ??= execFileSync(program, options);
		const result = await run(program, stdin, aonohako);
		assert.equal(result.exitCode, 0, result.stderr);
		const cpus = aonohako?.cpus ?? 1;
		const lines = expected.split('\n').length - 1;
		if (program === system) {
			assert.ok(result.stdout.includes(mmxStores(7)), 'Expected the judge MMX store state');
			if (expected.includes(mmxStores(0))) {
				assert.equal(result.stdout, expected.replace(mmxStores(0), mmxStores(7)));
				console.log(
					`system, ${cpus} CPU: ${lines - 2} lines are the same, MMX store TOP is 0 on the host and 7 in the guest`
				);
				return;
			}
		}
		assert.equal(result.stdout, expected);
		console.log(`${path.basename(program)}, ${cpus} CPU: ${lines} lines are the same`);
	}
	/** Every run gets its own random numbers and ends on its own, whatever the program kills. */
	async function checkIsolation(aonohako, ...expected) {
		const page = await browser.newPage();
		await page.goto(`http://127.0.0.1:${port}/examples/gcc-cross/`);
		const results = await page.evaluate(
			async ({ elf, aonohako }) => {
				const { createUnkernelRunner } = await import('/packages/unkernel/src/index.ts');
				const runner = await createUnkernelRunner({ assetBaseUrl: '/unkernel/' });
				const program = await runner.load(Uint8Array.fromBase64(elf), { aonohako });
				const results = [];
				for (let i = 0; i < 3; i++) results.push(await program.run());
				return results;
			},
			{ elf: await readFile(isolation, 'base64'), aonohako }
		);
		const seeds = new Set();
		for (const { stdout, exitCode, stderr } of results) {
			const [seed, ...lines] = stdout.trimEnd().split('\n');
			seeds.add(seed);
			assert.deepEqual(lines, [
				'parent: Operation not permitted',
				...expected,
				'everyone: 0',
				'child: signal 9'
			]);
			assert.equal(exitCode, 7, stderr);
		}
		assert.equal(seeds.size, results.length, 'The runs share random numbers.');
		console.log(
			`isolation${aonohako ? ' in a job' : ''}: ${results.length} runs are independent`
		);
	}
	await Promise.all([
		checkIsolation(
			undefined,
			'user: 1000 1000 1000 1000, 6 groups',
			'root: -1',
			'directory: /home/user',
			'HOME=/home/user',
			'USER=user',
			'LOGNAME=user',
			'SHELL=/bin/sh',
			'PATH=/run/kw/bin:/home/user/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/kw/bin'
		),
		checkIsolation(
			// The isolation check needs a child to reap.
			{ runId: 7, allowProcesses: true },
			'user: 65532 65532 65532 65532, 2 groups',
			'root: -1',
			'directory: /work/aonohako-run-7/box',
			'HOME=/work/aonohako-run-7/.home',
			'PATH=/usr/local/go/bin:/usr/local/cargo/bin:/usr/local/bin:/usr/local/sbin:/usr/bin:/usr/sbin:/bin:/sbin'
		),
		check(instructions, `${firstSeed} ${seeds}\n`, { cpus: 1 }),
		// The native system check forks and sends SIGUSR1 to the calling thread.
		check(system, '', { cpus: 1, allowProcesses: true, allowThreadSignals: true }),
		check(system, '', { cpus: 2, allowProcesses: true, allowThreadSignals: true })
	]);
	await check(processes, '', undefined);
	await check(processes, '', {}, 'fork denied\nvfork denied\npthread joined\n');
	await check(processes, '', { allowProcesses: true });
	await check(threadSignals, '', undefined);
	await check(threadSignals, '', {}, 'tkill denied\nraise denied\npthread_sigqueue denied\n');
	await check(threadSignals, '', { allowThreadSignals: true });

	// Exactly fill stderr before the arithmetic fault. A diagnostic from the emulator
	// would tip the run over its limit even if the captured text stayed the same.
	const message = 'qemu: uncaught target signal 8 (Arithmetic exception) - core dumped\n';
	const result = await run(signalExit, '', { stderrBytes: Buffer.byteLength(message) });
	assert.equal(result.stdout, 'core 0 0\n');
	assert.equal(result.exitCode, null);
	assert.equal(result.signal, 8);
	assert.equal(result.stderr, message);
	assert.equal(result.stderrTruncated, false);
	console.log('signal-exit: SIGFPE preserves stderr at the job limit');
} finally {
	await browser?.close();
	await server?.close();
	await rm(temporary, { recursive: true, force: true });
}
