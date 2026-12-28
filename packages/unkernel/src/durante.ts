import type { GuestRunResult } from './protocol.js';
import type { DuranteMeasurement, UnkernelRunnerOptions, UnkernelRunResult } from './types.js';

/** Gzip-compressed differences against unkernelAssets.emulator, fetched only for Durante. */
export const duranteDelta = {
	path: 'durante.3ed6cb05.gz.bin',
	integrity: 'sha256-PtbLBfuus5PQ25oFQwKBOlnn8NxEQDzRJ7EllzoPWug=',
	emulatorBytes: 3597128,
	emulatorIntegrity: 'sha256-9TC780USFTVkVeDq+gPKLJjR1sgC/4+l5mIbbU4Hryw='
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

/** The four little-endian words in QEMU's shared report, read after the job exits. */
export function measurement(
	data: ArrayBuffer | undefined,
	mode: true | bigint,
	exitCode: number | null,
	signal: number | null = null
): DuranteMeasurement {
	const unavailable = { backend: 'qemu', status: 'unavailable' } as const;
	if (data?.byteLength !== 32) return unavailable;
	const view = new DataView(data);
	const instructions = view.getBigUint64(0, true);
	const movsBytes = view.getBigUint64(8, true);
	const stosBytes = view.getBigUint64(16, true);
	const flags = view.getBigUint64(24, true);
	const work = instructions + movsBytes + stosBytes;
	const exceeded = mode !== true && work > mode;
	// A child that exhausted the budget sends SIGKILL to the supervised parent.
	// Both this signal and exit 123 can also occur without a budget stop.
	const valid = exceeded
		? flags === 2n && (exitCode === 123 || signal === 9)
		: flags === 1n && exitCode !== null;
	if (!valid || instructions === 0n) return unavailable;
	return {
		backend: 'qemu',
		status: exceeded ? 'work_budget_exceeded' : 'complete',
		instructions,
		movsBytes,
		stosBytes,
		work
	};
}

export function measuredRun(
	{ report, ...run }: GuestRunResult,
	mode: true | bigint
): UnkernelRunResult {
	const durante = measurement(report, mode, run.exitCode, run.signal);
	if (durante.status === 'work_budget_exceeded')
		return { ...run, exitCode: 123, signal: null, durante };
	return { ...run, durante };
}
