#!/usr/bin/env node
// Runs the programs in producers/unkernel-guest/check on this processor and in the guest, and
// compares what they print. The isolation and signal exit checks run only in the guest and
// have known answers. Run this script after a change to the emulator or to guest-run.
// Use --durante to run only the metering checks after prepare-unkernel-assets.mjs --durante.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { resolveChromiumExecutable } from './rust-browser-probe-lib.mjs';

const args = process.argv.slice(2);
const durante = args.length === 1 && args[0] === '--durante';
const [firstSeed = 1, seeds = 60] = durante ? [] : args.map(Number);
assert(
	process.arch === 'x64' &&
		args.length <= 2 &&
		Number.isInteger(firstSeed) &&
		Number.isInteger(seeds),
	'Usage, on x86-64: node scripts/verify-unkernel-guest.mjs [--durante | FIRST_SEED [SEEDS]]'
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

async function checkGuest(browser, url) {
	const instructions = compile('instructions');
	const system = compile('system');
	const isolation = compile('isolation');
	const processes = compile('processes');
	const threadSignals = compile('thread-signals');
	const signalExit = compile('signal-exit');

	async function run(program, stdin, aonohako) {
		const page = await browser.newPage();
		await page.goto(url);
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
		await page.goto(url);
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
			'user: 1000 1000 1000 1000, groups=6',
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
			'user: 65532 65532 65532 65532, groups=1',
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
}

async function checkDurante(browser, url) {
	const source = path.join(root, 'producers/unkernel-guest/check/durante.S');
	async function assemble(entry) {
		const output = path.join(temporary, entry);
		const flags = ['-nostdlib', '-static', '-no-pie', `-Wl,-e,${entry}`];
		execFileSync(process.env.CC ?? 'cc', [...flags, '-o', output, source], {
			stdio: 'inherit'
		});
		return readFile(output, 'base64');
	}
	const main = await assemble('_start');

	// A fresh context per runner keeps the asset checks independent of the browser cache.
	async function run(options, aonohako, stdin, inputs = [], elf = main, timeoutMs) {
		const page = await browser.newPage();
		const assets = [];
		page.on('request', (request) => {
			const { pathname } = new URL(request.url());
			if (pathname.startsWith('/unkernel/') || pathname.endsWith('/durante.ts'))
				assets.push(pathname);
		});
		await page.goto(url);
		const results = await page.evaluate(
			async ({ elf, options, aonohako, stdin, inputs, timeoutMs }) => {
				const { createUnkernelRunner } = await import('/packages/unkernel/src/index.ts');
				const runner = await createUnkernelRunner({
					assetBaseUrl: '/unkernel/',
					...options
				});
				const bytes = Uint8Array.fromBase64(elf);
				const runs = [];
				if (inputs.length) {
					const program = await runner.load(bytes, { aonohako });
					for (const input of inputs) runs.push(await program.run({ stdin: input }));
					program.dispose();
				}
				const once = await runner.run(bytes, { aonohako, stdin, timeoutMs });
				runner.dispose();
				return { runs, once };
			},
			{ elf, options, aonohako, stdin, inputs, timeoutMs }
		);
		await page.close();
		assert.equal(
			assets.filter((name) => name.startsWith('/unkernel/durante.')).length,
			Number(!!options.durante),
			assets.join('\n')
		);
		assert.equal(
			assets.filter((name) => name.endsWith('/durante.ts')).length,
			Number(!!options.durante)
		);
		assert.equal(assets.filter((name) => name.includes('qemu-x86_64.')).length, 1);
		return results;
	}

	function checkOutput(result, stdin) {
		assert.equal(result.exitCode, stdin ? 0 : 123, result.stderr);
		assert.equal(result.signal, null);
		assert.equal(result.stdout, stdin);
		assert.equal(result.stderr, '');
	}

	function checkComplete(result, stdin) {
		checkOutput(result, stdin);
		assert(!('report' in result));
		const bytes = Buffer.from(stdin);
		const n = BigInt(bytes.length);
		assert.equal(result.durante?.status, 'complete');
		const { work, ...counts } = result.durante;
		assert.equal(work, counts.instructions + counts.movsBytes + counts.stosBytes);
		assert.deepEqual(counts, {
			backend: 'qemu',
			status: 'complete',
			// Startup, one read per byte plus EOF, echo loop, exit.
			instructions: 10n + 6n * (n + 1n) + 12n * n + 3n,
			movsBytes: 3n * 8n + 16n * n,
			stosBytes: 17n * 8n + bytes.reduce((sum, byte) => sum + BigInt(byte), 0n)
		});
	}

	function checkExceeded(result, budget) {
		assert.equal(result.exitCode, 123, result.stderr);
		assert.equal(result.signal, null);
		assert.equal(result.durante?.status, 'work_budget_exceeded');
		assert.equal(result.durante.backend, 'qemu');
		for (const key of ['instructions', 'movsBytes', 'stosBytes', 'work']) {
			assert.equal(typeof result.durante[key], 'bigint', key);
			assert(result.durante[key] >= 0n, key);
		}
		assert(result.durante.instructions > 0n);
		assert.equal(
			result.durante.work,
			result.durante.instructions + result.durante.movsBytes + result.durante.stosBytes
		);
		assert(result.durante.work > budget);
	}

	const short = 'A';
	const longer = '\0\nBC'; // Zero, short and long REP STOSB at the same instruction.
	const inputs = [short, longer, short, ''];
	let baseline;
	for (const aonohako of [undefined, {}]) {
		const off = await run(aonohako ? { durante: false } : {}, aonohako, short);
		checkOutput(off.once, short);
		assert(!('durante' in off.once));

		const { runs, once } = await run({ durante: true }, aonohako, short, inputs);
		for (const [i, result] of runs.entries()) checkComplete(result, inputs[i]);
		checkComplete(once, short);
		baseline ??= runs[0].durante;
		assert.deepEqual(runs[0].durante, baseline);
		assert(runs[1].durante.work > baseline.work);
		assert.deepEqual(runs[2].durante, baseline);
		assert(runs[3].durante.work < baseline.work);
		assert.deepEqual(once.durante, baseline);
		console.log(
			`durante${aonohako ? ' in a job' : ''}: off, cold, warm and one-shot runs agree`
		);
	}

	// Replay the same input at its measured work and one unit below it. The longer
	// run crosses the limit in a snapshot that must still be usable afterwards.
	const { work } = baseline;
	const exact = await run({ durante: { workBudget: work } }, {}, short, [short, longer, short]);
	for (const result of [exact.runs[0], exact.runs[2], exact.once]) {
		checkComplete(result, short);
		assert.deepEqual(result.durante, baseline);
	}
	checkExceeded(exact.runs[1], work);
	const below = await run({ durante: { workBudget: work - 1n } }, undefined, short);
	checkExceeded(below.once, work - 1n);
	assert.equal(below.once.stdout, short);
	assert.deepEqual(below.once.durante, { ...baseline, status: 'work_budget_exceeded' });

	const early = await run({ durante: { workBudget: 0n } }, {}, short, [short, longer]);
	for (const result of [...early.runs, early.once]) {
		checkExceeded(result, 0n);
		assert.equal(result.stdout, '');
		assert(result.durante.instructions <= 14n); // The first read is instruction 14.
		assert.deepEqual(result.durante, early.once.durante);
	}
	console.log('durante: equal budget, over budget, and startup before stdin');

	const limited = { cpus: 2, fileSizeBytes: 1, stdoutBytes: 1, stderrBytes: 0 };
	const smp = await run({ durante: true }, limited, short, [short, short]);
	for (const result of [...smp.runs, smp.once]) checkComplete(result, short);
	const loop = await run({ durante: { workBudget: 1000 } }, {}, '', [], await assemble('spin'));
	checkExceeded(loop.once, 1000n);
	assert.equal(loop.once.durante.work, 1001n);
	const fault = await run({ durante: true }, {}, '', [], await assemble('trap'));
	assert.equal(fault.once.signal, 4);
	assert.deepEqual(fault.once.durante, { backend: 'qemu', status: 'unavailable' });
	const rep = await run({ durante: true }, {}, '', [], await assemble('repeat'));
	assert.equal(rep.once.exitCode, 0);
	assert.deepEqual(rep.once.durante, {
		backend: 'qemu',
		status: 'complete',
		instructions: 12n,
		movsBytes: 0n,
		stosBytes: 131074n + 3n * 2n,
		work: 131092n
	});
	console.log('durante: SMP with output limits, tight loop, signal and REP continuation');

	// Give the parent time to enter pause(). Only the child keeps charging work.
	const forkSpin = await assemble('fork_spin');
	const workBudget = 100_000n;
	for (const aonohako of [undefined, { allowProcesses: true }]) {
		const { once } = await run({ durante: { workBudget } }, aonohako, '', [], forkSpin, 10_000);
		checkExceeded(once, workBudget);
	}
	const killed = await run({ durante: { workBudget } }, {}, '', [], await assemble('self_kill'));
	assert.equal(killed.once.signal, 9);
	assert.equal(killed.once.exitCode, null);
	assert.deepEqual(killed.once.durante, { backend: 'qemu', status: 'unavailable' });
	console.log('durante: child budget overrun stops the paused parent in both modes');
}

let server, browser;
try {
	server = await createServer({
		configFile: path.join(root, 'examples/gcc-cross/vite.config.mjs'),
		mode: 'isolated', // Allows more than one guest CPU
		// The producer's extracted QEMU sources can be in the project's cache.
		server: { port: 0, watch: null },
		logLevel: 'warn'
	});
	await server.listen();
	browser = await chromium.launch({
		executablePath: await resolveChromiumExecutable(process.env.WASM_IDLE_CHROMIUM_EXECUTABLE)
	});
	const { port } = server.httpServer.address();
	const url = `http://127.0.0.1:${port}/examples/gcc-cross/`;
	if (durante) await checkDurante(browser, url);
	else await checkGuest(browser, url);
} finally {
	await browser?.close();
	await server?.close();
	await rm(temporary, { recursive: true, force: true });
}
