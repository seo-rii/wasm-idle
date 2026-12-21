import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCrossGccCompiler } from '../src/compiler.js';
import { gccAssetPaths, parseCrossGccManifest, parseWasiGccManifest } from '../src/manifest.js';
import { atomicManifest } from './atomic-fixtures.js';

const header = 'usr/include/c++/14/vector';
const archive = 'usr/lib/x86_64-linux-gnu/libpthread.a';
const eager = 'usr/include/zstd.h';
const headerAlias = 'usr/include/c++/14/copy';
const eagerAlias = 'usr/include/copy.h';
const metadata = '__gcc_sysroot__.json';
const request = { code: '', emit: 'assembly' } as const;

interface Node {
	node_ops: {
		readdir(node: Node): string[];
		lookup(node: Node, name: string): Node;
		getattr(node: Node): { size: number };
	};
	stream_ops: {
		read(stream: object, bytes: Uint8Array, offset: number, length: number, at: number): number;
	};
}

function lookup(root: Node, path: string) {
	return path.split('/').reduce((node, name) => node.node_ops.lookup(node, name), root);
}

function read(root: Node, path: string) {
	const node = lookup(root, path);
	const bytes = new Uint8Array(node.node_ops.getattr(node).size);
	expect(node.stream_ops.read({ node }, bytes, 0, bytes.length, 0)).toBe(bytes.length);
	return new TextDecoder().decode(bytes);
}

let probe: (root: Node, printErr: (text: string) => void) => void | number;
beforeEach(() => {
	probe = (root) => expect(read(root, headerAlias)).toBe('abc');
});

// Run the real mount and reads from a synchronous synthetic frontend. Chromium
// qualification separately exercises GCC, the assembler and the real linker.
vi.mock('../src/module-loader.js', () => ({
	loadGccModuleFactory: async () => ({
		revoke() {},
		factory: async (options: { print(s: string): void; printErr(s: string): void }) => {
			let root: Node;
			return {
				HEAPU8: new Uint8Array(1),
				FS: {
					mkdirTree() {},
					chdir() {},
					symlink() {},
					utime() {},
					writeFile() {},
					readFile: () => Uint8Array.of(10),
					ErrnoError: class {},
					createNode: () => ({}),
					mount(type: { mount(mount: object): Node }) {
						root = type.mount({});
					}
				},
				callMain() {
					options.print('start');
					options.printErr('warning');
					return probe(root, options.printErr) ?? 0;
				}
			};
		}
	})
}));

function tar(files: [string, string][]) {
	const blocks = files.map(([name, text]) => {
		const size = Buffer.byteLength(text);
		const block = Buffer.alloc(512 + Math.ceil(size / 512) * 512);
		block.write(name);
		for (const offset of [100, 108, 116, 136]) block.write('0000000', offset);
		block.write(size.toString(8).padStart(11, '0'), 124);
		block.fill(32, 148, 156);
		block.write('0', 156);
		block.write('ustar', 257);
		const sum = block.subarray(0, 512).reduce((total, byte) => total + byte, 0);
		block.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
		block.write(text, 512);
		return block;
	});
	return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const index = {
	aliases: [
		[headerAlias, header],
		[eagerAlias, eager]
	],
	files: { gcc14: [[header, 3]], libraries: [[archive, 8]] }
};

const packedHeader: [string, string] = [header, 'abc'];
function bundle(directory: unknown = index, packed = [packedHeader], eagerContents = 'xyz') {
	const files = new Map<string, Uint8Array>();
	const downloads: string[] = [];
	function put(path: string, data: Uint8Array) {
		files.set(path, path.endsWith('.gz') ? gzipSync(data) : data);
		return { path, bytes: data.byteLength, sha256: hash(data) };
	}
	const base = tar([
		[metadata, JSON.stringify(directory)],
		[eager, eagerContents],
		['usr/include/zlib.h', 'zlib'],
		['usr/include/zconf.h', 'conf'],
		['usr/local/include/testlib.h', 'test'],
		['usr/include/zstd_errors.h', 'errors']
	]);
	const emptyModule = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
	const assets = Object.fromEntries(
		Object.entries(gccAssetPaths).map(([name, path]) => [
			name,
			put(path, name === 'sysroot' ? base : emptyModule)
		])
	);
	const manifest = {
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
		gnu: { gccVersion: '16', glibcVersion: '2.43', distribution: 'Fixture' },
		qualification: { status: 'unverified' },
		referenceDriver: {
			schemaVersion: 1,
			profile: 'aonohako',
			workDirectory: '/tmp/compile',
			languages: {
				cpp: {
					source: 'Main.cpp',
					standards: { 'c++17': '-std=c++17' },
					stages: [
						{ tool: 'cc1plus', argv: ['{standard}', '{source}', '-o', '{assembly}'] },
						{ tool: 'as', argv: ['{assembly}', '-o', '{object}'] },
						{ tool: 'ld', argv: ['-static', '{object}', '-o', '{output}'] }
					]
				}
			}
		},
		assets,
		sysrootPacks: {
			gcc14: put('sysroot-gcc14.tar.gz', tar(packed)),
			libraries: put('sysroot-libraries.tar', tar([[archive, '!<arch>\n']]))
		}
	};
	const manifestSha256 = put('manifest.json', Buffer.from(JSON.stringify(manifest))).sha256;
	const fetchImpl = vi.fn<typeof fetch>(async (url) => {
		const name = new URL(String(url)).pathname.split('/').at(-1)!;
		if (name.startsWith('sysroot-')) downloads.push(name);
		const bytes = files.get(name);
		return bytes ? new Response(Uint8Array.from(bytes)) : new Response(null, { status: 404 });
	});
	const options = {
		manifestUrl: 'https://example.test/manifest.json',
		manifestSha256,
		fetchImpl,
		aonohako: {}
	};
	return { files, downloads, manifest, options };
}

describe('Aonohako sysroot packs', () => {
	it('requires the index and pack receipts together even before selecting a job', async () => {
		for (const omitIndex of [true, false]) {
			const { options, manifest, files, downloads } = bundle();
			const base = tar([[eager, 'xyz']]);
			if (omitIndex) {
				files.set('sysroot.tar', base);
				manifest.assets.sysroot = {
					path: 'sysroot.tar',
					bytes: base.length,
					sha256: hash(base)
				};
			}
			const data = Buffer.from(
				JSON.stringify({
					...manifest,
					sysrootPacks: omitIndex ? manifest.sysrootPacks : undefined
				})
			);
			files.set('manifest.json', data);
			await expect(
				createCrossGccCompiler({
					...options,
					aonohako: undefined,
					manifestSha256: hash(data),
					lazyTools: true
				})
			).rejects.toThrow(/Missing GCC sysroot pack/);
			expect(downloads).toEqual([]);
		}
	});

	it.each([false, true])(
		'loads only on read, caches by pack and replays cleanly (lazyTools=%s)',
		async (lazyTools) => {
			const { options, downloads } = bundle();
			const compiler = await createCrossGccCompiler({ ...options, lazyTools });
			try {
				probe = (root) => {
					expect(root.node_ops.readdir(root)).not.toContain(metadata);
					expect(read(root, eagerAlias)).toBe('xyz');
					for (const [path, size] of [
						[header, 3],
						[headerAlias, 3],
						[archive, 8]
					] as const) {
						const node = lookup(root, path);
						expect(node.node_ops.getattr(node).size).toBe(size);
						const bytes = new Uint8Array(1);
						expect(node.stream_ops.read({ node }, bytes, 0, 0, 0)).toBe(0);
						expect(node.stream_ops.read({ node }, bytes, 0, 1, size)).toBe(0);
					}
				};
				expect((await compiler.compile(request)).exitCode).toBe(0);
				expect(downloads).toEqual([]);
				probe = (root) => {
					expect(read(root, headerAlias)).toBe('abc');
					expect(read(root, archive)).toBe('!<arch>\n');
					expect(read(root, header)).toBe('abc');
				};
				for (let i = 0; i < 2; ++i) {
					const result = await compiler.compile(request);
					expect(result).toMatchObject({
						exitCode: 0,
						stdout: 'start\n',
						stderr: 'warning\n'
					});
					expect(result.stages).toHaveLength(1);
					expect(downloads).toEqual(['sysroot-gcc14.tar.gz', 'sysroot-libraries.tar']);
				}
			} finally {
				compiler.dispose();
			}
		}
	);

	it('preserves the reference diagnostic budget and tool exit status after a retry', async () => {
		const { options, downloads } = bundle();
		const compiler = await createCrossGccCompiler(options);
		try {
			const line = 'x'.repeat(600_000);
			probe = (usr, printErr) => {
				printErr(line);
				expect(read(usr, 'include/c++/14/vector')).toBe('abc');
				return 1;
			};
			const result = await compiler.compile({ code: '', reference: true, standard: 'c++17' });
			expect(result.exitCode).toBe(1);
			expect(result.stderr).toHaveLength('warning\n'.length + line.length + 1);
			expect(result.stderrTruncated).toBeUndefined();
			expect(result.stages).toHaveLength(1);
			expect(downloads).toEqual(['sysroot-gcc14.tar.gz']);
		} finally {
			compiler.dispose();
		}
	});

	it('rejects a corrupt pack before exposing its bytes, then allows a verified retry', async () => {
		const { options, downloads, files, manifest } = bundle();
		const compiler = await createCrossGccCompiler(options);
		try {
			const name = manifest.sysrootPacks.gcc14.path;
			const original = files.get(name)!;
			files.set(name, gzipSync(tar([[header, 'bad']])));
			await expect(compiler.compile(request)).rejects.toThrow(/integrity|SHA-256/);
			files.set(name, original);
			expect((await compiler.compile(request)).exitCode).toBe(0);
			expect(downloads).toEqual([name, name]);
		} finally {
			compiler.dispose();
		}
	});

	it('aborts an in-flight pack read on disposal even with eager tools', async () => {
		const { options } = bundle();
		const compiler = await createCrossGccCompiler(options);
		let notify!: (signal: AbortSignal) => void;
		const started = new Promise<AbortSignal>((resolve) => (notify = resolve));
		options.fetchImpl.mockImplementationOnce((_url, init) => {
			notify(init!.signal!);
			return new Promise<Response>(() => {});
		});
		const pending = compiler.compile(request);
		const signal = await Promise.race([
			started,
			pending.then(() => {
				throw new Error('Expected a pack request');
			})
		]);
		compiler.dispose();
		expect(signal.aborted).toBe(true);
		await expect(pending).rejects.toThrow(/disposed/);
	});

	it('counts aliases towards the expanded sysroot limit before fetching any pack', async () => {
		const { options, downloads, manifest } = bundle(index, [packedHeader], 'x'.repeat(8192));
		// One 8 KiB file and its alias exceed the entire base tar's length.
		const maxAssetBytes = manifest.assets.sysroot.bytes;
		expect(maxAssetBytes).toBeLessThan(16384);
		await expect(createCrossGccCompiler({ ...options, maxAssetBytes })).rejects.toThrow(
			/limit/i
		);
		expect(downloads).toEqual([]);
	});

	it('binds each receipt to its fixed name and the Aonohako profile', () => {
		const { manifest } = bundle();
		const { gcc14 } = manifest.sysrootPacks;
		for (const sysrootPacks of [
			{},
			{ other: gcc14 },
			{ gcc14: { ...gcc14, path: '../sysroot-gcc14.tar.gz' } },
			{ gcc14: { ...gcc14, path: 'sysroot-libraries.tar' } },
			{ gcc14: { ...gcc14, sha256: '0' } },
			{ gcc14: { ...gcc14, bytes: -1 } }
		])
			expect(() => parseCrossGccManifest({ ...manifest, sysrootPacks })).toThrow();
		expect(() => parseCrossGccManifest({ ...manifest, referenceDriver: undefined })).toThrow();
		expect(() =>
			parseWasiGccManifest({ ...atomicManifest(), sysrootPacks: manifest.sysrootPacks })
		).toThrow(/sysroot packs/);
	});

	it.each([
		{ files: {} },
		{ files: { ...index.files, gcc14: [[header, -1]] } },
		{ files: { ...index.files, gcc14: [[header, 4096]] } },
		{ files: { ...index.files, gcc14: [...index.files.gcc14, [header, 3]] } },
		{ files: { ...index.files, gcc14: [...index.files.gcc14, [eager, 3]] } },
		{ files: { ...index.files, gcc14: [...index.files.gcc14, [archive, 8]] } },
		{ aliases: [['../escape', header]] },
		{ aliases: [[metadata, header]] },
		{ aliases: [[eager + '/child', header]] },
		{ aliases: [index.aliases[0], [eagerAlias, headerAlias]] },
		{ aliases: [[headerAlias, 'usr/include/missing']] }
	])('rejects malformed index entries before any pack request %j', async (change) => {
		const { options, downloads } = bundle({ ...index, ...change });
		// Test the index itself, independent of the extra required-header check.
		await expect(createCrossGccCompiler({ ...options, aonohako: undefined })).rejects.toThrow(
			/GCC/
		);
		expect(downloads).toEqual([]);
	});

	it.each([
		{ entries: [] },
		{ entries: [[header, 'wrong size']] },
		{ entries: [packedHeader, packedHeader] },
		{ entries: [packedHeader, [eager, 'abc']] }
	] satisfies { entries: [string, string][] }[])(
		'rejects pinned archives that disagree with the index %j',
		async ({ entries }) => {
			const { options, downloads } = bundle(index, entries);
			const compiler = await createCrossGccCompiler(options);
			try {
				for (let i = 0; i < 2; ++i)
					await expect(compiler.compile(request)).rejects.toThrow(/sysroot pack/i);
				expect(downloads).toHaveLength(2); // No partially validated file was cached.
			} finally {
				compiler.dispose();
			}
		}
	);
});
