import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localeFiles, zoneinfo } from '../src/asset-lock.js';
import { loadGuestFiles } from '../src/assets.js';

const assetBaseUrl = 'https://example.org/guest/';
const zoneUrl = assetBaseUrl + zoneinfo.path;

afterEach(() => vi.unstubAllGlobals());

describe('optional guest files', () => {
	it('needs only the original distro, emulator, launcher and locale by default', async () => {
		const fetch = vi.fn(async () => new Response(''));
		vi.stubGlobal('fetch', fetch);
		const files = await loadGuestFiles({ assetBaseUrl });
		expect(files.zoneinfo).toBeUndefined();
		expect(fetch).toHaveBeenCalledTimes(3 + Object.keys(localeFiles).length);
	});

	it('fetches the pinned time zones once and decompresses them before preparing Workers', async () => {
		const tar = new Uint8Array(1024);
		const fetch = vi.fn(
			async (url: string) => new Response(url === zoneUrl ? gzipSync(tar) : '')
		);
		vi.stubGlobal('fetch', fetch);
		const signal = new AbortController().signal;
		const files = await loadGuestFiles({ assetBaseUrl, timeZones: true, signal });
		expect(fetch).toHaveBeenCalledWith(zoneUrl, { integrity: zoneinfo.integrity, signal });
		expect(fetch.mock.calls.filter(([url]) => url === zoneUrl)).toHaveLength(1);
		expect(new Uint8Array(await files.zoneinfo!.arrayBuffer())).toEqual(tar);
	});

	it('fails startup if the requested archive is missing', async () => {
		vi.stubGlobal(
			'fetch',
			async (url: string) => new Response('', { status: url === zoneUrl ? 404 : 200 })
		);
		await expect(loadGuestFiles({ assetBaseUrl, timeZones: true })).rejects.toThrow('HTTP 404');
	});

	it('rejects an invalid compressed archive', async () => {
		vi.stubGlobal('fetch', async () => new Response('bad gzip'));
		await expect(loadGuestFiles({ assetBaseUrl, timeZones: true })).rejects.toThrow();
	});
});
