import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unkernelAssets } from '../src/asset-lock.js';
import { loadGuestFiles } from '../src/assets.js';
import { duranteDelta, measuredRun, measurement, meteredEmulator } from '../src/durante.js';
import { createUnkernelRunner } from '../src/runner.js';

const assetBaseUrl = 'https://example.org/guest/';
const deltaUrl = assetBaseUrl + duranteDelta.path;
const emulatorUrl = assetBaseUrl + unkernelAssets.emulator.path;
const prebuilt = new URL('../../../producers/unkernel-guest/prebuilt/', import.meta.url);
const integrity = (bytes: Uint8Array) =>
	`sha256-${createHash('sha256').update(bytes).digest('base64')}`;

afterEach(() => vi.unstubAllGlobals());

describe('optional Durante emulator', () => {
	it.each([undefined, false])('never requests the delta with durante=%s', async (durante) => {
		const fetch = vi.fn(async (url: string) => new Response(url));
		vi.stubGlobal('fetch', fetch);
		const files = await loadGuestFiles({ assetBaseUrl, durante });
		expect(await files.emulator.text()).toBe(emulatorUrl);
		expect(files.durante).toBeUndefined();
		expect(fetch.mock.calls.map(([url]) => url)).not.toContain(deltaUrl);
	});

	it('rebuilds the pinned ELF from the committed files even with a zero budget', async () => {
		const compressed = await readFile(new URL('qemu-x86_64.gz', prebuilt));
		const base = gunzipSync(compressed);
		const patch = await readFile(new URL('qemu-x86_64-durante.gz', prebuilt));
		expect(patch.length).toBeLessThan(compressed.length / 10);
		expect(integrity(base)).toBe(unkernelAssets.emulator.integrity);
		expect(integrity(patch)).toBe(duranteDelta.integrity);
		const fetch = vi.fn(
			async (url: string) =>
				new Response(url === emulatorUrl ? base : url === deltaUrl ? patch : '')
		);
		vi.stubGlobal('fetch', fetch);
		const signal = new AbortController().signal;
		const files = await loadGuestFiles({ assetBaseUrl, durante: { workBudget: 0 }, signal });
		expect(files.durante).toBe(0n);
		for (const asset of [unkernelAssets.emulator, duranteDelta]) {
			const url = assetBaseUrl + asset.path;
			expect(fetch).toHaveBeenCalledWith(url, { integrity: asset.integrity, signal });
			expect(fetch.mock.calls.filter(([input]) => input === url)).toHaveLength(1);
		}
		expect(files.emulator.size).toBe(duranteDelta.emulatorBytes);
		expect(integrity(new Uint8Array(await files.emulator.arrayBuffer()))).toBe(
			duranteDelta.emulatorIntegrity
		);
	});

	it('refuses a missing metering asset instead of silently running unmetered', async () => {
		vi.stubGlobal(
			'fetch',
			async (url: string) => new Response('', { status: url === deltaUrl ? 404 : 200 })
		);
		await expect(loadGuestFiles({ assetBaseUrl, durante: true })).rejects.toThrow('HTTP 404');
	});

	it('checks offsets, length and final digest even after decompression', async () => {
		const bytes = gunzipSync(await readFile(new URL('qemu-x86_64-durante.gz', prebuilt)));
		const base = new Blob([gunzipSync(await readFile(new URL('qemu-x86_64.gz', prebuilt)))]);
		await expect(meteredEmulator(base, new Blob([bytes.subarray(1)]))).rejects.toThrow(
			'length'
		);
		bytes[bytes.length - 1] ^= 1;
		await expect(meteredEmulator(base, new Blob([bytes]))).rejects.toThrow('integrity');
		bytes.writeUInt32LE(0xffffffff, 0);
		await expect(meteredEmulator(base, new Blob([bytes]))).rejects.toThrow('offset');
	});

	it.each([
		null,
		'false',
		0,
		{},
		{ workBudget: -1n },
		{ workBudget: 1n << 64n },
		{ workBudget: 1.5 },
		{ workBudget: 2 ** 53 },
		{ workBudget: '0' }
	])('rejects invalid option %s before starting a download', async (value) => {
		vi.stubGlobal('fetch', vi.fn());
		await expect(
			createUnkernelRunner({ assetBaseUrl, durante: value as never })
		).rejects.toThrow('durante');
		expect(fetch).not.toHaveBeenCalled();
	});
});

function words(instructions: bigint, movs: bigint, stos: bigint, status: bigint) {
	const buffer = new ArrayBuffer(32);
	const view = new DataView(buffer);
	for (const [index, n] of [instructions, movs, stos, status].entries())
		view.setBigUint64(index * 8, n, true);
	return buffer;
}

describe('Durante v1 work', () => {
	it('sums exact counters even when the total exceeds uint64', () => {
		const max = (1n << 64n) - 1n;
		expect(measurement(words(max, 2n, 3n, 1n), true, 0)).toEqual({
			backend: 'qemu',
			status: 'complete',
			instructions: max,
			movsBytes: 2n,
			stosBytes: 3n,
			work: max + 5n
		});
	});

	it('distinguishes an application exit at equality from a budget stop', () => {
		expect(measurement(words(3n, 4n, 5n, 1n), 12n, 123).status).toBe('complete');
		expect(measurement(words(3n, 4n, 5n, 2n), 11n, 123).status).toBe('work_budget_exceeded');
	});

	it('translates a child budget stop only for a matching report and signal', () => {
		const killed = { exitCode: null, signal: 9, stdout: 'prefix', stderr: '' };
		const report = words(7n, 0n, 0n, 2n);
		const stop = measuredRun({ ...killed, report }, 6n);
		expect(stop).toMatchObject({
			exitCode: 123,
			signal: null,
			stdout: 'prefix',
			durante: { status: 'work_budget_exceeded', work: 7n }
		});
		expect(stop).not.toHaveProperty('report');
		for (const result of [
			measuredRun(killed, 6n),
			measuredRun({ ...killed, report: words(7n, 0n, 0n, 1n) }, 6n),
			measuredRun({ ...killed, report }, 7n),
			measuredRun({ ...killed, report }, true)
		])
			expect(result).toEqual({
				...killed,
				durante: { backend: 'qemu', status: 'unavailable' }
			});
		expect(measuredRun({ ...killed, report, signal: 11 }, 6n).signal).toBe(11);
	});

	it('withholds partial, overflowing, signaled and inconsistent measurements', () => {
		for (const result of [
			measurement(new ArrayBuffer(31), true, 0),
			measurement(new ArrayBuffer(33), true, 0),
			measurement(words(7n, 0n, 0n, 0n), true, 0),
			measurement(words(7n, 0n, 0n, 5n), true, 0),
			measurement(words(7n, 0n, 0n, 1n), true, null),
			measurement(words(7n, 0n, 0n, 2n), true, 123),
			measurement(words(7n, 0n, 0n, 1n), 6n, 0),
			measurement(words(7n, 0n, 0n, 2n), 7n, 123),
			measurement(words(7n, 0n, 0n, 2n), 6n, 0)
		])
			expect(result).toEqual({ backend: 'qemu', status: 'unavailable' });
	});
});
