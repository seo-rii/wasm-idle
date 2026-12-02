import {
	ConsoleStdout,
	Directory,
	File,
	Fd,
	PreopenDirectory,
	WASI,
	WASIProcExit,
	wasi
} from '@bjorn3/browser_wasi_shim';
import {
	resolveExecutionLimits,
	validateExecutionWorkspace,
	type WorkspaceFile
} from '@wasm-idle/core';
import { waitForBufferedStdin } from '$lib/playground/stdinBuffer';
import type { SandboxWorkspaceFile } from '$lib/playground/options';
import type { WasiInterpreterProfile } from '$lib/playground/wasiInterpreters';
import { fetchRuntimeAssetBytes } from './runtimeAssetFetch';
import { createBusyboxTextImports } from './busyboxTextImports';
import { limitWasmMemory } from '../wasmMemory.js';

declare var self: any;

function formatNumber(value: number | bigint): string {
	return Object.is(value, -0) ? '-0' : String(value);
}

function numericResult(value: unknown): string | undefined {
	if (typeof value === 'number' || typeof value === 'bigint') return formatNumber(value);
	if (
		Array.isArray(value) &&
		value.length &&
		value.every((item) => typeof item === 'number' || typeof item === 'bigint')
	) {
		return value.map(formatNumber).join(', ');
	}
	return undefined;
}

const encoder = new TextEncoder();
let interpreter: WasiInterpreterProfile | undefined;
let interpreterBytes: Uint8Array<ArrayBuffer> | undefined;

let stdinChunkWasm = new Uint8Array(0);
let stdinChunkOffsetWasm = 0;

class WasmStdin extends Fd {
	private initialStdin: string | null;
	private readonly hasInitialStdin: boolean;

	constructor(
		initialStdin: string | undefined,
		private readonly buffer: Int32Array | null,
		private readonly log: boolean
	) {
		super();
		this.initialStdin = typeof initialStdin === 'string' ? initialStdin : null;
		this.hasInitialStdin = typeof initialStdin === 'string';
	}

	fd_fdstat_get() {
		const fdstat = new wasi.Fdstat(wasi.FILETYPE_CHARACTER_DEVICE, 0);
		fdstat.fs_rights_base = BigInt(wasi.RIGHTS_FD_READ);
		fdstat.fs_rights_inherited = 0n;
		return { ret: wasi.ERRNO_SUCCESS, fdstat };
	}

	fd_filestat_get() {
		return {
			ret: wasi.ERRNO_SUCCESS,
			filestat: new wasi.Filestat(0n, wasi.FILETYPE_CHARACTER_DEVICE, 0n)
		};
	}

	fd_read(size: number) {
		// wasi-libc readv may put an empty vector before its actual read buffer.
		// An empty read must not consume a queued chunk or the terminal EOF marker.
		if (size === 0) return { ret: wasi.ERRNO_SUCCESS, data: new Uint8Array(0) };
		if (stdinChunkOffsetWasm >= stdinChunkWasm.length) {
			const nextChunk = this.readNextChunk();
			if (nextChunk === null) {
				stdinChunkWasm = new Uint8Array(0);
				stdinChunkOffsetWasm = 0;
				return {
					ret: wasi.ERRNO_SUCCESS,
					data: new Uint8Array(0)
				};
			}
			stdinChunkWasm = encoder.encode(nextChunk);
			stdinChunkOffsetWasm = 0;
		}

		const end = Math.min(stdinChunkOffsetWasm + size, stdinChunkWasm.length);
		const data = stdinChunkWasm.slice(stdinChunkOffsetWasm, end);
		stdinChunkOffsetWasm = end;
		return {
			ret: wasi.ERRNO_SUCCESS,
			data
		};
	}

	readByte() {
		if (stdinChunkOffsetWasm >= stdinChunkWasm.length) {
			const nextChunk = this.readNextChunk();
			if (nextChunk === null) {
				stdinChunkWasm = new Uint8Array(0);
				stdinChunkOffsetWasm = 0;
				return -1;
			}
			stdinChunkWasm = encoder.encode(nextChunk);
			stdinChunkOffsetWasm = 0;
		}
		return stdinChunkWasm[stdinChunkOffsetWasm++] ?? -1;
	}

	private readNextChunk() {
		if (this.hasInitialStdin) {
			const chunk = this.initialStdin;
			this.initialStdin = null;
			this.logRead(chunk);
			return chunk;
		}

		if (!this.buffer) {
			this.logRead(null);
			return null;
		}

		const chunk = waitForBufferedStdin(this.buffer, () => postMessage({ buffer: true }));
		this.logRead(chunk);
		return chunk;
	}

	private logRead(chunk: string | null) {
		if (!this.log) return;
		if (chunk === null) {
			console.log('[wasm-idle:wasm-stdin] read(bytes=0, eof=true)');
			return;
		}
		console.log(
			`[wasm-idle:wasm-stdin] read(bytes=${encoder.encode(chunk).byteLength}, text=${JSON.stringify(chunk)})`
		);
	}
}

function normalizeWorkspacePath(path: string) {
	return path
		.replace(/^\/+/, '')
		.split('/')
		.filter((part) => part && part !== '.' && part !== '..' && !part.includes('\0'))
		.join('/');
}

function sourceFromWorkspace(
	code: string,
	activePath: string,
	workspaceFiles: SandboxWorkspaceFile[]
) {
	const normalizedActivePath = normalizeWorkspacePath(activePath || 'main.wasm');
	const file = workspaceFiles.find(
		(entry) => normalizeWorkspacePath(entry.path) === normalizedActivePath
	);
	return file?.content || code;
}

function mountWorkspace(workspaceFiles: WorkspaceFile[]) {
	const root = new Directory(new Map());
	for (const file of workspaceFiles) {
		const parts = file.path.split('/');
		let directory = root;
		for (const part of parts.slice(0, -1)) {
			let child = directory.contents.get(part);
			if (!child) {
				child = new Directory(new Map());
				directory.contents.set(part, child);
			}
			if (!(child instanceof Directory))
				throw new Error(`Workspace file conflicts with directory: ${file.path}`);
			directory = child;
		}
		const name = parts.at(-1)!;
		if (directory.contents.has(name)) throw new Error(`Workspace path conflicts: ${file.path}`);
		const bytes =
			typeof file.content === 'string' ? encoder.encode(file.content) : file.content;
		directory.contents.set(name, new File(bytes, { readonly: true }));
	}
	return new PreopenDirectory('/', root.contents);
}

function decodeBase64(value: string) {
	const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
	const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
	const binary = atob(padded);
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function decodeHex(value: string) {
	const normalized = value.replace(/^0x/iu, '').replace(/\s+/gu, '');
	const bytes = new Uint8Array(normalized.length / 2);
	for (let index = 0; index < bytes.length; index += 1) {
		bytes[index] = Number.parseInt(normalized.slice(index * 2, index * 2 + 2), 16);
	}
	return bytes;
}

function decodeWasmBytes(source: string) {
	const withoutComments = source
		.split(/\r\n|[\r\n]/u)
		.filter((line) => !line.trimStart().startsWith('#'))
		.join('\n')
		.trim();
	const dataUrlMatch = /^data:[^,]*,\s*([\s\S]+)$/iu.exec(withoutComments);
	const prefixedBase64 = /^(?:base64|wasm):\s*([\s\S]+)$/iu.exec(withoutComments);
	const candidate = (dataUrlMatch?.[1] || prefixedBase64?.[1] || withoutComments).replace(
		/\s+/gu,
		''
	);
	let bytes: Uint8Array;
	try {
		bytes =
			!prefixedBase64 &&
			!dataUrlMatch &&
			/^(?:0x)?[0-9a-f]+$/iu.test(candidate) &&
			candidate.replace(/^0x/iu, '').length % 2 === 0
				? decodeHex(candidate)
				: decodeBase64(candidate);
	} catch {
		throw new Error('WASM source must decode to a WebAssembly binary');
	}
	if (
		bytes.length < 4 ||
		bytes[0] !== 0x00 ||
		bytes[1] !== 0x61 ||
		bytes[2] !== 0x73 ||
		bytes[3] !== 0x6d
	) {
		throw new Error('WASM source must decode to a WebAssembly binary');
	}
	return bytes;
}

self.onmessage = async (event: { data: any }) => {
	const {
		load,
		code,
		prepare,
		buffer,
		stdin,
		args = [],
		activePath = 'main.wasm',
		workspaceFiles = [],
		workspaceLimits,
		log
	} = event.data;
	try {
		if (load) {
			interpreter = undefined;
			interpreterBytes = undefined;
			if (event.data.interpreter) {
				const profile = event.data.interpreter as WasiInterpreterProfile;
				const maxAssetBytes = Math.min(
					event.data.maxAssetBytes ?? profile.bytes,
					profile.bytes
				);
				if (profile.bytes > maxAssetBytes) {
					throw new Error(
						`${profile.id} interpreter exceeds the ${maxAssetBytes} byte limit`
					);
				}
				const bytes = await fetchRuntimeAssetBytes({
					url: event.data.interpreterUrl,
					label: `${profile.id} interpreter`,
					expected: { sha256: profile.sha256, bytes: profile.bytes },
					maxAssetBytes,
					persistentCache: event.data.persistentCache,
					integrityContext: { runtimeId: profile.id }
				});
				const { evidence } = await limitWasmMemory(
					bytes,
					resolveExecutionLimits(
						event.data.maxWasmMemoryBytes === undefined
							? undefined
							: { maxWasmMemoryBytes: event.data.maxWasmMemoryBytes }
					).maxWasmMemoryBytes,
					{ runtimeLabel: profile.id }
				);
				interpreter = profile;
				interpreterBytes = bytes;
				postMessage({ load: true, initialMemoryBytes: evidence.initialBytes });
				return;
			}
			postMessage({ load: true });
			return;
		}

		const workspace = interpreter
			? validateExecutionWorkspace(code, workspaceFiles, activePath, workspaceLimits)
			: undefined;
		if (
			interpreter?.minSourceCharacters !== undefined &&
			encoder.encode(code.replace(/[\t\n\v\f\r ]/gu, '')).byteLength <
				interpreter.minSourceCharacters
		) {
			throw new Error(
				`${interpreter.id} source requires at least ${interpreter.minSourceCharacters} non-whitespace characters`
			);
		}
		if (
			interpreter?.maxSourceBytes !== undefined &&
			encoder.encode(code).byteLength > interpreter.maxSourceBytes
		) {
			throw new Error(
				`${interpreter.id} source exceeds ${interpreter.maxSourceBytes} UTF-8 bytes`
			);
		}
		if (
			interpreter?.maxSourcePathBytes !== undefined &&
			workspace?.activePath &&
			encoder.encode(workspace.activePath).byteLength > interpreter.maxSourcePathBytes
		) {
			throw new Error(
				`${interpreter.id} source path exceeds ${interpreter.maxSourcePathBytes} UTF-8 bytes`
			);
		}
		const source = sourceFromWorkspace(code, activePath, workspaceFiles);
		const bytes =
			interpreter && interpreterBytes
				? (
						await limitWasmMemory(
							interpreterBytes,
							resolveExecutionLimits(
								event.data.maxWasmMemoryBytes === undefined
									? undefined
									: { maxWasmMemoryBytes: event.data.maxWasmMemoryBytes }
							).maxWasmMemoryBytes,
							{ runtimeLabel: interpreter.id }
						)
					).bytes
				: decodeWasmBytes(source);
		const wasmBuffer = new ArrayBuffer(bytes.byteLength);
		new Uint8Array(wasmBuffer).set(bytes);
		if (prepare) {
			await WebAssembly.compile(wasmBuffer);
			postMessage({ results: true });
			return;
		}

		stdinChunkWasm = new Uint8Array(0);
		stdinChunkOffsetWasm = 0;
		const stdinReader = new WasmStdin(
			stdin,
			buffer ? new Int32Array(buffer) : null,
			Boolean(log)
		);
		const stdoutDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
		const stderrDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
		const stdout = new ConsoleStdout((chunk) => {
			const text = stdoutDecoder.decode(chunk, { stream: true });
			if (text) postMessage({ output: text });
		});
		const stderr = new ConsoleStdout((chunk) => {
			const text = stderrDecoder.decode(chunk, { stream: true });
			if (text) postMessage({ output: text });
		});
		const wasiRuntime = new WASI(
			interpreter && workspace
				? [
						interpreter.command,
						...interpreter.args,
						`${interpreter.sourcePathPrefix ?? '/'}${workspace.activePath}`,
						...(interpreter.forwardProgramArgs
							? [...(interpreter.programArgsPrefix ?? []), ...args]
							: [])
					]
				: args,
			['USER=wasm-idle'],
			[
				stdinReader,
				stdout,
				stderr,
				...(workspace
					? [
							mountWorkspace([
								...workspace.workspaceFiles,
								{ path: workspace.activePath!, content: code }
							])
						]
					: [])
			]
		);
		// The shim counts UTF-16 code units, but args_get writes UTF-8 bytes.
		// C and Go runtimes allocate the reported size, including NUL terminators.
		wasiRuntime.wasiImport.args_sizes_get = (argc: number, argvBufferSize: number) => {
			const memory = new DataView(wasiRuntime.inst.exports.memory.buffer);
			memory.setUint32(argc, wasiRuntime.args.length, true);
			memory.setUint32(
				argvBufferSize,
				wasiRuntime.args.reduce(
					(size, arg) => size + encoder.encode(arg).byteLength + 1,
					0
				),
				true
			);
			return 0;
		};
		const compiledModule = await WebAssembly.compile(wasmBuffer);
		const importModules = WebAssembly.Module.imports(compiledModule).map(
			(entry) => entry.module
		);
		const usesWasi =
			importModules.includes('wasi_snapshot_preview1') ||
			importModules.includes('wasi_unstable');
		const instance = await WebAssembly.instantiate(compiledModule, {
			env: {
				readByte() {
					return stdinReader.readByte();
				}
			},
			wasi_snapshot_preview1: wasiRuntime.wasiImport,
			wasi_unstable: wasiRuntime.wasiImport,
			...(interpreter?.hostProfile === 'busybox-text-v1'
				? createBusyboxTextImports(() => wasiRuntime.inst?.exports.memory)
				: {})
		});
		const exportsObject = instance.exports as Record<string, unknown>;
		postMessage({
			progress: {
				kind: 'ready',
				state: 'running',
				reason: 'started',
				label: 'WASM program started'
			}
		});
		let exitCode = 0;
		let printed = false;

		try {
			if (
				usesWasi &&
				typeof exportsObject._start === 'function' &&
				exportsObject._start.length === 0
			) {
				exitCode = wasiRuntime.start(
					instance as { exports: { memory: WebAssembly.Memory; _start: () => unknown } }
				);
			} else if (usesWasi && typeof exportsObject.memory === 'object') {
				wasiRuntime.initialize(
					instance as {
						exports: { memory: WebAssembly.Memory; _initialize?: () => unknown };
					}
				);
				if (typeof exportsObject.main === 'function' && exportsObject.main.length === 0) {
					const result = numericResult((exportsObject.main as () => unknown)());
					if (result !== undefined) {
						postMessage({ output: `main=${result}\n` });
						printed = true;
					}
				}
			} else if (
				typeof exportsObject._start === 'function' &&
				exportsObject._start.length === 0
			) {
				const result = numericResult((exportsObject._start as () => unknown)());
				if (result !== undefined) {
					postMessage({ output: `_start=${result}\n` });
					printed = true;
				}
			} else if (
				typeof exportsObject.main === 'function' &&
				exportsObject.main.length === 0
			) {
				const result = numericResult((exportsObject.main as () => unknown)());
				if (result !== undefined) {
					postMessage({ output: `main=${result}\n` });
					printed = true;
				}
			} else {
				for (const [name, value] of Object.entries(exportsObject)) {
					if (name.startsWith('_') || typeof value !== 'function' || value.length !== 0)
						continue;
					const result = numericResult((value as () => unknown)());
					if (result !== undefined) {
						postMessage({ output: `${name}=${result}\n` });
						printed = true;
					}
				}
			}
		} catch (error) {
			if (error instanceof WASIProcExit) {
				exitCode = error.code;
			} else {
				throw error;
			}
		} finally {
			for (const stream of [stdoutDecoder, stderrDecoder]) {
				const text = stream.decode();
				if (text) postMessage({ output: text });
			}
		}

		if (exitCode !== 0) {
			throw new Error(`WASM module exited with code ${exitCode}`);
		}
		if (!printed && !usesWasi && typeof exportsObject._start !== 'function') {
			const exportNames = Object.keys(exportsObject).sort().join(', ');
			postMessage({
				output: exportNames ? `exports: ${exportNames}\n` : 'compiled WebAssembly module\n'
			});
		}
		if (log) {
			console.log('[wasm-idle:wasm-worker] run settled');
		}
		postMessage({ results: true });
	} catch (error: any) {
		if (log) {
			console.error('[wasm-idle:wasm-worker] failed', error);
		}
		postMessage({
			error: error?.message || String(error),
			...(error?.code === 'resource-limit' && error?.resource === 'wasm-memory'
				? { memoryLimit: { actual: error.actual, limit: error.limit } }
				: {})
		});
	}
};
