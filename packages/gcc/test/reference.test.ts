import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCrossGccCompiler } from '../src/compiler.js';
import { installAonohakoImports, installAonohakoLocale } from '../src/aonohako.js';
import { parseCrossGccManifest } from '../src/manifest.js';
import { gccCompilePlan, gccReferencePlan } from '../src/plan.js';

interface FixtureNode {
	mode: number;
	node_ops: {
		readdir(node: FixtureNode): string[];
		lookup(node: FixtureNode, name: string): FixtureNode;
	};
}

const host = vi.hoisted(() => ({
	mtimes: new Map<string, number>(),
	directories: new Set<string>(),
	symlinks: new Map<string, string>(),
	maxDescriptors: [] as number[],
	warnings: [] as string[],
	artifactBytes: 0,
	calls: [] as {
		tool: string;
		argv: string[];
		cwd: string;
		files: string[];
		mounts: string[];
		pch: boolean;
	}[],
	fail: undefined as string | undefined
}));

function clockImports() {
	return {
		x: function __localtime_js() {
			return 'local';
		},
		y: function __gmtime_js() {
			return 'UTC';
		},
		t: function _clock_time_get(_id: number, _precision: bigint, _result: number) {
			return 123;
		},
		d: function _emscripten_date_now() {
			return 456;
		},
		s: function _fd_fdstat_get(_fd: number, address: number) {
			return address === 0 ? 21 : 0;
		}
	};
}

/** Synthetic tools: they record how they were run and never compile anything. */
vi.mock('../src/module-loader.js', () => ({
	loadGccModuleFactory: vi.fn(async (source: Uint8Array) => ({
		revoke: vi.fn(),
		factory: async (options: {
			thisProgram?: string;
			print(line: string): void;
			printErr(line: string): void;
			instantiateWasm(
				imports: WebAssembly.Imports,
				ready: (instance: WebAssembly.Instance) => void
			): void;
		}) => {
			const tool = new TextDecoder().decode(source).replace('synthetic-fixture:', '');
			const files = new Map<string, Uint8Array>();
			const mounts: string[] = [];
			let cwd = '/';
			const instance = await new Promise<WebAssembly.Instance>((resolve) => {
				options.instantiateWasm({ a: clockImports() }, resolve);
			});
			const module = {
				HEAPU8: new Uint8Array((instance.exports.memory as WebAssembly.Memory).buffer),
				FS: {
					MAX_OPEN_FDS: 4096,
					mkdirTree(path: string) {
						host.directories.add(path);
					},
					symlink(target: string, path: string) {
						host.symlinks.set(path, target);
					},
					rmdir(path: string) {
						if (cwd === path || cwd.startsWith(path + '/'))
							throw new Error('Cannot remove the working directory or its ancestor');
					},
					unlink(path: string) {
						files.delete(path);
					},
					lookupPath: (_path: string) => ({
						node: { mode: 0o40755, node_ops: {}, stream_ops: {} }
					}),
					chdir(path: string) {
						cwd = path;
					},
					utime(path: string, _atime: number, mtime: number) {
						host.mtimes.set(path, mtime);
					},
					writeFile(path: string, bytes: Uint8Array) {
						files.set(path, Uint8Array.from(bytes));
					},
					readFile: (path: string) => files.get(path)!,
					stat: (path: string) => ({
						size: host.artifactBytes || files.get(path)!.length
					}),
					ErrnoError: class {
						constructor(readonly errno: number) {}
					},
					createNode: (_parent: unknown, name: string, mode: number) => ({ name, mode }),
					mount(type: { mount(mount: object): FixtureNode }, _: object, path: string) {
						const visit = (node: FixtureNode, directory: string) => {
							for (const name of node.node_ops.readdir(node).slice(2)) {
								const child = node.node_ops.lookup(node, name);
								if (child.mode & 0o40000) visit(child, `${directory}/${name}`);
								else mounts.push(`${directory}/${name}`);
							}
						};
						visit(type.mount({}), path);
					}
				},
				callMain(argv: string[]) {
					host.maxDescriptors.push(module.FS.MAX_OPEN_FDS);
					const { node } = module.FS.lookupPath('/usr/include/c++/16/bits/stdc++.h.gch');
					const pch = 'readdir' in node.node_ops;
					host.calls.push({ tool, argv, cwd, files: [...files.keys()], mounts, pch });
					if (tool.startsWith('cc1') && host.warnings.length) {
						for (const line of host.warnings) options.printErr(line);
						options.print('ok');
					}
					if (host.fail === tool) {
						options.printErr(
							(options.thisProgram ? options.thisProgram + ': ' : '') +
								'synthetic failure'
						);
						return 1;
					}
					files.set(
						argv[argv.indexOf('-o') + 1],
						tool.startsWith('cc1')
							? encoder.encode('# synthetic assembly\n.text\n')
							: elf(tool === 'as' ? 1 : 2)
					);
					if (argv.includes('--output-pch'))
						files.set(
							argv[argv.indexOf('--output-pch') + 1],
							encoder.encode('synthetic precompiled header')
						);
					return 0;
				}
			};
			return module;
		}
	}))
}));

const encoder = new TextEncoder();
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const wasm = Uint8Array.from([
	0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 0, 1, 7, 10, 1, 6, 109, 101, 109, 111, 114, 121, 2, 0
]);

function elf(type: number) {
	const bytes = new Uint8Array(type === 1 ? 64 : 121),
		view = new DataView(bytes.buffer);
	bytes.set([0x7f, 69, 76, 70, 2, 1, 1]);
	view.setUint16(16, type, true);
	view.setUint16(18, 62, true);
	view.setUint32(20, 1, true);
	view.setUint16(52, 64, true);
	if (type === 2) {
		view.setBigUint64(32, 64n, true);
		view.setUint16(54, 56, true);
		view.setUint16(56, 1, true);
		view.setUint32(64, 1, true);
		view.setUint32(68, 5, true);
		view.setBigUint64(24, 0x400078n, true);
		view.setBigUint64(80, 0x400000n, true);
		view.setBigUint64(96, BigInt(bytes.length), true);
		view.setBigUint64(104, BigInt(bytes.length), true);
	}
	return bytes;
}

function tar(path: string) {
	const bytes = new Uint8Array(2048);
	bytes.set(encoder.encode(path));
	for (const offset of [100, 108, 116]) bytes.set(encoder.encode('0000000\0'), offset);
	bytes.set(encoder.encode('00000000000\0'), 136);
	bytes.set(encoder.encode('00000000001\0'), 124);
	bytes[156] = 48;
	bytes.set(encoder.encode('ustar\0'), 257);
	bytes[512] = 10;
	bytes.fill(32, 148, 156);
	const checksum = bytes.subarray(0, 512).reduce((sum, value) => sum + value, 0);
	bytes.set(encoder.encode(`${checksum.toString(8).padStart(6, '0')}\0 `), 148);
	return bytes;
}

const G = '/usr/lib/gcc/x86_64-linux-gnu/16';
const referenceDriver = {
	schemaVersion: 1,
	profile: 'judge',
	workDirectory: '/tmp/judge-compile-0000000000',
	languages: {
		c: {
			source: 'Main.c',
			standards: { c11: '-std=c11' },
			stages: [
				{
					tool: 'cc1',
					argv: ['-quiet', '{source}', '-O2', '{standard}', '-o', '{assembly}']
				},
				{ tool: 'as', argv: ['--64', '-o', '{object}', '{assembly}'] },
				{
					tool: 'ld',
					argv: ['-static', '-o', '{output}', `${G}/crtbeginT.o`, '{object}', '-lc']
				}
			]
		},
		cpp: {
			source: 'Main.cpp',
			standards: { 'c++03': '-std=c++98', 'c++17': '-std=c++17' },
			stages: [
				{
					tool: 'cc1plus',
					argv: [
						'-quiet',
						'-D_GNU_SOURCE',
						'{source}',
						'-O2',
						'{standard}',
						'-o',
						'{assembly}'
					]
				},
				{ tool: 'as', argv: ['--64', '-o', '{object}', '{assembly}'] },
				{
					tool: 'ld',
					argv: [
						'--build-id',
						'-static',
						'-o',
						'{output}',
						`-L${G}`,
						'{object}',
						'-lstdc++'
					]
				}
			]
		}
	}
};

function manifest(driver: unknown = referenceDriver, files?: Map<string, Uint8Array>) {
	// null: an ordinary bundle, which has no reference driver.
	const assets = Object.fromEntries(
		[...(files ?? new Map<string, Uint8Array>())].map(([path, bytes]) => [
			path === 'sysroot.tar'
				? 'sysroot'
				: path.replace('.mjs', 'Js').replace('.wasm', 'Wasm'),
			{ path, sha256: hash(bytes), bytes: bytes.length }
		])
	);
	if (!files)
		for (const name of ['cc1', 'cc1plus', 'as', 'ld']) {
			assets[`${name}Js`] = { path: `${name}.mjs`, sha256: '0'.repeat(64), bytes: 8 };
			assets[`${name}Wasm`] = { path: `${name}.wasm`, sha256: '0'.repeat(64), bytes: 8 };
			assets.sysroot = { path: 'sysroot.tar', sha256: '0'.repeat(64), bytes: 8 };
		}
	return {
		schemaVersion: 1,
		kind: 'gcc-x86_64-linux-gnu',
		host: 'wasm32-emscripten',
		target: 'x86_64-linux-gnu',
		compiler: { family: 'gcc', version: '16.2.0' },
		cpuProfiles: ['x86-64', 'avx2-fma'],
		linkMode: 'static',
		sysrootPath: '/sysroot',
		gccInstallation: '/sysroot/usr/lib/gcc/x86_64-linux-gnu/16',
		resourceDir: '/sysroot/usr/lib/gcc/x86_64-linux-gnu/16/include',
		assets,
		gnu: { gccVersion: '16', glibcVersion: '2.43', distribution: 'Synthetic test fixture' },
		capabilities: { precompiledHeaders: true },
		...(driver === null ? {} : { referenceDriver: driver }),
		qualification: { status: 'unverified' }
	};
}

function bundle(
	driver: unknown = referenceDriver,
	header: string | string[] = 'usr/include/stdio.h'
) {
	const paths = typeof header === 'string' ? [header] : header;
	const archive = new Uint8Array(1024 * (paths.length + 1));
	paths.forEach((path, i) => archive.set(tar(path).subarray(0, 1024), i * 1024));
	const files = new Map<string, Uint8Array>([['sysroot.tar', archive]]);
	for (const tool of ['cc1', 'cc1plus', 'as', 'ld']) {
		files.set(`${tool}.mjs`, encoder.encode(`synthetic-fixture:${tool}`));
		files.set(`${tool}.wasm`, Uint8Array.from(wasm));
	}
	const manifestBytes = encoder.encode(JSON.stringify(manifest(driver, files)));
	files.set('gcc-toolchain.v1.json', manifestBytes);
	return {
		manifestUrl: 'https://example.test/gcc/gcc-toolchain.v1.json',
		manifestSha256: hash(manifestBytes),
		fetchImpl: (async (url: string | URL | Request) => {
			const bytes = files.get(new URL(String(url)).pathname.split('/').at(-1)!);
			return bytes
				? new Response(Uint8Array.from(bytes))
				: new Response(null, { status: 404 });
		}) as typeof fetch
	};
}

beforeEach(() => {
	host.mtimes.clear();
	host.directories.clear();
	host.symlinks.clear();
	host.maxDescriptors.length = 0;
	host.warnings.length = 0;
	host.artifactBytes = 0;
	host.calls.length = 0;
	host.fail = undefined;
});

describe('Aonohako reference environment', () => {
	const driver = { ...referenceDriver, profile: 'aonohako' };
	const headers = [
		'usr/include/zlib.h',
		'usr/include/zconf.h',
		'usr/local/include/testlib.h',
		'usr/include/zstd.h',
		'usr/include/zstd_errors.h',
		'usr/include/c++/14/vector',
		'usr/lib/x86_64-linux-gnu/libpthread.a',
		'usr/include/c++/16/bits/stdc++.h'
	];
	const request = { code: 'int main(){}', standard: 'c++17', reference: true };

	it('uses UTC and pins only this instance’s realtime clock, including after heap growth', () => {
		const clock = clockImports();
		let heap: Uint8Array | undefined;
		installAonohakoImports({ a: clock }, 41, () => heap);
		expect(clock.x()).toBe('UTC');
		expect(clock.d()).toBe(41_000);
		expect(clock.t(0, 0n, 8)).toBe(123);
		for (const size of [32, 64]) {
			heap = new Uint8Array(size);
			expect(clock.t(1, 0n, 8)).toBe(123);
			expect(clock.t(0, 0n, 8)).toBe(0);
			expect(new DataView(heap.buffer).getBigUint64(8, true)).toBe(41_000_000_000n);
		}
		const live = clockImports();
		expect(live.x()).toBe('local');
		installAonohakoImports({ b: live }, undefined, () => heap);
		expect(live.x()).toBe('UTC');
		expect(live.d()).toBe(456);
		expect(live.t(0, 0n, 8)).toBe(123);
		expect(() => installAonohakoImports({}, 1, () => heap)).toThrow(/GCC import/);
	});

	it.each([0, undefined])('treats only successful output fd queries as files at %s', (epoch) => {
		const imports = clockImports();
		let heap: Uint8Array | undefined;
		installAonohakoImports({ x: imports }, epoch, () => heap);
		expect(imports.s(2, 4)).toBe(0);
		for (const fd of [0, 1, 2, 3]) {
			heap = new Uint8Array(32).fill(2);
			expect(imports.s(fd, 0)).toBe(21);
			expect(heap[0]).toBe(2);
			expect(imports.s(fd, 4)).toBe(0);
			expect(heap[4]).toBe(fd === 1 || fd === 2 ? 4 : 2);
			heap[4] = 6;
			expect(imports.s(fd, 4)).toBe(0);
			expect(heap[4]).toBe(6);
		}
	});

	it('never changes an unknown or incompatible compiler layout', () => {
		const bytes = new Uint8Array(16).fill(42);
		const alloc = vi.fn(() => 0);
		const digest = 'd9a56e3ecace3a4bf8905ddf18b20a0ee2b2dea0658caf978c72fada60d61197';
		installAonohakoLocale('0'.repeat(64), { Mh: alloc }, bytes);
		expect(() => installAonohakoLocale(digest, { Mh: alloc }, bytes)).toThrow(/locale/);
		expect(alloc).not.toHaveBeenCalled();
		expect(bytes.every((byte) => byte === 42)).toBe(true);
	});

	it('keeps musl’s zero offset for success and unmapped errno values', () => {
		// Minimal cc1 image with the initial state checked by the pinned adapter.
		const heap = new Uint8Array(8 * 1024 * 1024);
		const view = new DataView(heap.buffer);
		const messages = 5865428;
		const index = messages - 154 * 2;
		view.setUint32(5901168, 0x17c762, true);
		view.setUint32(5901172, 0x17c762, true);
		heap[0x17c762] = 0x27;
		let offset = 0;
		for (const [code, text] of [
			[0, 'Success'],
			[5, 'Address family not supported by protocol'],
			[32, 'Symbolic link loop'],
			[33, 'No file descriptors available'],
			[37, 'Filename too long']
		] as const) {
			view.setUint16(index + 2 * code, offset, true);
			heap.set(encoder.encode(text), messages + offset);
			offset += text.length + 1;
		}
		installAonohakoLocale(
			'd9a56e3ecace3a4bf8905ddf18b20a0ee2b2dea0658caf978c72fada60d61197',
			{ Mh: () => heap.length - 8 },
			heap
		);
		const position = (code: number) => view.getUint16(index + 2 * code, true);
		expect(position(0)).toBe(0);
		expect(position(58)).toBe(0);
		expect(position(5)).toBeGreaterThan(0);
		const start = messages + position(5);
		expect(new TextDecoder().decode(heap.subarray(start, heap.indexOf(0, start)))).toBe(
			'Address family not supported by protocol'
		);
	});

	it('caps each reference stream without rejecting builds or splitting UTF-8', async () => {
		const compiler = await createCrossGccCompiler({ ...bundle(driver, headers), aonohako: {} });
		try {
			const limit = 1024 * 1024;
			host.warnings.push('x'.repeat(limit - 1));
			const exact = await compiler.precompileHeader({ standard: 'c++17', reference: true });
			expect(exact.stderr).toHaveLength(limit);
			expect(exact.stderrTruncated).toBeUndefined();
			host.warnings[0] = 'x'.repeat(limit - 3);
			host.warnings.push('가', 'discarded', 'x'.repeat(4 * limit));
			const result = await compiler.compile(request);
			expect(result.exitCode).toBe(0);
			expect(result.stderr).toBe(host.warnings[0] + '\n');
			expect(result.stderrTruncated).toBe(true);
			expect(result.stdout).toBe('ok\n');
			expect(result.stdoutTruncated).toBeUndefined();
			await expect(compiler.compile({ code: request.code })).rejects.toThrow(/four MiB/);
		} finally {
			compiler.dispose();
		}
	});

	it('enforces the judge artifact limit before returning a reference executable', async () => {
		const compiler = await createCrossGccCompiler({ ...bundle(driver, headers), aonohako: {} });
		try {
			host.artifactBytes = 32 * 1024 * 1024;
			expect((await compiler.compile(request)).exitCode).toBe(0);
			host.artifactBytes++;
			await expect(compiler.compile(request)).rejects.toThrow(/artifact too large: Main/);
			expect((await compiler.compile({ code: request.code })).exitCode).toBe(0);
		} finally {
			compiler.dispose();
		}
	});

	it('uses job-local intermediate files and reports the linker failure through collect2', async () => {
		const compiler = await createCrossGccCompiler({
			...bundle(driver, headers),
			aonohako: { compileId: 19 }
		});
		try {
			host.fail = 'ld';
			const result = await compiler.compile(request);
			expect(result.exitCode).toBe(1);
			expect(result.stderr).toBe(
				'/usr/bin/ld: synthetic failure\ncollect2: error: ld returned 1 exit status\n'
			);
			const [front, assembler, linker] = host.calls;
			const output = (argv: string[]) => argv[argv.indexOf('-o') + 1];
			const assembly = output(front.argv);
			const object = output(assembler.argv);
			expect(assembly).toMatch(/^\/work\/aonohako-compile-19\/\.tmp\/cc\w{6}\.s$/);
			expect(object).toMatch(/^\/work\/aonohako-compile-19\/\.tmp\/cc\w{6}\.o$/);
			expect(assembler.files).toContain(assembly);
			expect(linker.files).toContain(object);
			expect(linker.files).not.toContain(assembly);
			expect(output(linker.argv)).toBe('/work/aonohako-compile-19/Main');
			expect((await compiler.compile({ code: request.code })).stderr).toBe(
				'synthetic failure\n'
			);
		} finally {
			compiler.dispose();
		}
	});

	it('pins the same source path across all tools, and leaves ordinary compiles alone', async () => {
		const options = { compileId: 91, epochSeconds: 401, sourceMtimeSeconds: 400 };
		const pending = createCrossGccCompiler({ ...bundle(driver, headers), aonohako: options });
		options.compileId = 37;
		const compiler = await pending;
		try {
			await compiler.precompileHeader({ standard: 'c++17', reference: true });
			await compiler.compile(request);
			const dir = '/work/aonohako-compile-91';
			expect(host.calls.map((call) => call.cwd)).toEqual([dir, dir, dir, dir]);
			expect(host.calls[1].argv).toContain(dir + '/Main.cpp');
			expect(host.calls[1].argv).not.toContain('/pch');
			expect(host.calls[1].pch).toBe(true);
			expect(host.mtimes.get(dir + '/Main.cpp')).toBe(400_000);
			for (const name of ['.tmp', '.home', '.cache', '.gocache', '.julia', '__img__'])
				expect(host.directories.has(dir + '/' + name)).toBe(true);
			expect(host.symlinks.get('/lib')).toBe('/usr/lib');
			expect(host.maxDescriptors).toEqual([64, 64, 63, 63]);
			host.directories.clear();
			host.symlinks.clear();
			await compiler.compile({ code: request.code, language: 'c' });
			expect(host.calls.at(-1)?.cwd).toBe('/workspace');
			expect(host.directories.has(dir + '/.tmp')).toBe(false);
			expect(host.symlinks.has('/lib')).toBe(false);
			expect(host.maxDescriptors.at(-1)).toBe(4096);
		} finally {
			compiler.dispose();
		}
	});

	it('allocates a fresh unpadded uint32 for each job and supports the /tmp root', async () => {
		const compiler = await createCrossGccCompiler({
			...bundle(driver, headers),
			aonohako: { workRoot: '/tmp', epochSeconds: 0 }
		});
		const random = vi.spyOn(crypto, 'getRandomValues');
		try {
			random
				.mockReturnValueOnce(Uint32Array.of(0))
				.mockReturnValueOnce(Uint32Array.of(0xffffffff));
			for (const suffix of ['0', '4294967295']) {
				await compiler.compile({ ...request, language: 'c', standard: 'c11' });
				const dir = '/tmp/aonohako-compile-' + suffix;
				expect(host.calls.at(-1)?.cwd).toBe(dir);
				expect(host.mtimes.get(dir + '/Main.c')).toBe(0);
			}
		} finally {
			random.mockRestore();
			compiler.dispose();
		}
	});

	it('rejects missing or incompatible reference files and untrusted compile options', async () => {
		await expect(createCrossGccCompiler({ ...bundle(), aonohako: {} })).rejects.toThrow(
			/Aonohako/
		);
		await expect(createCrossGccCompiler({ ...bundle(driver), aonohako: {} })).rejects.toThrow(
			/zlib\.h/
		);
		await expect(
			createCrossGccCompiler({ ...bundle(driver, headers.slice(0, 3)), aonohako: {} })
		).rejects.toThrow(/zstd\.h.*prepare-gcc-aonohako/);
		const compiler = await createCrossGccCompiler(bundle(driver));
		try {
			await expect(compiler.compile({ ...request, aonohako: {} })).rejects.toThrow(/only/);
		} finally {
			compiler.dispose();
		}
	});

	it.each([
		null,
		[],
		new Date(0),
		new Map(),
		new Set(),
		{ workRoot: '/usr' },
		{ workRoot: '/work/..' },
		{ compileId: -1 },
		{ compileId: 2 ** 32 },
		{ epochSeconds: 3.5 },
		{ sourceMtimeSeconds: Infinity },
		{ extra: '-include' }
	])('rejects invalid environment %j', async (aonohako) => {
		await expect(
			createCrossGccCompiler({ ...bundle(driver, headers), aonohako })
		).rejects.toThrow(/Aonohako/);
	});
});

describe('GCC reference driver manifest', () => {
	it('keeps the captured commands and is absent from ordinary bundles', () => {
		expect(parseCrossGccManifest(manifest(null)).referenceDriver).toBeUndefined();
		const driver = parseCrossGccManifest(manifest()).referenceDriver!;
		expect(driver.workDirectory).toBe('/tmp/judge-compile-0000000000');
		expect(driver.languages.cpp!.standards['c++03']).toBe('-std=c++98');
		expect(driver.languages.c!.stages.map((stage) => stage.tool)).toEqual(['cc1', 'as', 'ld']);
		expect(Object.isFrozen(driver.languages.cpp!.stages[0].argv)).toBe(true);
	});

	it('refuses commands this host cannot run as captured', () => {
		const broken = (edit: (driver: typeof referenceDriver) => void) => {
			const driver = structuredClone(referenceDriver);
			edit(driver);
			return () => parseCrossGccManifest(manifest(driver));
		};
		expect(broken((driver) => (driver.workDirectory = '/usr'))).toThrow('work directory');
		expect(broken((driver) => (driver.workDirectory = '/tmp/../etc'))).toThrow(
			'work directory'
		);
		expect(broken((driver) => (driver.languages.c.stages[0].tool = 'cc1plus'))).toThrow(
			'reference stage'
		);
		expect(broken((driver) => driver.languages.c.stages.pop())).toThrow('reference stages');
		expect(broken((driver) => driver.languages.cpp.stages[2].argv.push('{object}'))).toThrow(
			'reference stage'
		);
		expect(
			broken((driver) => (driver.languages.cpp.standards['c++17'] = '-std=c++17 -fplugin=x'))
		).toThrow('reference standards');
		expect(broken((driver) => (driver.languages.c.source = '../Main.c'))).toThrow(
			'source name'
		);
		expect(() =>
			parseCrossGccManifest(manifest({ ...referenceDriver, schemaVersion: 2 }))
		).toThrow('Unsupported GCC reference driver');
	});

	it('refuses links and targets the output checks would reject', () => {
		const broken = (edit: (driver: typeof referenceDriver) => void) => {
			const driver = structuredClone(referenceDriver);
			edit(driver);
			return () => parseCrossGccManifest(manifest(driver));
		};
		const link = (driver: typeof referenceDriver) => driver.languages.cpp.stages[2].argv;
		// A dynamic or position-independent link is not the static executable checked later.
		expect(broken((driver) => link(driver).splice(link(driver).indexOf('-static'), 1))).toThrow(
			'reference stage'
		);
		expect(broken((driver) => link(driver).push('-pie'))).toThrow('reference stage');
		// Artifacts are labelled cpu x86-64.
		expect(
			broken((driver) => driver.languages.cpp.stages[0].argv.push('-march=x86-64-v3'))
		).toThrow('reference stage');
		expect(broken((driver) => driver.languages.c.stages[0].argv.push('-mtune=native'))).toThrow(
			'reference stage'
		);
		expect(
			broken((driver) =>
				driver.languages.c.stages[0].argv.push('-march=x86-64', '-mtune=generic')
			)()
		).toBeTruthy();
	});
});

describe('GCC reference plan', () => {
	const parsed = parseCrossGccManifest(manifest());

	it('fills only the placeholders of the captured commands', () => {
		const plan = gccReferencePlan(
			{ code: 'int main(){}', language: 'cpp', standard: 'c++03', reference: true },
			parsed
		);
		expect(plan.files.map((file) => file.path)).toEqual([
			'/tmp/judge-compile-0000000000/Main.cpp'
		]);
		expect(plan.stages.map((stage) => [stage.tool, ...stage.argv])).toEqual([
			[
				'cc1plus',
				'-quiet',
				'-D_GNU_SOURCE',
				'/tmp/judge-compile-0000000000/Main.cpp',
				'-O2',
				'-std=c++98',
				'-o',
				'/tmp/program.s'
			],
			['as', '--64', '-o', '/tmp/program.o', '/tmp/program.s'],
			[
				'ld',
				'--build-id',
				'-static',
				'-o',
				'/tmp/program.elf',
				`-L${G}`,
				'/tmp/program.o',
				'-lstdc++'
			]
		]);
		expect(
			plan.stages.every(
				(stage) => stage.reference.workDirectory === parsed.referenceDriver!.workDirectory
			)
		).toBe(true);
	});

	it('leaves every other choice to the reference command', () => {
		expect(() => gccReferencePlan({ code: '', reference: true }, parsed)).toThrow(
			'language standard'
		);
		expect(() =>
			gccReferencePlan({ code: '', standard: 'gnu++17', reference: true }, parsed)
		).toThrow('language standard');
		expect(() =>
			gccReferencePlan(
				{ code: '', standard: 'c++17', optimization: '3', reference: true },
				parsed
			)
		).toThrow('accepts only code, language and standard');
		expect(() =>
			gccReferencePlan(
				{ code: '', standard: 'c++17', reference: true },
				parseCrossGccManifest(manifest(null))
			)
		).toThrow('does not reproduce a reference system');
		expect(() => gccCompilePlan({ code: '', reference: 'yes' as never }, parsed)).toThrow(
			'Invalid GCC reference option'
		);
		expect(gccCompilePlan({ code: '', reference: false }, parsed).stages).toHaveLength(3);
	});
});

describe('GCC reference compilation (synthetic host, not compiler qualification)', () => {
	it('runs each tool at the reference paths, in the reference work directory', async () => {
		const compiler = await createCrossGccCompiler(bundle());
		try {
			const result = await compiler.compile({
				code: 'int main(void){return 0;}',
				language: 'c',
				standard: 'c11',
				reference: true
			});
			expect(result.exitCode).toBe(0);
			expect(result.artifact).toMatchObject({
				format: 'elf-executable',
				fileName: 'program.elf',
				cpu: 'x86-64'
			});
			expect(host.calls.map((call) => call.tool)).toEqual(['cc1', 'as', 'ld']);
			for (const call of host.calls) {
				expect(call.cwd).toBe('/tmp/judge-compile-0000000000');
				expect(call.mounts).toEqual(['/usr/include/stdio.h']);
				// Every tool runs where the source is, as under the reference driver.
				expect(call.files).toContain('/tmp/judge-compile-0000000000/Main.c');
				// No tool gets the generic /workspace view: that directory is not
				// created for a reference stage, and the reference system has none.
				expect(call.files.filter((file) => file.startsWith('/workspace'))).toEqual([]);
			}
			expect(host.calls[0].argv).toEqual([
				'-quiet',
				'/tmp/judge-compile-0000000000/Main.c',
				'-O2',
				'-std=c11',
				'-o',
				'/tmp/program.s'
			]);
			expect(host.calls[2].argv).toEqual([
				'-static',
				'-o',
				'/tmp/program.elf',
				`${G}/crtbeginT.o`,
				'/tmp/program.o',
				'-lc'
			]);

			host.calls.length = 0;
			await compiler.compile({ code: 'int main(){}', language: 'cpp' });
			expect(host.calls.every((call) => call.cwd === '/workspace')).toBe(true);
			expect(host.calls[0].mounts).toEqual(['/sysroot/usr/include/stdio.h']);
		} finally {
			compiler.dispose();
		}
	});

	it('offers no precompiled header before one is made', async () => {
		const compiler = await createCrossGccCompiler(bundle());
		try {
			host.fail = 'cc1plus';
			const result = await compiler.compile({
				code: '!',
				language: 'cpp',
				standard: 'c++17',
				reference: true
			});
			expect(result.exitCode).toBe(1);
			expect(result.artifact).toBeUndefined();
			expect(result.stderr).toContain('synthetic failure');
			expect(host.calls).toHaveLength(1);
			expect(host.calls[0].argv).not.toContain('-isystem');
		} finally {
			compiler.dispose();
		}
	});

	it('precompiles the reference header with the reference command, for that standard only', async () => {
		const compiler = await createCrossGccCompiler(
			bundle(referenceDriver, 'usr/include/c++/16/bits/stdc++.h')
		);
		const compile = (standard: string) =>
			compiler.compile({ code: 'int main(){}', language: 'cpp', standard, reference: true });
		try {
			const header = await compiler.precompileHeader({ reference: true, standard: 'c++17' });
			expect(header).toMatchObject({ exitCode: 0, bytes: 28 });
			expect(host.calls).toHaveLength(1);
			// The reference driver precompiles a header with its compile command,
			// the header in place of the source.
			expect(host.calls[0]).toMatchObject({
				tool: 'cc1plus',
				cwd: '/tmp/judge-compile-0000000000',
				argv: [
					'-quiet',
					'-D_GNU_SOURCE',
					'/usr/include/c++/16/bits/stdc++.h',
					'-O2',
					'-std=c++17',
					'-o',
					'/tmp/program.s',
					'--output-pch',
					'/pch/bits/stdc++.h.gch'
				]
			});

			host.calls.length = 0;
			expect((await compile('c++17')).exitCode).toBe(0);
			expect(host.calls[0].pch).toBe(true);
			expect(host.calls[0].argv).toEqual([
				'-quiet',
				'-D_GNU_SOURCE',
				'/tmp/judge-compile-0000000000/Main.cpp',
				'-O2',
				'-std=c++17',
				'-o',
				'/tmp/program.s'
			]);

			// Another standard is another command: the header is not valid for it.
			host.calls.length = 0;
			expect((await compile('c++03')).exitCode).toBe(0);
			expect(host.calls[0].pch).toBe(false);
			host.calls.length = 0;
			await compiler.compile({ code: 'int main(){}', language: 'cpp' });
			expect(host.calls[0].pch).toBe(false);

			await expect(
				compiler.precompileHeader({ reference: true, standard: 'c++17', optimization: '3' })
			).rejects.toThrow('accepts only standard');
			await expect(
				compiler.precompileHeader({ reference: true, standard: 'c++20' })
			).rejects.toThrow('Unsupported GCC language standard');
		} finally {
			compiler.dispose();
		}
	});

	it.each(['/tmp/pch', '/tmp/pch/build'])(
		'keeps the reference working directory %s intact when loading a PCH',
		async (workDirectory) => {
			const compiler = await createCrossGccCompiler(
				bundle({ ...referenceDriver, workDirectory }, 'usr/include/c++/16/bits/stdc++.h')
			);
			const options = { reference: true, standard: 'c++17' } as const;
			try {
				await compiler.precompileHeader(options);
				const result = await compiler.compile({
					...options,
					code: '#include <bits/stdc++.h>\nint main(){}'
				});
				expect(result.exitCode).toBe(0);
				expect(host.calls[1]).toMatchObject({ cwd: workDirectory, pch: true });
				expect(host.calls[1].files).toContain(`${workDirectory}/Main.cpp`);
			} finally {
				compiler.dispose();
			}
		}
	);

	it('refuses to precompile a reference header the bundle does not have', async () => {
		const compiler = await createCrossGccCompiler(bundle());
		try {
			await expect(
				compiler.precompileHeader({ reference: true, standard: 'c++17' })
			).rejects.toThrow('no bits/stdc++.h');
			expect(host.calls).toHaveLength(0);
		} finally {
			compiler.dispose();
		}
	});

	it('refuses a reference compilation on a bundle without a reference driver', async () => {
		const compiler = await createCrossGccCompiler(bundle(null));
		try {
			await expect(
				compiler.compile({ code: '', language: 'c', standard: 'c11', reference: true })
			).rejects.toThrow('does not reproduce a reference system');
			expect(host.calls).toHaveLength(0);
		} finally {
			compiler.dispose();
		}
	});
});
