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
	createWasiClockPoll,
	wasiStringImports,
	resolveExecutionLimits,
	validateExecutionWorkspace,
	type WorkspaceFile
} from '@wasm-idle/core';
import {
	BufferedExecutionInput,
	getJspi,
	supportsJspi,
	suspendingWasiImports
} from '@wasm-idle/core/jspi';
import { WorkerProgramInput } from './programInput';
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

const programInput = new WorkerProgramInput();
// Retain only the last prepare/run pair. Compare transformed bytes, never mutable instances.
let prepared:
	| {
			bytes: Uint8Array;
			module: WebAssembly.Module;
			profile?: WasiInterpreterProfile;
			limit?: number;
	  }
	| undefined;
async function compileProgram(bytes: Uint8Array, limit?: number) {
	if (
		prepared &&
		prepared.profile === interpreter &&
		prepared.limit === limit &&
		prepared.bytes.length === bytes.length &&
		prepared.bytes.every((value, index) => bytes[index] === value)
	)
		return prepared.module;
	const snapshot = Uint8Array.from(bytes);
	const module = await WebAssembly.compile(snapshot.buffer);
	prepared = { bytes: snapshot, module, profile: interpreter, limit };
	return module;
}

class WasmStdin extends Fd {
	constructor(readonly input: BufferedExecutionInput) {
		super();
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
		return { ret: wasi.ERRNO_SUCCESS, data: this.input.read(size, false) };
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
	if (programInput.handleMessage(event.data)) return;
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
				postMessage({
					load: true,
					jspi: supportsJspi(),
					initialMemoryBytes: evidence.initialBytes
				});
				return;
			}
			postMessage({ load: true, jspi: supportsJspi() });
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
		const compiledModule = await compileProgram(bytes, event.data.maxWasmMemoryBytes);
		if (prepare) {
			postMessage({ results: true });
			return;
		}

		const read = programInput.forRun(stdin, buffer, event.data.runId);
		const logRead = (chunk: string | null) => {
			if (log) {
				const info =
					chunk === null
						? 'bytes=0, eof=true'
						: `bytes=${encoder.encode(chunk).byteLength}, text=${JSON.stringify(chunk)}`;
				console.log(`[wasm-idle:wasm-stdin] read(${info})`);
			}
			return chunk;
		};
		const input = new BufferedExecutionInput(() => {
			const chunk = read();
			return chunk instanceof Promise ? chunk.then(logRead) : logRead(chunk);
		});
		const stdinReader = new WasmStdin(input);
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
			['USER=wasm-idle', ...(interpreter?.env ?? [])],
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
		const memory = () => wasiRuntime.inst.exports.memory.buffer;
		Object.assign(
			wasiRuntime.wasiImport,
			wasiStringImports(memory, wasiRuntime.args, wasiRuntime.env)
		);
		const importModules = WebAssembly.Module.imports(compiledModule).map(
			(entry) => entry.module
		);
		const usesWasi =
			importModules.includes('wasi_snapshot_preview1') ||
			importModules.includes('wasi_unstable');
		const streaming = event.data.runId !== undefined && typeof stdin !== 'string';
		const jspi =
			streaming ||
			WebAssembly.Module.imports(compiledModule).some((entry) => entry.name === 'poll_oneoff')
				? getJspi()
				: undefined;
		const wasiImports: WebAssembly.ModuleImports =
			jspi && streaming
				? suspendingWasiImports(jspi, wasiRuntime, stdinReader, input)
				: { ...wasiRuntime.wasiImport };
		if (jspi)
			wasiImports.poll_oneoff = new jspi.Suspending(
				createWasiClockPoll(memory, wasiRuntime.wasiImport.poll_oneoff)
			);
		const readByte = () => {
			const data = input.read(1);
			return data instanceof Promise ? data.then((bytes) => bytes[0] ?? -1) : (data[0] ?? -1);
		};
		const instance = await WebAssembly.instantiate(compiledModule, {
			env: { readByte: jspi && streaming ? new jspi.Suspending(readByte) : readByte },
			wasi_snapshot_preview1: wasiImports,
			wasi_unstable: wasiImports,
			...(interpreter?.hostProfile === 'busybox-text-v1'
				? createBusyboxTextImports(() => wasiRuntime.inst?.exports.memory)
				: {})
		}).catch((error: unknown) => {
			if (streaming && error instanceof Error && error.name === 'SuspendError') {
				throw new Error(
					'WebAssembly start sections cannot await terminal input. Provide stdin before Run or read from an exported _start function.',
					{ cause: error }
				);
			}
			throw error;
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
		const invoke = (fn: unknown) => {
			const entry = fn as () => unknown;
			return jspi ? jspi.promising(entry)() : entry();
		};
		if (usesWasi) wasiRuntime.inst = instance as Parameters<WASI['start']>[0];

		try {
			if (
				usesWasi &&
				typeof exportsObject._start === 'function' &&
				exportsObject._start.length === 0
			) {
				await invoke(exportsObject._start);
			} else if (usesWasi && typeof exportsObject.memory === 'object') {
				if (typeof exportsObject._initialize === 'function')
					await invoke(exportsObject._initialize);
				if (typeof exportsObject.main === 'function' && exportsObject.main.length === 0) {
					const result = numericResult(await invoke(exportsObject.main));
					if (result !== undefined) {
						postMessage({ output: `main=${result}\n` });
						printed = true;
					}
				}
			} else if (
				typeof exportsObject._start === 'function' &&
				exportsObject._start.length === 0
			) {
				const result = numericResult(await invoke(exportsObject._start));
				if (result !== undefined) {
					postMessage({ output: `_start=${result}\n` });
					printed = true;
				}
			} else if (
				typeof exportsObject.main === 'function' &&
				exportsObject.main.length === 0
			) {
				const result = numericResult(await invoke(exportsObject.main));
				if (result !== undefined) {
					postMessage({ output: `main=${result}\n` });
					printed = true;
				}
			} else {
				for (const [name, value] of Object.entries(exportsObject)) {
					if (name.startsWith('_') || typeof value !== 'function' || value.length !== 0)
						continue;
					const result = numericResult(await invoke(value));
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
