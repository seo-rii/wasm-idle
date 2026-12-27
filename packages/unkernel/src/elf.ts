import { assertStaticElf64ProgramHeaders } from '@wasm-idle/core';

const MiB = 1024 * 1024;

/** Reject anything but a static, non-PIE x86-64 Linux executable before it reaches the guest. */
export function assertProgram(elf: Uint8Array, judge: boolean) {
	// Aonohako's MaxBinaryFileBytes applies to the whole file, including non-loadable sections.
	const limitMiB = judge ? 32 : 64;
	if (!(elf instanceof Uint8Array) || elf.byteLength < 64 || elf.byteLength > limitMiB * MiB)
		throw new Error(`Expected an ELF executable of at most ${limitMiB} MiB.`);
	const view = new DataView(elf.buffer, elf.byteOffset, elf.byteLength);
	if (
		view.getUint32(0) !== 0x7f454c46 ||
		elf[4] !== 2 ||
		elf[5] !== 1 ||
		elf[6] !== 1 ||
		view.getUint16(16, true) !== 2 ||
		view.getUint16(18, true) !== 62 ||
		view.getUint32(20, true) !== 1 ||
		view.getUint16(52, true) !== 64
	)
		throw new Error('Expected a static x86-64 Linux ELF executable.');
	assertStaticElf64ProgramHeaders(view);
}
