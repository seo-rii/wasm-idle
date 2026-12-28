import { gconv, localeFiles, unkernelAssets, zoneinfo } from './asset-lock.js';
import type { GuestFiles } from './protocol.js';
import type { UnkernelRunnerOptions } from './types.js';

/** The browser rejects a file that differs from the one this version was built for. */
export async function requestAsset(url: string, integrity: string, signal?: AbortSignal) {
	let response;
	try {
		response = await fetch(url, { integrity, signal });
	} catch (error) {
		signal?.throwIfAborted();
		throw new Error(
			`Could not load ${url}, or it does not match this version of @wasm-idle/unkernel.`,
			{ cause: error }
		);
	}
	if (!response.ok) throw new Error(`Could not load ${url} (HTTP ${response.status}).`);
	return response;
}

export async function loadGuestFiles({
	assetBaseUrl,
	signal,
	timeZones,
	iconv,
	durante
}: UnkernelRunnerOptions): Promise<GuestFiles> {
	const meter =
		durante === undefined || durante === false ? undefined : await import('./durante.js');
	const mode = meter?.meterMode(durante);
	const load = async ({ path, integrity }: { path: string; integrity: string }) => {
		const response = await requestAsset(new URL(path, assetBaseUrl).href, integrity, signal);
		return response.blob();
	};
	const loadArchive = async (asset: { path: string; integrity: string }) => {
		const archive = await load(asset);
		const stream = archive.stream().pipeThrough(new DecompressionStream('gzip'), { signal });
		return new Response(stream).blob();
	};
	const [distro, emulator, launcher, locale, zones, modules, delta] = await Promise.all([
		load(unkernelAssets.distro),
		load(unkernelAssets.emulator),
		load(unkernelAssets.launcher),
		Promise.all(
			Object.entries(localeFiles).map(async ([name, integrity]): Promise<[string, Blob]> => [
				`/C.utf8/${name}`,
				await load({ path: `C.utf8/${name}`, integrity })
			])
		),
		timeZones ? loadArchive(zoneinfo) : undefined,
		iconv ? loadArchive(gconv) : undefined,
		meter ? loadArchive(meter.duranteDelta) : undefined
	]);
	const sdkUrl = new URL(unkernelAssets.sdk.path, assetBaseUrl).href;
	return {
		sdkUrl,
		distro,
		emulator: meter && delta ? await meter.meteredEmulator(emulator, delta) : emulator,
		durante: mode,
		launcher,
		locale: new Map(locale),
		zoneinfo: zones,
		gconv: modules
	};
}
