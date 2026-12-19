// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
	createContainer,
	MemoryFileSystem,
	type Container,
	type ContainerProcess,
	type LiveCommandAdapter
} from '@wasm-idle/container';
import { clangSimdDriverArgs } from '@wasm-idle/llvm-core/core/clang-simd';
import { createLiveIo } from '../../../packages/container/src/adapters/wasi-live/io.js';
import { Operation } from '../../../packages/container/src/transport/rpc.js';
import { WebsiteClangRuntime } from './clang-runtime.js';
import { WebsiteRuntimeAdapter } from './runtime-adapter.js';
import type { SandboxExecutionOptions } from '../playground/options.js';

function fixture(
	stderr: string[] = [],
	layered = false,
	sysrootProfile: 'full' | 'c-base-v1' = 'c-base-v1'
) {
	const fs = new MemoryFileSystem();
	const codes: number[] = [];
	const hooks: { compile?: (signal?: AbortSignal) => Promise<void> | void } = {};
	const writes: Uint8Array[] = [];
	let nextPid = 1;
	const spawn = vi.fn(
		async (name: string, argv: string[], options?: { signal?: AbortSignal }) => {
			const pid = nextPid++,
				code = name === 'clang' ? (codes.shift() ?? 0) : 0;
			if (name === 'clang') {
				await hooks.compile?.(options?.signal);
				if (code === 0 && argv.includes('-o'))
					fs.withMutationSource(pid, () => {
						const path = argv[argv.lastIndexOf('-o') + 1];
						fs.writeFile(path, Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
						if (!argv.includes('c++-header'))
							fs.grantExecutable(fs.captureFileVersion(path));
					});
			}
			return {
				pid,
				stdin: new WritableStream({
					write: (bytes) => {
						writes.push(bytes.slice());
					}
				}),
				stdout: new ReadableStream({
					start(controller) {
						controller.close();
					}
				}),
				stderr: new ReadableStream({
					start(controller) {
						if (name === 'clang')
							for (const chunk of stderr)
								controller.enqueue(new TextEncoder().encode(chunk));
						controller.close();
					}
				}),
				exited: Promise.resolve({ reason: 'exited', code })
			} as unknown as ContainerProcess;
		}
	);
	const profile = {
		container: { spawn, fs } as unknown as Container,
		prepareCommand: vi.fn(async (_invocation: unknown, _signal: AbortSignal) => {}),
		...(layered
			? {
					sysrootProfile,
					prepareClang: vi.fn(async (profile: 'c' | 'full') => [
						...(profile === 'c'
							? [
									'--sysroot=/usr/share/wasm-sysroot-c',
									'-resource-dir=/usr/share/wasm-sysroot-c/lib/clang/22'
								]
							: []),
						...clangSimdDriverArgs(
							profile === 'c'
								? '/usr/share/wasm-sysroot-c'
								: '/usr/share/wasm-sysroot'
						)
					])
				}
			: {})
	};
	const adapter = new WebsiteRuntimeAdapter({
		runtimeAssets: '/wasm-idle/',
		emit: vi.fn(),
		createBinding: vi.fn()
	});
	adapter.attach(profile.container);
	const progress = { set: vi.fn(), report: vi.fn() };
	const emit = vi.fn();
	const stored = new Map<string, Uint8Array>();
	const headerCache = {
		read: vi.fn(async (key: string) => stored.get(key)?.slice()),
		write: vi.fn(async (key: string, bytes: Uint8Array) => {
			stored.set(key, bytes.slice());
			return true;
		}),
		remove: vi.fn(async (key: string) => {
			stored.delete(key);
		})
	};
	const runtime = new WebsiteClangRuntime(profile, adapter, emit, { headerCache });
	const published = new Map<string, { path: string; content: string }[]>();
	const prepare = (
		code: string,
		options: SandboxExecutionOptions = {},
		language = 'CPP',
		signal = new AbortController().signal,
		requestId = 1
	) => {
		const files = [
			...(options.workspaceFiles ?? []),
			{
				path: options.activePath ?? (language === 'C' ? 'main.c' : 'main.cpp'),
				content: code
			}
		];
		adapter.syncWorkspace(language, files, published.get(language));
		published.set(language, files);
		return runtime.prepare(language, code, [], options, signal, progress, requestId);
	};
	const run = (code: string, options: SandboxExecutionOptions = {}, language = 'CPP') =>
		runtime.run(
			language,
			code,
			[],
			{ stdin: '', ...options },
			new AbortController().signal,
			progress,
			2
		);
	return {
		runtime,
		headerCache,
		stored,
		prepare,
		run,
		spawn,
		profile,
		progress,
		codes,
		fs,
		emit,
		hooks,
		writes,
		adapter
	};
}

const source = '// PCH probe\n#include <bits/stdc++.h>\nint main() {}';

function completionGate() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

async function liveStdinFixture(
	program: (
		io: ReturnType<typeof createLiveIo>,
		request: Parameters<LiveCommandAdapter['start']>[0]
	) => Promise<{ code: number }>,
	maxInputBytes = 1024
) {
	const adapter: LiveCommandAdapter = {
		id: 'stdin-test',
		filesystem: 'live',
		async start(request) {
			const io = createLiveIo(
				request.fs as unknown as Parameters<typeof createLiveIo>[0],
				request.limits,
				4,
				() => {}
			);
			return {
				stdin: io.stdin,
				stdout: io.stdout,
				stderr: io.stderr,
				async dispose() {
					io.dispose();
				},
				async run() {
					if (request.invocation.command !== 'clang') return await program(io, request);
					const args = request.invocation.args,
						path = args[args.indexOf('-o') + 1];
					request.fs.writeFile(path, Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
					request.fs.grantExecutable(request.fs.captureFileVersion(path));
					return { code: 0 };
				}
			};
		}
	};
	const container = createContainer({
		adapters: [adapter],
		commands: { clang: { adapter: adapter.id, bytes: new Uint8Array() } },
		artifactAdapter: adapter.id,
		maxInputBytes
	});
	const files = new WebsiteRuntimeAdapter({
		runtimeAssets: '/',
		emit: vi.fn(),
		createBinding: vi.fn()
	});
	files.attach(container);
	const emit = vi.fn();
	const runtime = new WebsiteClangRuntime(
		{ container, prepareCommand: async () => {} },
		files,
		emit
	);
	const code = 'int main() { return 0; }';
	await runtime.prepare('C', code, [], {}, new AbortController().signal, undefined, 1);
	return {
		container,
		runtime,
		emit,
		run: (options: SandboxExecutionOptions = {}, signal = new AbortController().signal) =>
			runtime.run('C', code, [], options, signal, undefined, 2),
		async dispose() {
			await runtime.dispose();
			await container.dispose();
		}
	};
}

describe('container Clang automatic output ownership', () => {
	it.each(['C', 'CPP'])(
		'keeps %s Run outputs out of the editable project and preserves user Wasm files',
		async (language) => {
			const f = fixture();
			const code = 'int main(void) { return 0; }';
			const existing = [
				{
					path: 'program.wasm',
					content: Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 0, 2, 1, 112)
				},
				{
					path: 'input.wasm',
					content: Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 0, 2, 1, 105)
				},
				{
					path: language === 'C' ? 'main.c' : 'main.cpp',
					content: new TextEncoder().encode(code)
				}
			];
			f.adapter.syncWorkspace(language, existing);
			expect(
				await f.runtime.prepare(
					language,
					code,
					[],
					{},
					new AbortController().signal,
					f.progress,
					1
				)
			).toBe(true);
			expect(await f.run(code, {}, language)).toBe(true);
			expect(f.adapter.readWorkspace(language)).toEqual(expect.arrayContaining(existing));
			expect(f.adapter.readWorkspaceDelta(language).files).toHaveLength(existing.length);
			const compile = f.spawn.mock.calls.find(([command]) => command === 'clang')!;
			const artifact = compile[1].at(-1)!;
			expect(artifact).not.toMatch(new RegExp(`^/workspace/${language}/`));
			expect(compile[2]).toMatchObject({ cwd: `/workspace/${language}` });
			expect(f.spawn.mock.calls.find(([command]) => command === 'wasm-run')![1][0]).toBe(
				artifact
			);
			await f.runtime.dispose();
			expect(f.adapter.readWorkspace(language)).toEqual(expect.arrayContaining(existing));
		}
	);

	it('allocates exclusively without adopting an existing user file or directory', async () => {
		const f = fixture();
		const ids = [
			'00000000-0000-4000-8000-000000000001',
			'00000000-0000-4000-8000-000000000002',
			'00000000-0000-4000-8000-000000000003'
		] as const;
		const paths = ids.map((id) => `/workspace/.wasm-idle-run-${id}`);
		const kept = Uint8Array.of(1, 2, 3);
		f.fs.mkdir(paths[0]);
		f.fs.writeFile(`${paths[0]}/notes`, kept);
		f.fs.writeFile(paths[1], kept);
		const uuid = vi.spyOn(crypto, 'randomUUID');
		for (const id of ids) uuid.mockReturnValueOnce(id);
		try {
			expect(await f.prepare('int main() {}')).toBe(true);
			expect(f.spawn.mock.calls[0][1].at(-1)).toBe(`${paths[2]}/CPP.wasm`);
			await f.runtime.dispose();
			expect(f.fs.readFile(`${paths[0]}/notes`)).toEqual(kept);
			expect(f.fs.readFile(paths[1])).toEqual(kept);
			expect(() => f.fs.lstat(paths[2])).toThrow();
		} finally {
			uuid.mockRestore();
		}
	});

	it('keeps the owned final output and source cwd when user flags request another output', async () => {
		const f = fixture();
		const compileArgs = ['-o', 'user.wasm', '-MMD', '-MF', 'dependencies.d'];
		expect(
			await f.prepare('int main() {}', {
				compileArgs,
				workspaceFiles: [{ path: 'user.wasm', content: 'retained' }]
			})
		).toBe(true);
		const [, argv, options] = f.spawn.mock.calls[0];
		expect(argv).toEqual(expect.arrayContaining(compileArgs));
		expect(argv.slice(-2)).toEqual([
			'-o',
			expect.stringMatching(/^\/workspace\/\.wasm-idle-run-[a-f0-9-]+\/CPP\.wasm$/)
		]);
		expect(options).toMatchObject({ cwd: '/workspace/CPP' });
		expect(new TextDecoder().decode(f.fs.readFile('/workspace/CPP/user.wasm'))).toBe(
			'retained'
		);
		await f.runtime.dispose();
	});

	it('removes only unchanged owned outputs and preserves extra or edited files on disposal', async () => {
		const f = fixture();
		await f.prepare('int main() {}', {}, 'C');
		const c = f.spawn.mock.calls[0][1].at(-1)!;
		await f.prepare('int main() {}', {}, 'CPP');
		const cpp = f.spawn.mock.calls[1][1].at(-1)!;
		const directory = c.slice(0, c.lastIndexOf('/'));
		expect(cpp).toBe(`${directory}/CPP.wasm`);
		const edited = Uint8Array.of(7, 8);
		f.fs.writeFile(c, edited);
		f.fs.writeFile(`${directory}/notes.txt`, edited);
		await f.runtime.dispose();
		expect(f.fs.readFile(c)).toEqual(edited);
		expect(f.fs.readFile(`${directory}/notes.txt`)).toEqual(edited);
		expect(() => f.fs.lstat(cpp)).toThrow();
	});

	it('does not clean outputs while cancelled compiler admission is still settling', async () => {
		const f = fixture();
		await f.prepare('int main() {}', {}, 'C');
		const artifact = f.spawn.mock.calls[0][1].at(-1)!;
		const started = completionGate(),
			finish = completionGate();
		f.hooks.compile = async (signal) => {
			started.resolve();
			await finish.promise;
			signal?.throwIfAborted();
		};
		const compiling = f.prepare('int main() {}', {}, 'CPP');
		const failed = expect(compiling).rejects.toMatchObject({ name: 'AbortError' });
		await started.promise;
		await f.runtime.dispose();
		expect(f.fs.stat(artifact).size).toBeGreaterThan(0);
		finish.resolve();
		await failed;
	});
});

describe('container Clang stdin completion', () => {
	it.each([
		{ consumed: 0, queued: false, code: 0 },
		{ consumed: 1, queued: false, code: 0 },
		{ consumed: 0, queued: true, code: 0 },
		{ consumed: 1, queued: true, code: 0 },
		{ consumed: 1, queued: false, code: 7 }
	])('waits for exit and both output streams after early stdin close: %j', async (test) => {
		const closed = completionGate(),
			finish = completionGate(),
			input = 'input larger than the bounded pipe';
		const f = await liveStdinFixture(async (io) => {
			if (test.consumed)
				await io.dispatch(Operation.Stdin, [test.consumed], new Uint8Array());
			await io.dispatch(Operation.StdioClose, [0], new Uint8Array());
			closed.resolve();
			await finish.promise;
			await io.dispatch(Operation.Stdout, [1], new TextEncoder().encode('done'));
			await io.dispatch(Operation.Stdout, [2], new TextEncoder().encode('warn'));
			return { code: test.code };
		});
		try {
			if (test.queued) {
				await f.runtime.write('C', input);
				await f.runtime.eof('C');
			}
			const result = f.run(test.queued ? {} : { stdin: input });
			let settled = false;
			void result.then(
				() => {
					settled = true;
				},
				() => {
					settled = true;
				}
			);
			await closed.promise;
			await new Promise<void>((resolve) => setImmediate(resolve));
			expect(settled).toBe(false);
			finish.resolve();
			await expect(result).resolves.toBe(test.code === 0);
			expect(f.emit.mock.calls.map(([event]) => event.data)).toEqual(['done', 'warn']);
			expect((await f.container.inspect()).processes).toEqual([]);
		} finally {
			finish.resolve();
			await f.dispose();
		}
	});
	it.each(['stop', 'signal'])(
		'preserves %s cancellation while stdin is blocked',
		async (cancel) => {
			const started = completionGate();
			const f = await liveStdinFixture(async (_io, request) => {
				started.resolve();
				await new Promise<void>((resolve) =>
					request.signal.addEventListener('abort', () => resolve(), { once: true })
				);
				return { code: 0 };
			});
			try {
				const signal = new AbortController();
				const result = f.run(
					{ stdin: 'input larger than the bounded pipe' },
					signal.signal
				);
				const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
				await started.promise;
				if (cancel === 'stop') await f.runtime.stop('C');
				else signal.abort();
				await rejected;
				expect((await f.container.inspect()).processes).toEqual([]);
			} finally {
				await f.dispose();
			}
		}
	);
	it('retires the process and preserves unexpected stdin failures', async () => {
		let signal: AbortSignal | undefined;
		const f = await liveStdinFixture(async (_io, request) => {
			signal = request.signal;
			await new Promise<void>((resolve) =>
				request.signal.addEventListener('abort', () => resolve(), { once: true })
			);
			return { code: 0 };
		}, 8);
		try {
			await expect(f.run({ stdin: 'input exceeds its quota' })).rejects.toMatchObject({
				code: 'RESOURCE_LIMIT'
			});
			expect(signal?.aborted).toBe(true);
			expect((await f.container.inspect()).processes).toEqual([]);
		} finally {
			await f.dispose();
		}
	});
});

describe('website container Clang compilation', () => {
	it.each(['main.cpp', 'helper.c'])(
		'compiles helper.c as C with the %s tab active in a C++ project',
		async (activePath) => {
			const f = fixture();
			const workspaceFiles = ['main.cpp', 'helper.c']
				.filter((path) => path !== activePath)
				.map((path) => ({ path, content: '' }));
			expect(await f.prepare('', { activePath, workspaceFiles }, 'CPP')).toBe(true);
			const commands = f.spawn.mock.calls.map(([, argv]) => argv);
			expect(commands).toHaveLength(2);
			const [compile, link] = commands;
			expect(compile).toEqual(expect.arrayContaining(['-x', 'c', '-c', 'helper.c']));
			expect(link).toEqual(
				expect.arrayContaining(['--driver-mode=g++', 'main.cpp', compile.at(-1)])
			);
		}
	);

	it('keeps the selected C++ language for a standalone .c input', async () => {
		const f = fixture();
		const workspaceFiles = [{ path: 'value.h', content: '' }];
		expect(
			await f.prepare('int main() {}', { activePath: 'only.c', workspaceFiles }, 'CPP')
		).toBe(true);
		const commands = f.spawn.mock.calls.map(([, argv]) => argv);
		expect(commands).toHaveLength(1);
		expect(commands[0]).toEqual(expect.arrayContaining(['--driver-mode=g++', 'only.c']));
	});

	it.each([
		{ activePath: 'main.cpp', language: 'CPP' },
		{ activePath: 'helper.c', language: 'C' },
		{ activePath: 'helper.c', language: 'CPP' }
	])('keeps an explicit C++ input in its -x scope when running $activePath', async (test) => {
		const f = fixture();
		const compileArgs = ['-x', 'c++', 'helper.c', '-x', 'none'];
		const workspaceFiles = ['helper.c', 'plain.c', 'upper.C']
			.filter((path) => path !== test.activePath)
			.map((path) => ({
				path,
				content: ''
			}));
		expect(
			await f.prepare(
				'int main() {}',
				{ activePath: test.activePath, workspaceFiles, compileArgs },
				test.language
			)
		).toBe(true);
		const [c, link] = f.spawn.mock.calls.map(([, args]) => args);
		expect(f.spawn.mock.calls).toHaveLength(2);
		expect(c).toContain('plain.c');
		expect(link).toEqual(expect.arrayContaining(['upper.C', '--driver-mode=g++', c.at(-1)]));
		const start = link.indexOf('helper.c');
		expect(link.slice(start - 2, start + 3)).toEqual(compileArgs);
		expect(link.filter((arg) => arg === 'helper.c')).toHaveLength(1);
	});

	it('links consecutive forced C inputs as objects even when their extensions differ', async () => {
		const f = fixture();
		const workspaceFiles = ['force.cpp', 'plain.inc'].map((path) => ({ path, content: '' }));
		const compileArgs = ['-xc', 'force.cpp', 'plain.inc', '-xnone'];
		expect(
			await f.prepare('int main() {}', {
				activePath: 'main.cpp',
				workspaceFiles,
				compileArgs
			})
		).toBe(true);
		expect(f.spawn.mock.calls).toHaveLength(3);
		const [first, second, link] = f.spawn.mock.calls.map(([, args]) => args);
		expect(first).toContain('force.cpp');
		expect(second).toContain('plain.inc');
		const start = link.indexOf(first.at(-1)!);
		expect(link.slice(start - 2, start + 3)).toEqual([
			'-x',
			'none',
			first.at(-1),
			second.at(-1),
			'-xnone'
		]);
	});

	it('links workspace sources in path order, preserving a manually named input and skipping data', async () => {
		const f = fixture();
		const options = {
			activePath: 'main.cpp',
			workspaceFiles: [
				{ path: 'z/file.cc', content: '' },
				{ path: 'a/file.cpp', content: '' },
				{ path: 'h.hpp', content: '' },
				{ path: 'data.bin', content: '' }
			],
			compileArgs: ['-I', 'a/file.cpp', './z/file.cc']
		};
		expect(await f.prepare('int main() {}', options)).toBe(true);
		const argv = f.spawn.mock.calls[0][1];
		expect(argv).toContain('a/file.cpp');
		expect(argv.filter((arg) => arg === 'a/file.cpp')).toHaveLength(2);
		expect(argv.indexOf('main.cpp')).toBeGreaterThan(argv.lastIndexOf('a/file.cpp'));
		expect(argv).toContain('./z/file.cc');
		expect(argv).not.toContain('z/file.cc');
		expect(argv).not.toContain('h.hpp');
		expect(argv).not.toContain('data.bin');
	});
	it('compiles a C translation unit as C in a mixed C/C++ project and removes intermediate files', async () => {
		const f = fixture([], true);
		const options = {
			activePath: 'main.c',
			workspaceFiles: [{ path: 'helper.cpp', content: 'int helper() { return 42; }' }],
			cVersion: 'C23',
			cppVersion: 'CPP17'
		};
		expect(await f.prepare('int main(void) { return 0; }', options, 'C')).toBe(true);
		expect(f.profile.prepareClang).toHaveBeenCalledWith('full', expect.any(AbortSignal));
		const [c, link] = f.spawn.mock.calls.map((call) => call[1]);
		expect(c).toEqual(expect.arrayContaining(['-c', 'main.c', '-std=gnu23']));
		expect(c).not.toContain('-D_LIBCPP_REMOVE_TRANSITIVE_INCLUDES');
		expect(link).toContain('-D_LIBCPP_REMOVE_TRANSITIVE_INCLUDES');
		expect(link).toEqual(
			expect.arrayContaining(['helper.cpp', '--driver-mode=g++', '-std=gnu++17'])
		);
		const object = c[c.indexOf('-o') + 1];
		expect(link).toContain(object);
		expect(() => f.fs.stat(object)).toThrow();
		expect(await f.run('int main(void) { return 0; }', options, 'C')).toBe(true);
		expect(f.spawn.mock.calls.filter(([command]) => command === 'clang')).toHaveLength(2);
	});
	it('preserves input roles, per-language standards and private object cleanup after a link error', async () => {
		const f = fixture([], true);
		const options = {
			activePath: 'main.cpp',
			workspaceFiles: [{ path: 'library.c', content: 'int number(void) { return 1; }' }],
			compileArgs: [
				'./library.c',
				'-I',
				'dir with spaces',
				'-std=c17',
				'-std=c++17',
				'-Werror'
			]
		};
		f.codes.push(0, 1);
		expect(await f.prepare('int main() {}', options)).toBe(false);
		const [c, link] = f.spawn.mock.calls.map((call) => call[1]);
		expect(c).toEqual(
			expect.arrayContaining(['library.c', '-std=c17', '-Werror', 'dir with spaces'])
		);
		expect(c).not.toContain('-std=c++17');
		expect(c).not.toContain('./library.c');
		const object = c[c.indexOf('-o') + 1];
		expect(link.filter((arg) => arg === object)).toHaveLength(1);
		expect(link).not.toContain('./library.c');
		expect(link).not.toContain('-std=c17');
		expect(link).toEqual(
			expect.arrayContaining(['main.cpp', '-std=c++17', '-Werror', 'dir with spaces'])
		);
		expect(() => f.fs.stat(object)).toThrow();
	});
	it('rebuilds a cached multi-source program after editing a sibling', async () => {
		const f = fixture();
		const options = (value: number) => ({
			activePath: 'main.cpp',
			workspaceFiles: [{ path: 'helper.cpp', content: `int helper(){return ${value};}` }]
		});
		const code = 'int helper(); int main(){return helper();}';
		await f.prepare(code, options(1));
		await f.prepare(code, options(1));
		expect(f.spawn).toHaveBeenCalledTimes(1);
		await f.prepare(code, options(2));
		expect(f.spawn).toHaveBeenCalledTimes(2);
		expect(f.spawn.mock.calls[1][1]).toContain('helper.cpp');
	});
	it.each(['C', 'CPP'])(
		'forwards the shared SIMD profile to %s compilation before user overrides',
		async (language) => {
			const { prepare, spawn } = fixture([], true);
			await prepare(
				'#include <immintrin.h>\nint main() {}',
				{ compileArgs: ['-mno-simd128'] },
				language
			);
			const args = spawn.mock.calls[0][1];
			for (const flag of clangSimdDriverArgs('/usr/share/wasm-sysroot'))
				expect(args).toContain(flag);
			expect(args.indexOf('-msimd128')).toBeLessThan(args.indexOf('-mno-simd128'));
		}
	);
	it.each([
		['main.cpp', [], '-std=gnu++20'],
		['main.C', [], '-std=gnu++20'],
		['main.c', ['-x', 'c++'], '-std=gnu++20'],
		['main.c', ['-xc++'], '-std=gnu++20'],
		['main.cpp', ['-x', 'c'], '-std=gnu11'],
		['main.cpp', ['-x', 'none'], '-std=gnu++20'],
		['main.c', ['-x', 'none'], '-std=gnu11'],
		['main.c', ['-I', '-xc++'], '-std=gnu11'],
		['main.c', ['-include', '@header.h'], '-std=gnu11'],
		['main.c', ['@flags.rsp'], undefined]
	] as const)(
		'uses the effective source mode for C-selected %s with %j',
		async (activePath, flags, expected) => {
			const f = fixture();
			await f.prepare('int main() {}', { activePath, compileArgs: [...flags] }, 'C');
			const standards = f.spawn.mock.calls[0][1].filter((arg) => arg.startsWith('-std='));
			expect(standards).toEqual(expected ? [expected] : []);
			expect(f.spawn.mock.calls[0][1].includes('-D_LIBCPP_REMOVE_TRANSITIVE_INCLUDES')).toBe(
				expected === '-std=gnu++20'
			);
			if (expected === '-std=gnu11')
				expect(f.spawn.mock.calls[0][1]).not.toContain('--driver-mode=g++');
		}
	);
	it.each([
		{ compileArgs: ['-nostdinc'], builtinHeaders: false },
		{ compileArgs: ['-nobuiltininc'], builtinHeaders: false },
		{ compileArgs: ['-nostdinc++'], builtinHeaders: true },
		{ compileArgs: ['-nostdlibinc'], builtinHeaders: true },
		{ compileArgs: ['--sysroot=/workspace/custom'], builtinHeaders: true },
		{ compileArgs: ['-I', '-nostdinc'], builtinHeaders: true },
		{ compileArgs: ['-include', '-nobuiltininc'], builtinHeaders: true }
	])(
		'preserves driver header and library search policy for $compileArgs',
		async ({ compileArgs, builtinHeaders }) => {
			const f = fixture([], true);
			await f.prepare('int main() {}', { compileArgs }, 'CPP');
			const args = f.spawn.mock.calls[0][1];
			expect(args).toEqual(expect.arrayContaining(compileArgs));
			expect(
				args.flatMap((arg, index) => (arg === '-isystem' ? [args[index + 1]] : []))
			).toEqual(builtinHeaders ? ['/usr/share/wasm-sysroot/include/wasm-idle/simd'] : []);
			expect(args).toContain('-msimd128');
			expect(args).toContain('-D__AVX2__=1');
			expect(args).toContain(
				'/usr/share/wasm-sysroot/include/wasm-idle/simd/__wasm_idle_simd_target.h'
			);
			expect(args.some((arg) => arg.startsWith('-L') || arg.startsWith('-B'))).toBe(false);
		}
	);
	it.each([
		['C', { cVersion: 'C23' }, '-std=gnu23'],
		['CPP', { cppVersion: 'CPP98' }, '-std=gnu++98']
	] as const)(
		'passes %s compiler flags separately from quoted program argv',
		async (language, standard, expected) => {
			const f = fixture();
			const code = 'int main(void) { return 0; }';
			const options = {
				...standard,
				compileArgs: ['-O2', '-Wall', '-Iheaders with spaces', '-DVALUE=42'],
				programArgs: ['hello world', '']
			};
			expect(await f.prepare(code, options, language)).toBe(true);
			const compilerArgs = f.spawn.mock.calls[0][1];
			expect(compilerArgs).toContain('--target=wasm32-wasip1');
			expect(compilerArgs).toContain(expected);
			expect(compilerArgs).toEqual(expect.arrayContaining(options.compileArgs));
			expect(compilerArgs).not.toContain('hello world');
			expect(compilerArgs.indexOf('-O2')).toBeGreaterThan(compilerArgs.indexOf(expected));
			expect(await f.run(code, options, language)).toBe(true);
			expect(f.spawn.mock.calls[1][1]).toEqual([compilerArgs.at(-1), 'hello world', '']);
		}
	);
	it('uses the explicitly selected C delivery profile for stock C and preserves compiler arguments', async () => {
		const { prepare, profile, spawn } = fixture([], true);
		expect(await prepare('int main(void) { return 0; }', { activePath: 'main.c' }, 'C')).toBe(
			true
		);
		expect(profile.prepareClang).toHaveBeenCalledWith('c', expect.any(AbortSignal));
		expect(profile.prepareCommand).not.toHaveBeenCalled();
		expect(spawn.mock.calls[0][1]).toContain('--sysroot=/usr/share/wasm-sysroot-c');
		expect(
			spawn.mock.calls[0][1].flatMap((arg, index, args) =>
				arg === '-isystem' ? [args[index + 1]] : []
			)
		).toEqual(['/usr/share/wasm-sysroot-c/include/wasm-idle/simd']);
		expect(
			spawn.mock.calls[0][1].some((arg) => arg.startsWith('-L') || arg.startsWith('-B'))
		).toBe(false);
		expect(spawn.mock.calls[0][1]).toContain(
			'-resource-dir=/usr/share/wasm-sysroot-c/lib/clang/22'
		);
		expect(spawn.mock.calls[0][1]).toContain('-lc-printscan-long-double');
	});
	it('keeps the complete sysroot by default even when the profile supports layered preparation', async () => {
		const { prepare, profile, spawn } = fixture([], true, 'full');
		await prepare('int main(void) { return 0; }', { activePath: 'main.c' }, 'C');
		expect(profile.prepareClang).toHaveBeenCalledWith('full', expect.any(AbortSignal));
		expect(spawn.mock.calls[0][1]).not.toContain('--sysroot=/usr/share/wasm-sysroot-c');
	});
	it.each<[string, SandboxExecutionOptions]>([
		['CPP', { activePath: 'main.cpp' }],
		['C', { activePath: 'main.c', compileArgs: ['-Icustom'] }],
		['C', { activePath: 'main.c', compileArgs: ['@flags.rsp'] }],
		['C', { activePath: 'main.c', env: { C_INCLUDE_PATH: '/custom' } }],
		['C', { activePath: 'main.C' }],
		['C', { activePath: 'main.cpp' }]
	])('retains the full tree for %s %j', async (language, options) => {
		const { prepare, profile, spawn } = fixture([], true);
		await prepare('int main() {}', options, language);
		expect(profile.prepareClang).toHaveBeenCalledWith('full', expect.any(AbortSignal));
		expect(spawn.mock.calls[0][1]).not.toContain('--sysroot=/usr/share/wasm-sysroot-c');
	});
	it('preserves compiler colors in terminal output and extracts plain editor diagnostics across chunks', async () => {
		const chunks = [
			'\x1b[1m/workspace/CPP/main.cpp:2:3: \x1b[',
			'0m\x1b[0;1;31merror: \x1b[0m\x1b[1mexpected expression\x1b[0m\n'
		];
		const { prepare, spawn, codes, emit } = fixture(chunks);
		codes.push(1);
		expect(await prepare('int main() { invalid }')).toBe(false);
		expect(spawn.mock.calls[0][1]).toContain('-fcolor-diagnostics');
		expect(spawn.mock.calls[0][1]).not.toContain('-fno-color-diagnostics');
		const events = emit.mock.calls.map(([event]) => event);
		expect(
			events
				.filter((event) => event.name === 'output')
				.map((event) => event.data)
				.join('')
		).toBe(chunks.join(''));
		expect(events.filter((event) => event.name === 'diagnostic')).toEqual([
			{
				language: 'CPP',
				name: 'diagnostic',
				requestId: 1,
				data: {
					fileName: '/workspace/main.cpp',
					lineNumber: 2,
					columnNumber: 3,
					severity: 'error',
					message: 'expected expression'
				}
			}
		]);
	});

	it('cancels pending toolchain preparation before starting a compiler', async () => {
		const { runtime, prepare, spawn, profile } = fixture();
		let release!: () => void;
		const pending = new Promise<void>((resolve) => {
			release = resolve;
		});
		let signal!: AbortSignal;
		profile.prepareCommand.mockImplementationOnce(async (_invocation, value) => {
			signal = value;
			await pending;
		});
		const preparation = prepare('int main() {}');
		const cancelled = expect(preparation).rejects.toMatchObject({ name: 'AbortError' });
		await runtime.stop('CPP');
		const abortedWhenStopped = signal.aborted;
		release();
		await cancelled;
		expect(abortedWhenStopped).toBe(true);
		expect(spawn).not.toHaveBeenCalled();
	});
	it.each(['prepare', 'run'] as const)(
		'terminates a %s command admitted while its spawn was being cancelled',
		async (phase) => {
			const { runtime, prepare, spawn } = fixture();
			if (phase === 'run') await prepare('int main() {}');
			spawn.mockClear();
			let release!: (process: ContainerProcess) => void;
			spawn.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						release = resolve;
					})
			);
			const command =
				phase === 'prepare'
					? prepare('int main() {}')
					: runtime.run(
							'CPP',
							'int main() {}',
							[],
							{},
							new AbortController().signal,
							undefined,
							1
						);
			const cancelled = expect(command).rejects.toMatchObject({ name: 'AbortError' });
			await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
			await runtime.stop('CPP');
			const terminate = vi.fn(async () => {});
			release({
				stdin: new WritableStream(),
				stdout: new ReadableStream({
					start(controller) {
						controller.close();
					}
				}),
				stderr: new ReadableStream({
					start(controller) {
						controller.close();
					}
				}),
				exited: Promise.resolve({ reason: 'exited', code: 0 }),
				terminate
			} as unknown as ContainerProcess);
			await cancelled;
			expect(terminate).toHaveBeenCalledOnce();
		}
	);
	it('applies language-changing response files before the input and links C++ safely', async () => {
		const { prepare, spawn } = fixture();
		await prepare('int main() {}', { activePath: 'main.c', compileArgs: ['@flags.rsp'] }, 'C');
		const argv = spawn.mock.calls[0][1];
		expect(argv).toContain('--driver-mode=g++');
		expect(argv.indexOf('@flags.rsp')).toBeLessThan(argv.indexOf('main.c'));
		expect(argv.slice(argv.indexOf('-x'), argv.indexOf('-x') + 2)).toEqual(['-x', 'c']);
		expect(argv).toContain('-fno-exceptions');
		expect(argv.indexOf('-lc-printscan-long-double')).toBeGreaterThan(argv.indexOf('main.c'));
	});
	it('builds and reuses a real header only with the same standard', async () => {
		const { prepare, spawn, progress, runtime } = fixture();
		expect(await prepare(source)).toBe(true);
		// The header is planned, not built, so the first Run never waits for it.
		expect(spawn).toHaveBeenCalledTimes(1);
		await runtime.buildPendingHeader();
		expect(spawn.mock.calls[1][1]).toContain('c++-header');
		expect(spawn.mock.calls[1][1]).toContain('-c');
		expect(spawn.mock.calls[1][1]).toContain('-fno-pch-timestamp');
		expect(spawn.mock.calls[1][1]).not.toContain('-lc-printscan-long-double');
		expect(await prepare(source.replace('main()', 'main(int, char**)'))).toBe(true);
		expect(spawn.mock.calls[2][1]).toContain('-include-pch');
		expect(progress.set).toHaveBeenCalledExactlyOnceWith(
			95,
			'Compiled with precompiled <bits/stdc++.h>'
		);
		await prepare(source, { cppVersion: 'CPP23' });
		expect(spawn.mock.calls[3][1]).not.toContain('-include-pch');
		await runtime.buildPendingHeader();
		expect(spawn.mock.calls[4][1]).toContain('c++-header');
	});
	it.each([
		{ compileArgs: ['-Icustom'] },
		{ env: { CPLUS_INCLUDE_PATH: '/custom' } },
		{ workspaceFiles: [{ path: 'vector', content: 'custom header' }] },
		{ workspaceFiles: [{ path: 'bits/stdc++.h', content: 'custom header' }] }
	])('does not cache headers with changed lookup inputs: %j', async (options) => {
		const { prepare, spawn } = fixture();
		await prepare(source, options);
		expect(spawn).toHaveBeenCalledTimes(1);
	});
	it('retries a rejected cached header textually without claiming a cache hit', async () => {
		const { prepare, spawn, progress, codes, runtime } = fixture([
			'fatal error: PCH file was built from a different branch\n'
		]);
		await prepare(source);
		await runtime.buildPendingHeader();
		codes.push(1, 0, 0);
		expect(await prepare(source + '\n')).toBe(true);
		expect(spawn.mock.calls[2][1]).toContain('-include-pch');
		expect(spawn.mock.calls[3][1]).not.toContain('-include-pch');
		expect(progress.set).not.toHaveBeenCalled();
	});
	it('clears its bounded temporary header on disposal', async () => {
		const { prepare, runtime, fs } = fixture();
		await prepare(source);
		await runtime.buildPendingHeader();
		expect(fs.readdir('/tmp')).toHaveLength(1);
		await runtime.dispose();
		expect(fs.readdir('/tmp')).toHaveLength(0);
	});

	it.each(['C', 'CPP'])(
		'reuses unchanged %s through repeated UI prepare and run with new input and program args',
		async (language) => {
			const f = fixture(),
				code = 'int main() {}';
			expect(await f.prepare(code, {}, language)).toBe(true);
			expect(await f.run(code, { stdin: 'first', programArgs: ['one'] }, language)).toBe(
				true
			);
			expect(await f.prepare(code, { stdin: 'second', programArgs: ['two'] }, language)).toBe(
				true
			);
			expect(await f.run(code, { stdin: 'second', programArgs: ['two'] }, language)).toBe(
				true
			);
			expect(f.spawn.mock.calls.filter(([name]) => name === 'clang')).toHaveLength(1);
			expect(f.profile.prepareCommand).toHaveBeenCalledTimes(1);
			expect(
				f.spawn.mock.calls.filter(([name]) => name === 'wasm-run').map(([, args]) => args)
			).toEqual([
				[f.spawn.mock.calls[0][1].at(-1), 'one'],
				[f.spawn.mock.calls[0][1].at(-1), 'two']
			]);
			expect(f.writes.map((bytes) => new TextDecoder().decode(bytes))).toEqual([
				'first',
				'second'
			]);
		}
	);
	it('replays complete compile output and diagnostics with the new preparation request id', async () => {
		const f = fixture(['/workspace/C/main.c:1:2: warning: example\n']);
		await f.prepare('int main() {}', {}, 'C');
		f.emit.mockClear();
		await f.prepare('int main() {}', {}, 'C', new AbortController().signal, 42);
		expect(f.spawn).toHaveBeenCalledTimes(1);
		expect(f.emit.mock.calls.map(([event]) => [event.name, event.requestId])).toEqual([
			['output', 42],
			['diagnostic', 42]
		]);
	});
	it('checks cache validity after progress callbacks before replaying old compiler events', async () => {
		const messages = ['/workspace/C/main.c:1:2: warning: old warning\n'],
			f = fixture(messages),
			code = 'int main() {}';
		await f.prepare(code, {}, 'C');
		f.emit.mockClear();
		messages.splice(0, messages.length, '/workspace/C/main.c:1:2: warning: fresh warning\n');
		f.progress.report.mockImplementation((event) => {
			if (event.label === 'Reusing the compiled program')
				f.fs.writeFile('/workspace/C/changed.h', new TextEncoder().encode('changed'));
		});
		expect(await f.prepare(code, {}, 'C', new AbortController().signal, 42)).toBe(true);
		expect(f.spawn).toHaveBeenCalledTimes(2);
		expect(
			f.emit.mock.calls.map(([event]) => [event.name, event.data, event.requestId])
		).toEqual([
			['output', messages[0], 42],
			['diagnostic', expect.objectContaining({ message: 'fresh warning' }), 42]
		]);
	});
	it('holds cached diagnostics until every output callback has preserved the compiled inputs', async () => {
		const messages = [
				'/workspace/C/main.c:1:2: warning: old first warning\n',
				'/workspace/C/main.c:2:3: warning: old second warning\n'
			],
			f = fixture(messages),
			code = 'int main() {}';
		await f.prepare(code, {}, 'C');
		f.emit.mockClear();
		let outputs = 0;
		f.emit.mockImplementation((event) => {
			if (event.name === 'output' && ++outputs === 2) {
				f.fs.writeFile('/workspace/C/changed.h', new TextEncoder().encode('changed'));
				messages.splice(
					0,
					messages.length,
					'/workspace/C/main.c:1:2: warning: fresh warning\n'
				);
			}
		});
		expect(await f.prepare(code, {}, 'C', new AbortController().signal, 42)).toBe(true);
		expect(f.spawn).toHaveBeenCalledTimes(2);
		expect(
			f.emit.mock.calls.map(([event]) => event).filter((event) => event.name === 'diagnostic')
		).toEqual([
			expect.objectContaining({
				requestId: 42,
				data: expect.objectContaining({ message: 'fresh warning' })
			})
		]);
	});
	it('rebuilds after an editor source change or an unchanged editor buffer with a newer shell source', async () => {
		const f = fixture();
		await f.prepare('int main() {}', {}, 'C');
		await f.prepare('int main() {return 1;}', {}, 'C');
		f.fs.writeFile('/workspace/C/main.c', new TextEncoder().encode('int main() {return 2;}'));
		await f.prepare('int main() {return 1;}', {}, 'C');
		expect(f.spawn).toHaveBeenCalledTimes(3);
		expect(new TextDecoder().decode(f.fs.readFile('/workspace/C/main.c'))).toContain(
			'return 2'
		);
	});
	it.each(['edit', 'appearance', 'deletion'])(
		'invalidates header %s, including negative include dependencies',
		async (change) => {
			const f = fixture(),
				path = '/workspace/C/optional.h';
			if (change !== 'appearance') f.fs.mkdir('/workspace/C', { recursive: true });
			if (change !== 'appearance')
				f.fs.writeFile(path, new TextEncoder().encode('#define VALUE 1'));
			await f.prepare('int main() {}', {}, 'C');
			if (change === 'deletion') f.fs.unlink(path);
			else f.fs.writeFile(path, new TextEncoder().encode('#define VALUE 2'));
			await f.prepare('int main() {}', {}, 'C');
			expect(f.spawn).toHaveBeenCalledTimes(2);
		}
	);
	it.each(['replace', 'unlink', 'rename', 'timestamp'])(
		'rebuilds after artifact %s',
		async (change) => {
			const f = fixture();
			await f.prepare('int main() {}', {}, 'C');
			const artifact = f.spawn.mock.calls[0][1].at(-1)!;
			if (change === 'replace') f.fs.writeFile(artifact, f.fs.readFile(artifact));
			else if (change === 'unlink') f.fs.unlink(artifact);
			else if (change === 'rename') f.fs.rename(artifact, `${artifact}.old`);
			else f.fs.setTimes(artifact, { mtimeMs: 1 });
			await f.prepare('int main() {}', {}, 'C');
			expect(f.spawn).toHaveBeenCalledTimes(2);
		}
	);
	it('rebuilds when compiler environment, standard, or response-file contents change', async () => {
		const f = fixture(),
			code = 'int main() {}';
		await f.prepare(code, {}, 'C');
		await f.prepare(code, { env: { CPATH: '/tmp' } }, 'C');
		await f.prepare(code, { cVersion: 'c17' }, 'C');
		f.fs.writeFile('/workspace/C/flags.rsp', new TextEncoder().encode('-O1'));
		await f.prepare(code, { compileArgs: ['@flags.rsp'] }, 'C');
		f.fs.writeFile('/workspace/C/flags.rsp', new TextEncoder().encode('-O2'));
		await f.prepare(code, { compileArgs: ['@flags.rsp'] }, 'C');
		expect(f.spawn).toHaveBeenCalledTimes(5);
	});
	it('does not repeat opaque compiler-side effects from a cache, but runs the immediately prepared artifact once', async () => {
		const f = fixture(),
			code = 'int main() {}',
			options = { compileArgs: ['@flags.rsp'] };
		await f.prepare(code, options, 'C');
		await f.run(code, options, 'C');
		await f.prepare(code, options, 'C');
		expect(f.spawn.mock.calls.filter(([name]) => name === 'clang')).toHaveLength(2);
	});
	it('rejects cache admission after a concurrent transient header mutation, even when bytes are restored', async () => {
		const f = fixture(),
			code = 'int main() {}';
		await f.prepare(code, {}, 'C');
		f.fs.writeFile('/workspace/C/header.h', new TextEncoder().encode('original'));
		f.hooks.compile = () => {
			f.fs.writeFile('/workspace/C/header.h', new TextEncoder().encode('transient'));
			f.fs.writeFile('/workspace/C/header.h', new TextEncoder().encode('original'));
		};
		await f.prepare(code, {}, 'C');
		delete f.hooks.compile;
		await f.run(code, {}, 'C');
		await f.prepare(code, {}, 'C');
		expect(f.spawn.mock.calls.filter(([name]) => name === 'clang')).toHaveLength(3);
	});
	it('keeps observing input mutations between compiler completion and PCH progress callbacks', async () => {
		const f = fixture();
		await f.prepare(source);
		await f.runtime.buildPendingHeader();
		f.progress.set.mockImplementation(() => {
			f.fs.writeFile(
				'/workspace/CPP/late.h',
				new TextEncoder().encode('changed after compilation')
			);
		});
		await f.prepare(`${source}\n`);
		f.progress.set.mockReset();
		await f.prepare(`${source}\n`);
		expect(f.spawn).toHaveBeenCalledTimes(4);
	});
	it('does not revive a successful artifact after a failed rebuild or cancellation', async () => {
		const f = fixture(),
			code = 'int main() {}';
		await f.prepare(code, {}, 'C');
		f.codes.push(1);
		expect(await f.prepare(`${code}\n`, {}, 'C')).toBe(false);
		await f.prepare(code, {}, 'C');
		const controller = new AbortController();
		f.hooks.compile = () => {
			controller.abort();
		};
		await expect(f.prepare(`${code}\n`, {}, 'C', controller.signal)).rejects.toThrow();
		delete f.hooks.compile;
		await f.prepare(code, {}, 'C');
		expect(f.spawn).toHaveBeenCalledTimes(5);
	});
	it('does not reuse an artifact after cancellation reenters a cached preparation', async () => {
		const f = fixture(),
			code = 'int main() {}';
		await f.prepare(code, {}, 'C');
		const controller = new AbortController();
		f.progress.report.mockImplementation(() => {
			controller.abort();
		});
		await expect(f.prepare(code, {}, 'C', controller.signal)).rejects.toThrow();
		f.progress.report.mockReset();
		await f.prepare(code, {}, 'C');
		expect(f.spawn).toHaveBeenCalledTimes(2);
	});
	it('bypasses reuse when complete diagnostics exceed the retention budget', async () => {
		const f = fixture(['가'.repeat(22 * 1024)]),
			code = 'int main() {}';
		await f.prepare(code, {}, 'C');
		await f.prepare(code, {}, 'C');
		expect(f.spawn).toHaveBeenCalledTimes(2);
	});
	it('never republishes a prepared executable after disposal', async () => {
		const f = fixture(),
			code = 'int main() {}';
		await f.prepare(code, {}, 'C');
		await f.runtime.dispose();
		await expect(f.prepare(code, {}, 'C')).rejects.toThrow(/disposed/);
		await expect(f.run(code, {}, 'C')).rejects.toThrow(/disposed/);
		expect(f.spawn).toHaveBeenCalledTimes(1);
	});
	it('bypasses optional cache admission if the observer budget is exhausted', async () => {
		const f = fixture(),
			observers = Array.from({ length: 64 }, () => f.fs.observeMutations());
		try {
			await f.prepare('int main() {}', {}, 'C');
			await f.run('int main() {}', {}, 'C');
			await f.prepare('int main() {}', {}, 'C');
			expect(f.spawn.mock.calls.filter(([name]) => name === 'clang')).toHaveLength(2);
		} finally {
			observers.forEach((observer) => observer.dispose());
		}
	});
	it('keys effective compiler flags and ignores redundant legacy args overridden by compileArgs', async () => {
		const f = fixture(),
			code = 'int main() {}';
		await f.prepare(code, { compileArgs: [] }, 'C');
		await f.runtime.prepare(
			'C',
			code,
			['unused'],
			{ compileArgs: [] },
			new AbortController().signal,
			f.progress,
			4
		);
		expect(f.spawn).toHaveBeenCalledTimes(1);
	});
});

describe('website clang prewarm', () => {
	it('prepares the toolchain and sysroot a default Run uses without compiling', async () => {
		const layered = fixture([], true);
		const signal = new AbortController().signal;
		await expect(layered.runtime.prewarm('C', signal)).resolves.toBe(true);
		await expect(layered.runtime.prewarm('CPP', signal)).resolves.toBe(true);
		expect(layered.profile.prepareClang!.mock.calls).toEqual([
			['c', signal],
			['full', signal]
		]);
		await expect(layered.runtime.prewarm('PYTHON3', signal)).resolves.toBe(false);
		expect(layered.spawn).not.toHaveBeenCalled();
		const full = fixture([], true, 'full');
		await full.runtime.prewarm('C', signal);
		expect(full.profile.prepareClang).toHaveBeenCalledWith('full', signal);
	});

	it('falls back to command preparation without creating workspace directories', async () => {
		const f = fixture();
		const generation = f.profile.container.fs.generation;
		await expect(f.runtime.prewarm('CPP', new AbortController().signal)).resolves.toBe(true);
		expect(f.profile.prepareCommand).toHaveBeenCalledWith(
			expect.objectContaining({ path: '/usr/local/bin/clang', cwd: '/workspace' }),
			expect.any(AbortSignal)
		);
		expect(f.profile.container.fs.generation).toBe(generation);
		const cancelled = new AbortController();
		cancelled.abort();
		await expect(f.runtime.prewarm('CPP', cancelled.signal)).rejects.toMatchObject({
			name: 'AbortError'
		});
	});
});

describe('website clang header lifecycle', () => {
	it('builds the header after the program has run and keeps that program reusable', async () => {
		const f = fixture();
		expect(await f.run(source)).toBe(true);
		const clang = () => f.spawn.mock.calls.filter(([name]) => name === 'clang');
		await vi.waitFor(() => expect(clang().at(-1)?.[1]).toContain('c++-header'));
		await f.runtime.buildPendingHeader();
		expect(clang()).toHaveLength(2);
		// The header build's own /tmp write does not invalidate the compiled program.
		expect(await f.run(source)).toBe(true);
		expect(clang()).toHaveLength(2);
		expect(await f.prepare(`${source}\n`)).toBe(true);
		expect(clang().at(-1)?.[1]).toContain('-include-pch');
	});

	it('makes a compile started during the build wait for it and use the header', async () => {
		const f = fixture();
		await f.prepare(source);
		let release!: () => void;
		f.hooks.compile = () => new Promise<void>((resolve) => (release = resolve));
		const building = f.runtime.buildPendingHeader();
		await vi.waitFor(() => expect(release).toBeTypeOf('function'));
		const compiling = f.prepare(`${source}\n`);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(f.spawn).toHaveBeenCalledTimes(2);
		delete f.hooks.compile;
		release();
		await building;
		expect(await compiling).toBe(true);
		expect(f.spawn.mock.calls[2][1]).toContain('-include-pch');
	});

	it('restores a persisted header after reload without building it again', async () => {
		const identity = vi.fn(() => '["clang","lld","sysroot"]');
		const first = fixture();
		Object.assign(first.profile, { toolchainIdentity: identity });
		await first.prepare(source);
		await first.runtime.buildPendingHeader();
		expect(first.headerCache.write).toHaveBeenCalledOnce();
		const [key, bytes] = first.headerCache.write.mock.calls[0]!;
		expect(JSON.parse(key)[0]).toBe('container-stdcpp-pch-v1');
		const reloaded = fixture();
		Object.assign(reloaded.profile, { toolchainIdentity: identity });
		reloaded.stored.set(key, bytes);
		expect(await reloaded.prepare(source)).toBe(true);
		expect(reloaded.spawn).toHaveBeenCalledOnce();
		expect(reloaded.spawn.mock.calls[0][1]).toContain('-include-pch');
		await reloaded.runtime.buildPendingHeader();
		expect(reloaded.spawn).toHaveBeenCalledOnce();
		// Another compiler or sysroot never reads that entry.
		const other = fixture();
		Object.assign(other.profile, { toolchainIdentity: () => '["other","lld","sysroot"]' });
		other.stored.set(key, bytes);
		await other.prepare(source);
		expect(other.spawn.mock.calls[0][1]).not.toContain('-include-pch');
	});

	it('keeps the header and shows errors once when the source itself fails', async () => {
		const f = fixture(['main.cpp:3:1: error: expected expression\n']);
		await f.prepare(source);
		await f.runtime.buildPendingHeader();
		f.emit.mockClear();
		f.codes.push(1);
		expect(await f.prepare(`${source}\nint x = ;`)).toBe(false);
		expect(f.spawn).toHaveBeenCalledTimes(3);
		expect(f.spawn.mock.calls[2][1]).toContain('-include-pch');
		const outputs = f.emit.mock.calls.filter(([event]) => event.name === 'output');
		expect(outputs).toHaveLength(1);
		expect(await f.prepare(`${source}\nint y;`)).toBe(true);
		expect(f.spawn.mock.calls[3][1]).toContain('-include-pch');
	});
});
