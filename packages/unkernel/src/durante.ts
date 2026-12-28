import type { UnkernelRunnerOptions } from './types.js';

/** Gzip-compressed differences against unkernelAssets.emulator, fetched only for Durante. */
export const duranteDelta = {
	path: 'durante.0511967b.gz.bin',
	integrity: 'sha256-BRGWe55+FPsZe4q2FF9BxsyVmcP7VMdSyu+tMoLLV+U=',
	emulatorBytes: 3597064,
	emulatorIntegrity: 'sha256-0dtpGFZBHr+pO34ibxVamVWJ60DLAoyLiU0SbWm67IM='
} as const;

export function meterMode(value: UnkernelRunnerOptions['durante']): true | bigint {
	if (value === true) return true;
	if (value && typeof value === 'object') {
		const n = value.workBudget;
		if (typeof n === 'bigint' && n >= 0n && n <= 0xffffffffffffffffn) return n;
		if (Number.isSafeInteger(n) && n >= 0) return BigInt(n);
	}
	throw new TypeError('durante must be a boolean or have an unsigned 64-bit workBudget.');
}

/** Reverse build.py's emulator_delta once per runner, before sharing the Blob with Workers. */
export async function meteredEmulator(base: Blob, delta: Blob): Promise<Blob> {
	const size = duranteDelta.emulatorBytes;
	const header = 4 * Math.ceil(size / 256);
	if (delta.size !== size + header) throw new Error('Invalid Durante emulator delta length.');
	const [original, patch] = await Promise.all([base.arrayBuffer(), delta.arrayBuffer()]);
	const source = new DataView(original);
	const view = new DataView(patch);
	// One signed displacement per block. Restore the relocated words in place.
	for (let start = 0; start < size; start += 256) {
		const offset = start + view.getInt32((start / 256) * 4, true);
		const n = Math.min(256, size - start);
		if (offset < 0 || offset + n > source.byteLength)
			throw new Error('Invalid Durante emulator offset.');
		for (let i = 0; i < n; i += 4) {
			const word = header + start + i;
			view.setUint32(
				word,
				source.getUint32(offset + i, true) + view.getUint32(word, true),
				true
			);
		}
	}
	const bytes = new Uint8Array(patch, header);
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	if (`sha256-${btoa(String.fromCharCode(...hash))}` !== duranteDelta.emulatorIntegrity)
		throw new Error('Durante emulator integrity check failed.');
	return new Blob([bytes]);
}
