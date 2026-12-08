import { BufferedExecutionInput, getJspi } from '@wasm-idle/llvm-core/clang/jspi';
import { WorkerProgramInput } from './programInput';
import rubyFdReadUrl from './conditional-fd-read.wasm?url&inline';
import { RUBY_SCRIPT_PROCESS, rubyExitCode, rubyStringLiteral } from './rubyScriptProcess';
import type { WorkspaceFile } from '@wasm-idle/core';
import { importRuntimeModule } from '$lib/playground/runtimeModule';
import { readDebugCommand } from '../debugMailbox';
import { executeRubyTracepoint } from './rubyTracepoint';
import { createReadonlyGolfscriptMount } from './golfscriptMount';
import {
	GOLFSCRIPT_RUNTIME_DIRECTORY,
	WASM_GOLFSCRIPT_INTERPRETER_RECEIPT
} from '$lib/playground/wasmGolfscriptVersion';
import {
	RUBY_RUNTIME_VERIFIED_WASM_URL,
	normalizeWorkspacePath,
	RUBY_SPLIT_PROTOCOL,
	verifyRubySplitPayload,
	rewriteRubySplitRuntimeModule,
	parseRubyStdlibPack,
	createRubyStdlibPreopens,
	type RubyStdlibEntry,
	rewriteVerifiedRubyRuntimeModule,
	verifyRubyRuntimePreflightPayload,
	verifyRuntimeAssetIntegrity,
	AssetTooLargeError
} from '@wasm-idle/core';

declare var self: any;

const encoder = new TextEncoder();

const programInput = new WorkerProgramInput();
let readDispatcher: WebAssembly.Module | undefined;
function rubyReadDispatcher() {
	const encoded = rubyFdReadUrl.slice(rubyFdReadUrl.indexOf(',') + 1);
	return (readDispatcher ??= new WebAssembly.Module(
		Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
	));
}
type RubyInputProvider = () => string | null | Promise<string | null>;
type RubyEvaluator = {
	eval(source: string): unknown;
	evalSuspending?(source: string): Promise<unknown>;
};

let runtimeState: 'uninitialized' | 'loading' | 'ready' | 'running' = 'uninitialized';
let loadedRuntime: LoadedRubyRuntime | null = null;
let preparedExecution: PreparedRubyExecution | null = null;

interface RubyRuntimeModule {
	RubyVM: any;
	consolePrinter(options: Record<string, (output: string) => void>): any;
	rubyStdlibWasmUrl: string;
	wasiShim: any;
}

interface LoadedRubyRuntime {
	stdlib?: ReadonlyArray<RubyStdlibEntry>;
	module: WebAssembly.Module;
	runtime: RubyRuntimeModule;
	golfscriptBytes?: Uint8Array;
}

async function loadRubyModule(
	runtimePreflight: unknown,
	maxAssetBytes: number,
	context: RubyExecutionContext,
	golfscriptBytes?: Uint8Array
) {
	if (runtimeState !== 'uninitialized') {
		throw new Error('Ruby runtime is already loaded.');
	}
	runtimeState = 'loading';
	try {
		const split =
			!!runtimePreflight &&
			typeof runtimePreflight === 'object' &&
			Object.getOwnPropertyDescriptor(runtimePreflight, 'protocol')?.value ===
				RUBY_SPLIT_PROTOCOL;
		const payload = split
			? await verifyRubySplitPayload(runtimePreflight, { maxAssetBytes })
			: await verifyRubyRuntimePreflightPayload(runtimePreflight, {
					maxAssetBytes
				});
		const buffers = [
			payload.manifestBytes,
			payload.moduleJavaScriptBytes,
			payload.wasmBytes,
			...('stdlibBytes' in payload ? [payload.stdlibBytes] : []),
			...(golfscriptBytes ? [golfscriptBytes] : [])
		];
		if (
			buffers.some(
				(bytes) =>
					!ArrayBuffer.isView(bytes) ||
					Object.prototype.toString.call(bytes) !== '[object Uint8Array]' ||
					!(bytes.buffer instanceof ArrayBuffer) ||
					bytes.byteOffset !== 0 ||
					bytes.byteLength !== bytes.buffer.byteLength
			) ||
			new Set(buffers.map((bytes) => bytes.buffer)).size !== buffers.length
		) {
			throw new TypeError(
				'Ruby execution worker requires unique owned runtime preflight bytes'
			);
		}
		const wasmBytes = payload.wasmBytes as Uint8Array<ArrayBuffer>;
		const moduleSource =
			'stdlibBytes' in payload
				? rewriteRubySplitRuntimeModule(payload)
				: rewriteVerifiedRubyRuntimeModule(payload);
		if (
			typeof Blob !== 'function' ||
			typeof URL.createObjectURL !== 'function' ||
			typeof URL.revokeObjectURL !== 'function'
		) {
			throw new Error('Ruby runtime requires Blob module URL support.');
		}
		const verifiedModuleUrl = URL.createObjectURL(
			new Blob([moduleSource], { type: 'text/javascript' })
		);
		let runtime: RubyRuntimeModule;
		let module: WebAssembly.Module;
		try {
			[runtime, module] = await Promise.all([
				importRuntimeModule<RubyRuntimeModule>(verifiedModuleUrl),
				WebAssembly.compile(wasmBytes)
			]);
		} finally {
			try {
				URL.revokeObjectURL(verifiedModuleUrl);
			} catch {
				// Blob URL cleanup must not replace import or compilation outcomes.
			}
		}
		if (
			!runtime.RubyVM ||
			!runtime.consolePrinter ||
			!runtime.wasiShim ||
			runtime.rubyStdlibWasmUrl !== RUBY_RUNTIME_VERIFIED_WASM_URL
		) {
			throw new Error(
				'Ruby runtime module is missing required verified Ruby or WASI exports.'
			);
		}
		loadedRuntime = {
			module,
			runtime,
			...(golfscriptBytes ? { golfscriptBytes } : {}),
			...('stdlibBytes' in payload
				? { stdlib: parseRubyStdlibPack(payload.stdlibBytes) }
				: {})
		};
		// Initialize only the interpreter; never evaluate user source during prewarm.
		const candidate = await initializeRubyExecution(loadedRuntime, context, true);
		preparedExecution = candidate.stdin.wasReadBeforeActivation ? null : candidate;
		runtimeState = 'ready';
		return loadedRuntime;
	} catch (error) {
		loadedRuntime = null;
		preparedExecution = null;
		runtimeState = 'uninitialized';
		throw error;
	}
}

function createRubyStdin(
	runtime: RubyRuntimeModule,
	initialStdin: string | null,
	requestInput: RubyInputProvider,
	deferred = false
) {
	const { Fd, Inode, wasi } = runtime.wasiShim;
	return new (class extends Fd {
		private readonly ino = Inode.issue_ino();
		private currentStdin = initialStdin;
		readonly input = new BufferedExecutionInput(() => {
			if (!this.active) {
				this.wasReadBeforeActivation = true;
				return null;
			}
			return this.readChunk();
		});
		private fixedInitialStdin = initialStdin != null;
		private active = !deferred;
		wasReadBeforeActivation = false;

		activate(initial: string | null, provider: RubyInputProvider) {
			if (this.active) throw new Error('Ruby stdin is already active.');
			this.currentStdin = initial;
			this.fixedInitialStdin = initial != null;
			requestInput = provider;
			this.active = true;
		}

		fd_fdstat_get() {
			const fdstat = new wasi.Fdstat(wasi.FILETYPE_CHARACTER_DEVICE, 0);
			fdstat.fs_rights_base = BigInt(wasi.RIGHTS_FD_READ);
			return { ret: wasi.ERRNO_SUCCESS, fdstat };
		}

		fd_filestat_get() {
			return {
				ret: wasi.ERRNO_SUCCESS,
				filestat: new wasi.Filestat(this.ino, wasi.FILETYPE_CHARACTER_DEVICE, 0n)
			};
		}

		fd_read(size: number) {
			return { ret: wasi.ERRNO_SUCCESS, data: this.input.read(size, false) };
		}

		private readChunk() {
			if (this.currentStdin != null) {
				const chunk = this.currentStdin;
				this.currentStdin = null;
				return chunk;
			}
			if (this.fixedInitialStdin) return null;
			return requestInput();
		}
	})();
}

type WorkspaceTree = Map<string, WorkspaceFile['content'] | WorkspaceTree>;

function insertWorkspaceFile(tree: WorkspaceTree, path: string, content: WorkspaceFile['content']) {
	const [head, ...rest] = path.split('/').filter(Boolean);
	if (!head) return;
	if (!rest.length) {
		tree.set(head, content);
		return;
	}
	const existing = tree.get(head);
	const child: WorkspaceTree = existing instanceof Map ? existing : new Map();
	tree.set(head, child);
	insertWorkspaceFile(child, rest.join('/'), content);
}

function materializeWorkspaceTree(
	runtime: RubyRuntimeModule,
	tree: WorkspaceTree
): Map<string, any> {
	const { Directory, File } = runtime.wasiShim;
	const contents = new Map<string, any>();
	for (const [name, entry] of tree) {
		contents.set(
			name,
			entry instanceof Map
				? new Directory(materializeWorkspaceTree(runtime, entry))
				: new File(typeof entry === 'string' ? encoder.encode(entry) : entry, {
						readonly: true
					})
		);
	}
	return contents;
}

function workspaceContents(runtime: RubyRuntimeModule, workspaceFiles: WorkspaceFile[]) {
	const tree: WorkspaceTree = new Map();
	for (const file of workspaceFiles) {
		const normalizedPath = file.path.replace(/^\/+/, '');
		if (!normalizedPath || normalizedPath.includes('\0')) continue;
		insertWorkspaceFile(tree, normalizedPath, file.content);
	}
	return materializeWorkspaceTree(runtime, tree);
}

interface RubyExecutionContext {
	args: string[];
	workspaceFiles: WorkspaceFile[];
	activePath: string;
}
interface PreparedRubyExecution {
	context: RubyExecutionContext;
	vm: RubyEvaluator;
	openDebugInput(provider: RubyInputProvider): string;
	stdin: ReturnType<typeof createRubyStdin>;
	activate(initial: string | null, provider: RubyInputProvider): void;
	hasOutput(): { stdout: boolean; stderr: boolean };
	mountActiveSource(source: string): void;
	flushOutput(): void;
}
const defaultContext = (golfscript = false): RubyExecutionContext => ({
	args: [],
	workspaceFiles: [],
	activePath: golfscript ? 'main.gs' : 'main.rb'
});
// This private bootstrap envelope contains data only, never source to evaluate or URLs.
function decodeStartupContext(value: unknown, golfscript = false): RubyExecutionContext {
	if (value === undefined) return defaultContext(golfscript);
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new TypeError('Invalid Ruby startup context.');
	const input = value as RubyExecutionContext;
	if (
		Object.keys(input).sort().join(',') !== 'activePath,args,workspaceFiles' ||
		!Array.isArray(input.args) ||
		input.args.some((arg) => typeof arg !== 'string') ||
		!Array.isArray(input.workspaceFiles) ||
		typeof input.activePath !== 'string'
	) {
		throw new TypeError('Invalid Ruby startup context.');
	}
	const workspaceFiles = input.workspaceFiles.map((file) => {
		if (
			!file ||
			typeof file !== 'object' ||
			Object.keys(file).sort().join(',') !== 'content,path' ||
			typeof file.path !== 'string' ||
			(typeof file.content !== 'string' && !(file.content instanceof Uint8Array))
		)
			throw new TypeError('Invalid Ruby startup workspace.');
		return { path: normalizeWorkspacePath(file.path), content: file.content };
	});
	return {
		args: [...input.args],
		workspaceFiles,
		activePath: normalizeWorkspacePath(input.activePath)
	};
}

function sameContent(left: WorkspaceFile['content'], right: WorkspaceFile['content']) {
	if (typeof left === 'string' || typeof right === 'string') return left === right;
	return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

const sameContext = (a: RubyExecutionContext, b: RubyExecutionContext) =>
	a.activePath === b.activePath &&
	a.args.length === b.args.length &&
	a.args.every((value, index) => value === b.args[index]) &&
	a.workspaceFiles.length === b.workspaceFiles.length &&
	a.workspaceFiles.every(
		(file, index) =>
			file.path === b.workspaceFiles[index].path &&
			sameContent(file.content, b.workspaceFiles[index].content)
	);

async function initializeRubyExecution(
	loaded: LoadedRubyRuntime,
	context: RubyExecutionContext,
	deferred: boolean,
	initial: string | null = null,
	provider: RubyInputProvider = () => null
): Promise<PreparedRubyExecution> {
	const { runtime, module } = loaded;
	// Snapshot the immutable startup context before awaiting VM initialization.
	const snapshot: RubyExecutionContext = {
		args: [...context.args],
		activePath: context.activePath,
		workspaceFiles: context.workspaceFiles.map((file) => ({
			path: file.path,
			content: typeof file.content === 'string' ? file.content : file.content.slice()
		}))
	};
	let active = !deferred;
	let hasStdout = false,
		hasStderr = false;
	let pendingBytes = 0;
	const pending: string[] = [];
	const emit = (output: string, error: boolean) => {
		if (!output) return;
		if (error) hasStderr = true;
		else hasStdout = true;
		if (active) postMessage({ output });
		else {
			pendingBytes += encoder.encode(output).byteLength;
			if (pendingBytes > 64 * 1024)
				throw new Error('Ruby initialization output exceeded 65536 bytes.');
			pending.push(output);
		}
	};
	const printer = runtime.consolePrinter({
		stdout: (output: string) => emit(output, false),
		stderr: (output: string) => emit(output, true)
	});
	const outputDecoders = {
		stdout: new TextDecoder('utf-8', { ignoreBOM: true }),
		stderr: new TextDecoder('utf-8', { ignoreBOM: true })
	};
	let printerMemory: WebAssembly.Memory | undefined;
	const rubyStdin = createRubyStdin(runtime, initial, provider, deferred);
	const { File, OpenFile, PreopenDirectory, WASI } = runtime.wasiShim;
	const root = workspaceContents(runtime, snapshot.workspaceFiles);
	if (loaded.golfscriptBytes) {
		const privatePath = (path: string) => {
			const normalized = normalizeWorkspacePath(path);
			return (
				normalized === GOLFSCRIPT_RUNTIME_DIRECTORY ||
				normalized.startsWith(`${GOLFSCRIPT_RUNTIME_DIRECTORY}/`)
			);
		};
		if (
			privatePath(snapshot.activePath) ||
			snapshot.workspaceFiles.some((file) => privatePath(file.path))
		) {
			throw new Error('GolfScript workspace conflicts with its private runtime mount.');
		}
		if (loaded.stdlib && /^(?:usr|bundle)(?:\/|$)/u.test(snapshot.activePath)) {
			throw new Error(
				'GolfScript source conflicts with a verified Ruby standard library mount.'
			);
		}
		root.set(
			GOLFSCRIPT_RUNTIME_DIRECTORY,
			new runtime.wasiShim.Directory(
				new Map([['golfscript.rb', new File(loaded.golfscriptBytes, { readonly: true })]])
			)
		);
	}
	// Preserve the complete split standard library and ancestor directories for realpath.
	const preopens = loaded.stdlib
		? createRubyStdlibPreopens(loaded.stdlib, runtime.wasiShim, root)
		: [new PreopenDirectory('/', root)];
	const golfscriptMount = loaded.golfscriptBytes
		? createReadonlyGolfscriptMount(runtime.wasiShim, root)
		: undefined;
	if (golfscriptMount) preopens[0] = golfscriptMount.preopen;
	// @ruby/wasm-wasi automatically requires /bundle/setup.rb while initializing.
	// The split profile owns and verifies that mount. For the embedded profile, hide a
	// same-named user directory until initialization completes so prewarm cannot run
	// workspace source; the live root map is restored before the VM can be claimed.
	const deferredUserBundle = loaded.stdlib ? undefined : root.get('bundle');
	if (deferredUserBundle) root.delete('bundle');
	const wasiInstance = new WASI(
		['ruby.wasm', ...snapshot.args],
		['USER=jungol'],
		[rubyStdin, new OpenFile(new File([])), new OpenFile(new File([])), ...preopens],
		{ debug: false }
	);
	let debugDevice: ReturnType<typeof createRubyStdin> | undefined;
	let vm: RubyEvaluator;
	try {
		({ vm } = await runtime.RubyVM.instantiateModule({
			module,
			wasip1: wasiInstance,
			args: ['ruby.wasm', '-EUTF-8', '-e_=0', '--', ...snapshot.args],
			addToImports(imports: WebAssembly.Imports) {
				printer.addToImports(imports);
				const wasiImports = imports.wasi_snapshot_preview1 as Record<string, any>;
				const jspi = getJspi();
				if (jspi && typeof runtime.RubyVM.prototype?.evalSuspending === 'function') {
					const deviceFor = (fd: number) => {
						const device = wasiInstance.fds[fd];
						return device && (device === rubyStdin || device === debugDevice)
							? device
							: undefined;
					};
					const imports = {
						interactive: (fd: number) => Number(active && !!deviceFor(fd)),
						sync: wasiImports.fd_read,
						suspend: new jspi.Suspending((fd, iovs, count, nread) =>
							deviceFor(fd).input.readIovecs(
								wasiInstance.inst.exports.memory,
								iovs,
								count,
								nread
							)
						)
					};
					// The native dispatcher keeps ordinary file reads callable during synchronous VM startup.
					wasiImports.fd_read = new WebAssembly.Instance(rubyReadDispatcher(), {
						io: imports
					}).exports.fd_read;
				}
				const defaultFdWrite = wasiImports.fd_write;
				wasiImports.fd_write = (
					fd: number,
					iovs: number,
					iovsLength: number,
					nwritten: number
				) => {
					if (fd !== 1 && fd !== 2) return defaultFdWrite(fd, iovs, iovsLength, nwritten);
					if (!printerMemory) throw new Error('Ruby output memory is not set.');
					// Recreate the view after memory growth, which detaches the previous buffer.
					const memory = new DataView(printerMemory.buffer);
					const decoder = fd === 1 ? outputDecoders.stdout : outputDecoders.stderr;
					let written = 0;
					let output = '';
					for (let index = 0; index < iovsLength; index += 1) {
						const entry = iovs + index * 8;
						const offset = memory.getUint32(entry, true);
						const length = memory.getUint32(entry + 4, true);
						const bytes = new Uint8Array(printerMemory.buffer, offset, length);
						output += decoder.decode(bytes, { stream: true });
						written += length;
					}
					memory.setUint32(nwritten, written, true);
					emit(output, fd === 2);
					return runtime.wasiShim.wasi.ERRNO_SUCCESS;
				};
			},
			setMemory(memory: WebAssembly.Memory) {
				printer.setMemory(memory);
				printerMemory = memory;
			}
		}));
	} finally {
		if (deferredUserBundle) root.set('bundle', deferredUserBundle);
	}
	if (!vm || typeof vm.eval !== 'function')
		throw new Error('Ruby VM initialization did not return an evaluator.');
	return {
		context: snapshot,
		vm: getJspi() && vm.evalSuspending ? { eval: (source) => vm.evalSuspending!(source) } : vm,
		openDebugInput(provider) {
			debugDevice = createRubyStdin(runtime, null, provider);
			// wasi-vfs has its own guest descriptor table. Opening the device by path
			// lets Ruby and libc establish their normal guest-to-host fd mapping.
			const name = '.wasm-idle-ruby-debug-' + crypto.randomUUID();
			const entry = new File([], { readonly: true });
			const device = debugDevice;
			entry.stat = () => device.fd_filestat_get().filestat;
			entry.path_open = () => ({ ret: runtime.wasiShim.wasi.ERRNO_SUCCESS, fd_obj: device });
			root.set(name, entry);
			return '/' + name;
		},
		stdin: rubyStdin,
		activate(initial, provider) {
			if (active) throw new Error('Ruby execution is already active.');
			rubyStdin.activate(initial, provider);
			active = true;
			for (const output of pending.splice(0)) postMessage({ output });
			pendingBytes = 0;
		},
		hasOutput: () => ({ stdout: hasStdout, stderr: hasStderr }),
		flushOutput() {
			emit(outputDecoders.stdout.decode(), false);
			emit(outputDecoders.stderr.decode(), true);
		},
		mountActiveSource(source: string) {
			const parts = normalizeWorkspacePath(snapshot.activePath).split('/');
			// The split bundle owns these directories. Keep its verified files read-only.
			if (loaded.stdlib && (parts[0] === 'usr' || parts[0] === 'bundle')) return;
			const name = parts.pop()!;
			let contents = root;
			for (const part of parts) {
				let directory = contents.get(part);
				if (!directory) {
					directory = golfscriptMount
						? golfscriptMount.createDirectory(new Map())
						: new runtime.wasiShim.Directory(new Map());
					contents.set(part, directory);
				}
				if (!(directory.contents instanceof Map)) {
					throw new Error('Ruby source path conflicts with a workspace file.');
				}
				contents = directory.contents;
			}
			contents.set(name, new File(encoder.encode(source), { readonly: true }));
		}
	};
}

let activeDebugInput: RubyDebugInput | undefined;

class RubyDebugInput {
	private commands: string[] = [];
	private wake?: () => void;
	blocking = true;
	constructor(readonly runId: number) {}
	push(command: string) {
		if (this.commands.length >= 64 || encoder.encode(command).length > 65536)
			throw new Error('Ruby debugger command queue limit exceeded.');
		this.commands.push(command);
		this.wake?.();
	}
	poll() {
		const command = this.commands.shift();
		if (command !== undefined) postMessage({ rubyDebug: { consumed: true } });
		return command ?? '';
	}
	async readLine() {
		if (this.blocking && !this.commands.length) {
			await new Promise<void>((resolve) => {
				this.wake = resolve;
			});
			this.wake = undefined;
		} else if (!this.blocking) {
			await new Promise<void>((resolve) => setTimeout(resolve, 0));
		}
		return this.poll() + '\n';
	}
}

self.onmessage = async (event: { data: any }) => {
	if (programInput.handleMessage(event.data)) return;
	if (event.data?.control === 'ruby-debug') {
		if (activeDebugInput?.runId === event.data.runId && typeof event.data.command === 'string')
			activeDebugInput?.push(event.data.command);
		return;
	}
	const message = event.data;
	const {
		load,
		runtimePreflight,
		maxAssetBytes,
		buffer,
		code,
		prepare,
		args = [],
		stdin,
		activePath = loadedRuntime?.golfscriptBytes ? 'main.gs' : 'main.rb',
		workspaceFiles = [],
		log
	} = message;
	let ownsRuntimeState = false;
	let execution: PreparedRubyExecution | null = null;
	try {
		if (Object.prototype.hasOwnProperty.call(message, 'load')) {
			const actualKeys = Object.keys(message).sort();
			const golfscript = Object.prototype.hasOwnProperty.call(message, 'language');
			const expectedKeys = [
				'load',
				'maxAssetBytes',
				'runtimePreflight',
				...(Object.prototype.hasOwnProperty.call(message, 'startupContext')
					? ['startupContext']
					: []),
				...(golfscript ? ['language', 'interpreterBytes'] : [])
			].sort();
			if (
				load !== true ||
				actualKeys.length !== expectedKeys.length ||
				actualKeys.some((key, index) => key !== expectedKeys[index]) ||
				!Number.isSafeInteger(maxAssetBytes) ||
				maxAssetBytes <= 0
			) {
				throw new Error('Ruby runtime load message has an invalid shape.');
			}
			let interpreterBytes: Uint8Array | undefined;
			if (golfscript) {
				if (message.language !== 'golfscript')
					throw new Error('Unknown Ruby worker language.');
				interpreterBytes = message.interpreterBytes;
				if (WASM_GOLFSCRIPT_INTERPRETER_RECEIPT.bytes > maxAssetBytes) {
					throw new AssetTooLargeError(
						'GolfScript interpreter exceeds its asset byte limit',
						{
							runtimeId: 'GOLFSCRIPT',
							actual: WASM_GOLFSCRIPT_INTERPRETER_RECEIPT.bytes,
							limit: maxAssetBytes
						}
					);
				}
				await verifyRuntimeAssetIntegrity({
					asset: WASM_GOLFSCRIPT_INTERPRETER_RECEIPT.fileName,
					bytes: interpreterBytes!,
					expected: WASM_GOLFSCRIPT_INTERPRETER_RECEIPT,
					runtimeId: 'GOLFSCRIPT'
				});
				new TextDecoder('utf-8', { fatal: true }).decode(interpreterBytes);
			}
			const context = decodeStartupContext(message.startupContext, golfscript);
			postMessage({ progress: { percent: 5, stage: 'Loading Ruby runtime' } });
			await loadRubyModule(runtimePreflight, maxAssetBytes, context, interpreterBytes);
			postMessage({ progress: { percent: 100, stage: 'Ruby runtime ready' } });
			const messageInput =
				!!getJspi() &&
				typeof loadedRuntime?.runtime.RubyVM.prototype?.evalSuspending === 'function';
			postMessage({ load: true, ...(messageInput ? { messageInput: true } : {}) });
			return;
		}

		if (runtimeState !== 'ready' || !loadedRuntime) {
			throw new Error('Ruby runtime is not ready.');
		}
		runtimeState = 'running';
		ownsRuntimeState = true;
		const context: RubyExecutionContext = { args, workspaceFiles, activePath };
		if (preparedExecution && !sameContext(preparedExecution.context, context))
			preparedExecution = null;
		if (prepare) {
			if (!preparedExecution) {
				const candidate = await initializeRubyExecution(loadedRuntime, context, true);
				preparedExecution = candidate.stdin.wasReadBeforeActivation ? null : candidate;
			}
			postMessage({ results: true });
			return;
		}

		const initialStdin = typeof stdin === 'string' ? stdin : null;
		// Capture this run's buffer; no retained VM may read a previous caller's input.
		const requestInput = programInput.forRun(undefined, buffer, message.runId);
		// Claim before evaluation. A VM which has run user code is never cached.
		execution = preparedExecution;
		preparedExecution = null;
		if (execution) execution.activate(initialStdin, requestInput);
		else
			execution = await initializeRubyExecution(
				loadedRuntime,
				context,
				false,
				initialStdin,
				requestInput
			);
		const { vm } = execution;
		if (log) {
			console.log(
				`[wasm-idle:ruby-worker] eval start bytes=${code.length} activePath=${activePath}`
			);
		}
		postMessage({
			progress: {
				kind: 'ready',
				state: 'running',
				reason: 'started',
				label: 'Ruby program started'
			}
		});
		let exitCode = 0;
		execution.mountActiveSource(code);
		if (loadedRuntime.golfscriptBytes) {
			// Single-quoted Ruby literals keep interpolation markers in filenames/args as data.
			const argv = [`/${normalizeWorkspacePath(activePath)}`, ...args]
				.map((value: string) => `'${value.replace(/\\/gu, '\\\\').replace(/'/gu, "\\'")}'`)
				.join(', ');
			await vm.eval(`ARGV.replace([${argv}])
STDIN.define_singleton_method(:isatty) { false }
$0 = 'golfscript.rb'
begin
  load '/${GOLFSCRIPT_RUNTIME_DIRECTORY}/golfscript.rb'
ensure
  STDOUT.flush
  STDERR.flush
end`);
		} else if (message.rubyDebug) {
			const debug = message.rubyDebug;
			const commands =
				!debug.buffer && typeof message.runId === 'number'
					? new RubyDebugInput(message.runId)
					: undefined;
			activeDebugInput = commands;
			const debugInputPath = commands
				? execution.openDebugInput(() => commands.readLine())
				: undefined;
			exitCode = await executeRubyTracepoint(
				vm,
				code,
				{
					path: activePath,
					debugPath: debug.sourcePath,
					debugInputPath,
					breakpoints: debug.breakpoints,
					sourceBreakpoints: debug.sourceBreakpoints,
					pauseOnEntry: debug.pauseOnEntry,
					files: workspaceFiles
				},
				(message) => postMessage({ rubyDebug: message }),
				(blocking) =>
					commands
						? commands.poll()
						: readDebugCommand(
								debug.buffer,
								blocking,
								() => postMessage({ rubyDebug: { consumed: true } }),
								'Ruby'
							),
				(blocking) => {
					if (commands) commands.blocking = blocking;
				}
			);
		} else {
			const path = rubyStringLiteral(normalizeWorkspacePath(activePath));
			const source = rubyStringLiteral(JSON.stringify(code));
			exitCode = rubyExitCode(
				await vm.eval(`require 'json'
(${RUBY_SCRIPT_PROCESS}).call(${path}) do
  eval(JSON.parse(${source}), TOPLEVEL_BINDING, ${path}, 1)
end`)
			);
		}
		execution.flushOutput();
		if (log) {
			console.log(
				`[wasm-idle:ruby-worker] eval settled stdout=${String(execution.hasOutput().stdout)} stderr=${String(execution.hasOutput().stderr)}`
			);
		}
		postMessage(exitCode ? { results: false, exitCode } : { results: true });
	} catch (error: any) {
		execution?.flushOutput();
		if (log) {
			console.error('[wasm-idle:ruby-worker] failed', error);
		}
		postMessage({ error: error?.message || String(error) });
	} finally {
		if (ownsRuntimeState) {
			activeDebugInput = undefined;
			if (runtimeState === 'running') runtimeState = 'ready';
		}
	}
};
