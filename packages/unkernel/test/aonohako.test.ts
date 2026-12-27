import { afterEach, describe, expect, it, vi } from 'vitest';
import { judgeEmulatorArgs, judgeEnvironment, judgeJob } from '../src/aonohako.js';
import type { AonohakoOptions } from '../src/types.js';

afterEach(() => vi.unstubAllGlobals());

describe('judge jobs', () => {
	it('fills in the defaults of a batch job', () => {
		expect(judgeJob(undefined)).toBeUndefined();
		expect(judgeJob({ runId: 42 })).toEqual({
			root: '/work/aonohako-run-42',
			cpus: 1,
			addressSpaceMiB: undefined,
			allowThreadSignals: false,
			stdinBytes: 8 << 20,
			stdoutBytes: 8 << 20,
			stderrBytes: 1 << 20
		});
		expect(judgeJob({})?.root).toMatch(/^\/work\/aonohako-run-\d+$/);
	});

	it.each([
		null,
		[],
		{ env: {} },
		{ workRoot: '/work/../input' },
		{ runId: 2 ** 32 },
		{ cpus: 17 },
		{ addressSpaceMiB: 511 },
		{ allowThreadSignals: 'false' },
		{ allowThreadSignals: 1 },
		{ allowThreadSignals: null },
		{ stdinBytes: 0 },
		{ stderrBytes: 64 * 1024 * 1024 + 1 }
	])('rejects %j', (options) => {
		expect(() => judgeJob(options as AonohakoOptions)).toThrow(TypeError);
	});

	it.each([
		[undefined, ['-deny-thread-signals']],
		[false, ['-deny-thread-signals']],
		[true, []]
	] as const)('passes QEMU arguments for allowThreadSignals=%s', (allowThreadSignals, flags) => {
		const job = judgeJob({ runId: 42, allowThreadSignals })!;
		expect(judgeEmulatorArgs(job)).toEqual([
			'-s',
			'134217728',
			...flags,
			'/work/aonohako-run-42/box/Main'
		]);
	});

	it('needs cross-origin isolation for several CPUs', () => {
		expect(() => judgeJob({ cpus: 2 })).toThrow('cross-origin isolation');
		vi.stubGlobal('crossOriginIsolated', true);
		expect(judgeJob({ cpus: 2 })?.cpus).toBe(2);
	});

	it('keeps every writable path inside the job', () => {
		const { directories, environment } = judgeEnvironment('/tmp/aonohako-run-0');
		expect(new Set(directories).size).toBe(directories.length);
		for (const path of directories) expect(path).toMatch(/^\/tmp\/aonohako-run-0\/[^/]+$/);
		expect(environment).toMatchObject({
			ONLINE_JUDGE: '1',
			HOME: '/tmp/aonohako-run-0/.home',
			TMP: '/tmp/aonohako-run-0/.tmp'
		});
	});
});
