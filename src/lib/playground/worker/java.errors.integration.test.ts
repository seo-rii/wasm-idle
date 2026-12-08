// @vitest-environment node

import { javaWorkerHostModules } from '../../test-fixtures/javaWorkerHostModules';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { gunzipSync } from 'node:zlib';
import ts from 'typescript';
import * as workerOutput from './workerOutput';
import { beforeAll, describe, expect, it } from 'vitest';
import { webcrypto } from 'node:crypto';
import * as javaDebugBridge from '../javaDebugBridge';
import * as javaDebugSource from '../javaDebugSource';
import * as javaDebugRuntime from './javaDebugRuntime';
import * as debugMailbox from '../debugMailbox';
import * as javaRuntimeErrors from '../javaRuntimeErrors';
import * as javaMain from '../javaMain';
import * as javaRuntimeStdin from '../javaRuntimeStdin';
import * as javaSource from '../javaSource';
import * as stdinBuffer from '../stdinBuffer';
import * as javaStreaming from './javaStreaming';

interface WorkerMessage {
	load?: boolean;
	output?: string;
	error?: string;
	results?: boolean;
	mainClass?: string;
	diagnostic?: { fileName: string; severity: string; message: string };
}

const assetRoot = new URL('../../../../static/teavm/', import.meta.url);
const workerSource = readFileSync(new URL('./java.ts', import.meta.url), 'utf8');
const compiledWorker = ts.transpileModule(workerSource, {
	compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;

function readAsset(name: string) {
	try {
		return new Uint8Array(readFileSync(new URL(name, assetRoot)));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		return new Uint8Array(gunzipSync(readFileSync(new URL(`${name}.gz`, assetRoot))));
	}
}

async function runWithNativeStacks<T>(operation: () => Promise<T>) {
	const prepareStackTrace = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
	const stackTraceLimit = Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit');
	try {
		// Vitest's stack formatter drops Wasm frames. TeaVM parses native V8 stack
		// text, so restore that format only while invoking the real worker.
		Reflect.deleteProperty(Error, 'prepareStackTrace');
		Error.stackTraceLimit = Math.max(Error.stackTraceLimit || 0, 10);
		return await operation();
	} finally {
		for (const [name, descriptor] of [
			['prepareStackTrace', prepareStackTrace],
			['stackTraceLimit', stackTraceLimit]
		] as const) {
			if (descriptor) Object.defineProperty(Error, name, descriptor);
			else Reflect.deleteProperty(Error, name);
		}
	}
}

async function createRealWorker() {
	const runtime = await import(new URL('compiler.wasm-runtime.js', assetRoot).href);
	const messages: WorkerMessage[] = [];
	const counts = { compile: 0, generate: 0, execute: 0 };
	let handler!: (event: { data: Record<string, unknown> }) => Promise<void>;
	const runtimeBridge = {
		async load(bytes: Uint8Array, options: object) {
			const loaded = await runtime.load(bytes, options);
			if (typeof loaded.exports.createCompiler !== 'function') {
				counts.execute++;
				return loaded;
			}
			return {
				...loaded,
				exports: {
					createCompiler() {
						const compiler = loaded.exports.createCompiler();
						return new Proxy(compiler, {
							get(target, key) {
								const value = Reflect.get(target, key, target);
								if (typeof value !== 'function') return value;
								return (...args: unknown[]) => {
									if (key === 'compile') counts.compile++;
									if (key === 'generateWebAssembly') counts.generate++;
									return value.apply(target, args);
								};
							}
						});
					}
				}
			};
		}
	};
	// Only asset and message transport are replaced. The compiler, Java class library,
	// Wasm runtime, deobfuscator, and source/exception helpers are the real implementations.
	vm.runInNewContext(compiledWorker, {
		exports: {},
		globalThis,
		performance,
		setTimeout,
		clearTimeout,
		crypto: webcrypto,
		TextDecoder,
		TextEncoder,
		Blob,
		Uint8Array,
		Int8Array,
		Int32Array,
		ArrayBuffer,
		Error,
		WebAssembly,
		console,
		URL: { createObjectURL: () => 'blob:local-teavm', revokeObjectURL() {} },
		self: {
			addEventListener: (_type: string, listener: typeof handler) => {
				handler = listener;
			},
			postMessage: (message: WorkerMessage) => messages.push(structuredClone(message))
		},
		require(id: string) {
			if (Object.hasOwn(javaWorkerHostModules, id)) return javaWorkerHostModules[id];
			if (id === '../javaDebugBridge') return javaDebugBridge;
			if (id === '../javaDebugSource') return javaDebugSource;
			if (id === '../debugMailbox') return debugMailbox;
			if (id === './javaDebugRuntime') return javaDebugRuntime;
			if (id === 'blob:local-teavm') return runtimeBridge;
			if (id === './workerOutput') return workerOutput;
			if (id === './javaStreaming') return javaStreaming;
			if (id === '$lib/playground/javaRuntimeErrors') return javaRuntimeErrors;
			if (id === '$lib/playground/javaMain') return javaMain;
			if (id === '$lib/playground/javaRuntimeStdin') return javaRuntimeStdin;
			if (id === '$lib/playground/javaSource') return javaSource;
			if (id === '$lib/playground/stdinBuffer') return stdinBuffer;
			if (id === '$lib/playground/worker/assets') {
				return {
					configureWorkerRuntimeAssets() {},
					handleWorkerAssetMessage: () => false,
					loadWorkerRuntimeAsset: async (name: string) => ({ bytes: readAsset(name) })
				};
			}
			throw new Error(`Unexpected worker dependency: ${id}`);
		}
	});
	await runWithNativeStacks(() =>
		handler({ data: { load: true, assets: { baseUrl: '/teavm/' } } })
	);
	expect(messages).toEqual([{ load: true }]);
	return {
		counts,
		async run(code: string, options: Record<string, unknown> = {}) {
			messages.length = 0;
			await runWithNativeStacks(() =>
				handler({
					data: {
						code,
						stdin: '',
						hasExplicitStdin: true,
						args: [],
						buffer: new ArrayBuffer(1024),
						...options
					}
				})
			);
			return messages.slice();
		}
	};
}

function failingProgram(exception: string) {
	return `public class Main {
    static void fail() {
        throw ${exception};
    }
    public static void main(String[] args) {
        fail();
    }
}`;
}

function errorFrom(messages: WorkerMessage[]) {
	const errors = messages.filter((message) => Object.hasOwn(message, 'error'));
	expect(errors).toHaveLength(1);
	expect(messages.at(-1)).toBe(errors[0]);
	expect(messages.some((message) => message.results)).toBe(false);
	const error = errors[0].error!;
	expect(error).not.toContain('(could not fetch message)');
	expect(error).not.toContain('FakeClass');
	expect(error).not.toContain('fakeMethod');
	return error;
}

const outputFrom = (messages: WorkerMessage[]) =>
	messages.map((message) => message.output || '').join('');

describe('Java worker exception reporting with the pinned TeaVM runtime', () => {
	let worker: Awaited<ReturnType<typeof createRealWorker>>;
	beforeAll(async () => {
		worker = await createRealWorker();
	}, 60_000);

	it.each([
		{
			name: 'an explicit detail message',
			exception: 'new IllegalArgumentException("bad input")',
			header: 'java.lang.IllegalArgumentException: bad input'
		},
		{
			name: 'a null detail message',
			exception: 'new RuntimeException()',
			header: 'java.lang.RuntimeException'
		},
		{
			name: 'an empty detail message',
			exception: 'new RuntimeException("")',
			header: 'java.lang.RuntimeException: '
		},
		{
			name: 'a Korean detail message',
			exception: 'new IllegalArgumentException("잘못된 입력입니다")',
			header: 'java.lang.IllegalArgumentException: 잘못된 입력입니다'
		}
	])(
		'preserves class and source frames for $name',
		async ({ exception, header }) => {
			const error = errorFrom(await worker.run(failingProgram(exception)));

			expect(error.split('\n')[0]).toBe(header);
			expect(error).toContain('\tat Main.fail(Main.java:3)');
			expect(error).toContain('\tat Main.main(Main.java:6)');
		},
		60_000
	);

	it('preserves a multiline detail message and chained Java cause', async () => {
		const error = errorFrom(
			await worker.run(
				failingProgram(
					'new IllegalStateException("first line\\nsecond line", new IllegalArgumentException("inner"))'
				)
			)
		);

		expect(error).toContain('java.lang.IllegalStateException: first line\nsecond line\n');
		expect(error).toContain('\nCaused by: java.lang.IllegalArgumentException: inner\n');
		expect(error).toContain('\tat Main.fail(Main.java:3)');
	}, 60_000);

	it('reports the actual custom Throwable class', async () => {
		const messages = await worker.run(`public class Main {
    static class Problem extends RuntimeException {
        Problem() { super("custom detail"); }
    }
    public static void main(String[] args) {
        throw new Problem();
    }
}`);
		const error = errorFrom(messages);
		expect(error).toMatch(/^Main\$Problem: custom detail\n/);
		expect(error).toContain('\tat Main.main(Main.java:6)');
	}, 60_000);

	it('deobfuscates a caught printStackTrace without turning it into a failed run', async () => {
		const messages = await worker.run(`public class Main {
    public static void main(String[] args) {
        try { throw new RuntimeException("caught"); }
        catch (Throwable error) { error.printStackTrace(); }
    }
}`);
		const output = outputFrom(messages);
		expect(messages.some((message) => Object.hasOwn(message, 'error'))).toBe(false);
		expect(messages.at(-1)).toEqual({ results: true, mainClass: 'Main' });
		expect(output).toContain('java.lang.RuntimeException: caught\n');
		expect(output).toContain('\tat Main.main(Main.java:3)');
		expect(output).not.toMatch(/FakeClass|fakeMethod/);
	}, 60_000);

	it('keeps package-private entry points, arguments, and secondary source locations', async () => {
		const messages = await worker.run(
			`package demo;

class Main {
    public static void main(String[] args) {
        Helper.fail(args[0]);
    }
}`,
			{
				activePath: 'demo/Main.java',
				args: ['secondary file'],
				workspaceFiles: [
					{
						path: 'demo/Helper.java',
						content: `package demo;

final class Helper {
    static void fail(String detail) {
        throw new UnsupportedOperationException(detail);
    }
}`
					}
				]
			}
		);
		const error = errorFrom(messages);
		expect(error).toMatch(/^java.lang.UnsupportedOperationException: secondary file\n/);
		expect(error).toContain('\tat demo.Helper.fail(Helper.java:5)');
		expect(error).toContain('\tat demo.Main.main(Main.java:5)');
	}, 60_000);

	it('compiles distinct same-named package sources and ignores other workspace assets', async () => {
		const messages = await worker.run(
			'package app; public class Main { public static void main(String[] args) { System.out.println(a.Value.N + b.Value.N); } }',
			{
				activePath: 'src/app/Main.java',
				workspaceFiles: [
					{
						path: 'src/a/Value.java',
						content: 'package a; public class Value {public static final int N=40;}'
					},
					{
						path: 'src/b/Value.java',
						content: new TextEncoder().encode(
							'package b; public class Value {public static final int N=2;}'
						)
					},
					{ path: 'README.txt', content: 'Notes about this project.' },
					{ path: 'logo.png', content: Uint8Array.of(0xff, 0, 0xab) }
				]
			}
		);
		expect(messages.at(-1)).toEqual({ results: true, mainClass: 'app.Main' });
		expect(outputFrom(messages)).toBe('42\n');
	}, 60_000);

	it('flushes pending stdout and stderr before reporting the exception', async () => {
		const messages = await worker.run(`public class Main {
    public static void main(String[] args) {
        System.out.print("prompt> ");
        System.err.print("경고: ");
        throw new RuntimeException("failure");
    }
}`);
		expect(errorFrom(messages)).toContain('java.lang.RuntimeException: failure');
		expect(outputFrom(messages)).toBe('prompt> 경고: ');
	}, 60_000);

	it('avoids generated class and formatter names already present in user source', async () => {
		const messages = await worker.run(`public class Main {
    static String wasmIdleFormatJavaException() { return "user method"; }
    public static void main(String[] args) { throw new RuntimeException("user error"); }
}
class WasmIdleJavaEntryPoint {}`);

		expect(errorFrom(messages)).toMatch(/^java.lang.RuntimeException: user error\n/);
	}, 60_000);

	it.each(['java', 'org'])(
		'accepts a user class named %s without shadowing generated bridge dependencies',
		async (name) => {
			const messages = await worker.run(`public class Main {
    public static void main(String[] args) { throw new RuntimeException("${name} class"); }
}
class ${name} {}`);

			expect(errorFrom(messages)).toMatch(
				new RegExp(`^java\\.lang\\.RuntimeException: ${name} class\\n`)
			);
		},
		60_000
	);

	it('accepts a class with the same name as its package', async () => {
		const messages = await worker.run(
			`package demo;
public class Main {
    public static void main(String[] args) { throw new RuntimeException("package name"); }
}
class demo {}`,
			{ activePath: 'demo/Main.java' }
		);

		const error = errorFrom(messages);
		expect(error).toMatch(/^java.lang.RuntimeException: package name\n/);
		expect(error).toContain('\tat demo.Main.main(Main.java:3)');
	}, 60_000);

	it.each(['String', 'Throwable', 'JSExceptions'])(
		'accepts an entry class named %s',
		async (name) => {
			const messages = await worker.run(`public class ${name} {
    public static void main(java.lang.String[] args) {
        throw new RuntimeException("${name} entry");
    }
}`);
			const error = errorFrom(messages);
			expect(error.split('\n')[0]).toBe(`java.lang.RuntimeException: ${name} entry`);
			expect(error).toContain(`\tat ${name}.main(${name}.java:3)`);
		},
		60_000
	);

	it('reserves generated class and export names written with Java Unicode escapes', async () => {
		const messages = await worker.run(String.raw`public class Main {
    @org.teavm.jso.JSExport
    public static String \u0077asmIdleFormatJavaException() { return "user export"; }
    public static void main(String[] args) { throw new RuntimeException("escaped names"); }
}
class \u0057asmIdleJavaEntryPoint {}
class \u0057asmIdleJavaExceptionBridge {}`);

		const error = errorFrom(messages);
		expect(error).toMatch(/^java.lang.RuntimeException: escaped names\n/);
		expect(error).toContain('\tat Main.main(Main.java:4)');
	}, 60_000);

	it.each(['WasmIdleJavaEntryPoint$Program', 'WasmIdleJavaExceptionBridge$Program'])(
		'preserves a user class with the compiled nested-class name %s',
		async (name) => {
			const messages = await worker.run(`public class Main {
    public static void main(String[] args) { throw new RuntimeException(${name}.detail()); }
}
class ${name} {
    static String detail() { return "user nested name"; }
}`);

			expect(errorFrom(messages)).toMatch(/^java.lang.RuntimeException: user nested name\n/);
		},
		60_000
	);

	it('keeps native Wasm trap details when there is no Java Throwable to format', async () => {
		const messages = await worker.run(`public class Main {
    public static void main(String[] args) {
        int zero = args.length;
        System.out.println(1 / zero);
    }
}`);

		expect(errorFrom(messages)).toMatch(/divide by zero/i);
	}, 60_000);

	it('validates a missing user main before compiling the exception launcher', async () => {
		const before = { ...worker.counts };
		const messages = await worker.run('public class Main {}');

		expect(errorFrom(messages)).toBe('Main method not found');
		expect(worker.counts.compile - before.compile).toBe(1);
		expect(worker.counts.generate).toBe(before.generate);
	}, 60_000);

	it('keeps original javac diagnostics when the user source is invalid', async () => {
		const before = { ...worker.counts };
		const messages = await worker.run(`public class Main {
    public static void main(String[] args) { int value = ; }
}`);

		expect(errorFrom(messages)).toContain('Main.java:2');
		expect(messages.some((message) => message.diagnostic?.fileName === 'Main.java')).toBe(true);
		expect(worker.counts.compile - before.compile).toBe(1);
		expect(worker.counts.generate).toBe(before.generate);
	}, 60_000);

	it('reuses prepared artifacts for ordinary successful runs with changed arguments', async () => {
		const code = `public class Main {
    public static void main(String[] args) { System.out.println("argument=" + args[0]); }
}`;
		const before = { ...worker.counts };
		const prepared = await worker.run(code, { prepare: true });
		expect(prepared.at(-1)).toEqual({ results: true });
		expect(outputFrom(prepared)).toBe('');
		expect(prepared.filter((message) => message.diagnostic)).toEqual([]);
		expect(worker.counts.execute).toBe(before.execute);
		expect(worker.counts.compile - before.compile).toBe(2);
		expect(worker.counts.generate - before.generate).toBe(1);

		for (const argument of ['first', 'second']) {
			const messages = await worker.run(code, { args: [argument] });
			expect(messages.at(-1)).toEqual({ results: true, mainClass: 'Main' });
			expect(outputFrom(messages)).toBe(`argument=${argument}\n`);
			expect(messages.filter((message) => message.diagnostic)).toEqual([]);
		}
		expect(worker.counts.compile - before.compile).toBe(2);
		expect(worker.counts.generate - before.generate).toBe(1);
		expect(worker.counts.execute - before.execute).toBe(2);
	}, 60_000);

	it.each([
		{
			name: 'instance main with arguments',
			code: `class Main {
    int value = 40;
    Main() { value += 2; System.out.println("constructor"); }
    int answer() { return value; }
    void main(String[] args) { System.out.println(answer() + ":" + args[0]); }
}`,
			output: 'constructor\n42:first\n'
		},
		{
			name: 'instance main without arguments',
			code: `class Main {
    int value = 42;
    int answer() { return value; }
    void main() { System.out.println(answer()); }
}`,
			output: '42\n'
		},
		{
			name: 'static main without a default constructor',
			code: `class Main {
    Main(int ignored) { throw new AssertionError("constructor"); }
    static void main() { System.out.println("static"); }
}`,
			output: 'static\n'
		},
		{
			name: 'compact source',
			code: 'int value = 42;\nvoid main() { IO.println(value); }',
			output: '42\n'
		},
		{
			name: 'instance main with a checked constructor exception',
			code: `class Main {
    Main() throws java.io.IOException { System.out.println("constructor"); }
    void main() { System.out.println("checked"); }
}`,
			output: 'constructor\nchecked\n'
		}
	])(
		'runs Java 25 $name through the real worker',
		async ({ code, output }) => {
			const messages = await worker.run(code, { args: ['first'] });
			expect(messages.filter((message) => message.error || message.diagnostic)).toEqual([]);
			expect(messages.at(-1)).toEqual({ results: true, mainClass: 'Main' });
			expect(outputFrom(messages)).toBe(output);
		},
		60_000
	);

	it('does not shadow an entry class named args in a no-argument adapter', async () => {
		const messages = await worker.run(
			'class args { static void main() { System.out.println("selected"); } }'
		);
		expect(messages.filter((message) => message.error || message.diagnostic)).toEqual([]);
		expect(messages.at(-1)).toEqual({ results: true, mainClass: 'args' });
		expect(outputFrom(messages)).toBe('selected\n');
	}, 60_000);

	it('uses the compiler-selected class and preserves compact filename exception frames', async () => {
		const messages = await worker.run(
			'void main() { throw new IllegalStateException("compact"); }',
			{
				activePath: 'lessons/Hello.java'
			}
		);
		const error = errorFrom(messages);
		expect(error).toContain('java.lang.IllegalStateException: compact');
		expect(error).toContain('\tat Hello.main(Hello.java:1)');
	}, 60_000);

	it('selects an argument main before a no-argument overload without constructing its class', async () => {
		const messages = await worker.run(
			`class Main {
    Main() { throw new AssertionError("constructor"); }
    static void main(String[] args) { System.out.println(args[0]); }
    void main() { throw new AssertionError("wrong overload"); }
}`,
			{ args: ['selected'] }
		);
		expect(messages.some((message) => message.error)).toBe(false);
		expect(outputFrom(messages)).toBe('selected\n');
	}, 60_000);

	it.each(
		['Object', 'Object[]', 'T[]'].flatMap((parameter) => [
			{ parameter, modifier: 'static ' },
			{ parameter, modifier: '' }
		])
	)(
		'does not treat compatible $modifier main($parameter) as main(String[])',
		async ({ parameter, modifier }) => {
			const generic = parameter === 'T[]' ? '<T> ' : '';
			const messages = await worker.run(`class Main {
    ${modifier}${generic}void main(${parameter} ignored) { throw new AssertionError("wrong overload"); }
    ${modifier}void main() { System.out.println("selected"); }
}`);
			expect(messages.some((message) => message.error)).toBe(false);
			expect(outputFrom(messages)).toBe('selected\n');
		},
		60_000
	);

	it('ignores a private argument overload when selecting a visible main()', async () => {
		const messages = await worker.run(`class Main {
    private static void main(String[] ignored) { throw new AssertionError("private overload"); }
    void main() { System.out.println("visible"); }
}`);
		expect(messages.some((message) => message.error)).toBe(false);
		expect(outputFrom(messages)).toBe('visible\n');
	}, 60_000);

	it('uses an entry point in another workspace source rather than the active source type', async () => {
		const messages = await worker.run('public class Helper {}', {
			activePath: 'Helper.java',
			workspaceFiles: [
				{
					path: 'Entry.java',
					content:
						'class Entry { static void main() { System.out.println("secondary"); } }'
				}
			]
		});
		expect(messages.at(-1)).toEqual({ results: true, mainClass: 'Entry' });
		expect(outputFrom(messages)).toBe('secondary\n');
	}, 60_000);

	it('rejects a private-only main and recovers for the next valid source', async () => {
		const messages = await worker.run(
			'class Main { private static void main(String[] ignored) {} }'
		);
		expect(errorFrom(messages)).toBe('Main method not found');
		const next = await worker.run('void main() { IO.println("recovered"); }');
		expect(next.some((message) => message.error || message.diagnostic)).toBe(false);
		expect(outputFrom(next)).toBe('recovered\n');
	}, 60_000);

	it.each(['', 'public '])(
		'runs compact source containing a %shelper and reuses its inferred filename',
		async (modifier) => {
			const code = `${modifier}class Helper { static int answer() { return 42; } }
void main() { IO.println(Helper.answer()); }`;
			const before = { ...worker.counts };
			const first = await worker.run(code);
			expect(first.filter((message) => message.error || message.diagnostic)).toEqual([]);
			expect(first.at(-1)).toEqual({ results: true, mainClass: 'Helper' });
			expect(outputFrom(first)).toBe('42\n');
			expect(worker.counts.compile - before.compile).toBe(2);
			const second = await worker.run(code);
			expect(second.filter((message) => message.error || message.diagnostic)).toEqual([]);
			expect(outputFrom(second)).toBe('42\n');
			expect(worker.counts.compile - before.compile).toBe(2);
		},
		60_000
	);

	it('keeps ordinary public type filenames without a compact-source retry', async () => {
		const before = { ...worker.counts };
		const messages = await worker.run(`public class Foo {
    public static void main(String[] args) { System.out.println("ordinary Foo"); }
}`);
		expect(messages.filter((message) => message.error || message.diagnostic)).toEqual([]);
		expect(messages.at(-1)).toEqual({ results: true, mainClass: 'Foo' });
		expect(outputFrom(messages)).toBe('ordinary Foo\n');
		expect(worker.counts.compile - before.compile).toBe(2);
	}, 60_000);

	it.each(['', 'public '])(
		'keeps an explicit compact filename when source contains a %shelper',
		async (modifier) => {
			const before = { ...worker.counts };
			const messages = await worker.run(
				`${modifier}class Helper { static int answer() { return 42; } }
void main() { IO.println(Helper.answer()); }`,
				{ activePath: 'lessons/Hello.java' }
			);
			expect(messages.filter((message) => message.error || message.diagnostic)).toEqual([]);
			expect(messages.at(-1)).toEqual({ results: true, mainClass: 'Hello' });
			expect(outputFrom(messages)).toBe('42\n');
			expect(worker.counts.compile - before.compile).toBe(2);
		},
		60_000
	);
});
