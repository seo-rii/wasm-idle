import {
	createWasiClockPoll,
	wasiStringImports,
	OutputLimitError,
	WorkspaceValidationError,
	RuntimeConfigurationError
} from '@wasm-idle/core';
import {
	Directory,
	Fd,
	File,
	Inode,
	PreopenDirectory,
	WASI,
	WASIProcExit,
	wasi
} from '@bjorn3/browser_wasi_shim';

import { getJspi, importsClockPoll, suspendingWasiImports } from './jspi.js';
import { BufferedExecutionInput, type ReadExecutionInput } from './execution-input.js';
import type { BrowserClangArtifact } from './types.js';
import { matchingArtifactBytes } from './artifact-module.js';
import { assertWasmMemoryLimit, resolveWasmMemoryLimit } from './memory-limit.js';

export interface BrowserExecutionResult {
	exitCode: number | null;
	stdout: string;
	stderr: string;
}

export interface BrowserExecutionOptions {
	/** Pass false to forward stdout/stderr exclusively through callbacks. */
	captureOutput?: boolean;
	/** Combined raw stdout/stderr bytes, checked before decoding and buffering. */
	maxOutputBytes?: number;
	/** Cancels clock waits on engines with JSPI. */
	signal?: AbortSignal;
	/** Native maximum for the guest program's linear memory. Unsupported modules are rejected. */
	maxWasmMemoryBytes?: number;
	args?: string[];
	programName?: string;
	env?: Record<string, string>;
	/** Interactive callbacks may return a Promise in engines with JSPI. null signals EOF. */
	stdin?: ReadExecutionInput;
	stdout?: (chunk: string) => void;
	stderr?: (chunk: string) => void;
	files?: Array<{ path: string; contents: string | Uint8Array | ArrayBuffer }>;
	extraImports?:
		| WebAssembly.Imports
		| ((
				context: BrowserExecutionImportContext
		  ) => WebAssembly.Imports | Promise<WebAssembly.Imports>);
}

export interface BrowserExecutionImportContext {
	host: BrowserWasiHost;
	module: WebAssembly.Module;
	instance: {
		current: WebAssembly.Instance | null;
	};
}

export interface BrowserWasiHost {
	args: string[];
	envEntries: string[];
	fds: Fd[];
	rootDirectory: Directory;
	stdout: CaptureFd;
	stderr: CaptureFd;
}

function normalizeGuestPath(value: string) {
	const normalized = value.replace(/\\/g, '/');
	const absolute = normalized.startsWith('/') ? normalized : `/${normalized}`;
	const segments: string[] = [];
	for (const segment of absolute.split('/')) {
		if (!segment || segment === '.') continue;
		if (segment === '..') {
			throw new Error(`wasm-clang does not allow guest path traversal: ${value}`);
		}
		segments.push(segment);
	}
	return `/${segments.join('/')}`;
}

function toStandaloneBytes(value: string | Uint8Array | ArrayBuffer) {
	if (typeof value === 'string') {
		return new TextEncoder().encode(value);
	}
	return value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value);
}

export class CaptureFd extends Fd {
	ino = Inode.issue_ino();
	private readonly decoder = new TextDecoder('utf-8', { ignoreBOM: true });
	private readonly chunks: string[] = [];
	private readonly output: ((chunk: string) => void) | undefined;

	constructor(
		output?: (chunk: string) => void,
		private readonly capture = true,
		private readonly reserve?: (bytes: number) => void
	) {
		super();
		this.output = output;
	}

	fd_filestat_get() {
		return {
			ret: wasi.ERRNO_SUCCESS,
			filestat: new wasi.Filestat(this.ino, wasi.FILETYPE_CHARACTER_DEVICE, 0n)
		};
	}

	fd_fdstat_get() {
		const fdstat = new wasi.Fdstat(wasi.FILETYPE_CHARACTER_DEVICE, 0);
		fdstat.fs_rights_base = BigInt(wasi.RIGHTS_FD_WRITE);
		return {
			ret: wasi.ERRNO_SUCCESS,
			fdstat
		};
	}

	fd_write(data: Uint8Array) {
		this.reserve?.(data.byteLength);
		const chunk = this.decoder.decode(data, { stream: true });
		if (this.capture && chunk) this.chunks.push(chunk);
		this.output?.(chunk);
		return {
			ret: wasi.ERRNO_SUCCESS,
			nwritten: data.byteLength
		};
	}

	getText() {
		const trailing = this.decoder.decode();
		if (trailing) {
			if (this.capture) this.chunks.push(trailing);
			this.output?.(trailing);
		}
		return this.chunks.join('');
	}
}

class StdinFd extends Fd {
	ino = Inode.issue_ino();
	readonly source: BufferedExecutionInput;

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
		const data = this.source.read(size, false);
		return { ret: wasi.ERRNO_SUCCESS, data };
	}
}

// The shim sets parent identity only for entries present during construction.
// Its WASI mkdir and rename paths subsequently insert through contents.set.
class WasiDirectoryContents extends Map<string, Inode> {
	constructor(private readonly owner: Directory) {
		super();
	}
	override set(name: string, entry: Inode): this {
		if (entry instanceof Directory) {
			entry.parent_ino = () => this.owner.ino;
			if (!(entry.contents instanceof WasiDirectoryContents)) {
				const contents = new WasiDirectoryContents(entry);
				for (const [key, child] of entry.contents) contents.set(key, child);
				entry.contents = contents;
			}
		}
		return super.set(name, entry);
	}
}

export function createBrowserWasiHost(options: BrowserExecutionOptions = {}): BrowserWasiHost {
	const files = (options.files || []).map((file) => ({
		...file,
		path: normalizeGuestPath(file.path)
	}));
	const paths = new Set<string>();
	for (const file of files) {
		if (file.path === '/') {
			throw new WorkspaceValidationError(
				'invalid-path',
				'A guest file cannot replace the root directory'
			);
		}
		if (file.path === '/tmp') {
			throw new WorkspaceValidationError(
				'path-prefix-collision',
				'Guest file /tmp conflicts with the preopened temporary directory',
				{ path: file.path }
			);
		}
		if (paths.has(file.path)) {
			throw new WorkspaceValidationError(
				'duplicate-path',
				`Duplicate guest file path: ${file.path}`,
				{ path: file.path }
			);
		}
		paths.add(file.path);
	}
	for (const file of files) {
		const segments = file.path.slice(1).split('/');
		for (let depth = 1; depth < segments.length; depth++) {
			const prefix = `/${segments.slice(0, depth).join('/')}`;
			if (paths.has(prefix)) {
				throw new WorkspaceValidationError(
					'path-prefix-collision',
					`Guest file ${prefix} conflicts with descendant ${file.path}`,
					{ path: file.path }
				);
			}
		}
	}
	const rootPreopen = new PreopenDirectory('/', new Map());
	const rootDirectory = rootPreopen.dir;
	rootDirectory.contents = new WasiDirectoryContents(rootDirectory);
	const tmpPreopen = new PreopenDirectory('/tmp', new Map());
	rootDirectory.contents.set('tmp', tmpPreopen.dir);
	for (const file of files) {
		const segments = file.path.slice(1).split('/');
		let directory = rootDirectory;
		for (const segment of segments.slice(0, -1)) {
			const existing = directory.contents.get(segment);
			if (existing instanceof Directory) {
				directory = existing;
				continue;
			}
			const nextDirectory = new Directory(new Map());
			directory.contents.set(segment, nextDirectory);
			directory = nextDirectory;
		}
		directory.contents.set(segments.at(-1)!, new File(toStandaloneBytes(file.contents)));
	}
	const stdin = new BufferedExecutionInput(options.stdin);
	const limit = options.maxOutputBytes;
	if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
		throw new RuntimeConfigurationError('Invalid Clang output byte limit');
	}
	let actual = 0;
	const reserve = (bytes: number) => {
		actual += bytes;
		if (limit !== undefined && actual > limit) {
			throw new OutputLimitError(`Program output exceeded ${limit} bytes`, { limit, actual });
		}
	};
	const stdout = new CaptureFd(options.stdout, options.captureOutput, reserve);
	const stderr = new CaptureFd(options.stderr, options.captureOutput, reserve);
	const env = new Map<string, string>([['PWD', '/']]);
	for (const [key, value] of Object.entries(options.env || {})) {
		env.set(key, value);
	}
	return {
		args: [options.programName || 'main.wasm', ...(options.args || [])],
		envEntries: Array.from(env.entries()).map(([key, value]) => `${key}=${value}`),
		rootDirectory,
		stdout,
		stderr,
		fds: [new StdinFd(stdin), stdout, stderr, tmpPreopen, rootPreopen]
	};
}

export async function executeBrowserClangArtifact(
	artifact: BrowserClangArtifact,
	options: BrowserExecutionOptions = {}
): Promise<BrowserExecutionResult> {
	if (artifact.target !== 'wasm32-wasi' || artifact.format !== 'wasi-core-wasm') {
		throw new Error(
			'wasm-clang currently executes only wasm32-wasi preview1 core wasm artifacts.'
		);
	}
	const host = createBrowserWasiHost({
		...options,
		programName: options.programName || artifact.fileName
	});
	const wasiInstance = new WASI(host.args, host.envEntries, host.fds, { debug: false });
	Object.assign(
		wasiInstance.wasiImport,
		wasiStringImports(() => wasiInstance.inst.exports.memory.buffer, host.args, host.envEntries)
	);
	const memoryLimit = resolveWasmMemoryLimit(options.maxWasmMemoryBytes);
	let module = artifact.wasm;
	if (memoryLimit !== undefined || !module) {
		// Validate and compile the same private bytes, even if callers replace the
		// advertised module or mutate the public view of its bytecode.
		const source = artifact.bytes;
		const bytes = source instanceof Uint8Array ? source : new Uint8Array(source);
		const original = module && matchingArtifactBytes(module, bytes);
		const snapshot = original ?? Uint8Array.from(bytes);
		if (memoryLimit !== undefined) assertWasmMemoryLimit(snapshot, memoryLimit);
		if (!module || !original) module = await WebAssembly.compile(snapshot);
	}
	if (
		memoryLimit !== undefined &&
		WebAssembly.Module.imports(module).some((item) => item.kind === 'memory')
	) {
		throw new RuntimeConfigurationError('Clang memory limits do not support imported memory');
	}
	const instanceRef: BrowserExecutionImportContext['instance'] = { current: null };
	const extraImports =
		typeof options.extraImports === 'function'
			? await options.extraImports({ host, module, instance: instanceRef })
			: options.extraImports || {};
	const stdin = host.fds[0];
	const clock = importsClockPoll(module);
	const liveInput = stdin instanceof StdinFd && options.stdin ? stdin : undefined;
	const jspi = clock || liveInput ? getJspi() : undefined;
	// A clock-only guest may install its own fd 0 through extraImports.
	const imports: WebAssembly.ModuleImports =
		jspi && liveInput
			? suspendingWasiImports(jspi, wasiInstance, liveInput, liveInput.source)
			: { ...wasiInstance.wasiImport };
	if (jspi && clock) {
		imports.poll_oneoff = new jspi.Suspending(
			createWasiClockPoll(
				() => wasiInstance.inst.exports.memory.buffer,
				wasiInstance.wasiImport.poll_oneoff,
				options.signal
			)
		);
	}
	const instance = await WebAssembly.instantiate(module, {
		...extraImports,
		wasi_unstable: imports,
		wasi_snapshot_preview1: imports
	});
	instanceRef.current = instance;
	const guest = instance as unknown as Parameters<WASI['start']>[0];
	let exitCode = 0;
	if (jspi) {
		wasiInstance.inst = guest;
		try {
			await jspi.promising(guest.exports._start)();
		} catch (error) {
			if (!(error instanceof WASIProcExit)) throw error;
			exitCode = error.code;
		}
	} else {
		exitCode = wasiInstance.start(guest);
	}
	return {
		exitCode,
		stdout: host.stdout.getText(),
		stderr: host.stderr.getText()
	};
}
