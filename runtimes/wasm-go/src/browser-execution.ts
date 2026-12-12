import { createWasiClockPoll, wasiStringImports } from '@wasm-idle/core/wasi-host';
import {
	Directory,
	Fd,
	Inode,
	OpenFile,
	PreopenDirectory,
	WASI,
	WASIProcExit,
	wasi
} from '@bjorn3/browser_wasi_shim';

import { resolveVersionedAssetUrl } from './asset-url.js';
import { fetchRuntimeAssetBytes } from './runtime-asset.js';
import {
	loadRuntimeManifest,
	normalizeRuntimeManifest,
	resolveTargetManifest
} from './runtime-manifest.js';
import type {
	BrowserGoArtifact,
	BrowserGoSourceFile,
	NormalizedRuntimeManifest,
	RuntimeManifestV1
} from './types.js';
import { CaptureFd, toStandaloneBytes, writeGuestFile } from './wasi-guest.js';
import { assertGoInstanceMemoryLimit, capGoWasmMemory } from './wasm-memory.js';

export interface BrowserExecutionResult {
	exitCode: number | null;
	stdout: string;
	stderr: string;
}

type InputChunk = string | Uint8Array | ArrayBuffer | null;

export const supportsGoMessageStdin = true;

export interface BrowserExecutionOptions {
	args?: string[];
	env?: Record<string, string>;
	stdin?: () => InputChunk | Promise<InputChunk>;
	stdout?: (chunk: string) => void;
	stderr?: (chunk: string) => void;
	files?: Array<
		BrowserGoSourceFile | { path: string; contents: string | Uint8Array | ArrayBuffer }
	>;
	manifest?: RuntimeManifestV1 | NormalizedRuntimeManifest;
	runtimeManifestUrl?: string | URL;
	runtimeBaseUrl?: string | URL;
	fetchImpl?: typeof fetch;
	signal?: AbortSignal;
	assetTimeoutMs?: number;
	maxAssetBytes?: number;
	maxWasmMemoryBytes?: number;
	runTimeoutMs?: number;
}

export interface BrowserWasiHost {
	args: string[];
	envEntries: string[];
	fds: Fd[];
	rootDirectory: Directory;
	stdout: CaptureFd;
	stderr: CaptureFd;
}

const DEFAULT_RUNTIME_MANIFEST_URL = new URL('./runtime/runtime-manifest.v1.json', import.meta.url);
const DEFAULT_RUNTIME_BASE_URL = new URL('./runtime/', import.meta.url);
const DEFAULT_MAX_WASM_MEMORY_BYTES = 512 * 1024 * 1024;
const DEFAULT_RUN_TIMEOUT_MS = 30_000;

function throwIfAborted(signal?: AbortSignal) {
	if (signal?.aborted) {
		throw signal.reason ?? new DOMException('Go execution aborted', 'AbortError');
	}
}

function positiveLimit(value: number | undefined, fallback: number, label: string) {
	const resolved = value ?? fallback;
	if (!Number.isSafeInteger(resolved) || resolved <= 0) {
		throw new Error(`${label} must be a positive safe integer`);
	}
	return resolved;
}

function runWithDeadline<T>(operation: Promise<T>, timeoutMs: number, signal?: AbortSignal) {
	return new Promise<T>((resolve, reject) => {
		let settled = false;
		const finish = (callback: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener('abort', abort);
			callback();
		};
		const abort = () =>
			finish(() =>
				reject(signal?.reason ?? new DOMException('Go execution aborted', 'AbortError'))
			);
		const timer = setTimeout(
			() =>
				finish(() =>
					reject(
						new DOMException(
							`Go execution timed out after ${timeoutMs} ms`,
							'TimeoutError'
						)
					)
				),
			timeoutMs
		);
		signal?.addEventListener('abort', abort, { once: true });
		if (signal?.aborted) abort();
		operation.then(
			(value) => finish(() => resolve(value)),
			(error) => finish(() => reject(error))
		);
	});
}

function createRuntimeFetch(): typeof fetch {
	return (async (input: string | URL, init?: RequestInit) => {
		const url = new URL(input.toString());
		if (url.protocol !== 'file:') {
			return fetch(url, init);
		}
		if (init?.signal?.aborted) throw init.signal.reason;
		const [{ readFile }, { fileURLToPath }] = await Promise.all([
			import('node:fs/promises'),
			import('node:url')
		]);
		try {
			return new Response(await readFile(fileURLToPath(url)));
		} catch (error) {
			const code =
				error && typeof error === 'object' && 'code' in error
					? (error as { code?: string }).code
					: '';
			return new Response(null, {
				status: code === 'ENOENT' ? 404 : 500
			});
		}
	}) as typeof fetch;
}

class BufferedExecutionInput {
	private bytes = new Uint8Array(0);
	private offset = 0;
	private eof = false;

	constructor(private readonly readInput: BrowserExecutionOptions['stdin']) {}

	private accept(chunk: InputChunk) {
		if (chunk === null) this.eof = true;
		else {
			if (
				typeof chunk !== 'string' &&
				!(chunk instanceof Uint8Array) &&
				!(chunk instanceof ArrayBuffer)
			)
				throw new TypeError('Invalid Go stdin chunk');
			this.bytes = toStandaloneBytes(chunk);
			this.offset = 0;
		}
	}

	ready(): void | Promise<void> {
		while (!this.eof && this.offset === this.bytes.length) {
			const chunk = this.readInput ? this.readInput() : null;
			if (chunk != null && typeof chunk === 'object' && 'then' in chunk)
				return Promise.resolve(chunk).then((value) => {
					this.accept(value);
					return this.ready();
				});
			this.accept(chunk);
		}
	}

	take(size: number) {
		const bytes = this.bytes.subarray(this.offset, this.offset + size);
		this.offset += bytes.length;
		return bytes;
	}

	read(size: number) {
		const ready = size ? this.ready() : undefined;
		return ready ? ready.then(() => this.take(size)) : this.take(size);
	}
}

class StdinFd extends Fd {
	ino = Inode.issue_ino();
	readonly source: BufferedExecutionInput;
	preparedRead = false;

	constructor(source: BufferedExecutionInput) {
		super();
		this.source = source;
	}

	fd_filestat_get() {
		return {
			ret: wasi.ERRNO_SUCCESS,
			filestat: new wasi.Filestat(this.ino, wasi.FILETYPE_CHARACTER_DEVICE, 0n)
		};
	}

	fd_fdstat_get() {
		const fdstat = new wasi.Fdstat(wasi.FILETYPE_CHARACTER_DEVICE, 0);
		fdstat.fs_rights_base = BigInt(wasi.RIGHTS_FD_READ);
		return {
			ret: wasi.ERRNO_SUCCESS,
			fdstat
		};
	}

	fd_read(size: number) {
		const data = this.preparedRead ? this.source.take(size) : this.source.read(size);
		if (data instanceof Promise) {
			void data.catch(() => {});
			throw new Error('Asynchronous Go WASI stdin requires WebAssembly JSPI.');
		}
		return { ret: wasi.ERRNO_SUCCESS, data };
	}
}

export function createBrowserWasiHost(options: BrowserExecutionOptions = {}): BrowserWasiHost {
	const rootDirectory = new Directory(new Map());
	for (const file of options.files || []) {
		writeGuestFile(rootDirectory, file.path, file.contents);
	}
	const stdin = new BufferedExecutionInput(options.stdin);
	const stdout = new CaptureFd(options.stdout);
	const stderr = new CaptureFd(options.stderr);
	const env = new Map<string, string>([['PWD', '/']]);
	for (const [key, value] of Object.entries(options.env || {})) {
		env.set(key, value);
	}
	return {
		args: ['main.wasm', ...(options.args || [])],
		envEntries: Array.from(env.entries()).map(([key, value]) => `${key}=${value}`),
		rootDirectory,
		stdout,
		stderr,
		fds: [
			new StdinFd(stdin),
			stdout,
			stderr,
			new PreopenDirectory('/tmp', new Map()),
			new PreopenDirectory('/', rootDirectory.contents)
		]
	};
}

export async function executeBrowserGoArtifact(
	artifact: BrowserGoArtifact,
	options: BrowserExecutionOptions = {}
): Promise<BrowserExecutionResult> {
	throwIfAborted(options.signal);
	const maxWasmMemoryBytes = positiveLimit(
		options.maxWasmMemoryBytes,
		DEFAULT_MAX_WASM_MEMORY_BYTES,
		'maxWasmMemoryBytes'
	);
	const runTimeoutMs = positiveLimit(
		options.runTimeoutMs,
		DEFAULT_RUN_TIMEOUT_MS,
		'runTimeoutMs'
	);
	if (artifact.target === 'js/wasm' && artifact.format === 'js-wasm') {
		const fetchImpl = options.fetchImpl || createRuntimeFetch();
		const runtimeManifestUrl = options.runtimeManifestUrl || DEFAULT_RUNTIME_MANIFEST_URL;
		const derivedRuntimeBaseUrl = new URL('./', runtimeManifestUrl.toString());
		derivedRuntimeBaseUrl.search = new URL(runtimeManifestUrl.toString()).search;
		const runtimeBaseUrl = options.runtimeBaseUrl || derivedRuntimeBaseUrl;
		const stdin = new BufferedExecutionInput(options.stdin);
		const manifest = options.manifest
			? normalizeRuntimeManifest(options.manifest)
			: await loadRuntimeManifest(runtimeManifestUrl, fetchImpl, undefined, options);
		const target = resolveTargetManifest(manifest, artifact.target);
		if (target.execution.kind !== 'js-wasm-exec' || !target.execution.wasmExecJs) {
			throw new Error(
				`wasm-go target ${artifact.target} is not configured for wasm_exec.js execution.`
			);
		}
		const wasmExecSource = new TextDecoder().decode(
			toStandaloneBytes(
				await fetchRuntimeAssetBytes(
					resolveVersionedAssetUrl(runtimeBaseUrl, target.execution.wasmExecJs),
					'wasm_exec.js',
					fetchImpl,
					true,
					undefined,
					options
				)
			)
		);

		const out = new CaptureFd(options.stdout);
		const err = new CaptureFd(options.stderr);
		const previousGo = (globalThis as Record<string, unknown>).Go;
		const previousFs = (globalThis as Record<string, unknown>).fs;
		const enosys = () => {
			const error = new Error('not implemented');
			(error as Error & { code?: string }).code = 'ENOSYS';
			return error;
		};
		let retired = false;
		const fsShim = {
			...(previousFs && typeof previousFs === 'object'
				? (previousFs as Record<string, unknown>)
				: {}),
			constants:
				previousFs &&
				typeof previousFs === 'object' &&
				'constants' in previousFs &&
				(previousFs as { constants?: unknown }).constants
					? (previousFs as { constants: Record<string, number> }).constants
					: {
							O_WRONLY: -1,
							O_RDWR: -1,
							O_CREAT: -1,
							O_TRUNC: -1,
							O_APPEND: -1,
							O_EXCL: -1,
							O_DIRECTORY: -1
						},
			writeSync(fd: number, buf: Uint8Array) {
				(fd === 2 ? err : out).fd_write(buf);
				return buf.length;
			},
			write(
				fd: number,
				buf: Uint8Array,
				offset: number,
				length: number,
				position: number | null,
				callback: (error: Error | null, written?: number) => void
			) {
				if (offset !== 0 || position !== null) {
					callback(new Error('unsupported fs.write signature'));
					return;
				}
				callback(null, this.writeSync(fd, buf.subarray(0, length)));
			},
			chmod(_path: string, _mode: number, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			chown(
				_path: string,
				_uid: number,
				_gid: number,
				callback: (error: Error | null) => void
			) {
				callback(enosys());
			},
			close(_fd: number, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			fchmod(_fd: number, _mode: number, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			fchown(
				_fd: number,
				_uid: number,
				_gid: number,
				callback: (error: Error | null) => void
			) {
				callback(enosys());
			},
			fstat(_fd: number, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			fsync(_fd: number, callback: (error: Error | null) => void) {
				callback(null);
			},
			ftruncate(_fd: number, _length: number, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			lchown(
				_path: string,
				_uid: number,
				_gid: number,
				callback: (error: Error | null) => void
			) {
				callback(enosys());
			},
			link(_path: string, _link: string, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			lstat(_path: string, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			mkdir(_path: string, _perm: number, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			open(
				_path: string,
				_flags: number,
				_mode: number,
				callback: (error: Error | null) => void
			) {
				callback(enosys());
			},
			read(
				fd: number,
				buffer: Uint8Array,
				offset: number,
				length: number,
				position: number | null,
				callback: (error: Error | null, bytesRead?: number) => void
			) {
				if (fd !== 0) {
					callback(enosys());
					return;
				}
				if (
					position !== null ||
					offset < 0 ||
					length < 0 ||
					offset > buffer.length ||
					offset + length > buffer.length
				) {
					callback(new Error('unsupported fs.read signature'));
					return;
				}
				const copy = (bytes: Uint8Array) => {
					if (retired) return;
					buffer.set(bytes, offset);
					callback(null, bytes.byteLength);
				};
				const bytes = stdin.read(length);
				if (bytes instanceof Promise)
					void bytes.then(copy, (error) => {
						if (!retired)
							callback(error instanceof Error ? error : new Error(String(error)));
					});
				else copy(bytes);
			},
			readdir(_path: string, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			readlink(_path: string, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			rename(_from: string, _to: string, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			rmdir(_path: string, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			stat(_path: string, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			symlink(_path: string, _link: string, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			truncate(_path: string, _length: number, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			unlink(_path: string, callback: (error: Error | null) => void) {
				callback(enosys());
			},
			utimes(
				_path: string,
				_atime: number,
				_mtime: number,
				callback: (error: Error | null) => void
			) {
				callback(enosys());
			}
		};
		let exitCode = 0;
		try {
			(globalThis as Record<string, unknown>).fs = fsShim;
			delete (globalThis as Record<string, unknown>).Go;
			Function(wasmExecSource)();
			const GoRuntime = (globalThis as Record<string, unknown>).Go;
			if (typeof GoRuntime !== 'function') {
				throw new Error('wasm_exec.js did not register a Go runtime constructor');
			}
			const go = new (
				GoRuntime as new () => {
					argv: string[];
					env: Record<string, string>;
					exit: (code: number) => void;
					importObject: WebAssembly.Imports;
					run: (instance: WebAssembly.Instance) => Promise<void>;
				}
			)();
			go.argv = ['main.wasm', ...(options.args || [])];
			go.env = { ...(options.env || {}) };
			go.exit = (code) => {
				exitCode = code;
			};
			throwIfAborted(options.signal);
			const instantiated = (await WebAssembly.instantiate(
				capGoWasmMemory(
					artifact.bytes instanceof Uint8Array
						? artifact.bytes
						: new Uint8Array(artifact.bytes),
					maxWasmMemoryBytes,
					'Go program'
				),
				go.importObject
			)) as WebAssembly.Instance | WebAssembly.WebAssemblyInstantiatedSource;
			const instance = (
				'instance' in instantiated ? instantiated.instance : instantiated
			) as WebAssembly.Instance;
			assertGoInstanceMemoryLimit(instance, maxWasmMemoryBytes, 'Go program');
			await runWithDeadline(go.run(instance), runTimeoutMs, options.signal);
			assertGoInstanceMemoryLimit(instance, maxWasmMemoryBytes, 'Go program');
		} finally {
			retired = true;
			if (previousGo === undefined) {
				delete (globalThis as Record<string, unknown>).Go;
			} else {
				(globalThis as Record<string, unknown>).Go = previousGo;
			}
			if (previousFs === undefined) {
				delete (globalThis as Record<string, unknown>).fs;
			} else {
				(globalThis as Record<string, unknown>).fs = previousFs;
			}
		}
		return {
			exitCode,
			stdout: out.getText(),
			stderr: err.getText()
		};
	}
	if (
		(artifact.target !== 'wasip1/wasm' &&
			artifact.target !== 'wasip2/wasm' &&
			artifact.target !== 'wasip3/wasm') ||
		artifact.format !== 'wasi-core-wasm'
	) {
		throw new Error(
			'wasm-go currently executes only wasi core-wasm or js/wasm artifacts in-process.'
		);
	}
	const host = createBrowserWasiHost(options);
	const wasiInstance = new WASI(host.args, host.envEntries, host.fds, { debug: false });
	const bytes =
		artifact.bytes instanceof Uint8Array
			? new Uint8Array(artifact.bytes)
			: new Uint8Array(artifact.bytes);
	throwIfAborted(options.signal);
	const cappedBytes = capGoWasmMemory(bytes, maxWasmMemoryBytes, 'Go program');
	const module = await WebAssembly.compile(cappedBytes.slice().buffer as ArrayBuffer);
	const wasm = WebAssembly as typeof WebAssembly & {
		Suspending?: new (fn: (...args: number[]) => unknown) => WebAssembly.ImportValue;
		promising?: (fn: () => unknown) => () => Promise<unknown>;
	};
	const stdin = host.fds[0] as StdinFd;
	const memory = () => wasiInstance.inst.exports.memory.buffer;
	Object.assign(
		wasiInstance.wasiImport,
		wasiStringImports(memory, wasiInstance.args, wasiInstance.env)
	);
	const imports = { ...wasiInstance.wasiImport } as WebAssembly.ModuleImports;
	const useJspi =
		(!!options.stdin ||
			WebAssembly.Module.imports(module).some((entry) => entry.name === 'poll_oneoff')) &&
		typeof wasm.Suspending === 'function' &&
		typeof wasm.promising === 'function';
	let retired = false;
	if (useJspi) {
		imports.poll_oneoff = new wasm.Suspending!(
			createWasiClockPoll(memory, wasiInstance.wasiImport.poll_oneoff, options.signal)
		);
		stdin.preparedRead = true;
		imports.fd_read = new wasm.Suspending!((fd, iovs, count, nread) => {
			const read = () => {
				if (retired) throw new Error('Go execution has ended');
				return wasiInstance.wasiImport.fd_read(fd, iovs, count, nread);
			};
			if (wasiInstance.fds[fd] !== stdin) return read();
			const view = new DataView(wasiInstance.inst.exports.memory.buffer);
			for (let i = 0; i < count >>> 0; i++) {
				if (view.getUint32((iovs >>> 0) + i * 8 + 4, true)) {
					const ready = stdin.source.ready();
					return ready ? ready.then(read) : read();
				}
			}
			return read();
		});
	}
	const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: imports });
	assertGoInstanceMemoryLimit(instance, maxWasmMemoryBytes, 'Go program');
	throwIfAborted(options.signal);
	const guest = instance as unknown as Parameters<WASI['start']>[0];
	let exitCode = 0;
	if (useJspi) {
		wasiInstance.inst = guest;
		try {
			await runWithDeadline(
				wasm.promising!(guest.exports._start)(),
				runTimeoutMs,
				options.signal
			);
		} catch (error) {
			if (!(error instanceof WASIProcExit)) throw error;
			exitCode = error.code;
		} finally {
			retired = true;
		}
	} else exitCode = wasiInstance.start(guest);
	assertGoInstanceMemoryLimit(instance, maxWasmMemoryBytes, 'Go program');
	throwIfAborted(options.signal);
	return {
		exitCode,
		stdout: host.stdout.getText(),
		stderr: host.stderr.getText()
	};
}
