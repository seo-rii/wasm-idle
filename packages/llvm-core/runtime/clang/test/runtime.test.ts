import { afterEach, describe, expect, it, vi } from 'vitest';

import Clang, { resolveBuildArtifactNames } from '../src/runtime.js';

function createClangHarness(
	compilerConfig?: any,
	options: { mockLink?: boolean; simdCompatibility?: boolean } = {}
) {
	const stdout = vi.fn();
	const clang = Object.assign(Object.create(Clang.prototype), {
		ready: Promise.resolve(),
		moduleCache: {},
		moduleLoads: {},
		stdout,
		showTiming: false,
		log: false,
		debug: false,
		lastBuildKey: '',
		lastArtifactPath: 'main.wasm',
		traceStartedAt: 0,
		path: '',
		assetUrls: {
			clang: 'https://cdn.test/clang.zip',
			lld: 'https://cdn.test/lld.zip'
		},
		compilerConfig,
		simdCompatibility: options.simdCompatibility ?? true,
		memfs: {
			addDirectory: vi.fn(),
			addFile: vi.fn(),
			hasFile: vi.fn(() => false),
			getFileContents: vi.fn(() => new Uint8Array([0x00]))
		},
		getModule: vi.fn(async () => ({ id: 'module' })),
		run: vi.fn(async () => null),
		hostLogAsync: vi.fn(async (_label: string, promise: Promise<any>) => await promise),
		...(options.mockLink === false ? {} : { link: vi.fn(async () => null) })
	}) as Clang;

	return { clang, stdout };
}

function mountedSource(clang: Clang, path?: string) {
	const writes = vi.mocked(clang.memfs.addFile).mock.calls;
	const contents = (path === undefined ? writes[0] : writes.find(([name]) => name === path))?.[1];
	if (!(contents instanceof Uint8Array)) throw new Error('Expected source bytes in MemFS');
	return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(contents);
}

describe('Clang compile/debug flow', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('starts the linker load before awaiting source compilation', async () => {
		const compileWasm = vi
			.spyOn(WebAssembly, 'compile')
			.mockResolvedValue({ id: 'wasm-module' } as unknown as WebAssembly.Module);
		const { clang } = createClangHarness();
		const getModule = vi.mocked(clang.getModule);
		clang.compile = vi.fn(async () => {
			expect(getModule).toHaveBeenCalledWith('https://cdn.test/lld.zip');
			return null;
		}) as any;

		await clang.compileLink('int main() {}');

		expect(clang.compile).toHaveBeenCalledOnce();
		expect(getModule).toHaveBeenCalledWith('https://cdn.test/lld.zip');
		expect(compileWasm).toHaveBeenCalledOnce();
	});

	it('keeps workspace paths for inputs while deriving flat artifact names', () => {
		expect(resolveBuildArtifactNames('CPP', 'src/main.cpp')).toEqual({
			input: 'src/main.cpp',
			obj: 'main.o',
			wasm: 'main.wasm'
		});
		expect(resolveBuildArtifactNames('C', 'src')).toEqual({
			input: 'src.c',
			obj: 'src.o',
			wasm: 'src.wasm'
		});
	});

	it('keeps legacy debug builds on trace instrumentation without DWARF flags', async () => {
		const { clang } = createClangHarness();

		await clang.compile({
			input: 'main.cc',
			code: 'int main() {}',
			obj: 'main.o',
			compileArgs: ['-DMODE=1'],
			cppVersion: 'CPP17',
			debug: true
		});

		const compileArgs = vi.mocked(clang.run).mock.calls[0]?.slice(2) ?? [];
		expect(compileArgs).toContain('-O0');
		expect(compileArgs).toContain('-std=gnu++17');
		expect(compileArgs).not.toContain('-g');
		expect(compileArgs).not.toContain('-fstandalone-debug');
		expect(compileArgs).toContain('-DMODE=1');
	});

	it('mounts source and workspace text as UTF-8, including a BOM and embedded NUL', async () => {
		const { clang } = createClangHarness();
		const code = '\uFEFF/*한글😀\u0000*/\nint main(void) {}';
		const content = '/*λ한😀\u0000*/';
		await clang.compile({
			code,
			input: 'main.c',
			obj: 'main.o',
			language: 'C',
			workspaceFiles: [{ path: 'data.h', content }]
		});
		expect(mountedSource(clang, 'main.c')).toBe(code);
		expect(mountedSource(clang, 'data.h')).toBe(content);
	});

	it('rejects unpaired surrogates in the active source or workspace before running Clang', async () => {
		const { clang } = createClangHarness();
		const options = { input: 'main.c', obj: 'main.o', language: 'C' };
		await expect(clang.compile({ ...options, code: '/*\ud800*/' })).rejects.toThrow(URIError);
		await expect(
			clang.compile({
				...options,
				code: 'int main(void) {}',
				workspaceFiles: [{ path: 'data.h', content: '\udfff' }]
			})
		).rejects.toThrow(URIError);
		await expect(
			clang.compile({
				...options,
				code: 'int main(void) {}',
				sourceAlreadyMounted: true,
				transformSource: () => '\ud800'
			})
		).rejects.toThrow(URIError);
		expect(clang.run).not.toHaveBeenCalled();
	});

	it('emits embedded DWARF from the original source for LLDB builds', async () => {
		const { clang } = createClangHarness();
		const code = 'int main() {\n    return 0;\n}\n';

		await clang.compile({
			input: 'src/main.cpp',
			code,
			obj: 'main.o',
			debugMode: 'lldb',
			compileArgs: [
				'-O3',
				'-debug-info-kind=line-tables-only',
				'-dwarf-version=5',
				'-debugger-tuning=lldb',
				'-fdebug-compilation-dir=/elsewhere'
			]
		});

		const sourceWrite = mountedSource(clang, 'src/main.cpp');
		expect(sourceWrite).toBe(code);

		const compileArgs = vi.mocked(clang.run).mock.calls[0]?.slice(2) ?? [];
		expect(compileArgs).toContain('src/main.cpp');
		expect(compileArgs).not.toContain('-g');
		expect(compileArgs).not.toContain('-fstandalone-debug');
		expect(compileArgs).not.toContain('--allow-undefined');
		expect(compileArgs.at(-4)).toBe('-debug-info-kind=standalone');
		expect(compileArgs.at(-3)).toBe('-dwarf-version=4');
		expect(compileArgs.at(-2)).toBe('-debugger-tuning=gdb');
		expect(compileArgs.at(-1)).toBe('-fdebug-compilation-dir=/workspace');
		expect(compileArgs.lastIndexOf('-O0')).toBeGreaterThan(compileArgs.lastIndexOf('-O3'));
		expect(compileArgs.lastIndexOf('-debug-info-kind=standalone')).toBeGreaterThan(
			compileArgs.lastIndexOf('-debug-info-kind=line-tables-only')
		);
		expect(compileArgs.lastIndexOf('-fdebug-compilation-dir=/workspace')).toBeGreaterThan(
			compileArgs.lastIndexOf('-fdebug-compilation-dir=/elsewhere')
		);
		expect(sourceWrite).not.toContain('__wasm_idle_debug_');
	});

	it.each([
		['target triple', ['-triple', 'wasm64-wasi']],
		['joined target triple', ['--target=wasm64-wasi']],
		['target feature', ['-target-feature', '+simd128']],
		['joined target feature', ['-target-feature=+atomics']],
		['target CPU', ['-target-cpu', 'bleeding-edge']],
		['machine architecture', ['-march=wasm64']],
		['machine CPU', ['-mcpu', 'bleeding-edge']],
		['machine attributes', ['-mattr=+simd128']],
		['LLVM backend escape', ['-mllvm', '-wasm-enable-sjlj']],
		['thread model', ['-pthread']],
		['SIMD shortcut', ['-msimd128']],
		['atomics shortcut', ['-matomics']],
		['memory64 shortcut', ['-mmemory64']],
		['shared-memory shortcut', ['-mshared-memory']],
		['multi-memory shortcut', ['-mmulti-memory']]
	])('rejects LLDB %s overrides before invoking Clang', async (_label, compileArgs) => {
		const { clang } = createClangHarness();

		await expect(
			clang.compile({
				input: 'main.cc',
				code: 'int main() {}',
				obj: 'main.o',
				debugMode: 'lldb',
				compileArgs
			})
		).rejects.toThrow(/WAMR debug target profile/u);
		expect(clang.run).not.toHaveBeenCalled();
	});

	it.each([
		['CPP20', '-std=gnu++20'],
		['CPP23', '-std=gnu++23'],
		['CPP26', '-std=gnu++26']
	])('maps %s to its distinct clang standard mode', async (cppVersion, standardArg) => {
		const { clang } = createClangHarness();

		await clang.compile({
			input: 'main.cc',
			code: 'int main() {}',
			obj: 'main.o',
			cppVersion
		});

		const compileArgs = vi.mocked(clang.run).mock.calls[0]?.slice(2) ?? [];
		expect(compileArgs).toContain(standardArg);
	});

	it.each(['C', 'CPP', 'OBJC', 'OBJCXX'] as const)(
		'applies the libc++ header policy only to C++ and before user flags for %s',
		async (language) => {
			const { clang } = createClangHarness();
			const override = '-U_LIBCPP_REMOVE_TRANSITIVE_INCLUDES';
			await clang.compile({
				input: 'main.cc',
				code: 'int main() {}',
				obj: 'main.o',
				language,
				compileArgs: [override]
			});
			const args = vi.mocked(clang.run).mock.calls[0].slice(2);
			const define = '-D_LIBCPP_REMOVE_TRANSITIVE_INCLUDES';
			expect(args.filter((arg) => arg === define || arg === override)).toEqual(
				language === 'CPP' ? [define, override] : [override]
			);
		}
	);

	it('uses the manifest clang resource directory for compiler headers', async () => {
		const { clang } = createClangHarness({
			resourceDir: '/lib/clang/22.1.8'
		});

		await clang.compile({
			input: 'main.cc',
			code: 'int main() {}',
			obj: 'main.o'
		});

		const compileArgs = vi.mocked(clang.run).mock.calls[0]?.slice(2) ?? [];
		expect(compileArgs).toContain('-resource-dir');
		expect(compileArgs).toContain('/lib/clang/22.1.8');
		expect(compileArgs).toContain('/lib/clang/22.1.8/include');
		expect(compileArgs).not.toContain('/lib/clang/8.0.1/include');
	});

	it.each(['C', 'CPP'] as const)(
		'enables Wasm SIMD and finds compatible x86 headers for %s',
		async (language) => {
			const { clang } = createClangHarness();
			await clang.compile({
				input: language === 'C' ? 'main.c' : 'main.cpp',
				code: '#include <immintrin.h>\nint main() {}',
				obj: 'main.o',
				language
			});
			const args = vi.mocked(clang.run).mock.calls[0]?.slice(2) ?? [];
			expect(args[args.indexOf('-target-feature') + 1]).toBe('+simd128');
			expect(args).toContain('-D__AVX2__=1');
			expect(args.indexOf('/include/wasm-idle/simd')).toBeLessThan(
				args.indexOf('/lib/clang/8.0.1/include')
			);
		}
	);

	it('keeps automatic SIMD features out of the qualified LLDB profile', async () => {
		const { clang } = createClangHarness();
		await clang.compile({
			input: 'main.cpp',
			code: 'int main() {}',
			obj: 'main.o',
			debugMode: 'lldb'
		});
		const args = vi.mocked(clang.run).mock.calls[0]?.slice(2) ?? [];
		expect(args).not.toContain('+simd128');
		expect(args).not.toContain('-D__AVX2__=1');
		expect(args).not.toContain('/include/wasm-idle/simd');
	});

	it('preserves legacy and unknown compiler target profiles', async () => {
		const { clang } = createClangHarness(undefined, { simdCompatibility: false });
		await clang.compile({ input: 'main.cpp', code: 'int main() {}', obj: 'main.o' });
		const args = vi.mocked(clang.run).mock.calls[0]?.slice(2) ?? [];
		expect(args).not.toContain('+simd128');
		expect(args).not.toContain('-D__AVX2__=1');
		expect(args).not.toContain('/include/wasm-idle/simd');
	});

	it('uses the manifest compiler-rt library directory while linking', async () => {
		const { clang } = createClangHarness(
			{
				compilerRuntimeLibDir: 'lib/clang/22.1.8/lib/wasi'
			},
			{ mockLink: false }
		);

		await clang.link('main.o', 'main.wasm');

		const linkArgs = vi.mocked(clang.run).mock.calls[0]?.slice(2) ?? [];
		expect(linkArgs).toContain('-Llib/clang/22.1.8/lib/wasi');
		expect(linkArgs).not.toContain('-Llib/clang/8.0.1/lib/wasi');
	});

	it('instruments debug builds with source line hooks', async () => {
		const { clang } = createClangHarness();
		const code = `#include <stdio.h>

int main() {
    int sum = 0;
    sum += 1;
    printf("%d\\n", sum);
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain(
			'extern "C" __attribute__((import_module("env"), import_name("__wasm_idle_debug_enter"))) void __wasm_idle_debug_enter(int functionId, int line);'
		);
		expect(instrumentedSource).toContain(
			'extern "C" __attribute__((import_module("env"), import_name("__wasm_idle_debug_leave"))) void __wasm_idle_debug_leave(int functionId);'
		);
		expect(instrumentedSource).toContain(
			'extern "C" __attribute__((import_module("env"), import_name("__wasm_idle_debug_line"))) void __wasm_idle_debug_line(int functionId, int line);'
		);
		expect(instrumentedSource).toContain('__wasm_idle_debug_line(1, 4);');
		expect(instrumentedSource).toContain('__wasm_idle_debug_line(1, 5);');
	});

	it('instruments function bodies when the opening brace is on the next line', async () => {
		const { clang } = createClangHarness();
		const code = `#include <stdio.h>
int main()
{
    int sum = 0;
    sum += 1;
    printf("%d\\n", sum);
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain('__wasm_idle_debug_enter(1, 3);');
		expect(instrumentedSource).toContain('__wasm_idle_debug_line(1, 4);');
		expect(instrumentedSource).toContain('__wasm_idle_debug_line(1, 5);');
	});

	it('disables stdio and iostream buffering when debug enters main', async () => {
		const { clang } = createClangHarness();
		const code = `int helper() {
    return 1;
}

int main() {
    return helper();
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain('#include <cstdio>');
		expect(instrumentedSource).toContain('#include <iostream>');
		expect(instrumentedSource).toContain('std::cout.setf(std::ios::unitbuf);');
		expect(instrumentedSource).toContain('std::cerr.setf(std::ios::unitbuf);');
		expect(instrumentedSource).toContain('setvbuf(stdout, nullptr, _IONBF, 0);');
		expect(instrumentedSource).toContain('setvbuf(stderr, nullptr, _IONBF, 0);');
		expect(instrumentedSource.match(/setvbuf\(stdout, nullptr, _IONBF, 0\);/g)).toHaveLength(1);
	});

	it('emits C-compatible debug hooks without C++ headers or syntax', async () => {
		const { clang } = createClangHarness();
		const code = `#include <stdio.h>

int total = 2;

int main(void) {
    int next = total + 3;
    printf("%d\\n", next);
    return 0;
}`;

		await clang.compile({
			input: 'main.c',
			code,
			obj: 'main.o',
			language: 'C',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		const compileArgs = vi.mocked(clang.run).mock.calls[0]?.slice(2) ?? [];
		expect(instrumentedSource).toContain('#include <stdio.h>');
		expect(instrumentedSource).toContain(
			'__attribute__((import_module("env"), import_name("__wasm_idle_debug_line"))) void __wasm_idle_debug_line(int functionId, int line);'
		);
		expect(instrumentedSource).toContain('setvbuf(stdout, NULL, _IONBF, 0);');
		expect(instrumentedSource).toContain(
			'__attribute__((constructor)) static void __wasm_idle_debug_globals_init(void) {'
		);
		expect(instrumentedSource).not.toContain('extern "C"');
		expect(instrumentedSource).not.toContain('#include <iostream>');
		expect(instrumentedSource).not.toContain('template <typename');
		expect(compileArgs).toEqual(expect.arrayContaining(['-std=gnu11', '-x', 'c']));
	});

	it('uses C-compatible hooks and Objective-C compiler flags for debug builds', async () => {
		const { clang } = createClangHarness();
		const code = `@interface Counter
- (int)increment;
@end

@implementation Counter
- (int)increment {
    int value = 1;
    value += 1;
    return value;
}
@end

int main(void) {
    return 0;
}`;
		const transformSource = vi.fn((source: string) =>
			source.replace('@implementation Counter', '// transformed\n@implementation Counter')
		);

		await clang.compile({
			input: 'main.m',
			code,
			obj: 'main.o',
			language: 'OBJC',
			debug: true,
			transformSource
		});

		const instrumentedSource = mountedSource(clang);
		const compileArgs = vi.mocked(clang.run).mock.calls[0]?.slice(2) ?? [];
		expect(instrumentedSource).toContain('__wasm_idle_debug_enter(1, 6);');
		expect(instrumentedSource).toContain('setvbuf(stdout, NULL, _IONBF, 0);');
		expect(instrumentedSource).not.toContain('extern "C"');
		expect(instrumentedSource).not.toContain('#include <iostream>');
		expect(instrumentedSource).not.toContain('__wasm_idle_debug_value_num(1, 1, int);');
		expect(instrumentedSource).toContain('// transformed\n@implementation Counter');
		expect(transformSource).toHaveBeenCalledWith(
			expect.stringContaining('__wasm_idle_debug_enter(1, 6);')
		);
		expect((clang as any).debugFunctionMetadata[1]).toBe('-increment');
		expect(compileArgs).toEqual(
			expect.arrayContaining([
				'-I.',
				'-std=gnu11',
				'-x',
				'objective-c',
				'-fobjc-runtime=gnustep-2.0',
				'-fblocks'
			])
		);
		expect(compileArgs).not.toContain('-DOBJC2RUNTIME=1');
	});

	it('does not insert standalone hooks into unbraced control-flow bodies', async () => {
		const { clang } = createClangHarness();
		const code = `int main() {
    int value = 0;
    if (value == 0)
        value += 1;
    else
        value += 10;
    for (int index = 0; index < 1; ++index)
        value += index;
    while (value < 2)
        value++;
    do
        value--;
    while (value > 1);
    return value;
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toMatch(
			/if \([^\n]*__wasm_idle_debug_line\(1, 3\)[^\n]*\)\n\s*value \+= 1;\n\s*else\n\s*value \+= 10;/
		);
		expect(instrumentedSource).toMatch(
			/for \(int index = 0; \(__wasm_idle_debug_value_num\(1, 2, index\), __wasm_idle_debug_line\(1, 7\), \(index < 1\)\); \(\+\+index, __wasm_idle_debug_value_num\(1, 2, index\)\)\)\n\s*value \+= index;/
		);
		expect(instrumentedSource).toMatch(
			/while \([^\n]*__wasm_idle_debug_line\(1, 9\)[^\n]*\)\n\s*value\+\+;/
		);
		expect(instrumentedSource).toMatch(
			/do\n\s*value--;\n\s*while \(\(__wasm_idle_debug_line\(1, 13\), \(value > 1\)\)\);/
		);
	});

	it('keeps one-line function definitions valid in debug mode', async () => {
		const { clang } = createClangHarness();
		const code = `int value() { return 1; }

int main() {
    return value();
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain('int value() { return 1; }\n\nint main() {');
		expect(instrumentedSource).not.toMatch(
			/int value\(\) \{ return 1; \}\n\s*__wasm_idle_debug_enter/
		);
		expect(clang.debugFunctionMetadata).toEqual({ 1: 'main' });
	});

	it('ignores braces inside string and character literals while tracking functions', async () => {
		const { clang } = createClangHarness();
		const code = `int string_brace() {
    const char* token = "}";
    return token[0];
}

int character_brace() {
    char token = '{';
    return token;
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain(
			'__wasm_idle_debug_leave(1);\n#line 3\n    return token[0];'
		);
		expect(instrumentedSource).toContain(
			'__wasm_idle_debug_leave(2);\n#line 8\n    return token;'
		);
		expect(clang.debugFunctionMetadata).toEqual({
			1: 'string_brace',
			2: 'character_brace'
		});
	});

	it('tracks outer loop mutations without emitting out-of-scope loop variable hooks', async () => {
		const { clang } = createClangHarness();
		const code = `#include <stdio.h>

int main() {
    int sum = 0;
    for (int value = 1; value <= 4; ++value) sum += value;
    printf("%d\\n", sum);
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(1, 1, sum);');
		expect(instrumentedSource).not.toContain('__wasm_idle_debug_value_num(1, 2, value);');
	});

	it('instruments while conditions so next line can stop on loop headers', async () => {
		const { clang } = createClangHarness();
		const code = `#include <stdio.h>

int main() {
    int num = 1;
    while (num <= 10) {
        num++;
    }
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain(
			'while ((__wasm_idle_debug_line(1, 5), (num <= 10))) {'
		);
	});

	it('refreshes a scalar mutated in a condition before a next-line brace', async () => {
		const { clang } = createClangHarness();
		const code = `int main() {
    int x = 0;
    while (x++ < 1)
    {
    }
    return x;
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain(
			'while ((__wasm_idle_debug_line(1, 3), ((x++ < 1) ? (__wasm_idle_debug_value_num(1, 1, x), 1) : (__wasm_idle_debug_value_num(1, 1, x), 0))))\n    {'
		);
	});

	it('refreshes scalars after bitwise and shift compound assignments', async () => {
		const { clang } = createClangHarness();
		const code = `int main() {
    int value = 8;
    value <<= 1;
    value >>= 1;
    value &= 7;
    value |= 8;
    value ^= 3;
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		for (const statement of [
			'value <<= 1;',
			'value >>= 1;',
			'value &= 7;',
			'value |= 8;',
			'value ^= 3;'
		]) {
			expect(instrumentedSource).toContain(`    ${statement}
    __wasm_idle_debug_value_num(1, 1, value);`);
		}
	});

	it('keeps debug hooks for the provided while-loop sample program', async () => {
		const { clang } = createClangHarness();
		const code = `#include <stdio.h>

int main() {
    int num = 1;
    int sum = 0;

    while(num <= 10) {
        sum += num;
        num++;
    }
    printf("1부터 10까지의 합 = %d\\nwhile문이 끝난 후의 num의 값 = %d", sum, num);
    return 0;
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain(
			'while((__wasm_idle_debug_line(1, 7), (num <= 10))) {'
		);
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(1, 1, num);');
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(1, 2, sum);');
	});

	it('captures fixed-size array locals with address hooks', async () => {
		const { clang } = createClangHarness();
		const code = `#include <stdio.h>

int main() {
    int values[3] = {1, 2, 3};
    printf("%d\\n", values[0]);
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain(
			'extern "C" __attribute__((import_module("env"), import_name("__wasm_idle_debug_value_addr"))) void __wasm_idle_debug_value_addr(int functionId, int slot, int value);'
		);
		expect(instrumentedSource).toContain(
			'__wasm_idle_debug_value_addr(1, 1, (int)((unsigned long long)(values)));'
		);
		expect(instrumentedSource).not.toContain('__wasm_idle_debug_value_num(1, 1, values);');
	});

	it('captures fixed-size two-dimensional array locals with address hooks', async () => {
		const { clang } = createClangHarness();
		const code = `#include <stdio.h>

int main() {
    int grid[2][3] = {{1, 2, 3}, {4, 5, 6}};
    printf("%d\\n", grid[1][2]);
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain(
			'__wasm_idle_debug_value_addr(1, 1, (int)((unsigned long long)(grid)));'
		);
		expect(instrumentedSource).not.toContain('__wasm_idle_debug_value_num(1, 1, grid);');
	});

	it('captures vector, set, and map locals with text preview hooks', async () => {
		const { clang } = createClangHarness();
		const code = `#include <map>
#include <set>
#include <vector>

int main() {
    std::vector<int> values = {1, 2};
    std::set<int> seen;
    std::map<int, int> counts;
    values.push_back(3);
    seen.insert(2);
    counts[1] = 4;
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain(
			'extern "C" __attribute__((import_module("env"), import_name("__wasm_idle_debug_value_text"))) void __wasm_idle_debug_value_text(int functionId, int slot, const char* ptr, int len);'
		);
		expect(instrumentedSource).toContain('__wasm_idle_debug_emit_vector(1, 1, values);');
		expect(instrumentedSource).toContain('__wasm_idle_debug_emit_set(1, 2, seen);');
		expect(instrumentedSource).toContain('__wasm_idle_debug_emit_map(1, 3, counts);');
	});

	it('captures global scalar initial values and updates them inside functions', async () => {
		const { clang } = createClangHarness();
		const code = `#include <stdio.h>

int counter = 3;

int main() {
    counter += 1;
    printf("%d\\n", counter);
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(0, 1, counter);');
		expect(instrumentedSource).toContain('struct __wasm_idle_debug_globals_init {');
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(0, 1, counter);');
	});

	it('captures global struct arrays with address hooks and field metadata', async () => {
		const { clang } = createClangHarness();
		const code = `struct Data {
    int input, s, e, l;
};

Data A[4];

int main() {
    return 0;
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain(
			'__wasm_idle_debug_value_addr(0, 1, (int)((unsigned long long)(A)));'
		);
		expect(clang.debugGlobalMetadata).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					name: 'A',
					kind: 'array',
					length: 4,
					structSize: 16,
					structFields: [
						{ name: 'input', kind: 'int', offset: 0 },
						{ name: 's', kind: 'int', offset: 4 },
						{ name: 'e', kind: 'int', offset: 8 },
						{ name: 'l', kind: 'int', offset: 12 }
					]
				})
			])
		);
	});

	it('refreshes globals passed by reference and keeps for-loop locals visible in the body', async () => {
		const { clang } = createClangHarness();
		const code = `#include <iostream>
using namespace std;

int N;

int main() {
    cin >> N;
    for (int i = 0; i < N; i++) {
        cout << i << "\\n";
    }
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource.match(/__wasm_idle_debug_value_num\(0, 1, N\);/g)).toHaveLength(
			2
		);
		expect(instrumentedSource).toContain(
			'for (int i = 0; (__wasm_idle_debug_value_num(1, 1, i), __wasm_idle_debug_line(1, 8), (i < N)); (i++, __wasm_idle_debug_value_num(1, 1, i))) {'
		);
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(1, 1, i);');
		expect(clang.debugVariableMetadata[1]).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					name: 'i',
					fromLine: 8,
					toLine: Number.MAX_SAFE_INTEGER
				})
			])
		);
	});

	it('skips pointer locals and parameters in the provided recursive sequence sample', async () => {
		const { clang } = createClangHarness();
		const code = `#include <stdio.h>
#include <stdlib.h>
void seq(int *path, int N){
    if (N <= 0) return;

    path[N] = N;
    seq(path, N - 2);
}

void print_seq(int *path, int N){
    for (int i = 0; i <= N; i++){
        if (path[i] != 0) {
            printf("%d ",path[i]);
        }
    }
}

int main(){
    int N = 0;
    if (scanf("%d",&N) == 1 && N >= 1){

        int *path = (int *)calloc(N + 1, sizeof(int));

        if (path == NULL) {
            return 1;
        }

        seq(path, N);
        print_seq(path, N);

        free(path);

        return 0;
    }
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).not.toContain('__wasm_idle_debug_value_num(1, 1, path);');
		expect(instrumentedSource).not.toContain('__wasm_idle_debug_value_num(3, 2, path);');
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(1, 1, N);');
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(2, 1, N);');
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(3, 1, N);');
	});

	it('keeps next-line brace for-loops intact for the provided alphabet pyramid sample', async () => {
		const { clang } = createClangHarness();
		const code = `#include <stdio.h>
int main()
{
    int i,j,n;
    int c=0;
    scanf("%d",&n);
    for(i=1;i<=n;i++)
    {
        c=(i-1)%26;
        for(j=1;j<=(n-i)*2;j++)
        {
            printf(" ");
        }
        for(j=1;j<=i;j++)
        {
            printf("%c ",c%26+'A');
            c+=n-j;
        }
        printf("\\n");
    }
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain(
			'for((i=1, __wasm_idle_debug_value_num(1, 1, i)); (__wasm_idle_debug_line(1, 7), (i<=n)); (i++, __wasm_idle_debug_value_num(1, 1, i)))'
		);
		expect(instrumentedSource).toContain(
			'for((j=1, __wasm_idle_debug_value_num(1, 2, j)); (__wasm_idle_debug_line(1, 10), (j<=(n-i)*2)); (j++, __wasm_idle_debug_value_num(1, 2, j)))'
		);
		expect(instrumentedSource).toContain(
			'for((j=1, __wasm_idle_debug_value_num(1, 2, j)); (__wasm_idle_debug_line(1, 14), (j<=i)); (j++, __wasm_idle_debug_value_num(1, 2, j)))'
		);
		expect(instrumentedSource).toMatch(
			/for\(\(i=1, __wasm_idle_debug_value_num\(1, 1, i\)\); \(__wasm_idle_debug_line\(1, 7\), \(i<=n\)\); \(i\+\+, __wasm_idle_debug_value_num\(1, 1, i\)\)\)\s*\n\s*\{/
		);
		expect(instrumentedSource).not.toMatch(
			/for\(\(i=1, __wasm_idle_debug_value_num\(1, 1, i\)\); \(__wasm_idle_debug_line\(1, 7\), \(i<=n\)\); \(i\+\+, __wasm_idle_debug_value_num\(1, 1, i\)\)\)\s*\n\s*__wasm_idle_debug_value_num/
		);
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(1, 1, i))');
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(1, 2, j))');
	});

	it('registers comma-separated locals and refreshes pointer-written values', async () => {
		const { clang } = createClangHarness();
		const code = `#include <stdio.h>

int main() {
    int a, b, c;
    int result1, result2, result3, result4;
    scanf("%d %d %d", &a, &b, &c);
    result1 = (a == b);
}`;

		await clang.compile({
			input: 'main.cc',
			code,
			obj: 'main.o',
			debug: true
		});

		const instrumentedSource = mountedSource(clang);
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(1, 1, a);');
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(1, 2, b);');
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(1, 3, c);');
		expect(instrumentedSource).toContain('__wasm_idle_debug_value_num(1, 4, result1);');
	});

	it('imports unresolved debug hooks during debug links', async () => {
		const { clang } = createClangHarness();

		await Clang.prototype.link.call(clang, 'main.o', 'main.wasm', true);

		const linkArgs = vi.mocked(clang.run).mock.calls[0]?.slice(2) ?? [];
		expect(linkArgs).toContain('--allow-undefined');
	});

	it('does not allow unresolved trace hooks during LLDB links', async () => {
		const { clang } = createClangHarness();

		await Clang.prototype.link.call(clang, 'main.o', 'main.wasm', 'lldb');

		const linkArgs = vi.mocked(clang.run).mock.calls[0]?.slice(2) ?? [];
		expect(linkArgs).not.toContain('--allow-undefined');
	});

	it('flattens a nonempty object list into an LLDB link', async () => {
		const { clang } = createClangHarness();

		await Clang.prototype.link.call(
			clang,
			['__wasm_idle_build/objects/0000.o', '__wasm_idle_build/objects/0001.o'],
			'main.wasm',
			'lldb'
		);

		const linkArgs = vi.mocked(clang.run).mock.calls[0]?.slice(2) ?? [];
		expect(linkArgs).toContain('__wasm_idle_build/objects/0000.o');
		expect(linkArgs).toContain('__wasm_idle_build/objects/0001.o');
		expect(linkArgs).not.toContain('--allow-undefined');
		await expect(Clang.prototype.link.call(clang, [], 'main.wasm', 'lldb')).rejects.toThrow(
			/object file/u
		);
	});

	it('reuses cached wasm only when the three-way debug mode/build key matches', async () => {
		const compileWasm = vi
			.spyOn(WebAssembly, 'compile')
			.mockResolvedValue({ id: 'wasm-module' } as unknown as WebAssembly.Module);
		const { clang } = createClangHarness();
		clang.compile = vi.fn(async () => null) as any;

		await clang.compileLink('int main() {}', {
			compileArgs: ['-DTEST=1'],
			debugMode: 'none'
		});
		await clang.compileLink('int main() {}', {
			compileArgs: ['-DTEST=1'],
			debugMode: 'none'
		});
		await clang.compileLink('int main() {}', {
			compileArgs: ['-DTEST=1'],
			debugMode: 'trace'
		});
		await clang.compileLink('int main() {}', {
			compileArgs: ['-DTEST=1'],
			debugMode: 'lldb'
		});

		expect(vi.mocked(clang.compile)).toHaveBeenCalledTimes(3);
		expect(vi.mocked(clang.link)).toHaveBeenCalledTimes(3);
		expect(compileWasm).toHaveBeenCalledTimes(3);
	});

	it('derives compile and artifact names from the requested file name', async () => {
		const compileSpy = vi.spyOn(Clang.prototype, 'compile');
		const compileWasm = vi
			.spyOn(WebAssembly, 'compile')
			.mockResolvedValue({ id: 'hello-module' } as unknown as WebAssembly.Module);
		const { clang } = createClangHarness();

		await clang.compileLink('int main() {}', {
			fileName: 'hello.cpp',
			compileArgs: ['-DTEST=1']
		});

		expect(compileSpy).toHaveBeenCalledWith({
			input: 'hello.cpp',
			code: 'int main() {}',
			obj: 'hello.o',
			language: 'CPP',
			compileArgs: ['-DTEST=1'],
			workspaceFiles: [],
			cppVersion: undefined,
			cVersion: undefined,
			debugMode: 'none'
		});
		expect(vi.mocked(clang.link)).toHaveBeenCalledWith('hello.o', 'hello.wasm', 'none');
		expect(clang.lastArtifactPath).toBe('hello.wasm');
		expect(compileWasm).toHaveBeenCalledTimes(1);
	});

	it('uses the active workspace path and adds sibling workspace files', async () => {
		const compileSpy = vi.spyOn(Clang.prototype, 'compile');
		vi.spyOn(WebAssembly, 'compile').mockResolvedValue({
			id: 'workspace-module'
		} as unknown as WebAssembly.Module);
		const { clang } = createClangHarness();

		await clang.compileLink('#include "../include/add.h"\nint main() { return add(1, 2); }', {
			activePath: 'src/main.cpp',
			workspaceFiles: [
				{ path: 'src/main.cpp', content: 'stale active copy' },
				{ path: 'include/add.h', content: 'int add(int a, int b) { return a + b; }' }
			]
		});

		expect(compileSpy).toHaveBeenCalledWith({
			input: 'src/main.cpp',
			code: '#include "../include/add.h"\nint main() { return add(1, 2); }',
			obj: 'main.o',
			language: 'CPP',
			compileArgs: [],
			workspaceFiles: [
				{ path: 'src/main.cpp', content: 'stale active copy' },
				{ path: 'include/add.h', content: 'int add(int a, int b) { return a + b; }' }
			],
			cppVersion: undefined,
			cVersion: undefined,
			debugMode: 'none'
		});
		expect(vi.mocked(clang.memfs.addDirectory)).toHaveBeenCalledWith('include');
		expect(vi.mocked(clang.memfs.addDirectory)).toHaveBeenCalledWith('src');
		expect(mountedSource(clang, 'include/add.h')).toContain('int add');
		const activeWrites = vi
			.mocked(clang.memfs.addFile)
			.mock.calls.filter(([path]) => path === 'src/main.cpp');
		expect(activeWrites).toHaveLength(1);
		expect(mountedSource(clang, 'src/main.cpp')).toContain('#include "../include/add.h"');
		expect(vi.mocked(clang.link)).toHaveBeenCalledWith('main.o', 'main.wasm', 'none');
		expect(clang.lastArtifactPath).toBe('main.wasm');
	});

	it('compiles sorted C and C++ workspace translation units into distinct objects', async () => {
		const encode = vi.spyOn(TextEncoder.prototype, 'encode');
		const compileSpy = vi.spyOn(Clang.prototype, 'compile');
		vi.spyOn(WebAssembly, 'compile').mockResolvedValue({
			id: 'multi-tu-module'
		} as unknown as WebAssembly.Module);
		const { clang } = createClangHarness();

		await clang.compileLink('int helper_c(void); int helper_cpp(void); int main(void) {}', {
			language: 'C',
			activePath: 'src/main.c',
			workspaceFiles: [
				{ path: 'z/helper.cpp', content: 'int helper_cpp() { return 2; }' },
				{ path: 'notes/data.txt', content: 'not a translation unit' },
				{ path: 'src/main.c', content: 'stale active copy' },
				{ path: 'include/helper.h', content: 'int helper_c(void);' },
				{ path: 'a/helper.c', content: 'int helper_c(void) { return 1; }' }
			],
			debugMode: 'lldb'
		});

		expect(compileSpy.mock.calls).toEqual([
			[
				expect.objectContaining({
					input: 'a/helper.c',
					code: 'int helper_c(void) { return 1; }',
					obj: '__wasm_idle_build/objects/0000.o',
					language: 'C',
					debugMode: 'lldb',
					sourceAlreadyMounted: true
				})
			],
			[
				expect.objectContaining({
					input: 'src/main.c',
					code: 'int helper_c(void); int helper_cpp(void); int main(void) {}',
					obj: '__wasm_idle_build/objects/0001.o',
					language: 'C',
					debugMode: 'lldb',
					sourceAlreadyMounted: true
				})
			],
			[
				expect.objectContaining({
					input: 'z/helper.cpp',
					code: 'int helper_cpp() { return 2; }',
					obj: '__wasm_idle_build/objects/0002.o',
					language: 'CPP',
					debugMode: 'lldb',
					sourceAlreadyMounted: true
				})
			]
		]);
		for (const [{ code }] of compileSpy.mock.calls) {
			expect(encode.mock.calls.filter(([text]) => text === code)).toHaveLength(1);
		}
		expect(vi.mocked(clang.link)).toHaveBeenCalledWith(
			[
				'__wasm_idle_build/objects/0000.o',
				'__wasm_idle_build/objects/0001.o',
				'__wasm_idle_build/objects/0002.o'
			],
			'main.wasm',
			'lldb'
		);
		expect(mountedSource(clang, 'include/helper.h')).toBe('int helper_c(void);');
		expect(mountedSource(clang, 'notes/data.txt')).toBe('not a translation unit');
	});

	it('canonicalizes workspace order and active content in the multi-TU cache key', async () => {
		vi.spyOn(WebAssembly, 'compile').mockResolvedValue({
			id: 'cached-multi-tu-module'
		} as unknown as WebAssembly.Module);
		const { clang } = createClangHarness();
		clang.compile = vi.fn(async () => null) as any;
		const active = { path: 'src/main.c', content: 'stale active copy' };
		const helper = { path: 'src/helper.c', content: 'int helper(void) { return 1; }' };

		await clang.compileLink('int main(void) { return helper(); }', {
			language: 'C',
			activePath: 'src/main.c',
			workspaceFiles: [active, helper],
			debugMode: 'lldb'
		});
		await clang.compileLink('int main(void) { return helper(); }', {
			language: 'C',
			activePath: 'src/main.c',
			workspaceFiles: [helper, { ...active, content: 'another stale copy' }],
			debugMode: 'lldb'
		});
		await clang.compileLink('int main(void) { return helper(); }', {
			language: 'C',
			activePath: 'src/main.c',
			workspaceFiles: [{ ...helper, content: 'int helper(void) { return 2; }' }, active],
			debugMode: 'lldb'
		});

		expect(vi.mocked(clang.compile)).toHaveBeenCalledTimes(4);
		expect(vi.mocked(clang.link)).toHaveBeenCalledTimes(2);
	});

	it('rejects multi-TU trace builds and the reserved internal build namespace', async () => {
		const { clang } = createClangHarness();

		await expect(
			clang.compileLink('int main(void) { return helper(); }', {
				language: 'C',
				activePath: 'src/main.c',
				workspaceFiles: [
					{ path: 'src/helper.c', content: 'int helper(void) { return 1; }' }
				],
				debugMode: 'trace'
			})
		).rejects.toThrow(/trace.*translation unit/iu);
		await expect(
			clang.compileLink('int main(void) { return 0; }', {
				language: 'C',
				activePath: 'src/main.c',
				workspaceFiles: [
					{ path: '__wasm_idle_build/evil.c', content: 'int evil(void) { return 1; }' }
				]
			})
		).rejects.toThrow(/reserved.*__wasm_idle_build/iu);
		expect(clang.run).not.toHaveBeenCalled();
		expect(vi.mocked(clang.link)).not.toHaveBeenCalled();
	});

	it('normalizes an explicit /workspace root for LLDB inputs and sibling files', async () => {
		vi.spyOn(WebAssembly, 'compile').mockResolvedValue({
			id: 'workspace-module'
		} as unknown as WebAssembly.Module);
		const { clang } = createClangHarness();
		clang.compile = vi.fn(async () => null) as any;

		await clang.compileLink('int main() { return value; }', {
			activePath: '/workspace/src/main.cpp',
			workspaceFiles: [
				{ path: '/workspace/src/main.cpp', content: 'stale active copy' },
				{ path: '/workspace/include/value.hpp', content: 'constexpr int value = 0;' }
			],
			debugMode: 'lldb'
		});

		expect(vi.mocked(clang.compile)).toHaveBeenCalledWith(
			expect.objectContaining({
				input: 'src/main.cpp',
				debugMode: 'lldb',
				workspaceFiles: [
					{ path: 'src/main.cpp', content: 'stale active copy' },
					{ path: 'include/value.hpp', content: 'constexpr int value = 0;' }
				]
			})
		);
		expect(vi.mocked(clang.link)).toHaveBeenCalledWith('main.o', 'main.wasm', 'lldb');
	});

	it('passes runtime program args to the compiled wasm module', async () => {
		const { clang } = createClangHarness();
		const wasmModule = { id: 'wasm-module' } as unknown as WebAssembly.Module;
		clang.lastArtifactPath = 'hello.wasm';
		clang.compileLink = vi.fn(async () => wasmModule) as any;

		const onBufferedOutput = vi.fn();
		await clang.compileLinkRun('int main() {}', {
			maxWasmMemoryBytes: 65536,
			onBufferedOutput,
			fileName: 'hello.cpp',
			compileArgs: ['-DTEST=1'],
			programArgs: ['one', 'two']
		});

		expect(vi.mocked(clang.compileLink)).toHaveBeenCalledWith('int main() {}', {
			maxWasmMemoryBytes: 65536,
			onBufferedOutput,
			language: 'CPP',
			fileName: 'hello.cpp',
			activePath: undefined,
			workspaceFiles: [],
			compileArgs: ['-DTEST=1'],
			debugMode: 'none',
			breakpoints: [],
			pauseOnEntry: false
		});
		const runArgs = vi.mocked(clang.run).mock.calls[0];
		expect(runArgs?.[0]).toBe(wasmModule);
		expect(runArgs?.slice(2)).toEqual(['hello.wasm', 'one', 'two']);
	});

	it('requires the dedicated debug runtime for LLDB artifacts', async () => {
		const { clang } = createClangHarness();
		const compileLink = vi.spyOn(clang, 'compileLink');

		await expect(
			clang.compileLinkRun('int main() {}', {
				debugMode: 'lldb'
			})
		).rejects.toThrow('Use compileArtifact() and @wasm-idle/llvm-core/debug instead.');
		expect(compileLink).not.toHaveBeenCalled();
		expect(clang.run).not.toHaveBeenCalled();
	});
});
