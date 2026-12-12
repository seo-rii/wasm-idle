import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserExecutionImportContext } from '../src/browser-execution.js';

const wasiCtorCalls: Array<{
	args: string[];
	envEntries: string[];
	fds: unknown[];
	options: Record<string, unknown>;
}> = [];
const wasiStart = vi.fn((..._args: unknown[]) => 0);

vi.mock('@bjorn3/browser_wasi_shim', () => {
	class Directory {
		contents: Map<string, unknown>;

		constructor(contents = new Map<string, unknown>()) {
			this.contents = contents;
		}
	}

	class Fd {}

	class File {
		bytes: Uint8Array;

		constructor(bytes: Uint8Array) {
			this.bytes = bytes;
		}
	}

	class PreopenDirectory {
		dir: Directory;
		path: string;
		contents: Map<string, unknown>;

		constructor(path: string, contents: Map<string, unknown>) {
			this.path = path;
			this.contents = contents;
			this.dir = new Directory(contents);
		}
	}

	class WASI {
		wasiImport = {};

		constructor(
			args: string[],
			envEntries: string[],
			fds: unknown[],
			options: Record<string, unknown>
		) {
			wasiCtorCalls.push({ args, envEntries, fds, options });
		}

		start(instance: unknown) {
			return wasiStart(instance);
		}
	}

	class Filestat {
		constructor(..._args: unknown[]) {}
	}

	class Fdstat {
		fs_rights_base = 0n;

		constructor(..._args: unknown[]) {}
	}

	return {
		Directory,
		Fd,
		File,
		Inode: {
			issue_ino: (() => {
				let next = 1;
				return () => next++;
			})()
		},
		PreopenDirectory,
		WASI,
		wasi: {
			ERRNO_SUCCESS: 0,
			FILETYPE_CHARACTER_DEVICE: 2,
			RIGHTS_FD_READ: 1,
			RIGHTS_FD_WRITE: 2,
			Filestat,
			Fdstat
		}
	};
});

afterEach(() => {
	wasiCtorCalls.length = 0;
	wasiStart.mockReset();
	vi.restoreAllMocks();
	vi.resetModules();
});

describe('browser execution', () => {
	it('streams without retaining strings and charges both streams before decoding', async () => {
		const { createBrowserWasiHost } = await import('../src/browser-execution.js');
		const output: string[] = [];
		const host = createBrowserWasiHost({
			captureOutput: false,
			maxOutputBytes: 4,
			stdout: (text) => output.push(text)
		});
		const bytes = new TextEncoder().encode('한');
		host.stdout.fd_write(bytes.subarray(0, 1));
		host.stdout.fd_write(bytes.subarray(1));
		expect(output.join('')).toBe('한');
		expect(host.stdout.getText()).toBe('');
		expect(() => host.stderr.fd_write(bytes)).toThrow(
			expect.objectContaining({ code: 'output-limit', limit: 4, actual: 6 })
		);
	});

	it('preserves an initial U+FEFF across output chunks', async () => {
		const { createBrowserWasiHost } = await import('../src/browser-execution.js');
		const host = createBrowserWasiHost();
		for (const fd of [host.stdout, host.stderr]) {
			fd.fd_write(Uint8Array.of(0xef, 0xbb));
			fd.fd_write(Uint8Array.of(0xbf, 0x58));
			expect(fd.getText()).toBe('\uFEFFX');
		}
	});

	it('uses the requested program name when building a WASI host', async () => {
		const { createBrowserWasiHost } = await import('../src/browser-execution.js');

		const host = createBrowserWasiHost({
			programName: 'probe.wasm',
			args: ['--flag']
		});

		expect(host.args).toEqual(['probe.wasm', '--flag']);
		expect(host.envEntries).toEqual(['PWD=/']);
	});

	it('uses artifact fileName as argv0 and skips recompiling a precompiled module', async () => {
		const { executeBrowserClangArtifact } = await import('../src/browser-execution.js');
		const wasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
		const precompiledModule = await WebAssembly.compile(wasmBytes);
		const compileSpy = vi.spyOn(WebAssembly, 'compile');
		const instantiated = {
			exports: {
				memory: new WebAssembly.Memory({ initial: 1 }),
				_start: () => {}
			}
		} as unknown as WebAssembly.Instance;
		const instantiateSpy = vi.spyOn(WebAssembly, 'instantiate').mockResolvedValue(instantiated);
		wasiStart.mockReturnValue(0);
		let importContext: BrowserExecutionImportContext | undefined;

		const result = await executeBrowserClangArtifact(
			{
				bytes: wasmBytes,
				wasm: precompiledModule,
				target: 'wasm32-wasi',
				format: 'wasi-core-wasm',
				fileName: 'hello.wasm'
			},
			{
				extraImports: (context) => {
					importContext = context;
					return {
						env: {
							host_probe: () => (context.instance.current === instantiated ? 7 : 0)
						}
					};
				}
			}
		);

		expect(compileSpy).not.toHaveBeenCalled();
		expect(instantiateSpy).toHaveBeenCalledWith(
			precompiledModule,
			expect.objectContaining({
				env: expect.objectContaining({
					host_probe: expect.any(Function)
				}),
				wasi_unstable: expect.any(Object),
				wasi_snapshot_preview1: expect.any(Object)
			})
		);
		expect(importContext).toBeDefined();
		const context = importContext as BrowserExecutionImportContext;
		expect(context.host.args).toEqual(['hello.wasm']);
		expect(context.module).toBe(precompiledModule);
		expect(context.instance.current).toBe(instantiated);
		expect(wasiCtorCalls[0]?.args).toEqual(['hello.wasm']);
		expect(result).toMatchObject({
			exitCode: 0,
			stdout: '',
			stderr: ''
		});
	});
});

it('does not request interactive input for a zero-length read', async () => {
	const { createBrowserWasiHost } = await import('../src/browser-execution.js');
	const stdin = vi.fn(() => 'abc');
	const [input] = createBrowserWasiHost({ stdin }).fds;
	expect(input.fd_read(0).data).toHaveLength(0);
	expect(stdin).not.toHaveBeenCalled();
	expect(input.fd_read(1).data).toEqual(Uint8Array.of(97));
	expect(stdin).toHaveBeenCalledOnce();
});
