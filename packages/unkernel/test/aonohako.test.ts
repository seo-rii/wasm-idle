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
			stackReserveMiB: 128,
			translationCacheMiB: undefined,
			allowProcesses: false,
			allowThreadSignals: false,
			fileSizeBytes: 128 << 20,
			stdinBytes: 64 << 20,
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
		{ stackReserveMiB: 0 },
		{ stackReserveMiB: 7 },
		{ stackReserveMiB: 129 },
		{ stackReserveMiB: 16.5 },
		{ stackReserveMiB: '32' },
		{ stackReserveMiB: null },
		{ translationCacheMiB: 0 },
		{ translationCacheMiB: 129 },
		{ translationCacheMiB: 1.5 },
		{ translationCacheMiB: '16' },
		{ translationCacheMiB: null },
		{ allowProcesses: 'false' },
		{ allowProcesses: 1 },
		{ allowProcesses: null },
		{ allowThreadSignals: 'false' },
		{ allowThreadSignals: 1 },
		{ allowThreadSignals: null },
		{ fileSizeBytes: -1 },
		{ fileSizeBytes: (1 << 30) + 1 },
		{ fileSizeBytes: 1.5 },
		{ fileSizeBytes: '512' },
		{ fileSizeBytes: null },
		{ stdinBytes: 0 },
		{ stdoutCaptureBytes: -1 },
		{ stdoutCaptureBytes: 1.5 },
		{ stdoutCaptureBytes: null },
		{ stdoutCaptureBytes: '0' },
		{ stdoutCaptureBytes: (8 << 20) + 1 },
		{ stdoutBytes: 0 },
		{ stderrBytes: -1 },
		{ stderrBytes: 0.5 },
		{ stderrBytes: null },
		{ stderrBytes: 64 * 1024 * 1024 + 1 }
	])('rejects %j', (options) => {
		expect(() => judgeJob(options as AonohakoOptions)).toThrow(TypeError);
	});

	it.each([8, 15, 16, 33, 128])('reserves %i MiB for the main stack', (stackReserveMiB) => {
		const job = judgeJob({ runId: 42, addressSpaceMiB: 512, stackReserveMiB })!;
		expect(job.addressSpaceMiB).toBe(512);
		expect(job.stackReserveMiB).toBe(stackReserveMiB);
		expect(judgeEmulatorArgs(job)).toEqual([
			'-s',
			String(stackReserveMiB << 20),
			'-deny-processes',
			'-deny-thread-signals',
			'/work/aonohako-run-42/box/Main'
		]);
	});

	it.each([1, 16, 128])('passes a %i MiB translation cache to QEMU', (translationCacheMiB) => {
		const job = judgeJob({
			runId: 42,
			addressSpaceMiB: 512,
			stackReserveMiB: 32,
			translationCacheMiB
		})!;
		expect(job.addressSpaceMiB).toBe(512);
		expect(judgeEmulatorArgs(job)).toEqual([
			'-s',
			String(32 << 20),
			'-tb-size',
			String(translationCacheMiB),
			'-deny-processes',
			'-deny-thread-signals',
			'/work/aonohako-run-42/box/Main'
		]);
	});

	it('can reserve a smaller stack without limiting address space or thread signals', () => {
		const job = judgeJob({ runId: 42, stackReserveMiB: 16, allowThreadSignals: true })!;
		expect(job.addressSpaceMiB).toBeUndefined();
		expect(judgeEmulatorArgs(job)).toEqual([
			'-s',
			'16777216',
			'-deny-processes',
			'/work/aonohako-run-42/box/Main'
		]);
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
			'-deny-processes',
			...flags,
			'/work/aonohako-run-42/box/Main'
		]);
	});

	it('allows child processes independently of thread signals', () => {
		const job = judgeJob({ runId: 42, allowProcesses: true })!;
		expect(judgeEmulatorArgs(job)).toEqual([
			'-s',
			'134217728',
			'-deny-thread-signals',
			'/work/aonohako-run-42/box/Main'
		]);
	});

	it('needs cross-origin isolation for several CPUs', () => {
		expect(() => judgeJob({ cpus: 2 })).toThrow('cross-origin isolation');
		vi.stubGlobal('crossOriginIsolated', true);
		expect(judgeJob({ cpus: 2 })?.cpus).toBe(2);
	});

	it.each([0, 1, (8 << 20) + 1, 1 << 30])(
		'applies a %i byte workspace limit to each file',
		(fileSizeBytes) => {
			expect(judgeJob({ fileSizeBytes })?.fileSizeBytes).toBe(fileSizeBytes || 128 << 20);
		}
	);

	it.each([0, 65536, 8 << 20])('keeps a %i byte stdout capture limit', (stdoutCaptureBytes) => {
		const job = judgeJob({ stdoutCaptureBytes, stdoutBytes: 16 << 20 })!;
		expect(job.stdoutCaptureBytes).toBe(stdoutCaptureBytes);
		expect(job.stdoutBytes).toBe(16 << 20);
	});

	it('limits stderr separately from the captured stdout prefix', () => {
		const limits = { stdoutBytes: 8, stdoutCaptureBytes: 0 };
		expect(judgeJob(limits)?.stderrBytes).toBe(8);
		expect(judgeJob({ ...limits, stderrBytes: 9 })?.stderrBytes).toBe(8);
		expect(judgeJob({ ...limits, stderrBytes: 5 })?.stderrBytes).toBe(5);
	});

	it('allows an empty stderr capture', () => {
		expect(judgeJob({ stderrBytes: 0 })?.stderrBytes).toBe(0);
	});

	it('accepts larger local stderr captures within the execution limit', () => {
		const stdoutBytes = 64 << 20;
		for (const stderrBytes of [8 << 20, (8 << 20) + 1, 64 << 20]) {
			expect(judgeJob({ stdoutBytes, stderrBytes })?.stderrBytes).toBe(stderrBytes);
		}
	});

	it('matches the proxy environment of offline Aonohako jobs', () => {
		const { environment } = judgeEnvironment('/work/aonohako-run-42');
		expect(environment).toMatchObject({
			http_proxy: '',
			https_proxy: '',
			HTTP_PROXY: '',
			HTTPS_PROXY: '',
			NO_PROXY: '*',
			no_proxy: '*'
		});
		expect(environment).not.toHaveProperty('ALL_PROXY');
		expect(environment).not.toHaveProperty('all_proxy');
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
