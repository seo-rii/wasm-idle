import { verifyRuntimeAssetIntegrity } from '@wasm-idle/core';
import { gunzipSync } from 'fflate';
import { bashPrivateProfile } from './bashPrivateProfile.js';
import type { PrivateBashImage } from './bashWorkerProtocol.js';

/** Verify both representations before executing the pinned inert JavaScript. */
export async function openPrivateBashImage(image: PrivateBashImage, maxAssetBytes: number) {
	const unpack = async (key: 'glue' | 'wasm') => {
		const receipt = bashPrivateProfile[key];
		const check = { asset: receipt.filename, expected: receipt, runtimeId: 'BASH' };
		if (receipt.uncompressedBytes > maxAssetBytes)
			throw new Error('GNU Bash exceeds the asset byte limit');
		await verifyRuntimeAssetIntegrity({ ...check, bytes: image[key] });
		const decoded = new Uint8Array(receipt.uncompressedBytes);
		gunzipSync(image[key], { out: decoded });
		await verifyRuntimeAssetIntegrity({ ...check, bytes: decoded, stage: 'uncompressed' });
		return decoded;
	};
	const [glue, binary] = await Promise.all([unpack('glue'), unpack('wasm')]);
	const url = URL.createObjectURL(new Blob([glue], { type: 'text/javascript' }));
	try {
		const factory = (await import(/* @vite-ignore */ url)).default as (options: object) => void;
		return { factory, binary };
	} finally {
		URL.revokeObjectURL(url);
	}
}
