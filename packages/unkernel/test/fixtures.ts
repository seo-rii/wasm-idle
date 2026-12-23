/** The smallest header that passes the executable check. Nothing in it can run. */
export function elfFixture() {
	const elf = new Uint8Array(64 + 56);
	const view = new DataView(elf.buffer);
	view.setUint32(0, 0x7f454c46);
	elf.set([2, 1, 1], 4);
	view.setUint16(16, 2, true); // ET_EXEC
	view.setUint16(18, 62, true); // EM_X86_64
	view.setUint32(20, 1, true);
	view.setBigUint64(24, 0x400000n, true); // entry
	view.setBigUint64(32, 64n, true); // program headers
	view.setUint16(52, 64, true);
	view.setUint16(54, 56, true);
	view.setUint16(56, 1, true);
	view.setUint32(64, 1, true); // PT_LOAD
	view.setUint32(68, 5, true);
	view.setBigUint64(80, 0x400000n, true);
	view.setBigUint64(96, 120n, true);
	view.setBigUint64(104, 120n, true);
	view.setBigUint64(112, 4096n, true);
	return elf;
}
