import { createHash } from 'node:crypto';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCrossGccCompiler, createGccCompiler } from '../src/compiler.js';
import {
	gccExceptionRuntimePaths,
	gccTlsRuntimePaths,
	parseCrossGccManifest,
	parseWasiGccManifest
} from '../src/manifest.js';
import { loadGccModuleFactory } from '../src/module-loader.js';
import * as wasiLinker from '../src/wasi-linker.js';
import { tlsObject } from './tls-fixtures.js';
import { exceptionObject, exceptionProgram } from './eh-fixtures.js';
import { stdModulesFixture } from './std-modules-fixtures.js';
import type { WasiGccCompileRequest } from '../src/types.js';

interface FixtureNode {
	mode: number;
	node_ops: {
		readdir(node: FixtureNode): string[];
		lookup(node: FixtureNode, name: string): FixtureNode;
		getattr(node: FixtureNode): { size: number };
	};
	stream_ops: {
		read(stream: object, bytes: Uint8Array, offset: number, length: number, at: number): number;
	};
}

const host = vi.hoisted(() => ({
	calls: [] as {
		tool: string;
		argv: string[];
		files: Map<string, Uint8Array>;
		mkdirs: string[];
		mtimes: Map<string, number>;
		pchCandidate?: Uint8Array;
	}[],
	sysrootFiles: [] as WeakRef<Uint8Array>[],
	beforeLink: undefined as (() => Promise<void>) | undefined,
	diagnosticLine: undefined as string | undefined,
	mode: '',
	output: undefined as Uint8Array | undefined,
	coverageSizes: [] as number[],
	coverageReads: [] as string[],
	coverageContentsBytes: undefined as number | undefined,
	bmiReads: [] as Uint8Array[],
	failure: undefined as WebAssembly.RuntimeError | undefined
}));

vi.mock('../src/sysroot-fs.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/sysroot-fs.js')>();
	return {
		...actual,
		gccSysrootTree(...args: Parameters<typeof actual.gccSysrootTree>) {
			host.sysrootFiles = [...args[0].values()].map((bytes) => new WeakRef(bytes));
			return actual.gccSysrootTree(...args);
		}
	};
});

/** Deliberately synthetic host fixture. It does not compile C/C++ or validate GCC semantics. */
vi.mock('../src/module-loader.js', () => ({
	loadGccModuleFactory: vi.fn(async (source: Uint8Array) => ({
		revoke: vi.fn(),
		factory: async (options: {
			locateFile(path: string): string;
			print(line: string): void;
			printErr(line: string): void;
			instantiateWasm(
				imports: WebAssembly.Imports,
				ready: (instance: WebAssembly.Instance) => void
			): void;
		}) => {
			const tool = new TextDecoder().decode(source).replace('synthetic-fixture:', '');
			if (tool === 'ld' && host.beforeLink) await host.beforeLink();
			// Real binutils Emscripten loaders retain their pre-package names.
			options.locateFile(`${tool}${tool === 'as' || tool === 'ld' ? '-new' : ''}.wasm`);
			if (host.mode === `abort-factory-${tool}`) {
				options.print(`${tool} fixture stdout`);
				options.printErr(`${tool}: internal compiler error during initialization`);
				throw host.failure;
			}
			const files = new Map<string, Uint8Array>();
			const mkdirs: string[] = [];
			const mtimes = new Map<string, number>();
			const pchDirectory = '/sysroot/usr/include/x86_64-linux-gnu/c++/16/bits/stdc++.h.gch';
			const pchPath = pchDirectory + '/cached';
			const instance = await new Promise<WebAssembly.Instance>((resolve) => {
				options.instantiateWasm({}, resolve);
			});
			return {
				HEAPU8: new Uint8Array((instance!.exports.memory as WebAssembly.Memory).buffer),
				FS: {
					mkdirTree(path: string) {
						mkdirs.push(path);
					},
					rmdir() {},
					lookupPath(path: string) {
						return {
							node: {
								mode: 0o40755,
								node_ops: { readdir: () => [] as string[] },
								stream_ops: {} as { close?: () => void },
								contents: files.get(path)
							}
						};
					},
					unlink(path: string) {
						files.delete(path);
					},
					chdir() {},
					utime(path: string, _atime: number, mtime: number) {
						mtimes.set(path, mtime);
					},
					writeFile(path: string, bytes: Uint8Array, options?: { canOwn?: boolean }) {
						files.set(path, options?.canOwn ? bytes : Uint8Array.from(bytes));
					},
					readFile(path: string) {
						if (path.endsWith('.gcno')) host.coverageReads.push(path);
						if (!files.has(path)) throw new Error('fixture output missing');
						return files.get(path)!;
					},
					stat(path: string) {
						if (!files.has(path)) throw new Error('fixture coverage notes missing');
						return { size: host.coverageSizes.shift() ?? files.get(path)!.length };
					},
					ErrnoError: class {
						constructor(readonly errno: number) {}
					},
					createNode: (_parent: unknown, name: string, mode: number) => ({ name, mode }),
					// Record mounted files by reading them through the mount's own operations.
					mount(type: { mount(mount: object): FixtureNode }, _: object, path: string) {
						const visit = (node: FixtureNode, directory: string) => {
							for (const name of node.node_ops.readdir(node).slice(2)) {
								const child = node.node_ops.lookup(node, name);
								if (child.mode & 0o40000) visit(child, `${directory}/${name}`);
								else {
									const bytes = new Uint8Array(
										child.node_ops.getattr(child).size
									);
									child.stream_ops.read(
										{ node: child },
										bytes,
										0,
										bytes.length,
										0
									);
									files.set(`${directory}/${name}`, bytes);
								}
							}
						};
						visit(type.mount({}), path);
					}
				},
				callMain(argv: string[]) {
					let pchCandidate;
					const lookup = (path: string) => this.FS.lookupPath(path).node;
					const dir = lookup(pchDirectory);
					expect(lookup(pchPath).contents).toBeUndefined();
					if (dir.node_ops.readdir().includes('cached')) {
						pchCandidate = lookup(pchPath).contents;
						dir.stream_ops.close?.();
						expect(lookup(pchPath).contents).toBeUndefined();
						expect(lookup(pchDirectory + '/../stdc++.h').contents).toBeUndefined();
					}
					host.calls.push({ tool, argv, files, mkdirs, mtimes, pchCandidate });
					const bmi = files.get('/gcc-std-modules/std.gcm');
					if (bmi) {
						host.bmiReads.push(Uint8Array.from(bmi));
						if (host.mode === 'mutate-std-module') bmi.fill(0);
					}
					options.print(`${tool} fixture stdout`);
					if (host.diagnosticLine !== undefined) options.printErr(host.diagnosticLine);
					if (host.mode === 'diagnostics') {
						options.printErr('retained diagnostic before limit');
						options.printErr('x'.repeat(4 * 1024 * 1024));
					}
					if (host.mode === `abort-main-${tool}`) {
						options.printErr(`${tool}: internal compiler error during compilation`);
						throw host.failure;
					}
					const source = tool.startsWith('cc1')
						? files.get(argv[argv.indexOf('-o') - 1])
						: undefined;
					if (source?.[0] === 33 || host.mode === `fail-${tool}`) {
						options.printErr('synthetic failure');
						return 9;
					}
					if (host.mode === 'no-output') return 0;
					if (
						tool.startsWith('cc1') &&
						argv.includes('-ftest-coverage') &&
						host.mode !== 'no-notes'
					) {
						const stem = argv[argv.indexOf('-dumpbase') + 1].replace(
							/\.(?:c|cpp)$/u,
							''
						);
						// Raw transport bytes only; not a gcov format or compiler semantics fixture.
						files.set(
							`/workspace/${stem}.gcno`,
							host.coverageContentsBytes === undefined
								? new TextEncoder().encode(`raw-notes:${stem}\0\xff`)
								: new Uint8Array(host.coverageContentsBytes)
						);
					}
					if (argv.includes('--output-pch'))
						files.set(argv[argv.indexOf('--output-pch') + 1], encoder.encode('gpch'));
					const output = argv[argv.indexOf('-o') + 1];
					files.set(
						output,
						tool.startsWith('cc1')
							? new TextEncoder().encode(
									'# Synthetic assembly fixture, not GCC output\n.text\n'
								)
							: (host.output ??
									elf(
										tool === 'as' ? 1 : 2,
										host.mode === 'wrong-machine' ? 183 : 62,
										host.mode === 'dynamic'
									))
					);
					if (tool.startsWith('cc1') && host.mode === 'raw-assembly')
						files.set(output, Uint8Array.of(46, 255, 10));
					if (host.mode === 'exit-status') throw { name: 'ExitStatus', status: 0 };
					return 0;
				}
			};
		}
	}))
}));

const encoder = new TextEncoder();
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
// Only exports a memory. Using this proves host-Wasm/ELF separation, not GCC compilation.
const wasm = Uint8Array.from([
	0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 0, 1, 7, 10, 1, 6, 109, 101, 109, 111, 114, 121, 2, 0
]);

function elf(type: number, machine = 62, dynamic = false) {
	const needsLibrary = type === 2 && host.mode === 'shared-library';
	const bytes = new Uint8Array(needsLibrary ? 224 : type === 1 ? 64 : 121),
		view = new DataView(bytes.buffer);
	bytes.set([0x7f, 69, 76, 70, 2, 1, 1]);
	view.setUint16(16, type, true);
	view.setUint16(18, machine, true);
	view.setUint32(20, 1, true);
	view.setUint16(52, 64, true);
	if (type === 2) {
		view.setBigUint64(32, 64n, true);
		view.setUint16(54, 56, true);
		view.setUint16(56, 1, true);
		view.setUint32(64, dynamic ? 3 : 1, true);
		view.setUint32(68, 5, true);
		view.setBigUint64(24, 0x400078n, true);
		view.setBigUint64(80, 0x400000n, true);
		view.setBigUint64(96, BigInt(bytes.length), true);
		view.setBigUint64(104, BigInt(bytes.length), true);
		if (needsLibrary) {
			view.setBigUint64(24, 0x4000b0n, true);
			view.setUint16(56, 2, true);
			view.setUint32(120, 2, true); // PT_DYNAMIC
			view.setBigUint64(128, 192n, true);
			view.setBigUint64(152, 32n, true);
			view.setBigUint64(160, 32n, true);
			view.setBigInt64(192, 1n, true); // DT_NEEDED followed by DT_NULL
		}
		if (host.mode === 'entry-in-bss') view.setBigUint64(96, 120n, true);
		if (host.mode === 'non-executable-load') view.setUint32(68, 4, true);
		if (host.mode === 'truncated-load') view.setBigUint64(72, 512n, true);
	}
	return bytes;
}

function tar(path = 'usr/include/stdio.h', contents = Uint8Array.of(10)) {
	const bytes = new Uint8Array(2048);
	bytes.set(encoder.encode(path));
	for (const offset of [100, 108, 116]) bytes.set(encoder.encode('0000000\0'), offset);
	bytes.set(encoder.encode('00000000000\0'), 136);
	bytes.set(encoder.encode(`${contents.length.toString(8).padStart(11, '0')}\0`), 124);
	bytes[156] = 48;
	bytes.set(encoder.encode('ustar\0'), 257);
	bytes.set(contents, 512);
	bytes.fill(32, 148, 156);
	const checksum = bytes.subarray(0, 512).reduce((sum, value) => sum + value, 0);
	bytes.set(encoder.encode(`${checksum.toString(8).padStart(6, '0')}\0 `), 148);
	return bytes;
}

function bundle(
	archivePath?: string,
	version: '13.3.0' | '16.2.0' = '16.2.0',
	capabilities?: Record<string, unknown>
) {
	const major = version === '13.3.0' ? '13' : '16';
	const files = new Map<string, Uint8Array>([['sysroot.tar', tar(archivePath)]]);
	for (const tool of ['cc1', 'cc1plus', 'as', 'ld']) {
		files.set(`${tool}.mjs`, encoder.encode(`synthetic-fixture:${tool}`));
		files.set(`${tool}.wasm`, Uint8Array.from(wasm));
	}
	const assets = Object.fromEntries(
		[...files].map(([path, bytes]) => [
			path === 'sysroot.tar'
				? 'sysroot'
				: path.replace('.mjs', 'Js').replace('.wasm', 'Wasm'),
			{ path, sha256: hash(bytes), bytes: bytes.length }
		])
	);
	const manifest = {
		schemaVersion: 1,
		kind: 'gcc-x86_64-linux-gnu',
		host: 'wasm32-emscripten',
		target: 'x86_64-linux-gnu',
		compiler: { family: 'gcc', version },
		cpuProfiles: ['x86-64', 'avx2-fma'],
		linkMode: 'static',
		sysrootPath: '/sysroot',
		gccInstallation: `/sysroot/usr/lib/gcc/x86_64-linux-gnu/${major}`,
		resourceDir: `/sysroot/usr/lib/gcc/x86_64-linux-gnu/${major}/include`,
		assets,
		gnu: { gccVersion: major, glibcVersion: '2.39', distribution: 'Synthetic test fixture' },
		...(capabilities ? { capabilities } : {}),
		qualification: { status: 'unverified' }
	};
	const manifestBytes = encoder.encode(JSON.stringify(manifest));
	files.set('gcc-toolchain.v1.json', manifestBytes);
	const fetchImpl = vi.fn(async (url: string | URL | Request) => {
		const bytes = files.get(new URL(String(url)).pathname.split('/').at(-1)!);
		return bytes ? new Response(Uint8Array.from(bytes)) : new Response(null, { status: 404 });
	}) as unknown as typeof fetch;
	return {
		manifest,
		files,
		options: {
			manifestUrl: 'https://example.test/gcc/gcc-toolchain.v1.json',
			manifestSha256: hash(manifestBytes),
			fetchImpl
		}
	};
}

// These byte fixtures exercise host boundaries only, never real GCC code generation.
function wasiCommand(simd = false, relaxedSimd = false, atomics = false) {
	const vector = [0xfd, 0x0c, ...Array<number>(16).fill(0)];
	const body = [
		0,
		...(atomics ? [0xfe, 3, 0] : []),
		...(relaxedSimd
			? [...vector, ...vector, 0xfd, 0x80, 2, 0x1a]
			: simd
				? [...vector, 0x1a]
				: []),
		0x0b
	];
	return Uint8Array.from([
		0,
		97,
		115,
		109,
		1,
		0,
		0,
		0,
		1,
		4,
		1,
		0x60,
		0,
		0,
		3,
		2,
		1,
		0,
		5,
		3,
		1,
		0,
		1,
		7,
		19,
		2,
		6,
		...encoder.encode('memory'),
		2,
		0,
		6,
		...encoder.encode('_start'),
		0,
		0,
		10,
		body.length + 2,
		1,
		body.length,
		...body
	]);
}

function wasiObject(relaxedSimd = false, atomics = false) {
	// Relocatable identity function: exercises host receipts, not GCC semantics.
	const vector = [0xfd, 0x0c, ...Array<number>(16).fill(0)];
	const body = [
		0,
		...(atomics ? [0xfe, 3, 0] : []),
		...(relaxedSimd ? [...vector, ...vector, 0xfd, 0x80, 2, 0x1a] : []),
		0x20,
		0,
		0x0b
	];
	return Uint8Array.from([
		0,
		97,
		115,
		109,
		1,
		0,
		0,
		0,
		1,
		6,
		1,
		96,
		1,
		127,
		1,
		127,
		3,
		2,
		1,
		0,
		10,
		body.length + 2,
		1,
		body.length,
		...body,
		0,
		19,
		7,
		108,
		105,
		110,
		107,
		105,
		110,
		103,
		2,
		8,
		8,
		1,
		0,
		0,
		0,
		3,
		97,
		100,
		100,
		...(atomics
			? [
					0,
					26,
					15,
					...encoder.encode('target_features'),
					1,
					43,
					7,
					...encoder.encode('atomics')
				]
			: [])
	]);
}

function wasiBundle(
	linker = wasiCommand(),
	rtti = false,
	coverage = false,
	relaxedSimd = false,
	atomics = false,
	atomicProvider = true,
	tls = false,
	tlsProviders: readonly string[] = Object.values(gccTlsRuntimePaths),
	tlsLongDouble = tls,
	tlsHeader: 'present' | 'missing' | 'empty' = 'present',
	exceptions = false,
	exceptionProviders: readonly string[] = Object.values(gccExceptionRuntimePaths)
) {
	const fixture = bundle(atomics && atomicProvider ? 'lib/wasm32-wasi/libatomic.a' : undefined);
	if (tls || exceptions) {
		const records = [
			fixture.files.get('sysroot.tar')!.subarray(0, 1024),
			...(!tls || tlsHeader === 'missing'
				? []
				: [
						tar(
							'include/wasm32-wasi-tls/__errno.h',
							tlsHeader === 'empty' ? new Uint8Array() : undefined
						).subarray(0, 1024)
					]),
			...(tls ? tlsProviders : []).map((path) =>
				tar(path.slice('/sysroot/'.length)).subarray(0, 1024)
			),
			...(exceptions ? exceptionProviders : []).map((path) =>
				tar(path.slice('/sysroot/'.length)).subarray(0, 1024)
			)
		];
		const archive = new Uint8Array(records.length * 1024 + 1024);
		records.forEach((record, index) => archive.set(record, index * 1024));
		fixture.files.set('sysroot.tar', archive);
	}
	fixture.files.delete('gcc-toolchain.v1.json');
	fixture.files.delete('ld.mjs');
	fixture.files.set('ld.wasm', linker);
	const revision = (family: string) => ({
		family,
		repository: `https://example.test/${family}`,
		version: '17.0.0',
		commit: 'a'.repeat(40)
	});
	const manifest = {
		schemaVersion: 2,
		kind: 'gcc-wasm32-wasi',
		host: 'wasm32-emscripten',
		target: 'wasm32-wasi',
		compiler: revision('gcc'),
		assembler: revision('wabt'),
		linker: { ...revision('lld'), host: 'wasm32-wasi' },
		sysroot: revision('wasi-libc'),
		abi: 'wasm32-wasi-preview1',
		linkMode: 'static',
		sysrootPath: '/sysroot',
		gccInstallation: '/sysroot/lib/gcc/wasm32-wasi/17.0.0',
		resourceDir: '/sysroot/lib/gcc/wasm32-wasi/17.0.0/include',
		runtimeLibraries: [
			'/sysroot/lib/wasm32-wasi/libclang_rt.builtins-wasm32.a',
			...(atomics ? ['/sysroot/lib/wasm32-wasi/libatomic.a'] : [])
		],
		capabilities: {
			c: true,
			cpp: true,
			libc: true,
			libm: true,
			libstdcxx: rtti || exceptions,
			staticInitialization: coverage || exceptions,
			exceptions,
			rtti,
			threads: false,
			dynamicLinking: false,
			simd: true,
			...(relaxedSimd ? { relaxedSimd: true } : {}),
			...(atomics ? { atomics: true, sharedMemory: true } : {}),
			...(tls ? { tls: true, longDouble: tlsLongDouble } : {}),
			...(coverage ? { coverage: true } : {})
		},
		qualification: {
			status: relaxedSimd || atomics || tls || exceptions ? 'verified' : 'unverified'
		},
		assets: Object.fromEntries(
			[...fixture.files].map(([path, bytes]) => [
				path === 'sysroot.tar'
					? 'sysroot'
					: path.replace('.mjs', 'Js').replace('.wasm', 'Wasm'),
				{ path, sha256: hash(bytes), bytes: bytes.length }
			])
		)
	};
	const manifestBytes = encoder.encode(JSON.stringify(manifest));
	fixture.files.set('gcc-toolchain.v2.json', manifestBytes);
	return {
		...fixture.options,
		manifest,
		files: fixture.files,
		target: 'wasm32-wasi' as const,
		manifestUrl: 'https://example.test/gcc/gcc-toolchain.v2.json',
		manifestSha256: hash(manifestBytes)
	};
}

function moduleBundle(
	update?: (manifest: ReturnType<typeof stdModulesFixture>['manifest']) => void
) {
	const base = wasiBundle();
	const fixture = stdModulesFixture(base.manifest, wasiObject());
	update?.(fixture.manifest);
	const bytes = encoder.encode(JSON.stringify(fixture.manifest));
	base.files.set('gcc-toolchain.v2.json', bytes);
	const fetchImpl = vi.fn(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const path = new URL(String(url)).pathname.slice('/gcc/'.length);
		if (!path.startsWith('std-modules/')) return base.fetchImpl(url, init);
		const bytes = fixture.files.get(path);
		return bytes ? new Response(Uint8Array.from(bytes)) : new Response(null, { status: 404 });
	});
	return { ...base, ...fixture, fetchImpl, manifestSha256: hash(bytes) };
}

const optionalFetches = (fetchImpl: ReturnType<typeof moduleBundle>['fetchImpl']) =>
	fetchImpl.mock.calls.filter(([url]) => String(url).includes('/std-modules/'));
const moduleRequest = { code: 'import std;', standard: 'gnu++23', stdModules: true } as const;
function mockModuleLinker() {
	return vi.spyOn(wasiLinker, 'runWasiGccLinker').mockResolvedValue({
		exitCode: 0,
		output: wasiCommand(),
		peakMemoryBytes: 65536
	});
}

beforeEach(() => {
	host.calls.length = 0;
	host.sysrootFiles = [];
	host.diagnosticLine = undefined;
	host.mode = '';
	host.output = undefined;
	host.coverageSizes = [];
	host.coverageReads = [];
	host.coverageContentsBytes = undefined;
	host.bmiReads = [];
	host.failure = undefined;
});
afterEach(() => vi.restoreAllMocks());

describe('synthetic std module loading (not real compiler qualification)', () => {
	it('snapshots source and profile and reserves the compiler during lazy loading', async () => {
		const options = moduleBundle(),
			originalFetch = options.fetchImpl.getMockImplementation()!;
		let release!: () => void, entered!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const started = new Promise<void>((resolve) => {
			entered = resolve;
		});
		options.fetchImpl.mockImplementation(async (url, init) => {
			if (String(url).endsWith('/std-modules/std.gcm')) {
				entered();
				await gate;
			}
			return originalFetch(url, init);
		});
		const compiler = await createGccCompiler(options);
		host.output = wasiObject();
		mockModuleLinker();
		const source = encoder.encode('import std.compat;');
		const request: WasiGccCompileRequest = {
			...moduleRequest,
			files: [{ path: 'part.cpp', contents: source }],
			sources: ['part.cpp']
		};
		const compiling = compiler.compile(request);
		await started;
		await expect(compiler.compile({ code: '', emit: 'object' })).rejects.toThrow('busy');
		Object.assign(request, {
			code: 'changed',
			standard: 'gnu++20',
			stdModules: false,
			simd: true
		});
		source.fill(0);
		release();
		expect((await compiling).exitCode).toBe(0);
		const frontends = host.calls.filter((call) => call.tool === 'cc1plus');
		expect(frontends).toHaveLength(2);
		for (const call of frontends) {
			expect(call.argv).toContain('-std=gnu++23');
			expect(call.argv).toContain('-mno-simd128');
			expect(new TextDecoder().decode(call.files.get('/workspace/main.cpp'))).toBe(
				'import std;'
			);
			expect(new TextDecoder().decode(call.files.get('/workspace/part.cpp'))).toBe(
				'import std.compat;'
			);
		}
		compiler.dispose();
	});

	it('prevents cache installation and tool creation when disposed during lazy loading', async () => {
		const options = moduleBundle(),
			originalFetch = options.fetchImpl.getMockImplementation()!;
		let release!: () => void, entered!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const started = new Promise<void>((resolve) => {
			entered = resolve;
		});
		options.fetchImpl.mockImplementation(async (url, init) => {
			if (String(url).endsWith('/std-modules/std.gcm')) {
				entered();
				await gate;
			}
			return originalFetch(url, init);
		});
		const compiler = await createGccCompiler(options),
			compiling = compiler.compile(moduleRequest);
		await started;
		compiler.dispose();
		release();
		await expect(compiling).rejects.toThrow('disposed');
		await expect(compiler.compile(moduleRequest)).rejects.toThrow('disposed');
		expect(host.calls).toHaveLength(0);
		expect(optionalFetches(options.fetchImpl)).toHaveLength(1);
	});

	it('checks optional byte limits and initializer member identities before tool execution', async () => {
		const oversized = moduleBundle((value) => {
			value.stdModules.modules[0].bmi.bytes = 4096;
		});
		const compiler = await createGccCompiler({ ...oversized, maxAssetBytes: 2048 });
		await expect(compiler.compile(moduleRequest)).rejects.toThrow('configured byte limit');
		expect(optionalFetches(oversized.fetchImpl)).toHaveLength(0);
		compiler.dispose();
		const mismatched = moduleBundle((value) => {
			value.stdModules.initializerArchive.members[0].sha256 = 'f'.repeat(64);
		});
		const other = await createGccCompiler(mismatched);
		await expect(other.compile(moduleRequest)).rejects.toThrow(
			'initializer member identity mismatch'
		);
		expect(host.calls).toHaveLength(0);
		other.dispose();
	});

	it.each([
		{ standard: undefined },
		{ standard: 'c++23' },
		{ standard: 'gnu++20' },
		{ cpu: 'avx2' },
		{ language: 'c', standard: 'gnu17' },
		{ optimization: '3' },
		{ emit: 'object' },
		{ emit: 'assembly' },
		{ preprocessed: true },
		{ defines: ['_GLIBCXX_USE_CXX11_ABI=0'] },
		{ linkInputs: [{}] },
		{ simd: true },
		{ relaxedSimd: true },
		{ exceptions: true },
		{ rtti: true },
		{ atomics: true },
		{ tls: true },
		{ sharedMemory: {} },
		{ debug: true },
		{ coverage: true },
		{ threads: true },
		{ dynamicLinking: true },
		{ flags: ['-fmodule-mapper=evil'] },
		{ stdModules: 'true' }
	])(
		'rejects %j through the public API before optional fetch or tool instantiation',
		async (update) => {
			const options = moduleBundle(),
				compiler = await createGccCompiler(options);
			await expect(
				compiler.compile({ ...moduleRequest, ...update } as never)
			).rejects.toThrow();
			expect(optionalFetches(options.fetchImpl)).toHaveLength(0);
			expect(host.calls).toHaveLength(0);
			compiler.dispose();
		}
	);

	it('requires both independent qualification statuses before loading modules', async () => {
		for (const outer of [true, false]) {
			const options = moduleBundle((value) => {
				(outer ? value.qualification : value.stdModules.qualification).status =
					'unverified';
			});
			const compiler = await createGccCompiler(options);
			await expect(compiler.compile(moduleRequest)).rejects.toThrow('separately qualified');
			expect(optionalFetches(options.fetchImpl)).toHaveLength(0);
			compiler.dispose();
		}
	});

	it('does not retain corrupted fetch bytes and still supports headers and later retries', async () => {
		const options = moduleBundle(),
			originalFetch = options.fetchImpl.getMockImplementation()!;
		let corrupt = true;
		options.fetchImpl.mockImplementation(async (url, init) => {
			if (String(url).endsWith('/std-modules/std.gcm') && corrupt) {
				corrupt = false;
				const bytes = Uint8Array.from(options.files.get('std-modules/std.gcm')!);
				bytes[0] ^= 1;
				return new Response(bytes);
			}
			return originalFetch(url, init);
		});
		const compiler = await createGccCompiler(options);
		host.output = wasiObject();
		await expect(compiler.compile(moduleRequest)).rejects.toThrow(/integrity|SHA-256/u);
		expect(host.calls).toHaveLength(0);
		expect(
			(await compiler.compile({ code: '#include <vector>', emit: 'object' })).exitCode
		).toBe(0);
		mockModuleLinker();
		expect((await compiler.compile(moduleRequest)).exitCode).toBe(0);
		compiler.dispose();
		const retry = await createGccCompiler(options);
		expect((await retry.compile(moduleRequest)).exitCode).toBe(0);
		expect(
			optionalFetches(options.fetchImpl).filter(([url]) => String(url).endsWith('/std.gcm'))
		).toHaveLength(3);
		retry.dispose();
	});

	it('fetches no optional bytes for headers, then reuses verified cache with fresh BMI copies', async () => {
		const options = moduleBundle(),
			linker = mockModuleLinker();
		const compiler = await createGccCompiler(options);
		host.output = wasiObject();
		for (const stdModules of [undefined, false])
			await compiler.compile({ code: '#include <vector>', emit: 'object', stdModules });
		expect(optionalFetches(options.fetchImpl)).toHaveLength(0);
		expect(host.calls.every((call) => !call.files.has('/gcc-std-modules/std.gcm'))).toBe(true);
		host.mode = 'mutate-std-module';
		for (let run = 0; run < 2; run++) {
			const result = await compiler.compile({
				...moduleRequest,
				files: [
					{ path: 'part.cpp', contents: 'import std.compat;' },
					{ path: 'gcm.cache/std.gcm', contents: 'untrusted caller bytes' },
					{ path: 'mapper.txt', contents: 'std /workspace/gcm.cache/std.gcm' }
				],
				sources: ['part.cpp']
			});
			expect(result.exitCode).toBe(0);
		}
		expect(optionalFetches(options.fetchImpl)).toHaveLength(4);
		expect(host.bmiReads).toHaveLength(4);
		for (const bytes of host.bmiReads)
			expect(bytes).toEqual(options.files.get('std-modules/std.gcm'));
		for (const call of host.calls.filter((call) =>
			call.files.has('/gcc-std-modules/std.gcm')
		)) {
			expect(call.tool).toBe('cc1plus');
			expect(new TextDecoder().decode(call.files.get('/gcc-std-modules/mapper.txt'))).toBe(
				'std /gcc-std-modules/std.gcm\nstd.compat /gcc-std-modules/std.compat.gcm\n'
			);
			expect(call.argv).toContain('-fmodule-mapper=/gcc-std-modules/mapper.txt');
		}
		for (const call of linker.mock.calls) {
			const files = new Map(call[2]);
			expect(files.has('/gcc-std-modules/libstdc++modules.a')).toBe(true);
			expect(files.has('/gcc-std-modules/libwasi-emulated-signal.a')).toBe(true);
			expect(files.has('/gcc-std-modules/std.gcm')).toBe(false);
		}
		compiler.dispose();
	});
});

describe('synthetic GCC host contract (not real compiler qualification)', () => {
	it('requires every separate exception provider before creating tool instances', async () => {
		for (const missing of Object.values(gccExceptionRuntimePaths)) {
			const factories = vi.mocked(loadGccModuleFactory).mock.calls.length;
			await expect(
				createGccCompiler(
					wasiBundle(
						undefined,
						false,
						false,
						false,
						false,
						true,
						false,
						undefined,
						false,
						'present',
						true,
						Object.values(gccExceptionRuntimePaths).filter((value) => value !== missing)
					)
				)
			).rejects.toThrow('missing its qualified runtime archive: ' + missing);
			expect(vi.mocked(loadGccModuleFactory).mock.calls).toHaveLength(factories);
		}
	});

	it('retains explicit exceptions on generated object receipts and actual Wasm execution', async () => {
		const options = wasiBundle(
			undefined,
			false,
			false,
			false,
			false,
			true,
			false,
			undefined,
			false,
			'present',
			true
		);
		const compiler = await createGccCompiler(options);
		const legacy = await createGccCompiler(wasiBundle());
		try {
			host.output = exceptionObject();
			await expect(
				legacy.compile({ code: '', language: 'cpp', exceptions: true })
			).rejects.toThrow(/exceptions.*qualified/);
			expect(host.calls).toHaveLength(0);
			const { artifact, stages } = await compiler.compile({
				code: '',
				language: 'cpp',
				emit: 'object',
				exceptions: true
			});
			expect(artifact).toMatchObject({
				exceptions: true,
				wasm: { features: { exceptions: true } },
				linkInput: { profile: { exceptions: true, language: 'cpp' } }
			});
			expect(stages[0].argv).toContain('-fexceptions');
			expect(stages[1].argv).toContain('--enable-exceptions');
			const calls = host.calls.length,
				fetches = vi.mocked(options.fetchImpl).mock.calls.length;
			const input = { ...artifact!.linkInput!, path: 'exceptions.o', bytes: artifact!.bytes };
			await expect(
				compiler.compile({ code: '', language: 'cpp', linkInputs: [input] })
			).rejects.toThrow('exception profile differs');
			expect(host.calls).toHaveLength(calls);
			expect(vi.mocked(options.fetchImpl).mock.calls).toHaveLength(fetches);
			const executable = {
				...artifact!,
				bytes: exceptionProgram(),
				format: 'wasm-executable' as const
			};
			await expect(compiler.run(executable)).resolves.toMatchObject({
				exitCode: 0,
				stdout: ''
			});
			await expect(legacy.run(executable)).rejects.toThrow(/exception.*qualified/);
			await expect(compiler.run({ ...executable, exceptions: undefined })).rejects.toThrow(
				/exceptions.*opt-in/
			);
			host.output = wasiObject();
			const ordinary = await compiler.compile({ code: '', emit: 'object' });
			expect(ordinary.artifact).not.toHaveProperty('exceptions');
			expect(ordinary.artifact!.linkInput!.profile).not.toHaveProperty('exceptions');
			expect(ordinary.artifact!.wasm!.features).not.toHaveProperty('exceptions');
		} finally {
			compiler.dispose();
			legacy.dispose();
		}
	});

	it('rejects a generated exception object missing tag relocation before issuing its receipt', async () => {
		const compiler = await createGccCompiler(
			wasiBundle(
				undefined,
				false,
				false,
				false,
				false,
				true,
				false,
				undefined,
				false,
				'present',
				true
			)
		);
		try {
			host.output = exceptionObject({ noRelocation: true });
			await expect(
				compiler.compile({ code: '', language: 'cpp', emit: 'object', exceptions: true })
			).rejects.toThrow(/missing.*tag relocation/);
		} finally {
			compiler.dispose();
		}
	});
	it('captures private raw per-frontend notes and marks covered objects without changing plain receipts', async () => {
		host.output = wasiObject();
		const compiler = await createGccCompiler(wasiBundle(undefined, true, true));
		try {
			for (const language of ['c', 'cpp'] as const) {
				for (const optimization of ['0', '2'] as const) {
					const result = await compiler.compile({
						code: 'fixture',
						language,
						optimization,
						emit: 'object',
						coverage: true
					});
					expect(result.coverage).toMatchObject({
						format: 'gcc-gcov',
						compilerVersion: '17.0.0',
						compilerCommit: 'a'.repeat(40)
					});
					const note = result.coverage!.notes[0];
					expect(note.path).toBe('program.gcno');
					expect(note.dataPath).toBe('/profile/program.gcda');
					const frontEnd = host.calls.at(-2)!;
					expect(note.contents).toEqual(frontEnd.files.get('/workspace/program.gcno'));
					expect(note.contents).not.toBe(frontEnd.files.get('/workspace/program.gcno'));
					expect(host.calls.at(-1)!.files.has('/workspace/program.gcno')).toBe(false);
					frontEnd.files.get('/workspace/program.gcno')!.fill(0);
					expect(new TextDecoder().decode(note.contents)).toContain('raw-notes:program');
					expect(result.artifact!.linkInput!.profile.coverage).toBe(true);
					const before = host.calls.length;
					for (const coverage of [undefined, false])
						await expect(
							compiler.compile({
								code: '',
								language,
								coverage,
								linkInputs: [
									{
										path: 'covered.o',
										bytes: result.artifact!.bytes,
										...result.artifact!.linkInput!
									}
								]
							})
						).rejects.toThrow('coverage link inputs are currently unsupported');
					expect(host.calls).toHaveLength(before);
					const plain = await compiler.compile({
						code: 'fixture',
						language,
						emit: 'object'
					});
					const disabled = await compiler.compile({
						code: 'fixture',
						language,
						emit: 'object',
						coverage: false
					});
					expect(disabled.artifact!.linkInput).toEqual(plain.artifact!.linkInput);
					expect(plain.artifact!.linkInput!.profile).not.toHaveProperty('coverage');
					expect(plain).not.toHaveProperty('coverage');
				}
			}
		} finally {
			compiler.dispose();
		}
	});

	it('retains ordered per-unit notes and fixed profile paths on covered executables', async () => {
		host.output = wasiObject();
		vi.spyOn(wasiLinker, 'runWasiGccLinker').mockResolvedValue({
			exitCode: 0,
			peakMemoryBytes: 65536,
			output: wasiCommand()
		});
		const compiler = await createGccCompiler(wasiBundle(undefined, false, true));
		try {
			const result = await compiler.compile({
				code: 'fixture',
				language: 'c',
				coverage: true,
				files: [
					{ path: 'left/helper.c', contents: 'fixture left' },
					{ path: 'right/helper.c', contents: 'fixture right' }
				],
				sources: ['left/helper.c', 'right/helper.c']
			});
			expect(result.coverage!.notes.map(({ path }) => path)).toEqual([
				'program.gcno',
				'program.1.gcno',
				'program.2.gcno'
			]);
			expect(host.coverageReads).toEqual([
				'/workspace/program.gcno',
				'/workspace/program.1.gcno',
				'/workspace/program.2.gcno'
			]);
			expect(result.artifact!.coverage).toEqual({
				format: 'gcc-gcov',
				directory: '/profile',
				dataPaths: [
					'/profile/program.gcda',
					'/profile/program.1.gcda',
					'/profile/program.2.gcda'
				]
			});
		} finally {
			compiler.dispose();
		}
	});

	it('requires bounded notes before later tools and recovers after failed coverage requests', async () => {
		host.output = wasiObject();
		const compiler = await createGccCompiler(wasiBundle(undefined, false, true));
		try {
			const result = await compiler.compile({
				code: '!synthetic failure',
				language: 'c',
				coverage: true,
				files: [{ path: 'helper.c', contents: 'fixture' }],
				sources: ['helper.c']
			});
			expect(result.exitCode).toBe(9);
			expect(result.artifact).toBeUndefined();
			expect(result.coverage).toBeUndefined();
			expect(host.coverageReads).toHaveLength(0);
			host.mode = 'no-notes';
			await expect(
				compiler.compile({ code: 'fixture', language: 'c', emit: 'object', coverage: true })
			).rejects.toThrow('coverage notes missing');
			expect(host.calls.at(-1)!.tool).toBe('cc1');
			host.mode = '';
			for (const size of [0, 16 * 1024 * 1024 + 1, Number.NaN]) {
				host.coverageSizes = [size];
				const reads = host.coverageReads.length;
				await expect(
					compiler.compile({
						code: 'fixture',
						language: 'c',
						emit: 'object',
						coverage: true
					})
				).rejects.toThrow('16 MiB per file or 64 MiB total');
				expect(host.coverageReads).toHaveLength(reads);
			}
			host.coverageSizes = [1];
			await expect(
				compiler.compile({ code: 'fixture', language: 'c', emit: 'object', coverage: true })
			).rejects.toThrow('invalid filesystem size');
			const recovered = await compiler.compile({
				code: 'fixture',
				language: 'c',
				emit: 'assembly',
				coverage: true
			});
			expect(recovered.coverage!.notes.map(({ path }) => path)).toEqual(['program.gcno']);
		} finally {
			compiler.dispose();
		}
	});

	it('bounds aggregate notes before reading the file that crosses 64 MiB', async () => {
		host.output = wasiObject();
		host.coverageContentsBytes = 16 * 1024 * 1024;
		const compiler = await createGccCompiler(wasiBundle(undefined, false, true));
		try {
			const sources = Array.from({ length: 4 }, (_, i) => `unit${i}.c`);
			await expect(
				compiler.compile({
					code: 'fixture',
					language: 'c',
					coverage: true,
					sources,
					files: sources.map((path) => ({ path, contents: 'fixture' }))
				})
			).rejects.toThrow('64 MiB total');
			expect(host.coverageReads).toHaveLength(4);
			expect(host.calls.at(-1)!.tool).toBe('cc1');
		} finally {
			compiler.dispose();
		}
	});

	it.each(['wasm', 'loader'] as const)(
		'preserves the original %s initialization failure',
		async (phase) => {
			const failure = new Error(`synthetic ${phase} initialization failure`);
			if (phase === 'wasm') vi.spyOn(WebAssembly, 'compile').mockRejectedValueOnce(failure);
			else vi.mocked(loadGccModuleFactory).mockRejectedValueOnce(failure);
			await expect(createCrossGccCompiler(bundle().options)).rejects.toBe(failure);
		}
	);

	it('initializes an eager compiler without AbortSignal.any when no signal is supplied', async () => {
		const any = vi.spyOn(AbortSignal, 'any');
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			expect(any).not.toHaveBeenCalled();
		} finally {
			compiler.dispose();
		}
	});

	it('preserves cancellation while compiling tools and runs no loader', async () => {
		const controller = new AbortController();
		const failure = new DOMException('synthetic initialization cancellation', 'AbortError');
		const compile = WebAssembly.compile.bind(WebAssembly);
		vi.spyOn(WebAssembly, 'compile').mockImplementationOnce(async (bytes) => {
			const module = await compile(bytes);
			controller.abort(failure);
			return module;
		});
		const loader = vi.mocked(loadGccModuleFactory);
		loader.mockClear();
		await expect(
			createCrossGccCompiler({ ...bundle().options, signal: controller.signal })
		).rejects.toBe(failure);
		expect(loader).not.toHaveBeenCalled();
	});

	it('preserves cancellation during initialization and releases prepared loaders', async () => {
		const controller = new AbortController();
		const failure = new DOMException('synthetic initialization cancellation', 'AbortError');
		const loader = vi.mocked(loadGccModuleFactory);
		const load = loader.getMockImplementation()!;
		loader.mockImplementationOnce(async (source) => {
			const loaded = await load(source);
			controller.abort(failure);
			return loaded;
		});
		await expect(
			createCrossGccCompiler({ ...bundle().options, signal: controller.signal })
		).rejects.toBe(failure);
		const loaded = await loader.mock.results.at(-1)!.value;
		expect(loaded.revoke).toHaveBeenCalledOnce();
	});

	it('releases extracted sysroot bytes while the disposed compiler remains reachable', async () => {
		setFlagsFromString('--expose_gc');
		const collect = runInNewContext('gc') as () => void;
		setFlagsFromString('--no-expose_gc');
		const compiler = await createCrossGccCompiler(bundle().options);
		expect(host.sysrootFiles).toHaveLength(1);
		compiler.dispose();
		// WeakRefs keep their targets alive for the current job. Collect only after
		// crossing an event-loop boundary, without dereferencing between collections.
		for (let iteration = 0; iteration < 5; iteration++) {
			await new Promise<void>((resolve) => setImmediate(resolve));
			collect();
		}
		expect(host.sysrootFiles.map((file) => file.deref())).toEqual([undefined]);
		await expect(compiler.compile({ code: '' })).rejects.toThrow('disposed');
	});

	it('releases assembly buffers from earlier units before starting the x86 linker', async () => {
		setFlagsFromString('--expose_gc');
		const collect = runInNewContext('gc') as () => void;
		setFlagsFromString('--no-expose_gc');
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			const beforeLink = vi.fn(async () => {
				const refs = ['program.s', 'program.1.s'].map(
					(name) => new WeakRef(host.calls.at(-1)!.files.get('/workspace/' + name)!)
				);
				// Discard the synthetic host's inspection records so only the compiler can retain the bytes.
				for (const call of host.calls) call.files.clear();
				for (let attempt = 0; attempt < 3; attempt++) {
					await new Promise<void>((resolve) => setImmediate(resolve));
					collect();
				}
				expect(refs.map((ref) => ref.deref())).toEqual([undefined, undefined]);
			});
			host.beforeLink = beforeLink;
			const result = await compiler.compile({
				code: 'int main() {}',
				files: [
					{ path: 'lib.cpp', contents: 'int f() {}' },
					{ path: 'other.c', contents: 'int g() {}' }
				],
				sources: ['lib.cpp', 'other.c']
			});
			expect(result.exitCode).toBe(0);
			expect(beforeLink).toHaveBeenCalledOnce();
		} finally {
			host.beforeLink = undefined;
			compiler.dispose();
		}
	});

	it('loads only the required WASI tools and reuses inspected commands across byte transfers', async () => {
		const options = wasiBundle();
		const linker = mockModuleLinker();
		const compiler = await createGccCompiler({ ...options, lazyTools: true });
		const loaded = () =>
			options.fetchImpl.mock.calls.map(([url]) => String(url).split('/').pop());
		host.output = wasiObject();
		try {
			expect(loaded()).toEqual(['gcc-toolchain.v2.json', 'sysroot.tar']);
			await compiler.compile({ code: '', language: 'c', emit: 'assembly' });
			expect(loaded().slice(2).sort()).toEqual(['cc1.mjs', 'cc1.wasm']);
			const { artifact } = await compiler.compile({
				code: '',
				language: 'c',
				files: [{ path: 'local.h', contents: 'header' }]
			});
			expect(loaded().slice(4).sort()).toEqual(['as.mjs', 'as.wasm', 'ld.wasm']);
			expect([...host.calls.at(-1)!.files.keys()]).toEqual([
				'/workspace/program.wat',
				'/workspace/program.o'
			]);
			expect([...new Map(linker.mock.calls[0][2]).keys()]).toEqual(['/workspace/program.o']);
			const compile = vi.spyOn(WebAssembly, 'compile');
			const transferred = structuredClone(artifact!, {
				transfer: [artifact!.bytes.buffer as ArrayBuffer]
			});
			await expect(compiler.run(transferred)).resolves.toMatchObject({ exitCode: 0 });
			expect(compile).not.toHaveBeenCalled();
			transferred.bytes[0] = 42;
			await expect(compiler.run(transferred)).rejects.toThrow(/WebAssembly 1 binary/);
		} finally {
			compiler.dispose();
		}
	});

	it('validates the pinned WASI linker command ABI during loading', async () => {
		await expect(createGccCompiler(wasiBundle(wasm))).rejects.toThrow(
			'must export memory and _start'
		);
	});

	it('binds reusable object receipts and validates private link inputs before front-end calls', async () => {
		host.output = wasiObject();
		const compiler = await createGccCompiler(wasiBundle());
		try {
			const produced = await compiler.compile({
				code: 'fixture',
				language: 'c',
				emit: 'object'
			});
			const artifact = produced.artifact!;
			expect(artifact.linkInput).toEqual({
				format: 'wasm-object',
				sha256: hash(artifact.bytes),
				profile: {
					target: 'wasm32-wasi',
					abi: 'wasm32-wasi-preview1',
					simd: false,
					compatibility: {
						kind: 'gcc-bundle',
						manifestSha256: compiler.identity.manifestSha256,
						sysrootSha256: compiler.identity.sysrootSha256
					}
				}
			});
			const input = { ...artifact.linkInput!, path: 'reuse.o', bytes: artifact.bytes };
			const before = host.calls.length;
			const rejected = compiler.compile({
				code: '',
				language: 'c',
				linkInputs: [{ ...input, sha256: '0'.repeat(64) }]
			});
			await expect(compiler.compile({ code: 'overlap' })).rejects.toThrow('busy');
			await expect(rejected).rejects.toThrow('SHA-256 mismatch');
			expect(host.calls).toHaveLength(before);
			// A failing source is enough to observe that validation, snapshots, and identity
			// propagation completed; no synthetic executable is substituted for a linker.
			const pending = compiler.compile({
				code: '!source error',
				language: 'c',
				linkInputs: [input]
			});
			artifact.bytes.fill(255);
			const result = await pending;
			expect(result.exitCode).toBe(9);
			expect(result.artifact).toBeUndefined();
			expect(result.linkInputs?.[0]).toMatchObject({ path: 'reuse.o', sha256: input.sha256 });
			expect(host.calls.at(-1)!.files.get('/link-inputs/reuse.o')?.[0]).toBe(0);
		} finally {
			compiler.dispose();
		}
	});

	it('records known language/RTTI modes and rejects incompatible inputs before frontend calls', async () => {
		host.output = wasiObject();
		const compiler = await createGccCompiler(wasiBundle(undefined, true));
		try {
			const artifacts = [];
			for (const request of [
				{ language: 'c' as const },
				{ language: 'cpp' as const },
				{ language: 'cpp' as const, rtti: true }
			]) {
				const result = await compiler.compile({
					code: 'fixture',
					emit: 'object',
					...request
				});
				const profile = result.artifact!.linkInput!.profile;
				expect(profile.language).toBe(request.language);
				if (request.language === 'c') expect(profile).not.toHaveProperty('rtti');
				else expect(profile.rtti).toBe(request.rtti === true);
				artifacts.push(result.artifact!);
			}
			const inputs = artifacts.map((artifact) => ({
				...artifact.linkInput!,
				bytes: artifact.bytes,
				path: 'reuse.o'
			}));
			const before = host.calls.length;
			for (const [input, rtti] of [
				[inputs[1], true],
				[inputs[2], false]
			] as const)
				await expect(
					compiler.compile({ code: '', language: 'cpp', rtti, linkInputs: [input] })
				).rejects.toThrow('C++ RTTI profile');
			const { language: _language, rtti: _rtti, ...legacy } = inputs[0].profile;
			await expect(
				compiler.compile({
					code: '',
					rtti: true,
					linkInputs: [{ ...inputs[0], profile: legacy }]
				})
			).rejects.toThrow('unknown legacy language');
			await expect(compiler.compile({ code: '', language: 'c', rtti: true })).rejects.toThrow(
				'C++ source'
			);
			expect(host.calls).toHaveLength(before);
			// Validation reaches the synthetic failing frontend for known C and matching C++.
			for (const input of [inputs[0], inputs[2]]) {
				const result = await compiler.compile({
					code: '!source failure',
					rtti: true,
					linkInputs: [input]
				});
				expect(result.exitCode).toBe(9);
				expect(result.linkInputs?.[0].profile).toEqual(input.profile);
				expect(host.calls.at(-1)?.argv).toContain('-frtti');
			}
		} finally {
			compiler.dispose();
		}
	});

	it('rejects RTTI opt-in against an old bundle before any tool runs', async () => {
		const compiler = await createGccCompiler(wasiBundle());
		try {
			await expect(compiler.compile({ code: '', rtti: true })).rejects.toThrow(
				'does not support RTTI'
			);
			expect(host.calls).toHaveLength(0);
		} finally {
			compiler.dispose();
		}
	});

	it('refuses unrequested SIMD in assembled output and permits the explicit capable-bundle opt-in', async () => {
		host.output = Uint8Array.from([
			...wasiCommand(true),
			0,
			9,
			7,
			...encoder.encode('linking'),
			2
		]);
		const compiler = await createGccCompiler(wasiBundle());
		try {
			await expect(
				compiler.compile({ code: 'fixture', language: 'c', emit: 'object' })
			).rejects.toThrow('SIMD without an enabled SIMD compilation request');
			const result = await compiler.compile({
				code: 'fixture',
				language: 'c',
				emit: 'object',
				simd: true
			});
			expect(result.artifact?.wasm?.features).toEqual({
				simd128: true,
				relaxedSimd: false,
				atomics: false,
				bulkMemory: false
			});
			expect(result.stages[0].argv).toContain('-msimd128');
		} finally {
			compiler.dispose();
		}
	});

	it.each(['missing', 'empty'] as const)(
		'rejects a %s TLS errno header before creating tool instances',
		async (header) => {
			await expect(
				createGccCompiler(
					wasiBundle(
						undefined,
						false,
						false,
						false,
						false,
						true,
						true,
						undefined,
						true,
						header
					)
				)
			).rejects.toThrow('missing its qualified errno header');
			expect(host.calls).toHaveLength(0);
		}
	);

	it('requires every integrity-bound TLS provider before creating tool instances', async () => {
		for (const missing of Object.values(gccTlsRuntimePaths)) {
			const providers = Object.values(gccTlsRuntimePaths).filter((path) => path !== missing);
			await expect(
				createGccCompiler(
					wasiBundle(undefined, false, false, false, false, true, true, providers)
				)
			).rejects.toThrow('missing its qualified runtime archive: ' + missing);
			expect(host.calls).toHaveLength(0);
		}
		const ordinaryProviders = Object.values(gccTlsRuntimePaths).filter(
			(path) => path !== gccTlsRuntimePaths.ordinaryLongDouble
		);
		const withoutLongDouble = await createGccCompiler(
			wasiBundle(undefined, false, false, false, false, true, true, ordinaryProviders, false)
		);
		withoutLongDouble.dispose();
	});

	it('binds TLS object metadata, receipts and ordinary execution to the explicit profile', async () => {
		host.output = tlsObject();
		const options = wasiBundle(undefined, false, false, false, false, true, true);
		const compiler = await createGccCompiler(options);
		const legacy = await createGccCompiler(wasiBundle());
		try {
			await expect(compiler.compile({ code: '', emit: 'object' })).rejects.toThrow(
				/TLS.*explicit opt-in/
			);
			const count = host.calls.length;
			await expect(legacy.compile({ code: '', emit: 'object', tls: true })).rejects.toThrow(
				/TLS.*qualified/
			);
			expect(host.calls).toHaveLength(count);
			const { artifact, stages } = await compiler.compile({
				code: '',
				language: 'cpp',
				emit: 'object',
				tls: true
			});
			expect(artifact).toMatchObject({
				tls: true,
				wasm: { features: { tls: true, atomics: false } },
				linkInput: { profile: { tls: true } }
			});
			expect(artifact).not.toHaveProperty('atomics');
			expect(stages[0].argv).toContain('-mtls');
			expect(stages[1].argv).toContain('--enable-threads');
			host.output = wasiObject(false, true);
			await expect(compiler.compile({ code: '', emit: 'object', tls: true })).rejects.toThrow(
				'atomic instructions require explicit opt-in'
			);
			host.output = tlsObject();
			const input = { ...artifact!.linkInput!, bytes: artifact!.bytes, path: 'tls.o' };
			const fetchCount = vi.mocked(options.fetchImpl).mock.calls.length,
				toolCount = host.calls.length;
			await expect(
				compiler.compile({ code: '', language: 'cpp', linkInputs: [input] })
			).rejects.toThrow('TLS profile differs');
			expect(vi.mocked(options.fetchImpl).mock.calls).toHaveLength(fetchCount);
			expect(host.calls).toHaveLength(toolCount);
			const executable = {
				...artifact!,
				format: 'wasm-executable' as const,
				bytes: wasiCommand()
			};
			await expect(compiler.run(executable)).resolves.toMatchObject({
				exitCode: 0,
				stdout: ''
			});
			await expect(legacy.run(executable)).rejects.toThrow(/TLS.*qualified/);
			const runtimeAtomics = { ...executable, bytes: wasiCommand(false, false, true) };
			await expect(compiler.run(runtimeAtomics)).resolves.toMatchObject({
				exitCode: 0,
				stdout: ''
			});
			await expect(compiler.run({ ...runtimeAtomics, tls: undefined })).rejects.toThrow(
				'atomic instructions require explicit opt-in'
			);
			host.output = wasiObject();
			const ordinary = await compiler.compile({ code: '', emit: 'object' });
			expect(ordinary.artifact).not.toHaveProperty('tls');
			expect(ordinary.artifact!.linkInput!.profile).not.toHaveProperty('tls');
			expect(ordinary.artifact!.wasm!.features).not.toHaveProperty('tls');
		} finally {
			compiler.dispose();
			legacy.dispose();
		}
	});

	it('binds atomic compilation receipts and private execution to the selected qualified provider', async () => {
		await expect(
			createGccCompiler(wasiBundle(undefined, false, false, false, true, false))
		).rejects.toThrow('missing its qualified libatomic archive');
		host.output = wasiObject(false, true);
		const options = wasiBundle(undefined, false, false, false, true);
		const compiler = await createGccCompiler(options);
		const legacy = await createGccCompiler(wasiBundle());
		try {
			await expect(compiler.compile({ code: '', emit: 'object' })).rejects.toThrow(
				'require explicit opt-in'
			);
			const count = host.calls.length;
			await expect(
				legacy.compile({ code: '', emit: 'object', atomics: true })
			).rejects.toThrow('qualified capable bundle');
			expect(host.calls).toHaveLength(count);
			const { artifact } = await compiler.compile({
				code: '',
				emit: 'object',
				atomics: true
			});
			expect(artifact).toMatchObject({
				atomics: true,
				wasm: { features: { atomics: true } },
				linkInput: { profile: { atomics: true } }
			});
			const input = { ...artifact!.linkInput!, bytes: artifact!.bytes, path: 'atomic.o' };
			const fetchCount = vi.mocked(options.fetchImpl).mock.calls.length,
				toolCount = host.calls.length;
			await expect(
				compiler.compile({
					code: '',
					atomics: true,
					sharedMemory: { entry: 'entry', initialPages: 4, maximumPages: 4 },
					linkInputs: [input]
				})
			).rejects.toThrow(
				'external link receipts do not attest shared-safe static initialization'
			);
			expect(vi.mocked(options.fetchImpl).mock.calls).toHaveLength(fetchCount);
			expect(host.calls).toHaveLength(toolCount);
			await expect(compiler.compile({ code: '', linkInputs: [input] })).rejects.toThrow(
				'atomic profile differs'
			);
			const failed = await compiler.compile({
				code: '!source error',
				atomics: true,
				linkInputs: [input]
			});
			expect(failed).toMatchObject({
				exitCode: 9,
				linkInputs: [{ profile: { atomics: true } }]
			});
			const executable = {
				...artifact!,
				format: 'wasm-executable' as const,
				bytes: wasiCommand(false, false, true)
			};
			await expect(compiler.run(executable)).resolves.toMatchObject({
				exitCode: 0,
				stdout: ''
			});
			await expect(compiler.run({ ...executable, atomics: undefined })).rejects.toThrow(
				'require explicit opt-in'
			);
			await expect(legacy.run(executable)).rejects.toThrow('qualified capable bundle');
			host.output = wasiObject();
			const normal = await compiler.compile({ code: '', emit: 'object' });
			expect(normal.artifact).not.toHaveProperty('atomics');
			expect(normal.artifact!.linkInput!.profile).not.toHaveProperty('atomics');
		} finally {
			compiler.dispose();
			legacy.dispose();
		}
	});

	it('binds relaxed compilation outputs, link receipts and execution to the opt-in and qualified bundle', async () => {
		host.output = wasiObject(true);
		const compiler = await createGccCompiler(wasiBundle(undefined, false, false, true));
		const legacy = await createGccCompiler(wasiBundle());
		try {
			for (const request of [{}, { simd: true }, { simd: true, relaxedSimd: false }])
				await expect(
					compiler.compile({ code: 'fixture', emit: 'object', ...request })
				).rejects.toThrow('requires explicit opt-in');
			const request = {
				code: 'fixture',
				emit: 'object' as const,
				language: 'c' as const,
				simd: true,
				relaxedSimd: true
			};
			const count = host.calls.length;
			await expect(legacy.compile(request)).rejects.toThrow(
				'bundle does not support relaxed SIMD'
			);
			expect(host.calls).toHaveLength(count);
			const result = await compiler.compile(request);
			const object = result.artifact!;
			expect(object.relaxedSimd).toBe(true);
			expect(object.wasm!.features).toEqual({
				simd128: true,
				relaxedSimd: true,
				atomics: false,
				bulkMemory: false
			});
			expect(object.linkInput!.profile).toMatchObject({ simd: true, relaxedSimd: true });
			const input = { ...object.linkInput!, bytes: object.bytes, path: 'provider.o' };
			await expect(
				compiler.compile({ code: '', simd: true, linkInputs: [input] })
			).rejects.toThrow('relaxed SIMD profile differs');
			const failed = await compiler.compile({
				code: '!source error',
				language: 'c',
				simd: true,
				relaxedSimd: true,
				linkInputs: [input]
			});
			expect(failed.exitCode).toBe(9);
			expect(failed.linkInputs![0].profile.relaxedSimd).toBe(true);
			const executable = {
				...object,
				format: 'wasm-executable' as const,
				bytes: wasiCommand(true, true)
			};
			await expect(compiler.run(executable)).resolves.toMatchObject({
				exitCode: 0,
				stdout: ''
			});
			await expect(compiler.run({ ...executable, relaxedSimd: undefined })).rejects.toThrow(
				'requires explicit opt-in'
			);
			await expect(legacy.run(executable)).rejects.toThrow(
				'requires a qualified capable bundle'
			);
			host.output = wasiObject();
			const normal = await compiler.compile({ code: '', emit: 'object' });
			expect(normal.artifact).not.toHaveProperty('relaxedSimd');
			expect(normal.artifact!.linkInput!.profile).not.toHaveProperty('relaxedSimd');
		} finally {
			compiler.dispose();
			legacy.dispose();
		}
	});

	it('runs separate front end, assembler and static linker with real GNU paths and untouched source', async () => {
		const fixture = bundle(),
			compileWasm = vi.spyOn(WebAssembly, 'compile');
		const compiler = await createCrossGccCompiler(fixture.options);
		const preparedCalls = compileWasm.mock.calls.length;
		try {
			const code =
				'#pragma GCC push_options\n#pragma GCC target("avx2,fma")\n#pragma GCC optimize("O3")\nint main() {}\n#pragma GCC pop_options\n';
			const result = await compiler.compile({
				code,
				cpu: 'x86-64',
				optimization: '0',
				files: [{ path: 'include/local.h', contents: '#define LOCAL 1' }]
			});
			expect(result.exitCode).toBe(0);
			expect(result.artifact).toMatchObject({
				compiler: 'gcc',
				compilerHost: 'wasm32-emscripten',
				target: 'x86_64-linux-gnu',
				format: 'elf-executable',
				fileName: 'program.elf',
				cpu: 'x86-64',
				bytes: elf(2)
			});
			expect(result.stages.map((stage) => stage.tool)).toEqual(['cc1plus', 'as', 'ld']);
			expect(result.stages.every((stage) => stage.peakMemoryBytes === 65536)).toBe(true);
			expect(new TextDecoder().decode(host.calls[0].files.get('/workspace/main.cpp'))).toBe(
				code
			);
			expect(host.calls.every((call) => call.files.has('/sysroot/usr/include/stdio.h'))).toBe(
				true
			);
			expect(host.calls[0].argv).toEqual(
				expect.arrayContaining([
					'-O0',
					'-march=x86-64',
					'-nostdinc',
					'-fexceptions',
					'-std=gnu++20',
					'/sysroot/usr/include/c++/16',
					'/sysroot/usr/include/x86_64-linux-gnu/c++/16',
					'/sysroot/usr/include/c++/16/backward',
					'/sysroot/usr/lib/gcc/x86_64-linux-gnu/16/include',
					'/sysroot/usr/lib/gcc/x86_64-linux-gnu/16/include-fixed'
				])
			);
			expect(host.calls[0].argv).not.toContain('-mavx2');
			expect(host.calls[2].argv).toEqual(
				expect.arrayContaining([
					'-static',
					'-lstdc++',
					'-lgcc_eh',
					'-lc',
					'/sysroot/usr/lib/gcc/x86_64-linux-gnu/16/crtbeginT.o'
				])
			);
			expect(compiler.identity).toMatchObject({
				compilerVersion: '16.2.0',
				compilerHost: 'wasm32-emscripten',
				sysrootSha256: fixture.manifest.assets.sysroot.sha256
			});
			expect(preparedCalls).toBeGreaterThanOrEqual(4);
			expect(compileWasm).toHaveBeenCalledTimes(preparedCalls);
			for (const [bytes] of compileWasm.mock.calls)
				expect(new Uint8Array(bytes as Uint8Array).slice(0, 4)).toEqual(
					Uint8Array.from([0, 97, 115, 109])
				);
		} finally {
			compiler.dispose();
		}
		await expect(compiler.compile({ code: '' })).rejects.toThrow('disposed');
	});

	it.each(['c', 'cpp'] as const)(
		'links the math library after the %s object and before its runtime dependencies',
		async (language) => {
			const compiler = await createCrossGccCompiler(bundle().options);
			try {
				const result = await compiler.compile({ code: 'int main() {}', language });
				const linker = result.stages.find((stage) => stage.tool === 'ld')!;
				expect(linker.argv.filter((argument) => argument.startsWith('-l'))).toEqual(
					language === 'cpp'
						? ['-lstdc++', '-lm', '-lgcc', '-lgcc_eh', '-lc']
						: ['-lm', '-lgcc', '-lgcc_eh', '-lc']
				);
				expect(linker.argv).toContain('/tmp/program.o');
				expect(linker.argv.indexOf('/tmp/program.o')).toBeLessThan(
					linker.argv.indexOf('-lm')
				);
				expect(linker.argv.indexOf('-lm')).toBeLessThan(linker.argv.indexOf('-lgcc'));
			} finally {
				compiler.dispose();
			}
		}
	);

	it.each(['c', 'cpp'] as const)(
		'links the bundled x86 atomic runtime for %s',
		async (language) => {
			const compiler = await createCrossGccCompiler(
				bundle('usr/lib/gcc/x86_64-linux-gnu/16/libatomic.a').options
			);
			try {
				const result = await compiler.compile({ code: 'int main() {}', language });
				const linker = result.stages.at(-1)!;
				expect(
					linker.argv.slice(
						linker.argv.indexOf('--start-group'),
						linker.argv.indexOf('--end-group') + 1
					)
				).toEqual([
					'--start-group',
					...(language === 'cpp' ? ['-lstdc++'] : []),
					'-lm',
					'-latomic',
					'-lgcc',
					'-lgcc_eh',
					'-lc',
					'--end-group'
				]);
			} finally {
				compiler.dispose();
			}
		}
	);

	it.each([
		['usr/lib/gcc/x86_64-linux-gnu/16/libstdc++exp.a', '-lstdc++exp'],
		['usr/lib/gcc/x86_64-linux-gnu/16/libstdc++fs.a', '-lstdc++fs'],
		['usr/lib/x86_64-linux-gnu/libresolv.a', '-lresolv'],
		['lib/x86_64-linux-gnu/libresolv.a', '-lresolv']
	])(
		'links %s when the bundle provides it and honors explicit GNU macros',
		async (path, flag) => {
			const compiler = await createCrossGccCompiler(bundle(path).options);
			try {
				for (const language of ['c', 'cpp'] as const) {
					const result = await compiler.compile({
						code: 'int main() {}',
						language,
						defines: ['_GNU_SOURCE=42']
					});
					const linker = result.stages.at(-1)!.argv;
					expect(linker.includes(flag)).toBe(language === 'cpp' || flag === '-lresolv');
					expect(
						result.stages[0].argv.filter((arg) => arg.startsWith('-D_GNU_SOURCE'))
					).toEqual(['-D_GNU_SOURCE=42']);
				}
			} finally {
				compiler.dispose();
			}
		}
	);

	it('rejects an asynchronous Wasm instantiation failure and releases the compiler for retry', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			vi.spyOn(WebAssembly, 'instantiate').mockRejectedValueOnce(new Error('bad imports'));
			await expect(compiler.compile({ code: '' })).rejects.toThrow('bad imports');
			expect((await compiler.compile({ code: '' })).exitCode).toBe(0);
		} finally {
			compiler.dispose();
		}
	});

	it('supports C, preprocessed .ii, AVX2/FMA and each requested output without adding later stages', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			const assembly = await compiler.compile({
				code: 'int f(int a) { return a + 1; }',
				language: 'c',
				emit: 'assembly',
				cpu: 'avx2-fma'
			});
			expect(assembly.stages.map((stage) => stage.tool)).toEqual(['cc1']);
			expect(assembly.stages[0].argv).toEqual(
				expect.arrayContaining(['-march=x86-64', '-mavx2', '-mfma', '-std=gnu17'])
			);
			const object = await compiler.compile({
				code: 'int f(int a) { return a + 1; }',
				emit: 'object',
				preprocessed: true
			});
			expect(object.artifact?.format).toBe('elf-object');
			expect(object.stages.map((stage) => stage.tool)).toEqual(['cc1plus', 'as']);
			expect(object.stages[0].argv).toContain('-fpreprocessed');
			expect(object.stages[0].argv).toContain('/workspace/main.ii');
			expect(object.stages[0].argv).not.toContain('-nostdinc');
		} finally {
			compiler.dispose();
		}
	});

	it.each(['c', 'cpp'] as const)(
		'supports AVX2 without FMA for %s with existing producer metadata',
		async (language) => {
			const fixture = bundle();
			const compiler = await createCrossGccCompiler(fixture.options);
			try {
				const result = await compiler.compile({
					code: 'int main() {}',
					language,
					cpu: 'avx2'
				});
				expect(result.exitCode).toBe(0);
				expect(result.artifact?.cpu).toBe('avx2');
				expect(result.stages[0].tool).toBe(language === 'c' ? 'cc1' : 'cc1plus');
				expect(result.stages[0].argv).toEqual(
					expect.arrayContaining(['-march=x86-64', '-mavx2', '-mno-fma'])
				);
				expect(result.stages[0].argv).not.toContain('-mfma');
				expect(compiler.manifest.cpuProfiles).toEqual(['x86-64', 'avx2-fma']);
			} finally {
				compiler.dispose();
			}
		}
	);

	it('never returns stale output after front end, assembler or linker failures and can compile again', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			expect((await compiler.compile({ code: '' })).artifact).toBeDefined();
			for (const tool of ['cc1plus', 'as', 'ld']) {
				host.mode = `fail-${tool}`;
				const result = await compiler.compile({ code: '' });
				expect(result.exitCode).toBe(9);
				expect(result.artifact).toBeUndefined();
				expect(result.stages.at(-1)?.tool).toBe(tool);
			}
			host.mode = 'exit-status';
			expect((await compiler.compile({ code: '' })).artifact).toBeDefined();
		} finally {
			compiler.dispose();
		}
	});

	it('compiles only explicitly selected additional units and links their distinct objects in order', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		const helper = encoder.encode('#include "local.h"\nint helper() { return LOCAL; }');
		try {
			const result = await compiler.compile({
				code: 'int helper(); int other(); int main() { return helper() + other(); }',
				files: [
					{ path: 'lib/helper.cpp', contents: helper },
					{ path: 'other.cpp', contents: 'int other() { return 3; }' },
					{ path: 'lib/local.h', contents: '#define LOCAL 4' },
					{ path: 'lib/detail/config.h', contents: '' },
					{ path: 'unselected.cpp', contents: '!not selected for compilation' }
				],
				sources: ['other.cpp', 'lib/helper.cpp']
			});
			expect(result.exitCode).toBe(0);
			expect(result.artifact?.format).toBe('elf-executable');
			expect(result.stages.map((stage) => stage.tool)).toEqual([
				'cc1plus',
				'as',
				'cc1plus',
				'as',
				'cc1plus',
				'as',
				'ld'
			]);
			const frontends = host.calls.filter((call) => call.tool === 'cc1plus');
			expect(frontends.map((call) => call.argv[call.argv.indexOf('-o') - 1])).toEqual([
				'/workspace/main.cpp',
				'/workspace/other.cpp',
				'/workspace/lib/helper.cpp'
			]);
			const mtimes = frontends.map((stage) => stage.mtimes.get('/workspace/lib/local.h'));
			expect(mtimes[0]).toBeTypeOf('number');
			expect(new Set(mtimes).size).toBe(1);
			expect(frontends[2].files.get('/workspace/lib/helper.cpp')).toEqual(helper);
			expect(frontends[2].files.get('/workspace/lib/local.h')).toEqual(
				encoder.encode('#define LOCAL 4')
			);
			for (const call of frontends) {
				expect(
					[...call.files.keys()].filter((name) =>
						/^\/workspace\/program(?:\.|$)/.test(name)
					)
				).toEqual([]);
			}
			const assemblers = host.calls.filter((stage) => stage.tool === 'as');
			expect(assemblers[1].files.get('/workspace/program.o')).toEqual(elf(1));
			expect(assemblers[1].files.get('/workspace/program.1.s')).toEqual(
				assemblers[1].files.get('/tmp/program.1.s')
			);
			const link = host.calls.at(-1)!;
			expect(
				link.argv.filter((arg) => arg.startsWith('/tmp/') && arg.endsWith('.o'))
			).toEqual(['/tmp/program.o', '/tmp/program.1.o', '/tmp/program.2.o']);
			for (const object of ['program.o', 'program.1.o', 'program.2.o'])
				expect(link.files.get(`/tmp/${object}`)).toEqual(elf(1));
			expect(new Set(host.calls.map((call) => call.files)).size).toBe(7);
			for (const { mkdirs } of host.calls) {
				for (const dir of ['/workspace', '/tmp', '/workspace/lib', '/workspace/lib/detail'])
					expect(mkdirs.filter((path) => path === dir)).toHaveLength(1);
			}
		} finally {
			compiler.dispose();
		}
	});

	it('stops at a failed additional unit without linking or returning an earlier artifact', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			expect((await compiler.compile({ code: 'int main() {}' })).artifact).toBeDefined();
			host.calls.length = 0;
			const result = await compiler.compile({
				code: 'int main() {}',
				files: [{ path: 'broken.cpp', contents: '!synthetic secondary failure' }],
				sources: ['broken.cpp']
			});
			expect(result.exitCode).toBe(9);
			expect(result.artifact).toBeUndefined();
			expect(result.stages.map((stage) => stage.tool)).toEqual(['cc1plus', 'as', 'cc1plus']);
			expect(host.calls.some((call) => call.tool === 'ld')).toBe(false);
			const next = await compiler.compile({ code: 'int main() {}' });
			expect(next.exitCode).toBe(0);
			expect(next.artifact).toBeDefined();
			expect(next.stderr).not.toContain('synthetic secondary failure');
		} finally {
			compiler.dispose();
		}
	});

	it.each([
		['c', false, 'helper.c', 'cc1'],
		['cpp', true, 'helper.ii', 'cc1plus']
	] as const)(
		'uses the same %s preprocessing contract for every unit',
		async (language, preprocessed, path, tool) => {
			const compiler = await createCrossGccCompiler(
				bundle('usr/include/stdc-predef.h').options
			);
			try {
				const result = await compiler.compile({
					code: 'int main() {}',
					language,
					preprocessed,
					files: [{ path, contents: 'int helper() { return 1; }' }],
					sources: [path]
				});
				expect(result.exitCode).toBe(0);
				const frontends = result.stages.filter((stage) => stage.tool === tool);
				expect(frontends).toHaveLength(2);
				for (const frontend of frontends) {
					expect(frontend.argv.includes('-fpreprocessed')).toBe(preprocessed);
					expect(frontend.argv).not.toContain('-nostdinc');
					expect(frontend.argv.includes('-isysroot')).toBe(!preprocessed);
				}
			} finally {
				compiler.dispose();
			}
		}
	);

	it('preserves raw assembly bytes for callers and the following GNU assembler', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			host.mode = 'raw-assembly';
			const raw = Uint8Array.of(46, 255, 10);
			expect(
				(await compiler.compile({ code: '', emit: 'assembly' })).artifact?.bytes
			).toEqual(raw);
			expect((await compiler.compile({ code: '', emit: 'object' })).exitCode).toBe(0);
			expect(
				host.calls.find((call) => call.tool === 'as')!.files.get('/tmp/program.s')
			).toEqual(raw);
		} finally {
			compiler.dispose();
		}
	});

	it('rejects invalid UTF-8 WAT before returning assembly or invoking wat2wasm', async () => {
		const compiler = await createGccCompiler(wasiBundle());
		try {
			host.mode = 'raw-assembly';
			for (const emit of ['assembly', 'object'] as const)
				await expect(compiler.compile({ code: '', language: 'c', emit })).rejects.toThrow(
					/utf-8/i
				);
			expect(host.calls.every((stage) => stage.tool === 'cc1')).toBe(true);
		} finally {
			compiler.dispose();
		}
	});

	it('checks aggregate UTF-8 workspace size before allocating any source snapshots', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		// Source and header end/start with unpaired surrogates and are encoded separately.
		const code = 'ascii\x7f\u0080\u07ff\u0800\uffff😀\ud800';
		const header = '\udc00';
		const encoder = new TextEncoder();
		const textBytes = encoder.encode(code).length + encoder.encode(header).length;
		const bytes = new Uint8Array(16 * 1024 * 1024 - textBytes);
		const encode = vi.spyOn(TextEncoder.prototype, 'encode');
		const copy = vi.spyOn(Uint8Array, 'from');
		try {
			const request = {
				code,
				files: [
					{ path: 'raw', contents: bytes },
					{ path: 'h', contents: header + 'a' }
				]
			};
			await expect(compiler.compile(request)).rejects.toThrow(/workspace exceeds/);
			expect(encode).not.toHaveBeenCalled();
			expect(copy).not.toHaveBeenCalled();
			request.files[1].contents = header;
			expect((await compiler.compile({ ...request, emit: 'assembly' })).exitCode).toBe(0);
		} finally {
			encode.mockRestore();
			copy.mockRestore();
			compiler.dispose();
		}
	});

	it('snapshots Uint8Array workspace slices created in another realm', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			const contents = runInNewContext('Uint8Array.of(0, 42, 7, 0).subarray(1, 3)');
			const result = compiler.compile({ code: '', files: [{ path: 'local.h', contents }] });
			contents.fill(0);
			expect((await result).exitCode).toBe(0);
			expect(host.calls[0].files.get('/workspace/local.h')).toEqual(Uint8Array.of(42, 7));
		} finally {
			compiler.dispose();
		}
	});

	it('rejects missing output, another ELF architecture, dynamic linkage, and oversized diagnostics', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			for (const mode of [
				'no-output',
				'wrong-machine',
				'dynamic',
				'shared-library',
				'entry-in-bss',
				'non-executable-load',
				'truncated-load',
				'diagnostics'
			]) {
				host.mode = mode;
				await expect(compiler.compile({ code: '' })).rejects.toThrow();
			}
		} finally {
			compiler.dispose();
		}
	});

	it.each([
		['factory', 'cc1plus'],
		['factory', 'as'],
		['factory', 'ld'],
		['main', 'cc1plus'],
		['main', 'as'],
		['main', 'ld']
	])(
		'preserves diagnostics and the cause when %s aborts in %s, then can compile again',
		async (phase, tool) => {
			const compiler = await createCrossGccCompiler(bundle().options);
			try {
				expect((await compiler.compile({ code: '' })).artifact).toBeDefined();
				host.mode = `abort-${phase}-${tool}`;
				host.failure = new WebAssembly.RuntimeError('unreachable');
				const error = await compiler
					.compile({ code: '' })
					.catch((reason: unknown) => reason);
				expect(error).toBeInstanceOf(Error);
				expect((error as Error).cause).toBe(host.failure);
				expect((error as Error).message).toContain('unreachable');
				expect((error as Error).message).toContain(`${tool} fixture stdout`);
				expect((error as Error).message).toContain(`${tool}: internal compiler error`);
				expect(error).not.toHaveProperty('artifact');
				host.mode = '';
				const retried = await compiler.compile({ code: '' });
				expect(retried.artifact).toBeDefined();
				expect(retried.stderr).not.toContain('internal compiler error');
			} finally {
				compiler.dispose();
			}
		}
	);

	it('accepts exactly four MiB across output streams without encoding diagnostic lines', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			const stdout = 'cc1 fixture stdout\n';
			const suffix = '\x7f\u0080\u07ff\u0800\uffff😀\ud800X\udc00';
			const padding = 4 * 1024 * 1024 - Buffer.byteLength(stdout + suffix + '\n');
			const line = 'x'.repeat(padding) + suffix;
			const encode = vi.spyOn(TextEncoder.prototype, 'encode');
			host.diagnosticLine = line;
			const request = { code: '', language: 'c', emit: 'assembly' } as const;
			const result = await compiler.compile(request);
			expect(result.exitCode).toBe(0);
			expect(result.stdout).toBe(stdout);
			expect(result.stderr).toBe(line + '\n');
			host.diagnosticLine = line + '!';
			await expect(compiler.compile(request)).rejects.toThrow(
				'GCC diagnostics exceeded four MiB'
			);
			expect(encode.mock.calls.some(([text]) => (text?.length ?? 0) > padding)).toBe(false);
		} finally {
			compiler.dispose();
		}
	});

	it('retains only diagnostics accepted before the four-MiB limit when rejecting', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			host.mode = 'diagnostics';
			const error = await compiler.compile({ code: '' }).catch((reason: unknown) => reason);
			expect(error).toBeInstanceOf(Error);
			expect((error as Error).message).toContain('GCC diagnostics exceeded four MiB');
			expect((error as Error).message).toContain('retained diagnostic before limit');
			expect((error as Error).message.length).toBeLessThan(1024);
			host.mode = '';
			expect((await compiler.compile({ code: '' })).artifact).toBeDefined();
		} finally {
			compiler.dispose();
		}
	});

	it('plans language, standard and preprocessing per unit and links the C++ runtime', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			const result = await compiler.compile({
				code: '',
				language: 'c',
				standard: 'c11',
				defines: ['ANSWER=23'],
				includePaths: ['includes', '.'],
				files: ['x.cpp', 'pre.i', 'ordinary.c'].map((path) => ({ path, contents: '' })),
				sources: [
					{ path: 'x.cpp', language: 'cpp' },
					{ path: 'pre.i', preprocessed: true },
					'ordinary.c'
				]
			});
			const cc = result.stages.filter(({ tool }) => tool === 'cc1' || tool === 'cc1plus');
			expect(cc.map(({ tool }) => tool)).toEqual(['cc1', 'cc1plus', 'cc1', 'cc1']);
			expect(cc.map(({ argv }) => argv.find((flag) => flag.startsWith('-std=')))).toEqual([
				'-std=c11',
				'-std=gnu++20',
				'-std=c11',
				'-std=c11'
			]);
			expect(cc[1].argv).toContain('-DANSWER=23');
			expect(cc[2].argv).toContain('-fpreprocessed');
			expect(cc[2].argv).not.toContain('-DANSWER=23');
			expect(cc[2].argv).not.toContain('-I');
			const dirs = cc[0].argv.flatMap((arg, i, argv) => (arg === '-I' ? [argv[i + 1]] : []));
			expect(dirs).toEqual(['/workspace/includes', '/workspace']);
			for (const stage of result.stages.filter(({ tool }) => tool === 'as'))
				expect(stage.argv.slice(1, 5)).toEqual([
					'-I',
					'/workspace/includes',
					'-I',
					'/workspace'
				]);
			expect(result.stages.at(-1)!.argv).toContain('-lstdc++');
			for (const unit of [
				{ path: 'x.cpp', language: 'rust' },
				{ path: 'x.cpp', standard: 'gnu++23' },
				{ path: 'x.cpp', preprocessed: 4 },
				{ path: 'x.cpp', flags: [] }
			]) {
				await expect(
					compiler.compile({
						code: '',
						language: 'c',
						files: [{ path: 'x.cpp', contents: '' }],
						sources: [unit as never]
					})
				).rejects.toThrow();
			}
			for (const dir of ['..', '/sysroot', 'i/../../etc']) {
				await expect(compiler.compile({ code: '', includePaths: [dir] })).rejects.toThrow(
					'relative path'
				);
			}
		} finally {
			compiler.dispose();
		}
	});

	it('applies defines to ordinary helpers when the main unit is preprocessed', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		const request = {
			code: '',
			language: 'c' as const,
			preprocessed: true,
			defines: ['ANSWER=42'],
			files: [{ path: 'helper.c', contents: 'int helper = ANSWER;' }]
		};
		try {
			const result = await compiler.compile({
				...request,
				sources: [{ path: 'helper.c', preprocessed: false }]
			});
			const [main, helper] = result.stages.filter(({ tool }) => tool === 'cc1');
			expect(main.argv).not.toContain('-DANSWER=42');
			expect(helper.argv).toContain('-DANSWER=42');
			await expect(compiler.compile({ ...request, sources: ['helper.c'] })).rejects.toThrow(
				'macro definitions require ordinary source'
			);
		} finally {
			compiler.dispose();
		}
	});

	it('enforces Linux NAME_MAX and PATH_MAX in UTF-8 bytes for project files', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			const prefix = ('子'.repeat(85) + '/').repeat(15);
			for (const last of ['子'.repeat(85), '子'.repeat(85) + '/a']) {
				const path = prefix + last;
				const request = { code: '', files: [{ path, contents: '' }] };
				if (new TextEncoder().encode(path).length === 4095)
					expect((await compiler.compile(request)).exitCode).toBe(0);
				else await expect(compiler.compile(request)).rejects.toThrow('relative path');
			}
			for (const unit of ['a'.repeat(255), '子'.repeat(85)]) {
				expect(
					(
						await compiler.compile({
							code: '',
							files: [{ path: 'dir/' + unit, contents: '' }]
						})
					).exitCode
				).toBe(0);
				await expect(
					compiler.compile({
						code: '',
						files: [{ path: unit + 'a/input.h', contents: '' }]
					})
				).rejects.toThrow('relative path');
			}
		} finally {
			compiler.dispose();
		}
	});

	it('rejects arbitrary driver flags, unsafe paths, collisions and unsupported options before executing', async () => {
		const compiler = await createCrossGccCompiler(bundle().options);
		try {
			for (const request of [
				{ code: '', cpu: 'native' },
				{ code: '', flags: ['-flto'] },
				{ code: '', standard: 'gnu++20 -fplugin=bad' },
				{ code: '', preprocessed: 1 },
				{ code: '', traceIncludes: 'yes' },
				{ code: '', sources: 'helper.cpp' },
				{ code: '', sources: null },
				{ code: '', sources: [1] },
				{ code: '', sources: ['../helper.cpp'] },
				{ code: '', sources: ['missing.cpp'] },
				{
					code: '',
					files: [{ path: 'helper.cpp', contents: '' }],
					sources: ['helper.cpp', 'helper.cpp']
				},
				{ code: '', sources: Array.from({ length: 64 }, (_, i) => `helper${i}.cpp`) },
				...['assembly', 'object'].map((emit) => ({
					code: '',
					emit,
					files: [{ path: 'helper.cpp', contents: '' }],
					sources: ['helper.cpp']
				})),
				...['program.1.s', 'program.1.o/header.h'].map((path) => ({
					code: '',
					sources: ['helper.cpp'],
					files: [
						{ path: 'helper.cpp', contents: '' },
						{ path, contents: '' }
					]
				})),
				...[
					'../outside',
					'/outside',
					'a\\b',
					'a//b',
					'a/./b',
					'program.o',
					'program.elf/x',
					'main.cpp'
				].map((path) => ({ code: '', files: [{ path, contents: '' }] })),
				{
					code: '',
					files: [
						{ path: 'a', contents: '' },
						{ path: 'a/b', contents: '' }
					]
				},
				{
					code: '',
					files: ['a/b/c', 'a.h', 'a'].map((path) => ({ path, contents: '' }))
				},
				{
					code: '',
					files: [
						{ path: 'a', contents: '' },
						{ path: 'a', contents: '' }
					]
				},
				{ code: 'a'.repeat(16 * 1024 * 1024 + 1) }
			])
				await expect(compiler.compile(request as never)).rejects.toThrow();
			expect(host.calls).toHaveLength(0);
		} finally {
			compiler.dispose();
		}
	});

	it('precompiles bits/stdc++.h once and offers it only to C++ units with identical flags', async () => {
		const header = 'usr/include/x86_64-linux-gnu/c++/16/bits/stdc++.h';
		const unsupported = await createCrossGccCompiler(bundle(header).options);
		try {
			expect(unsupported.manifest.capabilities.precompiledHeaders).toBe(false);
			await expect(unsupported.precompileHeader()).rejects.toThrow(
				'This GCC bundle cannot load precompiled headers'
			);
		} finally {
			unsupported.dispose();
		}
		const fixture = bundle(header, '16.2.0', { precompiledHeaders: true });
		const initializing = new AbortController();
		const compiler = await createCrossGccCompiler({
			...fixture.options,
			lazyTools: true,
			signal: initializing.signal
		});
		initializing.abort();
		try {
			await expect(compiler.precompileHeader({ code: '' } as never)).rejects.toThrow(
				'Unsupported GCC precompiled header option'
			);
			const precompiled = await compiler.precompileHeader({
				optimization: '2',
				includePaths: ['includes', '.'],
				defines: ['ONLINE_JUDGE=1'],
				// A shared options object may say so explicitly, as compile() accepts.
				reference: false
			});
			expect(
				vi
					.mocked(fixture.options.fetchImpl)
					.mock.calls.map(([url]) => String(url).split('/').pop())
					.sort()
			).toEqual(['cc1plus.mjs', 'cc1plus.wasm', 'gcc-toolchain.v1.json', 'sysroot.tar']);
			expect(precompiled).toMatchObject({ exitCode: 0, bytes: 4 });
			expect(precompiled.stages.map((stage) => stage.tool)).toEqual(['cc1plus']);
			expect(precompiled.stages[0].argv.slice(-5)).toEqual([
				`/sysroot/${header}`,
				'-o',
				'/tmp/stdc++.h.s',
				'--output-pch',
				'/pch/bits/stdc++.h.gch'
			]);
			const flags = precompiled.stages[0].argv.slice(0, -5);
			host.calls.length = 0;
			const code = '#include <bits/stdc++.h>\nint main() {}\n';
			await compiler.compile({
				code,
				traceIncludes: true,
				includePaths: ['includes', '.'],
				defines: ['ONLINE_JUDGE=1'],
				files: [{ path: 'b.cpp', contents: code }],
				sources: ['b.cpp']
			});
			const frontends = host.calls.filter((call) => call.tool === 'cc1plus');
			expect(frontends).toHaveLength(2);
			for (const call of frontends) {
				expect(call.argv.slice(0, -3)).toEqual([...flags, '-H']);
				expect(call.mkdirs).not.toContain('/pch/bits/stdc++.h.gch');
				expect(new TextDecoder().decode(call.pchCandidate)).toBe('gpch');
			}
			for (const request of [
				{ code, defines: ['ONLINE_JUDGE=1'] },
				{ code, optimization: '0' as const },
				{ code, standard: 'gnu++17' },
				{ code, cpu: 'avx2' as const },
				{ code: 'int main() {}', language: 'c' as const },
				{ code: 'int main() {}', preprocessed: true }
			]) {
				host.calls.length = 0;
				expect((await compiler.compile(request)).exitCode).toBe(0);
				expect(host.calls[0].argv).not.toContain('/pch');
				expect(host.calls[0].pchCandidate).toBeUndefined();
			}
		} finally {
			compiler.dispose();
		}
	});

	it('loads only the tools in an x86 plan and reuses them across mixed-language builds', async () => {
		const fixture = bundle();
		const initializing = new AbortController();
		const compiler = await createCrossGccCompiler({
			...fixture.options,
			lazyTools: true,
			signal: initializing.signal
		});
		const fetches = () =>
			vi
				.mocked(fixture.options.fetchImpl)
				.mock.calls.map(([url]) => new URL(String(url)).pathname.split('/').pop());
		try {
			expect(fetches()).toEqual(['gcc-toolchain.v1.json', 'sysroot.tar']);
			await compiler.compile({ code: '', language: 'c', emit: 'assembly' });
			expect(fetches().slice(2).sort()).toEqual(['cc1.mjs', 'cc1.wasm']);
			initializing.abort(); // Only creation owned this signal; future tool loads belong to the compiler.
			await compiler.compile({ code: '', language: 'c' });
			expect(fetches().slice(4).sort()).toEqual(['as.mjs', 'as.wasm', 'ld.mjs', 'ld.wasm']);
			const request = {
				code: '',
				language: 'c' as const,
				files: [{ path: 'other.cpp', contents: '' }],
				sources: [{ path: 'other.cpp', language: 'cpp' as const }]
			};
			const result = await compiler.compile(request);
			expect(result.stages.map((stage) => stage.tool)).toEqual([
				'cc1',
				'as',
				'cc1plus',
				'as',
				'ld'
			]);
			await compiler.compile(request);
			expect(fetches().slice(8).sort()).toEqual(['cc1plus.mjs', 'cc1plus.wasm']);
		} finally {
			compiler.dispose();
		}
	});

	it('verifies all tools in a deferred build before executing loaders and retries failed downloads', async () => {
		const fixture = bundle();
		const compiler = await createCrossGccCompiler({ ...fixture.options, lazyTools: true });
		const loader = vi.mocked(loadGccModuleFactory);
		loader.mockClear();
		try {
			const bytes = fixture.files.get('ld.wasm')!;
			bytes[0] ^= 1;
			await expect(compiler.compile({ code: '', language: 'cpp' })).rejects.toThrow(
				'SHA-256 mismatch'
			);
			expect(loader).not.toHaveBeenCalled();
			bytes[0] ^= 1;
			expect((await compiler.compile({ code: '', language: 'cpp' })).exitCode).toBe(0);
			expect(loader).toHaveBeenCalledTimes(3);
		} finally {
			compiler.dispose();
		}
	});

	it('holds the compiler reservation during lazy loading and aborts an in-flight download on dispose', async () => {
		const fixture = bundle();
		let notify!: (signal: AbortSignal) => void;
		const downloading = new Promise<AbortSignal>((resolve) => {
			notify = resolve;
		});
		const compiler = await createCrossGccCompiler({
			...fixture.options,
			lazyTools: true,
			fetchImpl: (url, init) => {
				if (!String(url).endsWith('cc1.wasm')) return fixture.options.fetchImpl(url, init);
				const signal = init!.signal!;
				notify(signal);
				return new Promise((_, reject) =>
					signal.addEventListener('abort', () => reject(signal.reason), { once: true })
				);
			}
		});
		const pending = compiler.compile({ code: '', language: 'c', emit: 'assembly' });
		const signal = await downloading;
		try {
			await expect(compiler.compile({ code: '' })).rejects.toThrow('busy');
		} finally {
			compiler.dispose();
		}
		await expect(pending).rejects.toThrow('disposed');
		expect(signal.aborted).toBe(true);
		expect(host.calls).toHaveLength(0);
	});

	it('loads gzip x86 Wasm tools using their original byte counts and digests', async () => {
		const fixture = bundle();
		// Keep the fixture's exported memory and append a compressible custom section.
		const module = Uint8Array.from([...wasm, 0, 64, 0, ...new Uint8Array(63)]);
		const receipt = { path: 'cc1plus.wasm.gz', bytes: module.length, sha256: hash(module) };
		fixture.manifest.assets.cc1plusWasm = receipt;
		const manifest = encoder.encode(JSON.stringify(fixture.manifest));
		fixture.files.set('gcc-toolchain.v1.json', manifest);
		fixture.files.set(receipt.path, gzipSync(module));
		fixture.files.delete('cc1plus.wasm');
		const compiler = await createCrossGccCompiler({
			...fixture.options,
			manifestSha256: hash(manifest),
			lazyTools: true
		});
		try {
			const changed = module.slice();
			changed[changed.length - 1] = 1;
			fixture.files.set(receipt.path, gzipSync(changed));
			const request = { language: 'cpp', code: 'int value;', emit: 'assembly' } as const;
			await expect(compiler.compile(request)).rejects.toThrow(/SHA-256|digest/i);
			fixture.files.set(receipt.path, gzipSync(module));
			expect((await compiler.compile(request)).exitCode).toBe(0);
		} finally {
			compiler.dispose();
		}
	});

	describe('streamed tools', () => {
		const request = { language: 'cpp', code: 'int value;', emit: 'assembly' } as const;
		function streamedBundle(serve: (path: string, bytes: Uint8Array) => Response) {
			const fixture = bundle();
			// Keep the fixture's exported memory and append a compressible custom section.
			const module = Uint8Array.from([...wasm, 0, 64, 0, ...new Uint8Array(63)]);
			fixture.files.set('cc1plus.wasm', module);
			const receipt = { path: 'cc1plus.wasm.gz', bytes: module.length, sha256: hash(module) };
			fixture.manifest.assets.cc1plusWasm = receipt;
			const manifest = encoder.encode(JSON.stringify(fixture.manifest));
			fixture.files.set('gcc-toolchain.v1.json', manifest);
			fixture.files.set(receipt.path, gzipSync(module));
			const requests: { path: string; init?: RequestInit }[] = [];
			const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
				const path = new URL(String(url)).pathname.split('/').at(-1)!;
				requests.push({ path, init });
				const bytes = fixture.files.get(path);
				if (!bytes) return new Response(null, { status: 404 });
				return path.endsWith('.wasm')
					? serve(path, Uint8Array.from(bytes))
					: new Response(Uint8Array.from(bytes));
			}) as unknown as typeof fetch;
			// Streaming trusts only the platform's fetch to enforce the integrity.
			vi.stubGlobal('fetch', fetchImpl);
			return {
				fixture,
				module,
				requests,
				fetchImpl,
				options: {
					manifestUrl: fixture.options.manifestUrl,
					manifestSha256: hash(manifest),
					lazyTools: true,
					streamingTools: true
				}
			};
		}
		const wasmResponse = (_path: string, bytes: Uint8Array) =>
			new Response(bytes, { headers: { 'content-type': 'application/wasm' } });

		it('compiles the uncompressed file with the receipt as integrity and reports the load once', async () => {
			const { module, requests, options } = streamedBundle(wasmResponse);
			const compiler = await createCrossGccCompiler(options);
			try {
				const first = await compiler.compile(request);
				expect(first.exitCode).toBe(0);
				expect(first.stages[0]).toMatchObject({
					tool: 'cc1plus',
					load: { delivery: 'streamed', milliseconds: expect.any(Number) }
				});
				const streamed = requests.filter(({ path }) => path.startsWith('cc1plus.'));
				expect(streamed.map(({ path }) => path)).toEqual(['cc1plus.mjs', 'cc1plus.wasm']);
				expect(streamed[1].init).toMatchObject({
					credentials: 'omit',
					redirect: 'error',
					integrity: 'sha256-' + createHash('sha256').update(module).digest('base64')
				});
				const second = await compiler.compile(request);
				expect(second.stages[0].load).toBeUndefined();
			} finally {
				compiler.dispose();
			}
		});

		it.each([
			['is missing', () => new Response(null, { status: 404 })],
			[
				'is not served as application/wasm',
				(_: string, bytes: Uint8Array) => new Response(bytes)
			]
		])('falls back to the verified receipt when the uncompressed file %s', async (_, serve) => {
			const { fixture, requests, options } = streamedBundle(serve);
			const compiler = await createCrossGccCompiler(options);
			try {
				const result = await compiler.compile(request);
				expect(result.exitCode).toBe(0);
				expect(result.stages[0].load?.delivery).toBe('fallback');
				expect(requests.map(({ path }) => path)).toContain('cc1plus.wasm.gz');
				// The fallback keeps the receipt's own check.
				compiler.dispose();
				const changed = Uint8Array.from(fixture.files.get('cc1plus.wasm')!);
				changed[changed.length - 1] ^= 1;
				fixture.files.set('cc1plus.wasm.gz', gzipSync(changed));
				const again = await createCrossGccCompiler(options);
				try {
					await expect(again.compile(request)).rejects.toThrow(/SHA-256|digest/i);
				} finally {
					again.dispose();
				}
			} finally {
				compiler.dispose();
			}
		});

		it('starts every streamed download of a plan before the first finishes', async () => {
			const requested = new Set<string>();
			let overlapped = false;
			const { options } = streamedBundle((path, bytes) => {
				requested.add(path);
				if (path !== 'cc1plus.wasm') return wasmResponse(path, bytes);
				// Hold cc1plus until the others were asked for; a serial loader would wait here.
				const body = new ReadableStream<Uint8Array>({
					async start(stream) {
						for (let wait = 0; wait < 100; wait++) {
							overlapped = requested.has('as.wasm') && requested.has('ld.wasm');
							if (overlapped) break;
							await new Promise((resolve) => setTimeout(resolve, 10));
						}
						stream.enqueue(bytes);
						stream.close();
					}
				});
				return new Response(body, { headers: { 'content-type': 'application/wasm' } });
			});
			const compiler = await createCrossGccCompiler(options);
			try {
				const result = await compiler.compile({ code: '', language: 'cpp' });
				expect(result.exitCode).toBe(0);
				expect(overlapped).toBe(true);
				expect(result.stages.map((stage) => stage.load?.delivery)).toEqual([
					'streamed',
					'streamed',
					'streamed'
				]);
			} finally {
				compiler.dispose();
			}
		});

		it('does not fall back after dispose aborts a stream', async () => {
			let notify!: () => void;
			const started = new Promise<void>((resolve) => (notify = resolve));
			const { requests, options } = streamedBundle(() => {
				notify();
				return new Response(new ReadableStream({ pull: () => new Promise(() => {}) }), {
					headers: { 'content-type': 'application/wasm' }
				});
			});
			const compiler = await createCrossGccCompiler(options);
			const pending = compiler.compile(request);
			await started;
			compiler.dispose();
			await expect(pending).rejects.toThrow('disposed');
			expect(requests.map(({ path }) => path)).not.toContain('cc1plus.wasm.gz');
		});

		afterEach(() => void vi.unstubAllGlobals());

		it('never streams through a caller-supplied fetch', async () => {
			const { requests, options, fetchImpl } = streamedBundle(wasmResponse);
			const compiler = await createCrossGccCompiler({ ...options, fetchImpl });
			try {
				const result = await compiler.compile(request);
				expect(result.stages[0].load?.delivery).toBe('bytes');
				expect(requests.map(({ path }) => path)).not.toContain('cc1plus.wasm');
			} finally {
				compiler.dispose();
			}
		});

		it('reports only the loads of its own call', async () => {
			const { options } = streamedBundle(wasmResponse);
			const compiler = await createCrossGccCompiler(options);
			try {
				// cc1plus fails, so as and ld were loaded by a call that never ran them.
				host.mode = 'fail-cc1plus';
				const failed = await compiler.compile({ code: '', language: 'cpp' });
				expect(failed.exitCode).not.toBe(0);
				host.mode = '';
				const result = await compiler.compile({ code: '', language: 'cpp' });
				expect(result.exitCode).toBe(0);
				expect(result.stages.map((stage) => stage.load)).toEqual([
					undefined,
					undefined,
					undefined
				]);
			} finally {
				compiler.dispose();
			}
		});

		it('loads every tool by its receipt when the option is off', async () => {
			const { requests, options } = streamedBundle(wasmResponse);
			const compiler = await createCrossGccCompiler({ ...options, streamingTools: false });
			try {
				const result = await compiler.compile(request);
				expect(result.stages[0].load?.delivery).toBe('bytes');
				expect(requests.map(({ path }) => path)).not.toContain('cc1plus.wasm');
			} finally {
				compiler.dispose();
			}
		});
	});

	it.each([
		['usr/include/stdio.h', 'usr/include/stdio.h', /duplicate/i],
		['usr/include', 'usr/include/stdio.h', /collision/i],
		['usr/include/stdio.h', 'usr', /conflicting/i]
	] as const)(
		'rejects conflicting sysroot entries %s followed by %s',
		async (first, second, error) => {
			const fixture = bundle();
			const archive = new Uint8Array(3072);
			archive.set(tar(first).subarray(0, 1024));
			archive.set(tar(second), 1024);
			fixture.files.set('sysroot.tar', archive);
			Object.assign(fixture.manifest.assets.sysroot, {
				bytes: archive.length,
				sha256: hash(archive)
			});
			const manifest = encoder.encode(JSON.stringify(fixture.manifest));
			fixture.files.set('gcc-toolchain.v1.json', manifest);
			await expect(
				createCrossGccCompiler({
					...fixture.options,
					manifestSha256: hash(manifest),
					lazyTools: true
				})
			).rejects.toThrow(error);
		}
	);

	it('verifies the original x86 sysroot receipt before extracting a gzip archive', async () => {
		const fixture = bundle();
		const tar = fixture.files.get('sysroot.tar')!;
		const receipt = fixture.manifest.assets.sysroot;
		receipt.path = 'sysroot.tar.gz';
		const manifest = encoder.encode(JSON.stringify(fixture.manifest));
		fixture.files.set('gcc-toolchain.v1.json', manifest);
		fixture.files.delete('sysroot.tar');
		const options = { ...fixture.options, manifestSha256: hash(manifest), lazyTools: true };
		fixture.files.set(receipt.path, gzipSync(new Uint8Array(tar.length)));
		await expect(createCrossGccCompiler(options)).rejects.toThrow(/SHA-256/);
		fixture.files.set(receipt.path, gzipSync(tar));
		const compiler = await createCrossGccCompiler(options);
		expect(compiler.identity.sysrootSha256).toBe(receipt.sha256);
		compiler.dispose();
	});

	it('restricts compressed paths to matching x86 Wasm tools and sysroot', () => {
		for (const [role, path] of [
			['cc1Wasm', '../cc1.wasm.gz'],
			['cc1Wasm', 'cc1plus.wasm.gz'],
			['cc1Js', 'cc1.mjs.gz'],
			['sysroot', '../sysroot.tar.gz']
		]) {
			const { manifest } = bundle();
			manifest.assets[role].path = path;
			expect(() => parseCrossGccManifest(manifest)).toThrow();
		}
		for (const role of ['cc1Wasm', 'sysroot']) {
			const { manifest } = wasiBundle();
			manifest.assets[role].path += '.gz';
			expect(() => parseWasiGccManifest(manifest)).toThrow();
		}
	});

	it('verifies manifest and every asset before executing any imported loader', async () => {
		const loader = (await import('../src/module-loader.js')).loadGccModuleFactory;
		vi.mocked(loader).mockClear();
		const compileWasm = vi.spyOn(WebAssembly, 'compile'),
			fixture = bundle();
		await expect(
			createCrossGccCompiler({ ...fixture.options, manifestSha256: '0'.repeat(64) })
		).rejects.toThrow();
		expect(fixture.options.fetchImpl).toHaveBeenCalledTimes(1);
		for (const path of ['cc1plus.mjs', 'as.wasm', 'sysroot.tar']) {
			const corrupt = bundle();
			corrupt.files.get(path)![9] ^= 1;
			await expect(createCrossGccCompiler(corrupt.options)).rejects.toThrow();
		}
		expect(loader).not.toHaveBeenCalled();
		expect(compileWasm).not.toHaveBeenCalled();
	});

	it.each(['fetch', 'integrity'])(
		'aborts pending asset fetches on %s failure',
		async (failure) => {
			const fixture = bundle();
			const signals: AbortSignal[] = [];
			const fetchImpl: typeof fetch = async (url, init) => {
				if (String(url).endsWith('gcc-toolchain.v1.json'))
					return fixture.options.fetchImpl(url, init);
				if (String(url).endsWith('cc1.wasm'))
					return failure === 'fetch'
						? new Response(null, { status: 503 })
						: new Response(new Uint8Array(wasm.length));
				const signal = init!.signal!;
				signals.push(signal);
				return new Promise((_, reject) =>
					signal.addEventListener('abort', () => reject(signal.reason), { once: true })
				);
			};
			const parent = new AbortController();
			await expect(
				createCrossGccCompiler({ ...fixture.options, fetchImpl, signal: parent.signal })
			).rejects.toThrow(failure === 'fetch' ? /503/ : /SHA-256 mismatch/);
			expect(signals).toHaveLength(8);
			expect(signals.every((signal) => signal.aborted)).toBe(true);
			expect(parent.signal.aborted).toBe(false);
		}
	);

	it.each(['gcc-toolchain.v1.json', 'cc1plus.mjs', 'as.wasm', 'sysroot.tar'])(
		'refetches %s after an integrity failure when the same fetch provider is reused',
		async (path) => {
			const fixture = bundle(),
				original = Uint8Array.from(fixture.files.get(path)!);
			fixture.files.get(path)![9] ^= 1;
			await expect(createCrossGccCompiler(fixture.options)).rejects.toThrow(
				'SHA-256 mismatch'
			);
			fixture.files.set(path, original);
			const compiler = await createCrossGccCompiler(fixture.options);
			try {
				expect((await compiler.compile({ code: '' })).exitCode).toBe(0);
				expect(
					vi
						.mocked(fixture.options.fetchImpl)
						.mock.calls.filter(([url]) => String(url).endsWith(`/${path}`))
				).toHaveLength(2);
			} finally {
				compiler.dispose();
			}
		}
	);

	it('loads a repinned bundle at the same URLs with the same fetch provider and asset sizes', async () => {
		const fixture = bundle(),
			first = await createCrossGccCompiler(fixture.options);
		first.dispose();
		const sysroot = Uint8Array.from(fixture.files.get('sysroot.tar')!);
		sysroot[512] = 42;
		fixture.files.set('sysroot.tar', sysroot);
		fixture.manifest.assets.sysroot.sha256 = hash(sysroot);
		const manifest = encoder.encode(JSON.stringify(fixture.manifest));
		expect(manifest.length).toBe(fixture.files.get('gcc-toolchain.v1.json')!.length);
		fixture.files.set('gcc-toolchain.v1.json', manifest);
		const compiler = await createCrossGccCompiler({
			...fixture.options,
			manifestSha256: hash(manifest)
		});
		try {
			expect(compiler.identity.sysrootSha256).toBe(hash(sysroot));
			expect((await compiler.compile({ code: '' })).exitCode).toBe(0);
			expect(host.calls[0].files.get('/sysroot/usr/include/stdio.h')).toEqual(
				Uint8Array.of(42)
			);
		} finally {
			compiler.dispose();
		}
	});

	it.each(['13.3.0', '16.2.0'] as const)(
		'checks recent x86 dialects against GCC %s',
		async (version) => {
			const compiler = await createCrossGccCompiler(bundle(undefined, version).options);
			try {
				for (const standard of ['c23', 'gnu23', 'c++26', 'gnu++26']) {
					const language = standard.includes('++') ? 'cpp' : 'c';
					const result = compiler.compile({
						code: '',
						emit: 'assembly',
						language,
						standard
					});
					if (version === '13.3.0')
						await expect(result).rejects.toThrow(/language standard/);
					else expect((await result).stages[0].argv).toContain(`-std=${standard}`);
				}
			} finally {
				compiler.dispose();
			}
		}
	);

	it.each([
		['13.3.0', '13', '16'],
		['16.2.0', '16', '13']
	] as const)(
		'retains GCC %s identity, C++ headers and link paths',
		async (version, major, other) => {
			const fixture = bundle(undefined, version);
			for (const create of [
				() => createCrossGccCompiler(fixture.options),
				() => createGccCompiler({ ...fixture.options, target: 'x86_64-linux-gnu' })
			]) {
				const compiler = await create();
				try {
					expect(compiler.identity.compilerVersion).toBe(version);
					expect(compiler.manifest.gnu.gccVersion).toBe(major);
					const result = await compiler.compile({
						code: 'int main() {}',
						language: 'cpp'
					});
					expect(result.exitCode).toBe(0);
					expect(result.stages[0].argv).toEqual(
						expect.arrayContaining([
							`/sysroot/usr/include/c++/${major}`,
							`/sysroot/usr/include/x86_64-linux-gnu/c++/${major}`,
							`/sysroot/usr/include/c++/${major}/backward`,
							`/sysroot/usr/lib/gcc/x86_64-linux-gnu/${major}/include`
						])
					);
					expect(result.stages[0].argv).not.toContain(
						`/sysroot/usr/include/c++/${other}`
					);
					expect(result.stages.at(-1)!.argv).toContain(
						`/sysroot/usr/lib/gcc/x86_64-linux-gnu/${major}/crtbeginT.o`
					);
				} finally {
					compiler.dispose();
				}
			}
		}
	);

	it('rejects every mixed compiler, installation, resource and target-library version', () => {
		for (let mask = 1; mask < 15; mask++) {
			const fixture = bundle().manifest;
			fixture.compiler.version = mask & 1 ? '13.3.0' : '16.2.0';
			fixture.gccInstallation = `/sysroot/usr/lib/gcc/x86_64-linux-gnu/${mask & 2 ? 13 : 16}`;
			fixture.resourceDir = `/sysroot/usr/lib/gcc/x86_64-linux-gnu/${mask & 4 ? 13 : 16}/include`;
			fixture.gnu.gccVersion = mask & 8 ? '13' : '16';
			expect(() => parseCrossGccManifest(fixture)).toThrow();
		}
	});

	it('rejects asset/extraction limits and path traversal, and freezes a manifest snapshot', async () => {
		await expect(
			createCrossGccCompiler({ ...bundle().options, maxAssetBytes: 1024 })
		).rejects.toThrow('byte limit');
		for (const path of ['../file', '/outside', 'usr/../../outside'])
			await expect(createCrossGccCompiler(bundle(path).options)).rejects.toThrow(
				'relative path'
			);
		const { manifest } = bundle(),
			parsed = parseCrossGccManifest(manifest);
		manifest.assets.cc1Js.sha256 = '0'.repeat(64);
		expect(parsed.assets.cc1Js.sha256).not.toBe(manifest.assets.cc1Js.sha256);
		expect(Object.isFrozen(parsed.assets.cc1Js)).toBe(true);
		for (const change of [
			{ host: 'x86_64-linux-gnu' },
			{ target: 'wasm32-wasi' },
			{ compiler: { family: 'clang', version: '16.2.0' } },
			{ compiler: { family: 'gcc', version: '13.3.0' } },
			{ compiler: { family: 'gcc', version: '16.1.0' } },
			{ compiler: { family: 'gcc', version: '17.0.0' } },
			{ gnu: { ...manifest.gnu, gccVersion: '13' } },
			{ gnu: { ...manifest.gnu, gccVersion: '16.2.0' } },
			{ gccInstallation: '/sysroot/usr/lib/gcc/x86_64-linux-gnu/13' },
			{ resourceDir: '/sysroot/usr/lib/gcc/x86_64-linux-gnu/13/include' },
			{ cpuProfiles: ['native'] },
			{ capabilities: { precompiledHeaders: 'yes' } },
			{ capabilities: [] },
			{ resourceDir: '/tmp/include' },
			{
				assets: {
					...manifest.assets,
					cc1Js: { ...manifest.assets.cc1Js, path: 'https://evil.test/gcc.mjs' }
				}
			}
		])
			expect(() => parseCrossGccManifest({ ...manifest, ...change })).toThrow();
	});
});
