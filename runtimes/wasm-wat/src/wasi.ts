import { ConsoleStdout, Fd, WASI, wasi } from '@bjorn3/browser_wasi_shim';

class WatInput extends Fd {
	constructor(private readonly read: (length: number) => Uint8Array) {
		super();
	}
	override fd_read(size: number) {
		return { ret: wasi.ERRNO_SUCCESS, data: size ? this.read(size) : new Uint8Array(0) };
	}
	override fd_fdstat_get() {
		const fdstat = new wasi.Fdstat(wasi.FILETYPE_CHARACTER_DEVICE, 0);
		fdstat.fs_rights_base = BigInt(wasi.RIGHTS_FD_READ);
		return { ret: wasi.ERRNO_SUCCESS, fdstat };
	}
}

export function createWatWasi(
	args: readonly string[],
	read: (length: number) => Uint8Array,
	stdout: (bytes: Uint8Array) => void,
	stderr: (bytes: Uint8Array) => void
) {
	const host = new WASI(
		[...args],
		[],
		[new WatInput(read), new ConsoleStdout(stdout), new ConsoleStdout(stderr)]
	);
	// The shim writes encoded argv bytes but counts UTF-16 code units.
	const encoder = new TextEncoder();
	const argvSize = args.reduce((sum, arg) => sum + encoder.encode(arg).length + 1, 0);
	host.wasiImport.args_sizes_get = (argc: number, size: number) => {
		const memory = new DataView(host.inst.exports.memory.buffer);
		memory.setUint32(argc, args.length, true);
		memory.setUint32(size, argvSize, true);
		return 0;
	};
	return host;
}
