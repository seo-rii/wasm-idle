import { localeFiles, unkernelAssets } from './asset-lock.js';
import type { GuestFiles } from './protocol.js';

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

export async function loadGuestFiles(
	assetBaseUrl: string,
	signal?: AbortSignal
): Promise<GuestFiles> {
	const load = async ({ path, integrity }: { path: string; integrity: string }) => {
		const response = await requestAsset(new URL(path, assetBaseUrl).href, integrity, signal);
		return response.blob();
	};
	const [distro, emulator, launcher, locale] = await Promise.all([
		load(unkernelAssets.distro),
		load(unkernelAssets.emulator),
		load(unkernelAssets.launcher),
		Promise.all(
			Object.entries(localeFiles).map(async ([name, integrity]): Promise<[string, Blob]> => [
				`/C.utf8/${name}`,
				await load({ path: `C.utf8/${name}`, integrity })
			])
		)
	]);
	const sdkUrl = new URL(unkernelAssets.sdk.path, assetBaseUrl).href;
	return { sdkUrl, distro, emulator, launcher, locale: new Map(locale) };
}
