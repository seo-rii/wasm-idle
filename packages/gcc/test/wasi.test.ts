import { describe, expect, it, vi } from 'vitest';
import { WASI, wasi } from '@bjorn3/browser_wasi_shim';
import { createGccCompiler } from '../src/compiler.js';
import { gccAssetPaths, parseCrossGccManifest, parseWasiGccManifest } from '../src/manifest.js';
import { gccCompilePlan } from '../src/plan.js';
import { wasiGccCompilePlan } from '../src/wasi-plan.js';
import { runGccWasiArtifact } from '../src/wasi-run.js';
import { inspectGccWasm, supportsGccWasmRelaxedSimd } from '../src/wasm-output.js';
import type { WasiGccArtifact } from '../src/types.js';

const encoder = new TextEncoder();
const revision = (family: string) => ({
	family,
	repository: `https://example.test/${family}`,
	version: family === 'gcc' ? '17.0.0' : '1.0.0',
	commit: 'a'.repeat(40)
});

function manifestFixture() {
	return {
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
		runtimeLibraries: ['/sysroot/lib/wasm32-wasi/libclang_rt.builtins-wasm32.a'],
		capabilities: {
			c: true,
			cpp: true,
			libc: true,
			libm: true,
			libstdcxx: false,
			staticInitialization: false,
			exceptions: false,
			rtti: false,
			threads: false,
			dynamicLinking: false,
			simd: false
		},
		assets: Object.fromEntries(
			Object.entries(gccAssetPaths)
				.filter(([key]) => key !== 'ldJs')
				.map(([key, path]) => [key, { path, bytes: 8, sha256: 'a'.repeat(64) }])
		),
		qualification: { status: 'unverified' }
	};
}

function debuggerManifestFixture() {
	const source = manifestFixture();
	return {
		...source,
		runtimeLibraries: [
			...source.runtimeLibraries,
			'/sysroot/lib/wasm32-wasi/libstdc++debugger.a',
			'/sysroot/lib/wasm32-wasi/libwasi-emulated-signal.a'
		],
		capabilities: { ...source.capabilities, libstdcxx: true, debugger: true },
		qualification: { status: 'verified' }
	};
}

// Hand-encoded transport/runtime fixture. It does not establish GCC code-generation support.
function uleb(value: number): number[] {
	const bytes: number[] = [];
	do {
		const byte = value & 127;
		value >>>= 7;
		bytes.push(byte | (value ? 128 : 0));
	} while (value);
	return bytes;
}
const name = (value: string) => [...uleb(encoder.encode(value).length), ...encoder.encode(value)];
const section = (id: number, contents: number[]) => [id, ...uleb(contents.length), ...contents];
function echoFixture(namespace = 'wasi_snapshot_preview1', shared = false, readCount = 1) {
	const echo = [
		0x41,
		0,
		0x41,
		0,
		0x41,
		1,
		0x41,
		8,
		0x10,
		0,
		0x1a, // fd_read(0, 0, 1, 8)
		0x41,
		4,
		0x41,
		8,
		0x28,
		2,
		0,
		0x36,
		2,
		0, // iov.len = nread
		0x41,
		1,
		0x41,
		0,
		0x41,
		1,
		0x41,
		12,
		0x10,
		1,
		0x1a // fd_write(1, 0, 1, 12)
	];
	const code = [
		0, // no locals
		...Array.from({ length: readCount }, () =>
			readCount === 1
				? echo
				: [
						0x41,
						4,
						0x41,
						2,
						0x36,
						2,
						0, // reset iov.len = 2 for each read
						...echo
					]
		).flat(),
		0x41,
		7,
		0x10,
		2,
		0x0b // proc_exit(7)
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
		...section(1, [3, 0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f, 0x60, 1, 0x7f, 0, 0x60, 0, 0]),
		...section(2, [
			3,
			...name(namespace),
			...name('fd_read'),
			0,
			0,
			...name(namespace),
			...name('fd_write'),
			0,
			0,
			...name(namespace),
			...name('proc_exit'),
			0,
			1
		]),
		...section(3, [1, 2]),
		...section(5, [1, shared ? 3 : 1, 1, 2]),
		...section(7, [2, ...name('memory'), 2, 0, ...name('_start'), 0, 3]),
		...section(10, [1, ...uleb(code.length), ...code]),
		...section(11, [1, 0, 0x41, 0, 0x0b, 8, 32, 0, 0, 0, 64, 0, 0, 0])
	]);
}

function artifact(bytes = echoFixture()): WasiGccArtifact {
	return {
		compiler: 'gcc',
		compilerHost: 'wasm32-emscripten',
		target: 'wasm32-wasi',
		format: 'wasm-executable',
		fileName: 'program.wasm',
		bytes,
		cpu: 'wasm32'
	};
}

function commandFixture(result: 'void' | 'i32', importedFunction = false) {
	const body = result === 'void' ? [0, 0x0b] : [0, 0x41, 42, 0x0b];
	return Uint8Array.from([
		0,
		97,
		115,
		109,
		1,
		0,
		0,
		0,
		...section(1, [2, 0x60, 0, 0, 0x60, 0, 1, 0x7f]),
		...(importedFunction
			? section(2, [1, ...name('wasi_snapshot_preview1'), ...name('sched_yield'), 0, 1])
			: []),
		...section(3, [1, result === 'void' ? 0 : 1]),
		...section(5, [1, 0, 1]),
		...section(7, [2, ...name('memory'), 2, 0, ...name('_start'), 0, importedFunction ? 1 : 0]),
		...section(10, [1, ...uleb(body.length), ...body])
	]);
}

function instructionFixture(
	instructions: number[],
	options: {
		types?: number[][];
		locals?: number[];
		globals?: number[];
		dataSegments?: number[][];
		start?: boolean;
		closed?: boolean;
	} = {}
) {
	const types = [[0x60, 0, 0], ...(options.types ?? [])];
	const body = [
		...(options.locals ?? [0]),
		...instructions,
		...(options.closed === false ? [] : [0x0b])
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
		...section(1, [...uleb(types.length), ...types.flat()]),
		...section(3, [1, 0]),
		...section(5, [1, 0, 1]),
		...(options.globals ? section(6, options.globals) : []),
		...section(7, [2, ...name('memory'), 2, 0, ...name('_start'), 0, 0]),
		...(options.start ? section(8, [0]) : []),
		...(options.dataSegments ? section(12, uleb(options.dataSegments.length)) : []),
		...section(10, [1, ...uleb(body.length), ...body]),
		...(options.dataSegments
			? section(11, [
					...uleb(options.dataSegments.length),
					...options.dataSegments.flatMap((data) => [1, ...uleb(data.length), ...data])
				])
			: [])
	]);
}

describe('GCC WASI API contract (synthetic fixtures, not GCC qualification)', () => {
	it('gates relaxed SIMD by manifest, explicit SIMD selection, qualification and the actual engine', () => {
		const source = manifestFixture();
		const legacy = parseWasiGccManifest(source);
		const capable = parseWasiGccManifest({
			...source,
			capabilities: { ...source.capabilities, simd: true, relaxedSimd: true },
			qualification: { status: 'verified' }
		});
		expect(legacy.capabilities.relaxedSimd).toBe(false);
		for (const value of [null, 'true', 1, [], {}]) {
			expect(() =>
				parseWasiGccManifest({
					...source,
					capabilities: { ...source.capabilities, relaxedSimd: value }
				})
			).toThrow('Invalid GCC WASI capability: relaxedSimd');
			expect(() =>
				wasiGccCompilePlan({ code: '', relaxedSimd: value } as never, capable)
			).toThrow('Invalid GCC WASI relaxed SIMD option');
		}
		expect(() =>
			parseWasiGccManifest({
				...source,
				capabilities: { ...source.capabilities, relaxedSimd: true }
			})
		).toThrow('requires the SIMD capability');
		expect(wasiGccCompilePlan({ code: '', relaxedSimd: false }, legacy)).toEqual(
			wasiGccCompilePlan({ code: '' }, legacy)
		);
		expect(() => wasiGccCompilePlan({ code: '', relaxedSimd: true }, capable)).toThrow(
			'requires simd: true'
		);
		const simdOnly = parseWasiGccManifest({
			...source,
			capabilities: { ...source.capabilities, simd: true }
		});
		expect(() =>
			wasiGccCompilePlan({ code: '', simd: true, relaxedSimd: true }, simdOnly)
		).toThrow('bundle does not support relaxed SIMD');
		expect(() =>
			wasiGccCompilePlan(
				{ code: '', simd: true, relaxedSimd: true },
				{
					...capable,
					qualification: { status: 'unverified' }
				}
			)
		).toThrow('requires a qualified bundle');
		for (const language of ['c', 'cpp'] as const) {
			const request = {
				code: 'original source',
				language,
				files: [{ path: 'second.c', contents: 'source 2' }],
				sources: ['second.c']
			};
			for (const relaxedSimd of [false, true]) {
				const plan = wasiGccCompilePlan({ ...request, simd: true, relaxedSimd }, capable);
				for (const stage of plan.stages.filter((stage) => stage.tool.startsWith('cc1'))) {
					expect(stage.argv).toContain('-msimd128');
					expect(stage.argv).toContain(
						relaxedSimd ? '-mrelaxed-simd' : '-mno-relaxed-simd'
					);
				}
				for (const stage of plan.stages.filter((stage) => stage.tool === 'as'))
					expect(stage.argv.includes('--enable-relaxed-simd')).toBe(relaxedSimd);
				expect(new TextDecoder().decode(plan.files[0].contents)).toBe(request.code);
			}
			for (const stage of wasiGccCompilePlan(request, legacy).stages)
				expect(stage.argv.some((argument) => argument.includes('relaxed-simd'))).toBe(
					false
				);
		}
		const realValidate = WebAssembly.validate;
		// An engine may accept baseline SIMD while lacking just the last relaxed operation.
		const probe = vi.spyOn(WebAssembly, 'validate').mockImplementation((input) => {
			const bytes = new Uint8Array(input as ArrayBuffer);
			return (
				!bytes.some(
					(value, i) => value === 0xfd && bytes[i + 1] === 0x93 && bytes[i + 2] === 2
				) && realValidate(input)
			);
		});
		try {
			expect(supportsGccWasmRelaxedSimd()).toBe(false);
			expect(() =>
				wasiGccCompilePlan({ code: '', simd: true, relaxedSimd: true }, capable)
			).toThrow('engine does not support relaxed SIMD');
			expect(() => wasiGccCompilePlan({ code: '', simd: true }, capable)).not.toThrow();
		} finally {
			probe.mockRestore();
		}
	});

	it('inspects and executes all 20 actual relaxed instructions only with explicit opt-in', async () => {
		const source = manifestFixture();
		const manifest = parseWasiGccManifest({
			...source,
			capabilities: { ...source.capabilities, simd: true, relaxedSimd: true },
			qualification: { status: 'verified' }
		});
		const operations = [
			[0x100, 2],
			[0x101, 1],
			[0x102, 1],
			[0x103, 1],
			[0x104, 1],
			[0x105, 3],
			[0x106, 3],
			[0x107, 3],
			[0x108, 3],
			[0x109, 3],
			[0x10a, 3],
			[0x10b, 3],
			[0x10c, 3],
			[0x10d, 2],
			[0x10e, 2],
			[0x10f, 2],
			[0x110, 2],
			[0x111, 2],
			[0x112, 2],
			[0x113, 3]
		];
		for (const [opcode, arity] of operations) {
			const bytes = instructionFixture([
				...Array.from({ length: arity }, () => [
					0xfd,
					0x0c,
					...Array<number>(16).fill(0)
				]).flat(),
				0xfd,
				...uleb(opcode),
				0x1a
			]);
			for (const options of [{}, { relaxedSimd: false }])
				await expect(inspectGccWasm(bytes, 'executable', options)).rejects.toThrow(
					'requires explicit opt-in'
				);
			const inspection = await inspectGccWasm(bytes, 'executable', { relaxedSimd: true });
			expect(inspection.features).toEqual({
				simd128: true,
				relaxedSimd: true,
				atomics: false,
				bulkMemory: false
			});
			expect(Object.isFrozen(inspection.features)).toBe(true);
			await expect(runGccWasiArtifact(artifact(bytes), {}, manifest)).rejects.toThrow(
				'requires explicit opt-in'
			);
			await expect(
				runGccWasiArtifact({ ...artifact(bytes), relaxedSimd: true })
			).rejects.toThrow('requires a qualified capable bundle');
			await expect(
				runGccWasiArtifact({ ...artifact(bytes), relaxedSimd: true }, {}, manifest)
			).resolves.toMatchObject({ exitCode: 0, stdout: '', stderr: '' });
		}
		const dataOnly = instructionFixture(
			[0xfd, 0x0c, 0xfd, 0x80, 2, ...Array<number>(13).fill(0), 0x1a],
			{ dataSegments: [[0xfd, 0x93, 2]] }
		);
		await expect(inspectGccWasm(dataOnly, 'executable')).resolves.toMatchObject({
			features: { simd128: true, relaxedSimd: false, atomics: false, bulkMemory: false }
		});
		await expect(
			inspectGccWasm(instructionFixture([0xfd, ...uleb(0x114)]), 'executable', {
				relaxedSimd: true
			})
		).rejects.toThrow('Unsupported GCC WebAssembly opcode');
	});

	it('requires the optional debugger capability to have C++ and both real runtime archives', () => {
		const source = debuggerManifestFixture();
		const manifest = parseWasiGccManifest(source);
		expect(manifest.capabilities.debugger).toBe(true);
		expect(Object.isFrozen(manifest.capabilities)).toBe(true);
		expect(manifest.runtimeLibraries).toEqual(source.runtimeLibraries);
		expect(parseWasiGccManifest(manifestFixture()).capabilities.debugger).toBe(false);
		expect(
			parseWasiGccManifest({
				...manifestFixture(),
				capabilities: { ...manifestFixture().capabilities, debugger: false }
			}).capabilities.debugger
		).toBe(false);
		for (const debuggerValue of [null, 'true', 0, [], {}])
			expect(() =>
				parseWasiGccManifest({
					...source,
					capabilities: { ...source.capabilities, debugger: debuggerValue }
				})
			).toThrow('Invalid GCC WASI capability: debugger');
		for (const capabilities of [
			{ ...source.capabilities, libstdcxx: false },
			{ ...source.capabilities, cpp: false, libstdcxx: false }
		])
			expect(() => parseWasiGccManifest({ ...source, capabilities })).toThrow(
				'debugger requires C++ and a qualified GNU libstdc++ runtime'
			);
		for (const library of source.runtimeLibraries.slice(1))
			expect(() =>
				parseWasiGccManifest({
					...source,
					runtimeLibraries: source.runtimeLibraries.filter((entry) => entry !== library)
				})
			).toThrow(`debugger requires runtime library: ${library}`);
	});

	it('accepts C++26 only for the qualified WASI debugger profile without changing source', () => {
		const source = debuggerManifestFixture();
		const manifest = parseWasiGccManifest(source);
		const legacy = parseWasiGccManifest(manifestFixture());
		const code = '#include <debugging>\nint main() { return std::is_debugger_present(); }';
		for (const standard of ['c++26', 'gnu++26']) {
			for (const emit of ['assembly', 'object', 'executable'] as const) {
				const request = { code, standard, emit };
				const plan = wasiGccCompilePlan(request, manifest);
				expect(plan.stages[0].argv).toContain(`-std=${standard}`);
				expect(plan.stages[0].argv).not.toContain('-g');
				expect(new TextDecoder().decode(plan.files[0].contents)).toBe(code);
				expect(() => wasiGccCompilePlan(request, legacy)).toThrow(
					'Unsupported GCC language standard'
				);
				expect(() => gccCompilePlan(request, {} as never)).toThrow(
					'Unsupported GCC language standard'
				);
				expect(() => wasiGccCompilePlan({ ...request, language: 'c' }, manifest)).toThrow(
					'Unsupported GCC language standard'
				);
				expect(() =>
					wasiGccCompilePlan(
						request,
						parseWasiGccManifest({ ...source, qualification: { status: 'unverified' } })
					)
				).toThrow('C++26 requires a qualified GCC WASI debugger bundle');
			}
		}
	});

	it('exports the GNU observer-state address only for capable WASI bundles', () => {
		const source = manifestFixture();
		const legacy = parseWasiGccManifest(source);
		const disabled = parseWasiGccManifest({
			...source,
			capabilities: { ...source.capabilities, debugger: false }
		});
		const capableSource = debuggerManifestFixture();
		const manifest = parseWasiGccManifest(capableSource);
		const withoutDebugger = parseWasiGccManifest({
			...capableSource,
			capabilities: { ...capableSource.capabilities, debugger: false }
		});
		const exportFlag = '--export-if-defined=_ZN9__gnu_cxx30debugger_signal_for_breakpointE';
		for (const language of ['c', 'cpp'] as const) {
			const request = { code: '/* original source */', language };
			expect(wasiGccCompilePlan(request, disabled)).toEqual(
				wasiGccCompilePlan(request, legacy)
			);
			expect(wasiGccCompilePlan(request, legacy).stages.at(-1)?.argv).not.toContain(
				exportFlag
			);
			const plan = wasiGccCompilePlan(request, manifest);
			const link = plan.stages.at(-1)!.argv;
			expect(link.filter((flag) => flag === exportFlag)).toEqual([exportFlag]);
			expect(link.slice(-manifest.runtimeLibraries.length)).toEqual(
				manifest.runtimeLibraries
			);
			expect(link).not.toContain('--allow-undefined');
			expect(plan.stages[0].argv).toEqual(
				wasiGccCompilePlan(request, withoutDebugger).stages[0].argv
			);
			expect(() =>
				wasiGccCompilePlan({ ...request, debugger: true } as never, manifest)
			).toThrow('Unsupported GCC option');
		}
	});

	it('gates optional debug requests and preserves disabled plans and original sources', () => {
		const source = manifestFixture();
		const legacy = parseWasiGccManifest(source);
		expect(legacy.capabilities.debug).toBe(false);
		const manifest = parseWasiGccManifest({
			...source,
			capabilities: { ...source.capabilities, debug: true },
			qualification: { status: 'verified' }
		});
		for (const language of ['c', 'cpp'] as const)
			for (const emit of ['assembly', 'object', 'executable'] as const) {
				const request = { code: '#define VALUE 7\n/* untouched */', language, emit };
				const ordinary = wasiGccCompilePlan(request, manifest);
				expect(wasiGccCompilePlan({ ...request, debug: false }, manifest)).toEqual(
					ordinary
				);
				expect(wasiGccCompilePlan({ ...request, debug: false }, legacy)).toEqual(
					wasiGccCompilePlan(request, legacy)
				);
				expect(ordinary.stages[0].argv).toContain('-O2');
				expect(ordinary.stages[0].argv).not.toContain('-g');
				expect(() => wasiGccCompilePlan({ ...request, debug: true }, legacy)).toThrow(
					'does not support DWARF debug information'
				);
				const debug = wasiGccCompilePlan({ ...request, debug: true }, manifest);
				expect(debug.stages[0].argv).toEqual(
					wasiGccCompilePlan({ ...request, debug: true, optimization: '0' }, manifest)
						.stages[0].argv
				);
				expect(debug.stages[0].argv).toContain('-O0');
				expect(debug.stages[0].argv).toEqual(
					expect.arrayContaining(['-g', '-gdwarf-4', '-gno-variable-location-views'])
				);
				expect(new TextDecoder().decode(debug.files[0].contents)).toBe(request.code);
				// Debug information is embedded, without a receipt/profile field or linker flags.
				expect(Object.keys(debug)).toEqual(Object.keys(ordinary));
				expect(debug.stages.slice(1)).toEqual(ordinary.stages.slice(1));
			}
		for (const debug of [null, 'true', 0, [], {}]) {
			expect(() =>
				parseWasiGccManifest({
					...source,
					capabilities: { ...source.capabilities, debug }
				})
			).toThrow('Invalid GCC WASI capability: debug');
			expect(() => wasiGccCompilePlan({ code: '', debug } as never, manifest)).toThrow(
				'Invalid GCC WASI debug option'
			);
		}
		for (const optimization of ['1', '2', '3', 's'] as const)
			expect(() =>
				wasiGccCompilePlan({ code: '', debug: true, optimization }, manifest)
			).toThrow('debug currently requires optimization=0');
		expect(() =>
			wasiGccCompilePlan(
				{ code: '', debug: true },
				{
					...manifest,
					qualification: { status: 'unverified' }
				}
			)
		).toThrow('debug requires a qualified bundle');
		expect(() => gccCompilePlan({ code: '', debug: true } as never, {} as never)).toThrow(
			'Unsupported GCC option'
		);
	});

	it('applies debug flags to all source units without narrowing existing language or feature options', () => {
		const source = manifestFixture();
		const manifest = parseWasiGccManifest({
			...source,
			capabilities: {
				...source.capabilities,
				debug: true,
				rtti: true,
				libstdcxx: true,
				simd: true,
				longDouble: true,
				int128: true,
				coverage: true,
				staticInitialization: true
			},
			qualification: { status: 'verified' }
		});
		const code = 'struct Base { virtual ~Base() {} }; __int128 wide; long double value;';
		const contents = '/* keep this unit */ int helper() { return 7; }';
		const plan = wasiGccCompilePlan(
			{
				code,
				debug: true,
				language: 'cpp',
				rtti: true,
				simd: true,
				coverage: true,
				files: [{ path: 'helper.cpp', contents }],
				sources: ['helper.cpp']
			},
			manifest
		);
		const frontends = plan.stages.filter(({ tool }) => tool === 'cc1plus');
		expect(frontends).toHaveLength(2);
		for (const stage of frontends)
			expect(stage.argv).toEqual(
				expect.arrayContaining([
					'-O0',
					'-g',
					'-gdwarf-4',
					'-gno-variable-location-views',
					'-frtti',
					'-msimd128',
					'-fprofile-arcs'
				])
			);
		expect(plan.files.map(({ contents }) => new TextDecoder().decode(contents))).toEqual([
			code,
			contents
		]);
	});

	it('gates coverage by an optional qualified capability and leaves disabled plans unchanged', () => {
		const source = manifestFixture();
		const legacy = parseWasiGccManifest(source);
		expect(legacy.capabilities.coverage).toBe(false);
		const capable = parseWasiGccManifest({
			...source,
			capabilities: { ...source.capabilities, staticInitialization: true, coverage: true }
		});
		expect(() => wasiGccCompilePlan(null as never, capable)).toThrow(
			'GCC requires source text'
		);
		for (const language of ['c', 'cpp'] as const)
			for (const emit of ['assembly', 'object', 'executable'] as const) {
				const request = { code: '', language, emit };
				expect(wasiGccCompilePlan({ ...request, coverage: false }, legacy)).toEqual(
					wasiGccCompilePlan(request, legacy)
				);
				expect(wasiGccCompilePlan({ ...request, coverage: false }, capable)).toEqual(
					wasiGccCompilePlan(request, capable)
				);
				expect(() => wasiGccCompilePlan({ ...request, coverage: true }, legacy)).toThrow(
					'does not support coverage'
				);
			}
		for (const coverage of [null, 'true', 0, [], {}]) {
			expect(() =>
				parseWasiGccManifest({
					...source,
					capabilities: { ...source.capabilities, coverage }
				})
			).toThrow('Invalid GCC WASI capability: coverage');
			expect(() => wasiGccCompilePlan({ code: '', coverage } as never, capable)).toThrow(
				'Invalid GCC WASI coverage option'
			);
		}
		for (const capabilities of [
			{ ...source.capabilities, coverage: true },
			{ ...source.capabilities, coverage: true, staticInitialization: true, libc: false }
		])
			expect(() => parseWasiGccManifest({ ...source, capabilities })).toThrow(
				'coverage requires libc and static initialization'
			);
	});

	it('uses matching single-thread coverage flags and unique per-unit filenames for C/C++ at O0/O2', () => {
		const source = manifestFixture();
		const manifest = parseWasiGccManifest({
			...source,
			capabilities: { ...source.capabilities, staticInitialization: true, coverage: true }
		});
		for (const language of ['c', 'cpp'] as const)
			for (const optimization of ['0', '2'] as const) {
				const extension = language === 'c' ? '.c' : '.cpp';
				const sources = [`left/helper${extension}`, `right/helper${extension}`];
				const plan = wasiGccCompilePlan(
					{
						code: 'source',
						language,
						optimization,
						coverage: true,
						sources,
						files: sources.map((path) => ({ path, contents: `untouched ${path}` }))
					},
					manifest
				);
				const frontends = plan.stages.filter(
					({ tool }) => tool === 'cc1' || tool === 'cc1plus'
				);
				expect(frontends).toHaveLength(3);
				for (const [index, stage] of frontends.entries()) {
					const stem = `program${index ? `.${index}` : ''}`;
					expect(stage.argv).toEqual(
						expect.arrayContaining([
							`-O${optimization}`,
							'-fprofile-arcs',
							'-ftest-coverage',
							'-fprofile-update=single',
							'-fprofile-dir=/profile',
							'-fprofile-prefix-path=/workspace'
						])
					);
					expect(
						stage.argv.slice(
							stage.argv.indexOf('-dumpbase'),
							stage.argv.indexOf('-dumpbase') + 4
						)
					).toEqual(['-dumpbase', `${stem}${extension}`, '-dumpbase-ext', extension]);
					expect(stage.coverageNote).toEqual({
						path: `${stem}.gcno`,
						dataPath: `/profile/${stem}.gcda`
					});
				}
				const link = plan.stages.at(-1)!.argv;
				expect(link.slice(link.indexOf('-lgcov'), link.indexOf('-lgcov') + 4)).toEqual([
					'-lgcov',
					'-lwasi-emulated-getpid',
					'-lm',
					'-lc'
				]);
				const plain = wasiGccCompilePlan({ code: '', language }, manifest).stages.at(
					-1
				)!.argv;
				expect(plain).not.toContain('-lgcov');
				expect(plain).not.toContain('-lwasi-emulated-getpid');
				for (const stage of plan.stages.filter(({ tool }) => tool === 'as'))
					expect(stage.argv).not.toContain('-fprofile-arcs');
			}
	});

	it('reserves only generated coverage note paths on opt-in and rejects covered binary composition', () => {
		const source = manifestFixture();
		const manifest = parseWasiGccManifest({
			...source,
			capabilities: { ...source.capabilities, staticInitialization: true, coverage: true }
		});
		for (const path of [
			'program.gcno',
			'program.1.gcno',
			'program.63.gcno',
			'program.gcno/nested.h'
		]) {
			const request = { code: '', files: [{ path, contents: 'input' }] };
			expect(() => wasiGccCompilePlan(request, manifest)).not.toThrow();
			expect(() => wasiGccCompilePlan({ ...request, coverage: true }, manifest)).toThrow(
				'reserved'
			);
		}
		const linkInput = {
			path: 'plain.o',
			format: 'wasm-object' as const,
			bytes: new Uint8Array(8),
			sha256: 'a'.repeat(64),
			profile: {
				target: 'wasm32-wasi' as const,
				abi: 'wasm32-wasi-preview1' as const,
				simd: false,
				compatibility: {
					kind: 'gcc-bundle' as const,
					manifestSha256: 'a'.repeat(64),
					sysrootSha256: 'b'.repeat(64)
				}
			}
		};
		expect(() =>
			wasiGccCompilePlan({ code: '', coverage: true, linkInputs: [linkInput] }, manifest)
		).toThrow('source-only compilation without linkInputs');
	});

	it('requires a writable fixed coverage mount and rejects only profile redirection environment controls', async () => {
		const covered: WasiGccArtifact = {
			...artifact(),
			coverage: {
				format: 'gcc-gcov',
				directory: '/profile',
				dataPaths: ['/profile/program.gcda']
			}
		};
		for (const preopens of [
			undefined,
			[],
			[{ path: '/' }],
			[{ path: '/profile', readonly: true }]
		])
			await expect(runGccWasiArtifact(covered, { preopens })).rejects.toThrow(
				'exact writable /profile preopen'
			);
		for (const name of ['GCOV_PREFIX', 'GCOV_PREFIX_STRIP'])
			await expect(
				runGccWasiArtifact(covered, {
					preopens: [{ path: '/profile' }],
					env: { [name]: '' }
				})
			).rejects.toThrow(`${name} profile redirection`);
		const result = await runGccWasiArtifact(covered, {
			stdin: 'input',
			preopens: [{ path: '/profile' }],
			env: { GCOV_USER_VALUE: 'ordinary user environment' }
		});
		expect(result.stdout).toBe('input');
		expect(result.files).toEqual([]); // Synthetic echo bytes do not claim to generate coverage.
		await expect(
			runGccWasiArtifact(artifact(), { env: { GCOV_PREFIX: 'ordinary legacy env' } })
		).resolves.toMatchObject({ exitCode: 7 });
		for (const dataPaths of [
			[],
			new Array<string>(1),
			['/profile/other.gcda'],
			['/profile/program.gcda', '/profile/program.gcda']
		])
			await expect(
				runGccWasiArtifact(
					{
						...covered,
						coverage: { ...covered.coverage!, dataPaths }
					},
					{ preopens: [{ path: '/profile' }] }
				)
			).rejects.toThrow('coverage metadata');
	});

	it('requires a separate pinned output manifest and preserves source revisions', () => {
		const source = manifestFixture(),
			manifest = parseWasiGccManifest(source);
		expect(manifest.compiler.commit).toBe('a'.repeat(40));
		expect(manifest.linker.host).toBe('wasm32-wasi');
		expect(manifest.assets).not.toHaveProperty('ldJs');
		expect(() => parseCrossGccManifest(source)).toThrow();
		source.compiler.commit = 'b'.repeat(40);
		expect(manifest.compiler.commit).toBe('a'.repeat(40));
		expect(Object.isFrozen(manifest.capabilities)).toBe(true);
		for (const update of [
			{ host: 'wasm32-wasi' },
			{ target: 'x86_64-linux-gnu' },
			{ compiler: { ...source.compiler, version: '13.3.0' } },
			{ compiler: { ...source.compiler, commit: 'main' } },
			{ linker: { ...source.linker, host: 'wasm32-emscripten' } },
			{ runtimeLibraries: ['/sysroot/lib/../bad.a'] },
			{ capabilities: { ...source.capabilities, simd: 'simd128' } }
		])
			expect(() => parseWasiGccManifest({ ...source, ...update })).toThrow();
	});

	it('opts into SIMD only with a capable bundle and a real engine feature probe', () => {
		const legacy = parseWasiGccManifest(manifestFixture());
		const source = manifestFixture();
		source.capabilities.simd = true;
		const capable = parseWasiGccManifest(source);
		for (const language of ['c', 'cpp'] as const) {
			const oldPlan = wasiGccCompilePlan({ code: '', language }, legacy);
			expect(oldPlan.stages[0].argv).not.toContain('-mno-simd128');
			expect(wasiGccCompilePlan({ code: '', language }, capable).stages[0].argv).toContain(
				'-mno-simd128'
			);
			expect(
				wasiGccCompilePlan({ code: '', language, simd: true }, capable).stages[0].argv
			).toContain('-msimd128');
		}
		expect(() => wasiGccCompilePlan({ code: '', simd: true }, legacy)).toThrow(
			'bundle does not support Wasm SIMD'
		);
		const validate = vi.spyOn(WebAssembly, 'validate').mockReturnValue(false);
		try {
			expect(() => wasiGccCompilePlan({ code: '', simd: true }, capable)).toThrow(
				'engine does not support Wasm SIMD'
			);
			expect(validate).toHaveBeenCalledOnce();
		} finally {
			validate.mockRestore();
		}
	});

	it('accepts RTTI only as a required boolean backed by C++ and the GNU runtime', () => {
		const source = manifestFixture();
		expect(parseWasiGccManifest(source).capabilities.rtti).toBe(false);
		const capable = {
			...source,
			capabilities: { ...source.capabilities, rtti: true, libstdcxx: true }
		};
		expect(parseWasiGccManifest(capable).capabilities.rtti).toBe(true);
		for (const rtti of [undefined, null, 0, 'true', {}, []])
			expect(() =>
				parseWasiGccManifest({ ...source, capabilities: { ...source.capabilities, rtti } })
			).toThrow('capability: rtti');
		for (const capabilities of [
			{ ...capable.capabilities, libstdcxx: false },
			{ ...capable.capabilities, cpp: false, libstdcxx: false }
		])
			expect(() => parseWasiGccManifest({ ...source, capabilities })).toThrow(
				'RTTI requires'
			);
	});

	it('keeps RTTI disabled by default and selects one explicit flag for every C++ translation unit', () => {
		const source = manifestFixture();
		source.capabilities.libstdcxx = true;
		const legacy = parseWasiGccManifest(source);
		const capable = parseWasiGccManifest({
			...source,
			capabilities: { ...source.capabilities, rtti: true }
		});
		for (const emit of ['assembly', 'object', 'executable'] as const) {
			const request = {
				code: 'int helper(); int main() { return helper(); }',
				emit,
				language: 'cpp' as const,
				...(emit === 'executable'
					? {
							files: [{ path: 'helper.cpp', contents: 'int helper() { return 0; }' }],
							sources: ['helper.cpp']
						}
					: {})
			};
			const old = wasiGccCompilePlan(request, legacy);
			for (const manifest of [legacy, capable])
				for (const update of [{}, { rtti: false }]) {
					const plan = wasiGccCompilePlan({ ...request, ...update }, manifest);
					expect(plan.stages).toEqual(old.stages);
					expect(plan.rtti).toBe(false);
				}
			const enabled = wasiGccCompilePlan({ ...request, rtti: true }, capable);
			expect(enabled.rtti).toBe(true);
			for (const stage of enabled.stages.filter((stage) => stage.tool === 'cc1plus')) {
				expect(stage.argv.filter((flag) => /^(?:-frtti|-fno-rtti)$/.test(flag))).toEqual([
					'-frtti'
				]);
				expect(stage.argv).toEqual(
					expect.arrayContaining([
						'-fno-exceptions',
						'-fuse-cxa-atexit',
						'-fno-threadsafe-statics'
					])
				);
			}
			expect(enabled.stages.filter((stage) => stage.tool !== 'cc1plus')).toEqual(
				old.stages.filter((stage) => stage.tool !== 'cc1plus')
			);
		}
	});

	it('rejects invalid RTTI requests and preserves the C and legacy defaults', () => {
		const source = manifestFixture(),
			legacy = parseWasiGccManifest(source);
		const capable = parseWasiGccManifest({
			...source,
			capabilities: { ...source.capabilities, rtti: true, libstdcxx: true }
		});
		for (const manifest of [legacy, capable]) {
			const request = { code: '', language: 'c' as const };
			expect(wasiGccCompilePlan({ ...request, rtti: false }, manifest).stages).toEqual(
				wasiGccCompilePlan(request, manifest).stages
			);
			expect(
				wasiGccCompilePlan(request, manifest).stages[0].argv.some((flag) =>
					flag.includes('rtti')
				)
			).toBe(false);
			expect(() => wasiGccCompilePlan({ ...request, rtti: true }, manifest)).toThrow(
				'C++ source'
			);
			for (const rtti of [null, 'true', 0, {}, []])
				expect(() => wasiGccCompilePlan({ code: '', rtti } as never, manifest)).toThrow(
					'RTTI option'
				);
		}
		expect(() => wasiGccCompilePlan({ code: '', rtti: true }, legacy)).toThrow(
			'does not support RTTI'
		);
		// The shared default language is C++; explicit opt-in must reach that frontend too.
		expect(wasiGccCompilePlan({ code: '', rtti: true }, capable).stages[0].argv).toContain(
			'-frtti'
		);
	});

	it('links the binary128 print/scan extension before libc only for qualified bundles', () => {
		const source = manifestFixture();
		const legacy = parseWasiGccManifest(source);
		expect(legacy.capabilities.longDouble).toBe(false);
		const explicitlyDisabled = parseWasiGccManifest({
			...source,
			capabilities: { ...source.capabilities, longDouble: false }
		});
		const capable = parseWasiGccManifest({
			...source,
			capabilities: { ...source.capabilities, longDouble: true }
		});
		for (const language of ['c', 'cpp'] as const) {
			for (const emit of ['assembly', 'object', 'executable'] as const)
				expect(
					wasiGccCompilePlan({ code: '', language, emit }, explicitlyDisabled)
				).toEqual(wasiGccCompilePlan({ code: '', language, emit }, legacy));
			const oldLink = wasiGccCompilePlan({ code: '', language }, legacy).stages.at(-1)!.argv;
			const link = wasiGccCompilePlan({ code: '', language }, capable).stages.at(-1)!.argv;
			expect(oldLink).not.toContain('-lc-printscan-long-double');
			expect(link.indexOf('-lc-printscan-long-double')).toBeGreaterThan(0);
			expect(link.indexOf('-lc-printscan-long-double')).toBeLessThan(link.indexOf('-lc'));
			expect(link.filter((arg) => arg !== '-lc-printscan-long-double')).toEqual(oldLink);
		}
		for (const update of [
			{ longDouble: 'binary128' },
			{ longDouble: true, libc: false },
			{ longDouble: true, libm: false }
		])
			expect(() =>
				parseWasiGccManifest({
					...source,
					capabilities: { ...source.capabilities, ...update }
				})
			).toThrow(/longDouble/);
	});

	it('validates optional int128 metadata without changing compiler or link arguments', () => {
		const source = manifestFixture();
		const legacy = parseWasiGccManifest(source);
		expect(legacy.capabilities.int128).toBe(false);
		for (const int128 of [false, true]) {
			const manifest = parseWasiGccManifest({
				...source,
				capabilities: { ...source.capabilities, int128 }
			});
			expect(manifest.capabilities.int128).toBe(int128);
			for (const language of ['c', 'cpp'] as const)
				for (const emit of ['assembly', 'object', 'executable'] as const) {
					const request = {
						code: '__int128 value; unsigned __int128 other;',
						language,
						emit,
						defines: ['ONLINE_JUDGE=1']
					};
					expect(wasiGccCompilePlan(request, manifest)).toEqual(
						wasiGccCompilePlan(request, legacy)
					);
				}
		}
		for (const int128 of [null, '128', 128, [], {}])
			expect(() =>
				parseWasiGccManifest({
					...source,
					capabilities: { ...source.capabilities, int128 }
				})
			).toThrow('Invalid GCC WASI capability: int128');
	});

	it('schedules actual GCC, relocatable WABT and wasm-ld with real -D options for each unit', () => {
		const code = '#include "local.h"\nint helper(void); int main(void) { return helper(); }';
		const manifest = parseWasiGccManifest(manifestFixture());
		const plan = wasiGccCompilePlan(
			{
				code,
				language: 'c',
				defines: ['ONLINE_JUDGE=1', 'ANSWER=42'],
				files: [
					{ path: 'local.h', contents: '#define LOCAL 1' },
					{ path: 'helper.c', contents: 'int helper(void) { return ANSWER; }' }
				],
				sources: ['helper.c']
			},
			manifest
		);
		expect(plan.stages.map(({ tool }) => tool)).toEqual(['cc1', 'as', 'cc1', 'as', 'ld']);
		expect(plan.files[0].contents).toEqual(encoder.encode(code));
		for (const stage of plan.stages.filter(({ tool }) => tool === 'cc1')) {
			expect(stage.argv).toContain('-D__GCC_WASI_SINGLE_THREAD__=1');
			expect(stage.argv).toContain('-DONLINE_JUDGE=1');
			expect(stage.argv).toContain('-DANSWER=42');
			expect(stage.argv).not.toContain('-m64');
		}
		expect(plan.stages[1].argv).toEqual([
			'-r',
			'--enable-annotations',
			'/workspace/program.wat',
			'-o',
			'/workspace/program.o'
		]);
		expect(plan.stages.at(-1)?.argv).toEqual(
			expect.arrayContaining([
				'/sysroot/lib/wasm32-wasi/crt1-command.o',
				'/workspace/program.o',
				'/workspace/program.1.o',
				'-lm',
				'-lc',
				...manifest.runtimeLibraries
			])
		);
		expect(plan.fileName).toBe('program.wasm');
	});

	it('preserves C++ static destruction and makes incompatible ABI link warnings fatal', () => {
		const manifest = parseWasiGccManifest(manifestFixture());
		for (const language of ['c', 'cpp'] as const) {
			const plan = wasiGccCompilePlan({ code: '', language }, manifest);
			// wasm-ld otherwise emits a trapping executable for signature mismatches.
			expect(plan.stages.at(-1)?.argv).toContain('--fatal-warnings');
			if (language === 'cpp') {
				// The experimental GCC target's default destructor hook drops global dtors.
				expect(plan.stages[0].argv).toEqual(
					expect.arrayContaining(['-fuse-cxa-atexit', '-fno-threadsafe-statics'])
				);
			}
		}
	});

	it('rejects unavailable features and invalid definitions before any tool executes', () => {
		const manifest = parseWasiGccManifest(manifestFixture());
		for (const update of [
			{ cpu: 'avx2' },
			{ cpu: 'avx2-fma' },
			{ flags: ['-flto'] },
			...['exceptions', 'rtti', 'threads', 'dynamicLinking', 'simd'].map((feature) => ({
				[feature]: true
			})),
			{ defines: ['-include=bad.h'] },
			{ defines: ['F(x)=x'] },
			{ defines: ['NAME=1\n#error'] },
			{ defines: null },
			{ defines: ['ONLINE_JUDGE'], preprocessed: true },
			{ files: [{ path: 'program.wasm', contents: '' }] }
		])
			expect(() =>
				wasiGccCompilePlan({ code: '', language: 'c', ...update } as never, manifest)
			).toThrow();
		expect(() =>
			wasiGccCompilePlan(
				{ code: '', language: 'cpp' },
				parseWasiGccManifest({
					...manifestFixture(),
					capabilities: { ...manifestFixture().capabilities, cpp: false }
				})
			)
		).toThrow('does not support C++');
	});

	it('keeps target pragmas unchanged and asks GCC to diagnose unavailable target attributes', () => {
		const code = '#pragma GCC target("avx2,fma")\nint main(void) { return 0; }';
		const plan = wasiGccCompilePlan(
			{ code, language: 'c', emit: 'assembly' },
			parseWasiGccManifest(manifestFixture())
		);
		expect(plan.files[0].contents).toEqual(encoder.encode(code));
		expect(plan.stages[0].argv).toEqual(
			expect.arrayContaining(['-Werror=attributes', '-Werror=pragmas'])
		);
		expect(plan.stages).toHaveLength(1);
	});

	it('retains the GNU x86 link profile while adding genuine macro options', () => {
		const manifest = parseCrossGccManifest({
			schemaVersion: 1,
			kind: 'gcc-x86_64-linux-gnu',
			host: 'wasm32-emscripten',
			target: 'x86_64-linux-gnu',
			compiler: { family: 'gcc', version: '13.3.0' },
			cpuProfiles: ['x86-64', 'avx2-fma'],
			linkMode: 'static',
			sysrootPath: '/sysroot',
			gccInstallation: '/sysroot/usr/lib/gcc/x86_64-linux-gnu/13',
			resourceDir: '/sysroot/usr/lib/gcc/x86_64-linux-gnu/13/include',
			assets: Object.fromEntries(
				Object.entries(gccAssetPaths).map(([key, path]) => [
					key,
					{ path, bytes: 8, sha256: 'a'.repeat(64) }
				])
			),
			gnu: { gccVersion: '13', glibcVersion: '2.39', distribution: 'Synthetic fixture' },
			qualification: { status: 'unverified' }
		});
		const plan = gccCompilePlan(
			{ code: '', cpu: 'avx2-fma', defines: ['ONLINE_JUDGE'] },
			manifest
		);
		expect(plan.stages[0].argv).toEqual(
			expect.arrayContaining(['-DONLINE_JUDGE', '-mavx2', '-mfma', '-fexceptions'])
		);
		expect(plan.stages.at(-1)?.argv).toEqual(
			expect.arrayContaining(['-static', '-lstdc++', '-lm', '-lgcc_eh'])
		);
		for (const version of ['13.3.0', '16.2.0'] as const) {
			const major = version.split('.')[0],
				installation = `/sysroot/usr/lib/gcc/x86_64-linux-gnu/${major}`;
			const existing = parseCrossGccManifest({
				...manifest,
				compiler: { family: 'gcc', version },
				gccInstallation: installation,
				resourceDir: installation + '/include',
				gnu: { ...manifest.gnu, gccVersion: major }
			});
			const current = gccCompilePlan({ code: '' }, existing);
			expect(current.stages[0].argv).toContain('-fexceptions');
			expect(current.stages[0].argv.some((flag) => flag.includes('rtti'))).toBe(false);
			for (const rtti of [false, true])
				expect(() => gccCompilePlan({ code: '', rtti } as never, existing)).toThrow(
					'Unsupported GCC option'
				);
			for (const exceptions of [false, true])
				expect(() => gccCompilePlan({ code: '', exceptions } as never, existing)).toThrow(
					'Unsupported GCC option'
				);
		}
	});

	it('rejects an implicit target before fetching compiler assets', async () => {
		await expect(
			createGccCompiler({
				manifestUrl: 'https://example.test/manifest.json',
				manifestSha256: 'a'.repeat(64)
			} as never)
		).rejects.toThrow('explicit');
	});
});

describe('WASI runner and binary validation with hand-encoded Wasm fixtures', () => {
	it('distinguishes SIMD instructions from FD bytes in integer, floating point and data immediates', async () => {
		const bytes = instructionFixture(
			[
				0x41,
				0xfd,
				1,
				0x1a, // i32.const 253
				0x42,
				0xfd,
				1,
				0x1a, // i64.const 253
				0x43,
				0xfd,
				0,
				0,
				0,
				0x1a,
				0x44,
				0xfd,
				0,
				0,
				0,
				0,
				0,
				0,
				0,
				0x1a
			],
			{ dataSegments: [[0xfd, 0x0c, ...Array<number>(16).fill(0)]] }
		);
		await expect(inspectGccWasm(bytes, 'executable')).resolves.toMatchObject({
			features: { simd128: false }
		});
		const vector = instructionFixture([0xfd, 0x0c, ...Array<number>(16).fill(0), 0x1a]);
		const inspected = await inspectGccWasm(vector, 'executable');
		expect(inspected.features).toEqual({
			simd128: true,
			relaxedSimd: false,
			atomics: false,
			bulkMemory: false
		});
		expect(Object.isFrozen(inspected.features)).toBe(true);
	});

	it('detects SIMD types, locals and globals without relying on opcode or target_features metadata', async () => {
		for (const options of [
			{ types: [[0x60, 1, 0x7b, 0]] },
			{ locals: [1, 1, 0x7b] },
			{ globals: [1, 0x7b, 0, 0xfd, 0x0c, ...Array<number>(16).fill(0), 0x0b] }
		])
			await expect(
				inspectGccWasm(instructionFixture([], options), 'executable')
			).resolves.toMatchObject({ features: { simd128: true } });
	});

	it('decodes signed block types and type indices containing FD without confusing them with instructions', async () => {
		const scalar = instructionFixture(
			[
				0x02,
				0x7f,
				0x41,
				1,
				0x0b,
				0x1a, // block (result i32)
				0x02,
				0xfd,
				1,
				0x0b // block (type 253)
			],
			{ types: Array.from({ length: 253 }, () => [0x60, 0, 0]) }
		);
		await expect(inspectGccWasm(scalar, 'executable')).resolves.toMatchObject({
			features: { simd128: false }
		});
		const vector = instructionFixture([
			0x02,
			0x7b,
			0xfd,
			0x0c,
			...Array<number>(16).fill(0),
			0x0b,
			0x1a
		]);
		await expect(inspectGccWasm(vector, 'executable')).resolves.toMatchObject({
			features: { simd128: true }
		});
	});

	it('skips bulk-memory indices and validates numeric instruction semantics in the engine', async () => {
		const zeros = [0x41, 0, 0x41, 0, 0x41, 0];
		const bytes = instructionFixture(
			[
				...zeros,
				0xfc,
				8,
				0xfd,
				1,
				0, // memory.init 253 0
				0xfc,
				9,
				0xfd,
				1, // data.drop 253
				...zeros,
				0xfc,
				10,
				0,
				0, // memory.copy
				...zeros,
				0xfc,
				11,
				0 // memory.fill
			],
			{ dataSegments: Array.from({ length: 254 }, () => [0xfd]) }
		);
		await expect(inspectGccWasm(bytes, 'executable')).resolves.toMatchObject({
			features: { simd128: false }
		});
		await expect(
			inspectGccWasm(instructionFixture([0x6a]), 'executable')
		).rejects.toBeInstanceOf(WebAssembly.CompileError);
	});

	it.each([
		{ code: [0xfd, 0x0c], error: 'Truncated GCC WebAssembly instruction immediate' },
		{ code: [0xfd], error: 'Truncated GCC WebAssembly section' },
		{ code: [0xfc], error: 'Truncated GCC WebAssembly section' },
		{ code: [0xfd, ...uleb(0x9a)], error: 'Unsupported GCC WebAssembly opcode: 0xfd 9a' },
		{ code: [0xfc, 18], error: 'Unsupported GCC WebAssembly opcode: 0xfc 12' },
		{ code: [0xfd, ...uleb(0x100)], error: 'GCC WASI relaxed SIMD requires explicit opt-in' },
		{ code: [0xfe, 0], error: 'GCC atomic instructions require explicit opt-in' }
	])('rejects malformed or unsupported instructions: $error ($code)', async ({ code, error }) => {
		await expect(
			inspectGccWasm(instructionFixture(code, { closed: false }), 'executable')
		).rejects.toThrow(error);
	});

	it('rejects an implicit Wasm start section before instantiation', async () => {
		await expect(
			runGccWasiArtifact(artifact(instructionFixture([], { start: true })))
		).rejects.toThrow('without a WebAssembly start section');
	});

	it.each(['constructor', 'toString'])(
		'rejects the inherited WASI import %s',
		async (importName) => {
			const body = [0, 0x10, 0, 0x1a, 0x0b]; // Call () -> i32 and drop its result.
			const bytes = Uint8Array.from([
				0,
				97,
				115,
				109,
				1,
				0,
				0,
				0,
				...section(1, [2, 0x60, 0, 0, 0x60, 0, 1, 0x7f]),
				...section(2, [1, ...name('wasi_snapshot_preview1'), ...name(importName), 0, 1]),
				...section(3, [1, 0]),
				...section(5, [1, 0, 1]),
				...section(7, [2, ...name('memory'), 2, 0, ...name('_start'), 0, 1]),
				...section(10, [1, ...uleb(body.length), ...body])
			]);
			expect(WebAssembly.validate(bytes)).toBe(true);
			await expect(runGccWasiArtifact(artifact(bytes))).rejects.toThrow(
				`Unsupported WASI Preview 1 function: ${importName}`
			);
		}
	);

	it('requires a void entry point and resolves its type after imported functions', async () => {
		for (const importedFunction of [false, true]) {
			await expect(
				inspectGccWasm(commandFixture('i32', importedFunction), 'executable')
			).rejects.toThrow('_start must have type () -> ()');
			await expect(
				inspectGccWasm(commandFixture('void', importedFunction), 'executable')
			).resolves.toMatchObject({ memory: { initialPages: 1 } });
		}
	});

	it('checks imported object memory flags as well as defined executable memory', async () => {
		for (const flags of [3, 5]) {
			const bytes = Uint8Array.from([
				0,
				97,
				115,
				109,
				1,
				0,
				0,
				0,
				...section(2, [1, ...name('env'), ...name('memory'), 2, flags, 1, 1]),
				...section(0, [...name('linking'), 2])
			]);
			await expect(inspectGccWasm(bytes, 'object')).rejects.toThrow(
				'shared memory, threads or memory64'
			);
		}
		const bytes = Uint8Array.from([
			0,
			97,
			115,
			109,
			1,
			0,
			0,
			0,
			...section(2, [1, ...name('env'), ...name('memory'), 2, 1, 1, 2]),
			...section(0, [...name('linking'), 2])
		]);
		await expect(inspectGccWasm(bytes, 'object')).resolves.toMatchObject({
			memory: { initialPages: 1, maximumPages: 2, shared: false }
		});
	});

	it('requires one current linking metadata section for relocatable objects', async () => {
		for (const linking of [
			section(0, [...name('linking'), 1]),
			[...section(0, [...name('linking'), 2]), ...section(0, [...name('linking'), 2])]
		])
			await expect(
				inspectGccWasm(Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, ...linking]), 'object')
			).rejects.toThrow('Unsupported GCC Wasm object linking metadata');
	});

	it('inspects and runs the original byte snapshot when the caller mutates its buffer', async () => {
		const bytes = echoFixture();
		const pending = runGccWasiArtifact(artifact(bytes), { stdin: 'snapshot' });
		const exitInstruction = bytes.findIndex(
			(byte, i) =>
				byte === 0x41 && bytes[i + 1] === 7 && bytes[i + 2] === 0x10 && bytes[i + 3] === 2
		);
		expect(exitInstruction).toBeGreaterThan(0);
		bytes[exitInstruction + 1] = 9;
		await expect(pending).resolves.toMatchObject({ exitCode: 7, stdout: 'snapshot' });
	});

	it('executes actual Wasm stdin/stdout with Preview 1 proc_exit and reports the memory ABI', async () => {
		const result = await runGccWasiArtifact(artifact(), { stdin: 'input 42 한글\n' });
		expect(result).toMatchObject({
			exitCode: 7,
			stdout: 'input 42 한글\n',
			stderr: '',
			peakMemoryBytes: 65536,
			files: []
		});
		const inspection = await inspectGccWasm(echoFixture(), 'executable');
		expect(inspection.memory).toEqual({ initialPages: 1, maximumPages: 2, shared: false });
		expect(inspection.imports).toHaveLength(3);
		expect(inspection.exports.map(({ name }) => name)).toEqual(['memory', '_start']);
	});

	it('can cap fixed stdin in UTF-8 bytes while allowing zero bytes at EOF', async () => {
		await expect(
			runGccWasiArtifact(artifact(), { stdin: '한', maxStdinBytes: 2 })
		).rejects.toThrow('stdin limit');
		await expect(
			runGccWasiArtifact(artifact(), { stdin: '', maxStdinBytes: 0 })
		).resolves.toMatchObject({ stdout: '', exitCode: 7 });
	});

	it.skipIf(typeof (WebAssembly as any).Suspending !== 'function')(
		'resumes delayed UTF-8, preserves short iovec reads, and closes at EOF',
		async () => {
			let input!: ReadableStreamDefaultController<Uint8Array>;
			const stdin = new ReadableStream<Uint8Array>({
				start(controller) {
					input = controller;
				}
			});
			const onOutput = vi.fn();
			const run = runGccWasiArtifact(artifact(echoFixture(undefined, false, 6)), {
				stdin,
				onOutput,
				maxStdinBytes: 5
			});
			input.enqueue(encoder.encode('한'));
			await vi.waitFor(() => expect(onOutput).toHaveBeenCalledWith('stdout', '한'));
			input.enqueue(encoder.encode('42'));
			input.close();
			await expect(run).resolves.toMatchObject({ stdout: '한42', exitCode: 7 });
			expect(stdin.locked).toBe(false);
			expect(onOutput.mock.calls.map(([, text]) => text).join('')).toBe('한42');
		}
	);

	it.skipIf(typeof (WebAssembly as any).Suspending !== 'function')(
		'bounds total stream input and propagates stream errors',
		async () => {
			const cancelled = vi.fn();
			const bytes = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(encoder.encode('12'));
					controller.enqueue(encoder.encode('34'));
				},
				cancel: cancelled
			});
			await expect(
				runGccWasiArtifact(artifact(echoFixture(undefined, false, 3)), {
					stdin: bytes,
					maxStdinBytes: 3
				})
			).rejects.toThrow('stdin limit');
			expect(cancelled).toHaveBeenCalledOnce();
			const broken = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.error(new Error('source rejected'));
				}
			});
			await expect(runGccWasiArtifact(artifact(), { stdin: broken })).rejects.toThrow(
				'source rejected'
			);
		}
	);

	it('snapshots preopen bytes before asynchronous compilation and does not retain mounts', async () => {
		const contents = new Uint8Array([0, 255]);
		const pending = runGccWasiArtifact(artifact(), {
			stdin: 'files\n',
			preopens: [{ path: '/work', files: [{ path: 'input.bin', contents }] }],
			filesystemLimits: { maxTotalBytes: 2 }
		});
		contents[0] = 42;
		expect(await pending).toMatchObject({
			exitCode: 7,
			stdout: 'files\n',
			files: [{ path: '/work/input.bin', contents: new Uint8Array([0, 255]) }]
		});
		expect(await runGccWasiArtifact(artifact(), { stdin: 'fresh\n' })).toMatchObject({
			exitCode: 7,
			stdout: 'fresh\n',
			files: []
		});
	});

	it('reuses closed WASI descriptor slots during repeated opens', async () => {
		const originalStart = WASI.prototype.start;
		let largestTable = 0;
		const start = vi.spyOn(WASI.prototype, 'start').mockImplementation(function (
			this: WASI,
			instance
		) {
			const exitCode = originalStart.call(this, instance);
			const memory = instance.exports.memory;
			new Uint8Array(memory.buffer).set(encoder.encode('input'), 256);
			const view = new DataView(memory.buffer);
			for (let i = 0; i < 64; i++) {
				expect(
					this.wasiImport.path_open(
						3,
						0,
						256,
						5,
						0,
						BigInt(wasi.RIGHTS_FD_READ),
						0n,
						0,
						512
					)
				).toBe(0);
				largestTable = Math.max(largestTable, this.fds.length);
				const fd = view.getUint32(512, true);
				expect(this.wasiImport.fd_renumber(fd, fd)).toBe(0);
				expect(this.wasiImport.fd_filestat_get(fd, 544)).toBe(0);
				expect(this.wasiImport.fd_close(fd)).toBe(0);
			}
			return exitCode;
		});
		try {
			expect(
				await runGccWasiArtifact(artifact(), {
					stdin: 'ok',
					preopens: [{ path: '/work', files: [{ path: 'input', contents: 'abc' }] }],
					filesystemLimits: { maxOpenFiles: 2 }
				})
			).toMatchObject({ exitCode: 7, stdout: 'ok' });
			expect(largestTable).toBeLessThanOrEqual(5);
		} finally {
			start.mockRestore();
		}
	});

	it('does not let stdin allocation or truncation bypass filesystem limits', async () => {
		const originalStart = WASI.prototype.start;
		const start = vi.spyOn(WASI.prototype, 'start').mockImplementation(function (
			this: WASI,
			instance
		) {
			const exitCode = originalStart.call(this, instance);
			expect(this.wasiImport.fd_allocate(0, 0n, 64n)).toBe(wasi.ERRNO_BADF);
			expect(this.wasiImport.fd_filestat_set_size(0, 128n)).toBe(wasi.ERRNO_BADF);
			return exitCode;
		});
		try {
			expect(
				await runGccWasiArtifact(artifact(), {
					stdin: 'ok',
					filesystemLimits: { maxFileBytes: 1, maxTotalBytes: 1 }
				})
			).toMatchObject({ exitCode: 7, stdout: 'ok', files: [] });
		} finally {
			start.mockRestore();
		}
	});

	it('rejects ELF, plain modules passed as objects, foreign imports and shared memory', async () => {
		await expect(inspectGccWasm(Uint8Array.of(127, 69, 76, 70), 'executable')).rejects.toThrow(
			'WebAssembly'
		);
		await expect(inspectGccWasm(echoFixture(), 'object')).rejects.toThrow('linking metadata');
		await expect(inspectGccWasm(echoFixture('env'), 'executable')).rejects.toThrow(
			'Unsupported GCC WASI import'
		);
		await expect(inspectGccWasm(echoFixture(undefined, true), 'executable')).rejects.toThrow(
			'shared memory'
		);
		await expect(runGccWasiArtifact({ ...artifact(), format: 'wasm-object' })).rejects.toThrow(
			'linked'
		);
	});

	it('enforces the output bound and input contract, then starts with fresh state', async () => {
		await expect(
			runGccWasiArtifact(artifact(), { stdin: '12345', maxOutputBytes: 4 })
		).rejects.toThrow('output limit');
		await expect(runGccWasiArtifact(artifact(), { args: ['bad\0arg'] })).rejects.toThrow(
			'argument text'
		);
		await expect(runGccWasiArtifact(artifact(), { env: { 'BAD=NAME': '1' } })).rejects.toThrow(
			'environment'
		);
		expect(await runGccWasiArtifact(artifact(), { stdin: 'ok' })).toMatchObject({
			exitCode: 7,
			stdout: 'ok'
		});
	});
});

it('returns leading U+FEFF from a guest stdout stream', async () => {
	const result = await runGccWasiArtifact(artifact(), { stdin: '\uFEFFX' });
	expect(result.stdout).toBe('\uFEFFX');
});
