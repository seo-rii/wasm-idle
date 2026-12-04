import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Directory, File, OpenDirectory, PreopenDirectory, WASI, wasi } from '@bjorn3/browser_wasi_shim';
import { createCrossClangCompiler, parseCrossClangManifest, type CrossClangEmit } from '../src/cross-clang.js';

const encoder = new TextEncoder();
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function unsigned(value: number): number[] {
	const result: number[] = [];
	do { const byte = value & 127; value >>>= 7; result.push(byte | (value ? 128 : 0)); } while (value);
	return result;
}
function signed(value: number): number[] {
	const result: number[] = [];
	for (;;) {
		const byte = value & 127; value >>= 7;
		const done = value === 0 && !(byte & 64) || value === -1 && Boolean(byte & 64);
		result.push(byte | (done ? 0 : 128)); if (done) return result;
	}
}
const name = (value: string) => { const bytes = [...encoder.encode(value)]; return [...unsigned(bytes.length), ...bytes]; };
const section = (id: number, bytes: number[]) => [id, ...unsigned(bytes.length), ...bytes];
const constant = (value: number) => [0x41, ...signed(value)];
const call = (index: number) => [0x10, ...unsigned(index)];
const store = (address: number, value: number) => [...constant(address), ...constant(value), 0x36, 2, 0];
const load = (address: number) => [...constant(address), 0x28, 2, 0];
function elf(type = 2, machine = 62) {
	// The executable maps its ELF headers and a Linux exit(0) instruction sequence.
	const code = [0xb8, 60, 0, 0, 0, 0x31, 0xff, 0x0f, 0x05];
	const bytes = new Uint8Array(type === 2 ? 120 + code.length : 64), view = new DataView(bytes.buffer);
	bytes.set([0x7f, 69, 76, 70, 2, 1, 1]);
	view.setUint16(16, type, true); view.setUint16(18, machine, true);
	view.setUint32(20, 1, true); view.setUint16(52, 64, true);
	if (type === 2) {
		view.setBigUint64(24, 0x400078n, true);
		view.setBigUint64(32, 64n, true);
		view.setUint16(54, 56, true); view.setUint16(56, 1, true);
		view.setUint32(64, 1, true); view.setUint32(68, 5, true);
		view.setBigUint64(80, 0x400000n, true); view.setBigUint64(88, 0x400000n, true);
		view.setBigUint64(96, BigInt(bytes.length), true); view.setBigUint64(104, BigInt(bytes.length), true);
		view.setBigUint64(112, 0x1000n, true);
		bytes.set(code, 120);
	}
	return bytes;
}

/** A WASI host-contract fixture, not a compiler: reads stdin-like source data and writes fixed bytes. */
function tool(output = elf(), fileName = 'program.elf', noOutput = false): Uint8Array {
	const sourcePath = 'workspace/main.cpp', outputPath = `workspace/${fileName}`;
	const data = new Uint8Array(1024);
	data.set(encoder.encode(sourcePath), 256); data.set(encoder.encode(outputPath), 320);
	data.set(output, 512); data.set(encoder.encode('compiler stdout\n'), 768);
	const pathOpen = (ptr: number, len: number, flags: number, rights: number) => [
		...constant(3), ...constant(0), ...constant(ptr), ...constant(len), ...constant(flags),
		0x42, ...signed(rights), 0x42, 0, ...constant(0), ...constant(64), ...call(0), 0x1a
	];
	const write = (fd: number | null, ptr: number, len: number) => [
		...store(80, ptr), ...store(84, len), ...(fd === null ? load(64) : constant(fd)),
		...constant(80), ...constant(1), ...constant(96), ...call(2), 0x1a
	];
	const body = [0,
		...constant(128), ...constant(64), ...call(4), 0x1a,
		// Actual WASI libc's access(X_OK) needs preopen PATH_OPEN and inherited
		// FD_READ rights. The shim's zero defaults hide the pinned linker.
		...constant(3), ...constant(128), ...call(5), 0x1a,
		...load(136), ...constant(8192), 0x71, 0x45, 0x04, 0x40,
		...constant(126), ...call(3), 0x0b,
		...load(144), ...constant(2), 0x71, 0x45, 0x04, 0x40,
		...constant(126), ...call(3), 0x0b,
		...pathOpen(256, sourcePath.length, 0, 2),
		...store(80, 128), ...store(84, 1), ...load(64), ...constant(80), ...constant(1), ...constant(96), ...call(1), 0x1a,
		...constant(128), 0x2d, 0, 0, ...constant(33), 0x46, 0x04, 0x40,
		...constant(9), ...call(3), 0x0b,
		...write(1, 768, 16),
		...(noOutput ? [] : [...pathOpen(320, outputPath.length, 9, 64), ...write(null, 512, output.length)]),
		0x0b
	];
	return Uint8Array.from([
		0, 97, 115, 109, 1, 0, 0, 0,
		...section(1, [5,
			0x60, 9, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0x7e, 0x7e, 0x7f, 0x7f, 1, 0x7f,
			0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f,
			0x60, 1, 0x7f, 0,
			0x60, 2, 0x7f, 0x7f, 1, 0x7f,
			0x60, 0, 0]),
		...section(2, [6,
			...name('wasi_snapshot_preview1'), ...name('path_open'), 0, 0,
			...name('wasi_snapshot_preview1'), ...name('fd_read'), 0, 1,
			...name('wasi_snapshot_preview1'), ...name('fd_write'), 0, 1,
			...name('wasi_snapshot_preview1'), ...name('proc_exit'), 0, 2,
			...name('wasm_idle_process_v1'), ...name('initial_cwd'), 0, 3,
			...name('wasi_snapshot_preview1'), ...name('fd_fdstat_get'), 0, 3]),
		...section(3, [1, 4]), ...section(5, [1, 1, 1, 2]),
		...section(7, [2, ...name('memory'), 2, 0, ...name('_start'), 0, 6]),
		...section(10, [1, ...unsigned(body.length), ...body]),
		...section(11, [1, 0, ...constant(0), 0x0b, ...unsigned(data.length), ...data])
	]);
}
function tar(paths: string | readonly string[] = 'usr/include/stdio.h', fileSize = 1) {
	const entries = typeof paths === 'string' ? [paths] : paths;
	const entrySize = 512 + Math.ceil(fileSize / 512) * 512;
	const archive = new Uint8Array(entries.length * entrySize + 1024);
	for (const [index, path] of entries.entries()) {
		const bytes = archive.subarray(index * entrySize, (index + 1) * entrySize);
		bytes.set(encoder.encode(path));
		for (const offset of [100, 108, 116]) bytes.set(encoder.encode('0000000\0'), offset);
		bytes.set(encoder.encode('00000000000\0'), 136);
		bytes.set(encoder.encode(fileSize.toString(8).padStart(11, '0') + '\0'), 124);
		bytes[156] = 48; bytes.set(encoder.encode('ustar\0'), 257); bytes.fill(10 + index, 512, 512 + fileSize);
		bytes.fill(32, 148, 156);
		const checksum = bytes.subarray(0, 512).reduce((sum, value) => sum + value, 0);
		bytes.set(encoder.encode(`${checksum.toString(8).padStart(6, '0')}\0 `), 148);
	}
	return archive;
}
function bundle(options: { output?: Uint8Array; fileName?: string; archivePath?: string | readonly string[]; fileSize?: number; noOutput?: boolean } = {}) {
	const assets = { clang: tool(options.output, options.fileName, options.noOutput), lld: tool(), sysroot: tar(options.archivePath, options.fileSize) };
	const manifest = {
		schemaVersion: 1, kind: 'clang-x86_64-linux-gnu', host: 'wasm32-wasip1', target: 'x86_64-unknown-linux-gnu',
		sysrootPath: '/sysroot', gccToolchain: '/sysroot/usr', resourceDir: '/sysroot/lib/clang/22', compilerPath: '/bin/clang', linkerPath: '/bin/ld.lld', cpuProfiles: ['x86-64', 'x86-64-v3'],
		assets: Object.fromEntries(Object.entries(assets).map(([key, bytes]) => [key, { path: `${key}.${key === 'sysroot' ? 'tar' : 'wasm'}`, sha256: hash(bytes), bytes: bytes.length }])),
		gnu: { gccVersion: '14', glibcVersion: '2.40', distribution: 'fixture', source: 'https://example.test/source', licenses: ['GPL-3.0-with-GCC-exception', 'LGPL-2.1'] },
		qualification: { status: 'unverified' }
	};
	const manifestBytes = encoder.encode(JSON.stringify(manifest));
	const files = new Map<string, Uint8Array>([['cross-toolchain.v1.json', manifestBytes], ...Object.entries(assets).map(([key, bytes]): [string, Uint8Array] => [manifest.assets[key].path, bytes])]);
	const fetchImpl = vi.fn(async (url: string | URL | Request) => {
		const bytes = files.get(new URL(String(url)).pathname.split('/').at(-1)!);
		return bytes ? new Response(Uint8Array.from(bytes)) : new Response(null, { status: 404 });
	}) as unknown as typeof fetch;
	return { manifest, files, fetchImpl, options: { manifestUrl: 'https://example.test/cross/cross-toolchain.v1.json', manifestSha256: hash(manifestBytes), fetchImpl } };
}

afterEach(() => vi.restoreAllMocks());

describe('compile-only x86-64 Clang host', () => {
	it.skipIf(!process.env.WASM_IDLE_CLANG_HOST_FIXTURE_DIR).each([false, true])('actual pinned Clang reaches its backend with resolved compiler path=%s', async resolveCompilerPath => {
		// This older real compiler has the qualified exec/cwd ABI but only a Wasm
		// backend. It proves host admission/driver discovery, not x86 codegen.
		if (resolveCompilerPath) {
			// The memory filesystem has no symlinks. EINVAL lets WASI libc's
			// realpath resolve /bin/clang; the shim's default ENOSYS otherwise
			// makes LLVM emit an empty self path and masks the resolved-path case.
			vi.spyOn(PreopenDirectory.prototype, 'path_readlink').mockReturnValue({ ret: wasi.ERRNO_INVAL, data: null });
		}
		const launchedArgv: string[][] = [], start = WASI.prototype.start;
		vi.spyOn(WASI.prototype, 'start').mockImplementation(function (this: WASI, instance) {
			launchedArgv.push([...this.args]);
			return start.call(this, instance);
		});
		// The driver recognizes an explicit GCC installation from its crtbegin.o.
		const fixture = bundle({ archivePath: 'usr/lib/gcc/x86_64-linux-gnu/14/crtbegin.o' });
		const directory = process.env.WASM_IDLE_CLANG_HOST_FIXTURE_DIR!;
		for (const [name, sha256] of [
			['clang', 'e0b548b70e13ad9620c1f47a1ef3f552b74cea586866ef1d8dcc0558c87f50e3'],
			['lld', '3da2fc3d37702d3d56bce834672912334e36d245efaf97fbdda7e4b5e810134a']
		] as const) {
			const bytes = new Uint8Array(await readFile(path.join(directory, `${name}.wasm`)));
			expect(hash(bytes)).toBe(sha256);
			fixture.files.set(`${name}.wasm`, bytes);
			fixture.manifest.assets[name] = { path: `${name}.wasm`, sha256, bytes: bytes.length };
		}
		const manifestBytes = encoder.encode(JSON.stringify(fixture.manifest));
		fixture.files.set('cross-toolchain.v1.json', manifestBytes);
		const compiler = await createCrossClangCompiler({ ...fixture.options, manifestSha256: hash(manifestBytes) });
		try {
			const result = compiler.compile({ language: 'c', code: 'int main(void) { return 0; }' });
			expect(result.exitCode).not.toBe(0);
			expect(result.artifact).toBeUndefined();
			expect(result.stderr).not.toContain('invalid linker name');
			expect(result.stderr).not.toContain("unknown argument: '-cc1'");
			expect(result.stderr).toContain('No available targets are compatible with triple');
			expect(launchedArgv[1]?.slice(0, resolveCompilerPath ? 2 : 3)).toEqual(resolveCompilerPath ? ['/bin/clang', '-cc1'] : ['', 'clang', '-cc1']);
		} finally { compiler.dispose(); }
	}, 30_000);

	it('pins all inputs, runs WASI file I/O, captures diagnostics, and returns ELF without compiling it as Wasm', async () => {
		const fixture = bundle(), compile = vi.spyOn(WebAssembly, 'compile');
		const compiler = await createCrossClangCompiler(fixture.options);
		const preparedCalls = compile.mock.calls.length;
		try {
			const result = compiler.compile({ code: 'int main() {}', cpu: 'x86-64-v3', optimization: '3' });
			expect(result.exitCode).toBe(0); expect(result.stdout).toBe('compiler stdout\n');
			expect(result.artifact).toMatchObject({ target: 'x86_64-unknown-linux-gnu', format: 'elf-executable', cpu: 'x86-64-v3', fileName: 'program.elf', bytes: elf() });
			expect(result.argv).toEqual(expect.arrayContaining(['--target=x86_64-unknown-linux-gnu', '--gcc-install-dir=/sysroot/usr/lib/gcc/x86_64-linux-gnu/14', '-march=x86-64-v3', '-O3', '--driver-mode=g++', '-stdlib=libstdc++', '-static', '-fno-pie', '--ld-path=/bin/ld.lld']));
			expect(result.argv).not.toContain('-latomic');
			expect(compiler.identity.sysrootSha256).toBe(fixture.manifest.assets.sysroot.sha256);
			expect(preparedCalls).toBeGreaterThanOrEqual(2);
			expect(compile).toHaveBeenCalledTimes(preparedCalls);
			for (const [bytes] of compile.mock.calls) expect(new Uint8Array(bytes as Uint8Array).slice(0, 4)).toEqual(Uint8Array.from([0, 97, 115, 109]));
			const failure = compiler.compile({ code: '!invalid' });
			expect(failure.exitCode).toBe(9); expect(failure.artifact).toBeUndefined();
			expect(failure.stdout).toBe('');
			expect(compiler.compile({ code: 'int main() {}' }).artifact?.bytes).toEqual(elf());
		} finally { compiler.dispose(); }
		expect(() => compiler.compile({ code: '' })).toThrow('disposed');
	});

	it('passes each extended dialect only to the selected language', async () => {
		const compiler = await createCrossClangCompiler(bundle().options);
		try {
			for (const [language, standards] of [
				['c', ['c89', 'gnu89', 'c90', 'gnu90', 'c18', 'gnu18', 'c2x', 'gnu2x', 'c2y', 'gnu2y']],
				['cpp', ['c++98', 'gnu++98', 'c++03', 'gnu++03', 'c++26', 'gnu++26', 'c++2c', 'gnu++2c']]
			] as const) {
				for (const standard of standards) {
					expect(compiler.compile({ code: '', language, standard }).argv).toContain(`-std=${standard}`);
					expect(() => compiler.compile({ code: '', language: language === 'c' ? 'cpp' : 'c', standard })).toThrow('language standard');
				}
			}
		} finally { compiler.dispose(); }
	});

	it('validates object and assembly outputs independently of executable output', async () => {
		// GNU inline assembly can include a raw byte in an assembler comment.
		const assembly = Uint8Array.from([...encoder.encode('retq\t# '), 0xff, 0x0a]);
		for (const [emit, output, fileName, format] of [
			['object', elf(1), 'program.o', 'elf-object'], ['assembly', assembly, 'program.s', 'assembly']
		] as const) {
			const compiler = await createCrossClangCompiler(bundle({ output, fileName, archivePath: 'usr/lib/gcc/x86_64-linux-gnu/14/libatomic.a' }).options);
			try {
				const result = compiler.compile({ code: '', emit });
				expect(result.argv.includes('-fno-addrsig')).toBe(emit === 'assembly');
				expect(result.argv).toContain('--gcc-toolchain=/bin/clang');
				expect(result.artifact?.format).toBe(format);
				expect(result.artifact?.bytes).toEqual(output);
				expect(result.argv).toContain('-fno-pie');
				expect(result.argv).not.toContain('-static');
				expect(result.argv).not.toContain('-latomic');
			}
			finally { compiler.dispose(); }
		}
	});

	it.each([
		['usr/include/stdio.h', true], ['usr/lib/gcc/x86_64-linux-gnu/14/crtbegin.o', false],
		['usr/lib/gcc/x86_64-linux-gnu/14/64/crtbegin.o', false]
	] as const)('checks the GCC marker at %s (explicit manifest: %s)', async (archivePath, explicit) => {
		const gccInstallation = '/sysroot/usr/lib/gcc/x86_64-linux-gnu/14';
		const fixture = bundle({ archivePath, output: elf(1), fileName: 'program.o' });
		const bytes = encoder.encode(JSON.stringify({ ...fixture.manifest, ...(explicit && { gccInstallation }) }));
		fixture.files.set('cross-toolchain.v1.json', bytes);
		const compiler = await createCrossClangCompiler({ ...fixture.options, manifestSha256: hash(bytes) });
		try {
			const flag = archivePath.endsWith('crtbegin.o') ? `--gcc-install-dir=${gccInstallation}` : '--gcc-toolchain=/bin/clang';
			expect(compiler.compile({ code: '', emit: 'object' }).argv).toContain(flag);
		} finally { compiler.dispose(); }
	});

	it.each([
		['usr/lib/gcc/x86_64-linux-gnu/14/libstdc++fs.a', '-lstdc++fs', false],
		['usr/lib/gcc/x86_64-linux-gnu/14/libstdc++exp.a', '-lstdc++exp', false],
		['usr/lib/x86_64-linux-gnu/libresolv.a', '-lresolv', true]
	] as const)('uses %s only for supported executable requests', async (archivePath, flag, linkWithC) => {
		const compiler = await createCrossClangCompiler(bundle({ archivePath }).options);
		try {
			expect(compiler.compile({ code: '', language: 'cpp' }).argv).toContain(flag);
			expect(compiler.compile({ code: '', language: 'c' }).argv.includes(flag)).toBe(linkWithC);
		} finally { compiler.dispose(); }
		const objectCompiler = await createCrossClangCompiler(bundle({ archivePath, output: elf(1), fileName: 'program.o' }).options);
		try {
			expect(objectCompiler.compile({ code: '', emit: 'object' }).argv).not.toContain(flag);
		} finally { objectCompiler.dispose(); }
	});

	it.each(['', '64/'])('detects optional archives in %s with a selected 64 multilib', async subdir => {
		const gcc = 'usr/lib/gcc/x86_64-linux-gnu/14/';
		const names = ['libatomic.a', 'libstdc++exp.a', 'libstdc++fs.a'];
		const paths = ['crtbegin.o', '64/crtbegin.o', ...names.map(name => subdir + name)];
		const compiler = await createCrossClangCompiler(bundle({ archivePath: paths.map(path => gcc + path) }).options);
		try {
			const { argv } = compiler.compile({ code: '' });
			for (const flag of ['-latomic', '-lstdc++exp', '-lstdc++fs']) expect(argv.includes(flag)).toBe(subdir === '64/');
		} finally { compiler.dispose(); }
	});

	it.each(['c', 'cpp'] as const)('links the GNU atomic runtime for %s executables when the pinned sysroot contains it', async language => {
		const compiler = await createCrossClangCompiler(bundle({ archivePath: 'usr/lib/gcc/x86_64-linux-gnu/14/libatomic.a' }).options);
		try {
			const result = compiler.compile({ code: 'int main() {}', language });
			expect(result.argv).toContain('-latomic');
			expect(result.argv.indexOf('-latomic')).toBeGreaterThan(result.argv.indexOf(language === 'c' ? 'main.c' : 'main.cpp'));
		} finally { compiler.dispose(); }
	});

	it.each(['success', 'failure', 'missing-output'] as const)('releases invocation mounts after %s', async outcome => {
		const mounted: { root: Directory; sysroot: Directory; binaries: Directory }[] = [];
		const fdstat = PreopenDirectory.prototype.fd_fdstat_get;
		vi.spyOn(PreopenDirectory.prototype, 'fd_fdstat_get').mockImplementation(function (this: PreopenDirectory) {
			mounted.push({ root: this.dir, sysroot: this.dir.contents.get('sysroot') as Directory, binaries: this.dir.contents.get('bin') as Directory });
			return fdstat.call(this);
		});
		const compile = vi.spyOn(WebAssembly, 'compile');
		const fixture = bundle({ noOutput: outcome === 'missing-output' });
		const compiler = await createCrossClangCompiler(fixture.options);
		try {
			if (outcome === 'missing-output') {
				expect(() => compiler.compile({ code: 'int main() {}' })).toThrow('without producing the requested output');
			} else {
				const result = compiler.compile({ code: outcome === 'failure' ? '!invalid' : 'int main() {}' });
				expect(result.exitCode).toBe(outcome === 'failure' ? 9 : 0);
			}
			expect(mounted.length).toBeGreaterThan(0);
			for (const { root, sysroot, binaries } of mounted) {
				// Inspect the real WASI mounts: parent roots must release their mounts
				// while the compiler's immutable trees remain usable for the next run.
				expect(sysroot).toBeInstanceOf(Directory); expect(binaries).toBeInstanceOf(Directory);
				expect(sysroot.contents.size).toBeGreaterThan(0);
				for (const [name, asset] of [['clang', 'clang.wasm'], ['ld.lld', 'lld.wasm']]) {
					const tool = binaries.contents.get(name) as File;
					expect(tool).toBeInstanceOf(File);
					expect(tool.data).toEqual(fixture.files.get(asset));
					expect(compile.mock.calls.some(([bytes]) => ArrayBuffer.isView(bytes) && bytes.buffer === tool.data.buffer)).toBe(true);
					expect(tool.readonly).toBe(true);
				}
				expect(root.contents.size).toBe(0);
			}
		} finally { compiler.dispose(); }
	});

	it.each([1, 4096])('keeps %i-byte sysroot members isolated on read-only descriptors', async (fileSize) => {
		const fixture = bundle({ archivePath: ['include/a.h', 'include/b.h'], fileSize });
		const compiler = await createCrossClangCompiler(fixture.options);
		const fdstat = PreopenDirectory.prototype.fd_fdstat_get;
		let checked = false;
		vi.spyOn(PreopenDirectory.prototype, 'fd_fdstat_get').mockImplementation(function (this: PreopenDirectory) {
			const root = this.dir.contents.get('sysroot') as Directory;
			const headers = root.contents.get('include') as Directory;
			const a = headers.contents.get('a.h') as File;
			const b = headers.contents.get('b.h') as File;
			expect(a.data.buffer === b.data.buffer).toBe(fileSize === 4096);
			const fd = b.path_open(0, BigInt(wasi.RIGHTS_FD_READ), 0).fd_obj;
			expect(fd.fd_allocate(0n, 3n)).toBe(wasi.ERRNO_PERM);
			expect(fd.fd_filestat_set_size(0n)).toBe(wasi.ERRNO_PERM);
			const tail = fd.fd_pread(3, BigInt(fileSize - 1)).data;
			expect(tail.buffer).toBe(b.data.buffer);
			expect([...tail]).toEqual([11]);
			expect(fd.fd_pread(3, 1n << 63n).data.length).toBe(0);
			expect(fd.fd_tell().offset).toBe(0n);
			const guest = new WASI([], [], [fd], { debug: false });
			const memory = new WebAssembly.Memory({ initial: 1 });
			guest.initialize({ exports: { memory } });
			const guestView = new DataView(memory.buffer);
			guestView.setUint32(0, 32, true);
			guestView.setUint32(4, 3, true);
			expect(guest.wasiImport.fd_pread(0, 0, 1, BigInt(fileSize - 1), 16)).toBe(wasi.ERRNO_SUCCESS);
			expect(guestView.getUint32(16, true)).toBe(1);
			expect(guestView.getUint8(32)).toBe(11);
			guestView.setUint8(32, 99);
			expect(fd.fd_read(fileSize).data).toEqual(new Uint8Array(fileSize).fill(11));
			expect(a.data).toEqual(new Uint8Array(fileSize).fill(10));
			checked = true;
			return fdstat.call(this);
		});
		try {
			expect(compiler.compile({ code: 'int main() {}' }).exitCode).toBe(0);
			expect(checked).toBe(true);
		} finally { compiler.dispose(); }
	});

	it('rejects wrong architecture, wrong output type, empty assembly, and success without output', async () => {
		for (const [options, emit] of [[{ output: elf(2, 183) }, 'executable'], [{ output: elf(1) }, 'executable'], [{ output: new Uint8Array(), fileName: 'program.s' }, 'assembly'], [{ noOutput: true }, 'executable']] as const) {
			const compiler = await createCrossClangCompiler(bundle(options).options);
			try { expect(() => compiler.compile({ code: '', emit: emit as CrossClangEmit })).toThrow(); }
			finally { compiler.dispose(); }
		}
	});

	it('inspects dynamic tags even when a static output has no interpreter', async () => {
		const output = new Uint8Array(224);
		output.set(elf());
		const view = new DataView(output.buffer);
		view.setBigUint64(24, 0x4000b0n, true);
		view.setUint16(56, 2, true);
		view.setBigUint64(96, 224n, true); view.setBigUint64(104, 224n, true);
		view.setUint32(120, 2, true); // PT_DYNAMIC
		view.setBigUint64(128, 192n, true);
		view.setBigUint64(152, 32n, true); view.setBigUint64(160, 32n, true);
		for (const [first, second, expected] of [
			[21n, 0n, null], [1n, 0n, /DT_NEEDED/], [21n, 21n, /DT_NULL/]
		] as const) {
			view.setBigInt64(192, first, true); view.setBigInt64(208, second, true);
			const compiler = await createCrossClangCompiler(bundle({ output }).options);
			try {
				const compile = () => compiler.compile({ code: '' });
				if (expected) expect(compile).toThrow(expected);
				else expect(compile().exitCode).toBe(0);
			} finally { compiler.dispose(); }
		}
	});

	it('requires static ELF program headers and an entry point in a file-backed executable segment', async () => {
		const cases: [string, (view: DataView) => void, RegExp][] = [
			['missing table', view => view.setUint16(56, 0, true), /program header table/],
			['truncated table', view => view.setBigUint64(32, 1n << 60n, true), /program header table/],
			['dynamic interpreter', view => view.setUint32(64, 3, true), /dynamic interpreter/],
			['no loadable segment', view => view.setUint32(64, 4, true), /entry point/],
			['non-executable segment', view => view.setUint32(68, 4, true), /entry point/],
			['entry outside mapped bytes', view => view.setBigUint64(24, 0x410000n, true), /entry point/],
			['truncated segment', view => view.setBigUint64(72, 0x1000n, true), /load segment/],
			['invalid memory size', view => view.setBigUint64(104, 1n, true), /load segment/]
		];
		for (const [label, mutate, error] of cases) {
			const output = elf();
			mutate(new DataView(output.buffer));
			const compiler = await createCrossClangCompiler(bundle({ output }).options);
			try { expect(() => compiler.compile({ code: '' }), label).toThrow(error); }
			finally { compiler.dispose(); }
		}
	});

	it('checks directories crossed by header lookups before resolving dot components', async () => {
		const compiler = await createCrossClangCompiler(bundle().options);
		const start = WASI.prototype.start;
		vi.spyOn(WASI.prototype, 'start').mockImplementation(function (this: WASI, instance) {
			const root = this.fds[3] as PreopenDirectory;
			const read = BigInt(wasi.RIGHTS_FD_READ);
			const workspace = root.path_open(0, 'workspace', wasi.OFLAGS_DIRECTORY, read, 0n, 0).fd_obj as OpenDirectory;
			for (const [fd, prefix] of [[root, 'workspace/'], [workspace, '']] as const) {
				for (const [path, errno] of [
					['missing/../config.h', wasi.ERRNO_NOENT], ['leaf/../config.h', wasi.ERRNO_NOTDIR],
					['dir/../missing/../config.h', wasi.ERRNO_NOENT], ['leaf/.', wasi.ERRNO_NOTDIR],
					['dir/.//../config.h', wasi.ERRNO_SUCCESS],
					['子'.repeat(85), wasi.ERRNO_SUCCESS], ['子'.repeat(85) + 'a', wasi.ERRNO_NAMETOOLONG],
					['missing/' + 'a'.repeat(256), wasi.ERRNO_NOENT],
					['.//' + './'.repeat(2042) + 'config.h', wasi.ERRNO_SUCCESS], // 4095 bytes
					['./'.repeat(2044) + 'config.h', wasi.ERRNO_NAMETOOLONG],
					[('子'.repeat(85) + '/').repeat(16), wasi.ERRNO_NAMETOOLONG]
				] as const) {
					expect(fd.path_filestat_get(0, prefix + path).ret, path).toBe(errno);
					expect(fd.path_open(0, prefix + path, 0, read, 0n, 0).ret, path).toBe(errno);
				}
			}
			expect(workspace.path_filestat_get(0, '../sysroot').ret).toBe(wasi.ERRNO_NOTCAPABLE);
			return start.call(this, instance);
		});
		try {
			const files = ['config.h', 'leaf', 'dir/existing', '子'.repeat(85)].map(path => ({ path, contents: '' }));
			expect(compiler.compile({ code: '', files }).exitCode).toBe(0);
		} finally { compiler.dispose(); }
	});

	it('preserves a leading U+FEFF in a filename and rejects unpaired surrogates', async () => {
		const compiler = await createCrossClangCompiler(bundle().options);
		try {
			const encode = vi.spyOn(TextEncoder.prototype, 'encode');
			const files = ['한😀.h', '\uFEFF한😀.h'].map(path => ({ path, contents: '' }));
			expect(compiler.compile({ code: '', files }).exitCode).toBe(0);
			for (const { path } of files) expect(encode).not.toHaveBeenCalledWith(path);
			expect(() => compiler.compile({ code: '', files: [{ path: '\ud800.h', contents: '' }] })).toThrow('path');
			expect(() => compiler.compile({ code: '', files: [{ path: 'a\udc00.h', contents: '' }] })).toThrow('path');
		} finally { compiler.dispose(); }
	});

	it('bounds workspace paths by their complete UTF-8 length', async () => {
		const compiler = await createCrossClangCompiler(bundle().options);
		try {
			const boundary = ('子'.repeat(85) + '/').repeat(15) + '子'.repeat(85);
			expect(encoder.encode(boundary)).toHaveLength(4095);
			expect(compiler.compile({ code: '', files: [{ path: boundary, contents: '' }] }).exitCode).toBe(0);
			const tooLong = boundary.slice(0, -1) + '/abc';
			expect(() => compiler.compile({ code: '', files: [{ path: tooLong, contents: '' }] })).toThrow('path');
		} finally { compiler.dispose(); }
	});

	it('snapshots the exact byte range of cross-realm headers before reading later files', async () => {
		const compiler = await createCrossClangCompiler(bundle().options);
		try {
			const contents: Uint8Array = runInNewContext('new Uint8Array([0, 65, 66, 0]).subarray(1, 3)');
			Object.defineProperty(contents, 'byteOffset', { value: 0 });
			const fdstat = PreopenDirectory.prototype.fd_fdstat_get;
			vi.spyOn(PreopenDirectory.prototype, 'fd_fdstat_get').mockImplementation(function (this: PreopenDirectory) {
				const workspace = this.dir.contents.get('workspace') as Directory;
				const header = workspace.contents.get('header.h') as File;
				expect([...header.data]).toEqual([65, 66]);
				return fdstat.call(this);
			});
			const files = [
				{ path: 'header.h', contents },
				{ path: 'later.h', get contents() { contents.fill(0); return ''; } }
			];
			expect(compiler.compile({ code: '', files }).exitCode).toBe(0);
			const words = runInNewContext('new Uint16Array([65, 66])');
			Object.defineProperty(words, Symbol.toStringTag, { value: 'Uint8Array' });
			expect(() => compiler.compile({ code: '', files: [{ path: 'header.h', contents: words }] })).toThrow('workspace contents');
		} finally { compiler.dispose(); }
	});

	it('checks the remaining workspace budget before copying binary or encoding text', async () => {
		const compiler = await createCrossClangCompiler(bundle().options);
		try {
			const limit = 16 * 1024 * 1024;
			const bytes = new Uint8Array(limit - 4);
			Object.defineProperty(bytes, 'byteLength', { value: 0 });
			const from = vi.spyOn(Uint8Array, 'from');
			const encode = vi.spyOn(TextEncoder.prototype, 'encode');
			const files = [{ path: 'data', contents: bytes }];
			expect(() => compiler.compile({ code: '12345', files })).toThrow('workspace exceeds');
			expect(from.mock.calls.some(([source]) => source === bytes)).toBe(false);
			for (const text of ['ééa', '한aa', '😀a', '\ud800aa', 'aaaé', 'a😀']) {
				expect(() => compiler.compile({ code: '', files: [...files, { path: 'more', contents: text }] })).toThrow('workspace exceeds');
				expect(encode.mock.calls.some(([source]) => source === text)).toBe(false);
			}
			expect(compiler.compile({ code: '😀', files }).exitCode).toBe(0);
			expect(compiler.compile({ code: '', files: [...files, { path: 'more', contents: 'a\udc00' }] }).exitCode).toBe(0);
		} finally { compiler.dispose(); }
	});

	it('requires an array when workspace files are supplied', async () => {
		const compiler = await createCrossClangCompiler(bundle().options);
		try {
			for (const files of ['', false, 0, 42, null, {}]) {
				expect(() => compiler.compile({ code: '', files } as never)).toThrow('files must be an array');
			}
			expect(() => compiler.compile({ code: '', files: Array(1025) })).toThrow('workspace exceeds');
			expect(compiler.compile({ code: '', files: [] }).exitCode).toBe(0);
		} finally { compiler.dispose(); }
	});

	it('rejects target overrides, unsafe workspace paths, collisions, and oversized inputs before execution', async () => {
		const compiler = await createCrossClangCompiler(bundle().options);
		try {
			for (const request of [
				{ code: '', cpuProfile: 'x86-64-v3' }, { code: '', defines: ['DEBUG'] },
				{ code: '', cpu: 'native' }, { code: '', standard: 'gnu++20 -march=native' }, { code: '', optimization: '2 -target=wasm32' },
				...['a'.repeat(256), 'nested/' + '子'.repeat(85) + 'a', '../file.h', '/etc/a', 'a//b', 'a/./b', 'a\\b', 'main.cpp', 'main.cpp/nested', 'program.elf', 'program.elf/child'].map(path => ({ code: '', files: [{ path, contents: '' }] })),
				{ code: '', files: [{ path: 'a', contents: '' }, { path: 'a/b', contents: '' }] },
				{ code: 'x'.repeat(16 * 1024 * 1024 + 1) }
			]) expect(() => compiler.compile(request as never)).toThrow();
		} finally { compiler.dispose(); }
	});

	it('checks the manifest pin before asset loading and checks asset pins before Wasm compilation', async () => {
		const fixture = bundle(), compile = vi.spyOn(WebAssembly, 'compile');
		await expect(createCrossClangCompiler({ ...fixture.options, manifestSha256: '0'.repeat(64) })).rejects.toThrow();
		expect(fixture.fetchImpl).toHaveBeenCalledTimes(1); expect(compile).not.toHaveBeenCalled();
		const corrupt = bundle(); corrupt.files.get('clang.wasm')![10] ^= 1;
		await expect(createCrossClangCompiler(corrupt.options)).rejects.toThrow();
		expect(compile).not.toHaveBeenCalled();
		await expect(createCrossClangCompiler({ ...bundle().options, maxAssetBytes: 1024 })).rejects.toThrow('byte limit');
	});

	it('hashes each private asset once and performs uncached per-initialization reads', async () => {
		const fixture = bundle(), digest = vi.spyOn(crypto.subtle, 'digest');
		const compiler = await createCrossClangCompiler(fixture.options);
		try {
			expect(digest).toHaveBeenCalledTimes(4);
			const fetches = vi.mocked(fixture.fetchImpl).mock.calls;
			expect(fetches).toHaveLength(4);
			for (const [, init] of fetches) expect(init?.signal).toBeInstanceOf(AbortSignal);
		} finally { compiler.dispose(); }
	});

	it('aborts unfinished sibling streams when a bundle asset fails', async () => {
		const fixture = bundle();
		const cancelled: string[] = [];
		const fetchImpl: typeof fetch = async (input, init) => {
			const file = new URL(String(input)).pathname.split('/').at(-1)!;
			if (file === 'cross-toolchain.v1.json') return fixture.fetchImpl(input, init);
			if (file === 'lld.wasm') return new Response(null, { status: 503 });
			return new Response(new ReadableStream<Uint8Array>({
				cancel() { cancelled.push(file); }
			}));
		};
		await expect(createCrossClangCompiler({ ...fixture.options, fetchImpl })).rejects.toThrow('503');
		expect(cancelled.sort()).toEqual(['clang.wasm', 'sysroot.tar']);
	});

	it('starts both tool compiles before either settles and rejects promptly on abort', async () => {
		const fixture = bundle(), controller = new AbortController();
		const compile = WebAssembly.compile.bind(WebAssembly);
		let started!: () => void, resume!: () => void;
		const first = new Promise<void>(resolve => { started = resolve; });
		const gate = new Promise<void>(resolve => { resume = resolve; });
		const compiling = vi.spyOn(WebAssembly, 'compile').mockImplementation(async bytes => {
			started();
			await gate;
			return compile(bytes);
		});
		const pending = createCrossClangCompiler({ ...fixture.options, signal: controller.signal });
		await first;
		controller.abort();
		try {
			await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
			expect(compiling).toHaveBeenCalledTimes(2);
		} finally { resume(); }
	});

	it('validates bounded streaming responses and rejects sysroot path escapes', async () => {
		const large = bundle(); large.files.set('sysroot.tar', new Uint8Array(4096));
		await expect(createCrossClangCompiler(large.options)).rejects.toThrow('byte limit');
		for (const archivePath of ['../outside', '/outside', 'usr/../../outside']) {
			await expect(createCrossClangCompiler(bundle({ archivePath }).options)).rejects.toThrow('relative path');
		}
	});

	it.each(['cross-toolchain.v1.json', 'clang.wasm', 'sysroot.tar'])('recovers after a rejected %s response using the same fetch provider', async name => {
		const fixture = bundle();
		const original = fixture.files.get(name)!;
		const corrupt = Uint8Array.from(original);
		corrupt[0] ^= 1;
		fixture.files.set(name, corrupt);
		await expect(createCrossClangCompiler(fixture.options)).rejects.toThrow('SHA-256 mismatch');

		fixture.files.set(name, original);
		const compiler = await createCrossClangCompiler(fixture.options);
		try {
			expect(compiler.compile({ code: 'int main() {}' }).exitCode).toBe(0);
			const requests = vi.mocked(fixture.fetchImpl).mock.calls.filter(([url]) => String(url).endsWith('/' + name));
			expect(requests).toHaveLength(2);
		} finally { compiler.dispose(); }
	});

	it('rejects incompatible manifests and returns an immutable independent snapshot', () => {
		const { manifest } = bundle(), parsed = parseCrossClangManifest(manifest);
		const gccInstallation = '/sysroot/usr/lib/gcc/x86_64-linux-gnu/14';
		expect(parsed.gccInstallation).toBe(gccInstallation);
		expect(parseCrossClangManifest({ ...manifest, gccInstallation }).gccInstallation).toBe(gccInstallation);
		expect(() => parseCrossClangManifest({ ...manifest, gccInstallation: '/sysroot/usr/lib/gcc/x86_64-linux-gnu/16' })).toThrow('GCC installation');
		expect(() => parseCrossClangManifest({ ...manifest, gnu: { ...manifest.gnu, gccVersion: '../16' } })).toThrow('GCC version');
		manifest.assets.clang.sha256 = '0'.repeat(64);
		expect(parsed.assets.clang.sha256).not.toBe(manifest.assets.clang.sha256);
		expect(Object.isFrozen(parsed.assets.clang)).toBe(true);
		for (const changed of [{ target: 'wasm32-wasi' }, { sysrootPath: '/' }, { compilerPath: '/tmp/evil' }, { resourceDir: '/sysroot/../bin' }, { cpuProfiles: ['native'] }, { assets: { ...manifest.assets, clang: { ...manifest.assets.clang, path: 'https://evil.test/clang.wasm' } } }]) expect(() => parseCrossClangManifest({ ...manifest, ...changed })).toThrow();
	});
});
