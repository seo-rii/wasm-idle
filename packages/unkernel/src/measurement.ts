import type { DuranteMeasurement } from './types.js';

/** The four little-endian words in QEMU's shared report, read after the job exits. */
export function measurement(
	data: ArrayBuffer,
	mode: true | bigint,
	exitCode: number | null
): DuranteMeasurement {
	const unavailable = { backend: 'qemu', status: 'unavailable' } as const;
	if (exitCode === null || data.byteLength !== 32) return unavailable;
	const view = new DataView(data);
	const instructions = view.getBigUint64(0, true);
	const movsBytes = view.getBigUint64(8, true);
	const stosBytes = view.getBigUint64(16, true);
	const flags = view.getBigUint64(24, true);
	const work = instructions + movsBytes + stosBytes;
	const exceeded = mode !== true && work > mode;
	// A missing terminal marker, overflow or inconsistent stop is not a usable count.
	// A program can also exit 123 on its own.
	if (instructions === 0n || (exceeded ? flags !== 2n || exitCode !== 123 : flags !== 1n))
		return unavailable;
	return {
		backend: 'qemu',
		status: exceeded ? 'work_budget_exceeded' : 'complete',
		instructions,
		movsBytes,
		stosBytes,
		work
	};
}
