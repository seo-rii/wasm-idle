// Internal execution of the modules admitted by the pinned asset loaders.
import { getJspi, type Jspi, waitForRuntimeAssetOperation } from '@wasm-idle/core';

export type LlvmToolExecutable = 'clang' | 'wasm-ld';
export type LlvmToolHostErrorCode =
	| 'INVALID_ARGUMENT' | 'INTEGRITY' | 'COMPILE_FAILED' | 'STARTUP_FAILED'
	| 'RUNTIME_ERROR' | 'DISPOSED' | 'BUSY';

export class LlvmToolHostError extends Error {
	override readonly name = 'LlvmToolHostError';
	constructor(readonly code: LlvmToolHostErrorCode, message: string, options?: ErrorOptions) {
		super(message, options);
	}
}

export interface LlvmToolIdentity {
	readonly executable: LlvmToolExecutable;
	readonly sha256: string;
	readonly bytes: number;
}
export interface LlvmToolInvocation {
	readonly executable: LlvmToolExecutable;
	/** Complete native argv, including argv[0]; this is never a shell string. */
	readonly argv: readonly string[];
	readonly cwd: string;
	readonly env: Readonly<Record<string, string>>;
}
export interface LlvmToolBindingContext extends LlvmToolInvocation {
	readonly identity: LlvmToolIdentity;
	/** Top-level invocation is depth 1. */
	readonly depth: number;
}
export interface LlvmToolBindings {
	readonly imports: WebAssembly.Imports;
	run(instance: WebAssembly.Instance): { readonly code: number };
	dispose(): void;
}
export interface LlvmAsyncToolBindings {
	readonly imports: WebAssembly.Imports;
	/** Enter Wasm through WebAssembly.promising, including for child jobs. */
	run(instance: WebAssembly.Instance): Promise<{ readonly code: number }>;
	dispose(): void | Promise<void>;
}
export type CreateLlvmAsyncToolBindings = (
	context: LlvmToolBindingContext
) => LlvmAsyncToolBindings | Promise<LlvmAsyncToolBindings>;
export interface CreateLlvmToolHostOptions {
	readonly tools: Readonly<Record<LlvmToolExecutable, { readonly bytes: Uint8Array; readonly sha256: string }>>;
	/** The closure owns common filesystem/fd bindings. No dependency on container is needed. */
	readonly createBindings: (context: LlvmToolBindingContext) => LlvmToolBindings;
	/** Additional exact filesystem names for the same pinned linker, chosen by trusted host code. */
	readonly linkerPaths?: readonly string[];
	/** Exact resolved self paths for the same pinned compiler; requires allowClangCc1. */
	readonly compilerPaths?: readonly string[];
	/** Opt in to the pinned multicall producer's ['', 'clang', '-cc1'/'-cc1as', ...] child jobs. */
	readonly allowClangCc1?: boolean;
	/** Optional host profile admission before any instance can execute. */
	readonly validateModule?: (executable: LlvmToolExecutable, module: WebAssembly.Module) => void;
}
export interface LlvmToolModuleService {
	/** A single-use endpoint created by the trusted owner for this exact receipt/profile. */
	readonly port: MessagePort;
	readonly sha256: string;
	readonly bytes: number;
	readonly identity: string;
	readonly compileKey: string;
	readonly maxAssetBytes: number;
}
export interface CreateLlvmToolHostFromServicesOptions extends Omit<CreateLlvmToolHostOptions, 'tools'> {
	readonly services: Readonly<Record<LlvmToolExecutable, LlvmToolModuleService>>;
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
}
export interface LlvmToolInvocationProvenance {
	readonly identity: LlvmToolIdentity;
	readonly depth: number;
	readonly code: number | null;
	readonly reason: 'exited' | 'startup-failure' | 'runtime-error';
}
export interface LlvmToolResult {
	readonly code: number;
	readonly provenance: Readonly<{
		root: LlvmToolIdentity;
		/** Completion order, including child startup/runtime failures. Contains no argv/env. */
		invocations: readonly LlvmToolInvocationProvenance[];
	}>;
}
export interface LlvmToolHost {
	readonly identities: Readonly<Record<LlvmToolExecutable, LlvmToolIdentity>>;
	run(invocation: LlvmToolInvocation): LlvmToolResult;
	runAsync(invocation: LlvmToolInvocation, create: CreateLlvmAsyncToolBindings): Promise<LlvmToolResult>;
	/** Releases compiled-module references. CPU-loop cancellation belongs to the owning Worker. */
	dispose(): void;
}

export const tools = ['clang', 'wasm-ld'] as const;
const MAX_ENTRIES = 4096;
const MAX_TEXT_BYTES = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const linkers = new Set(['wasm-ld', 'ld.lld', '/usr/bin/wasm-ld', '/usr/bin/ld.lld']);

export function invalid(message: string): never {
	throw new LlvmToolHostError('INVALID_ARGUMENT', message);
}
function safeText(value: unknown, label: string): string {
	if (typeof value !== 'string' || value.includes('\0') || value.length > MAX_TEXT_BYTES) invalid(`${label} must be bounded text without NUL`);
	const bytes = encoder.encode(value);
	if (bytes.length > MAX_TEXT_BYTES || decoder.decode(bytes) !== value) invalid(`${label} must be valid UTF-8 text`);
	return value;
}
function snapshotInvocation(value: LlvmToolInvocation, allowEmptyArgv0 = false): LlvmToolInvocation {
	if (!value || !tools.includes(value.executable)) invalid('Unknown pinned LLVM executable');
	if (!Array.isArray(value.argv) || value.argv.length < 1 || value.argv.length > MAX_ENTRIES) invalid('argv must contain 1..4096 arguments');
	const argv = Object.freeze(value.argv.map((arg) => safeText(arg, 'argv')));
	if (!argv[0] && !allowEmptyArgv0) invalid('argv[0] must not be empty');
	const cwd = safeText(value.cwd, 'cwd');
	if (!cwd.startsWith('/') || encoder.encode(cwd).length > 4096) invalid('cwd must be a bounded absolute POSIX path');
	if (!value.env || typeof value.env !== 'object' || Array.isArray(value.env)) invalid('env must be a record');
	const entries = Object.entries(value.env);
	if (entries.length > MAX_ENTRIES) invalid('env exceeds 4096 entries');
	const env: Record<string, string> = Object.create(null);
	let textBytes = encoder.encode(cwd).length + argv.reduce((sum, arg) => sum + encoder.encode(arg).length, 0);
	for (const [name, raw] of entries) {
		const key = safeText(name, 'env name'), entry = safeText(raw, 'env value');
		if (!key || key.includes('=')) invalid('Environment names must be nonempty and exclude =');
		textBytes += encoder.encode(key).length + 1 + encoder.encode(entry).length;
		if (textBytes > MAX_TEXT_BYTES) invalid('Invocation text exceeds one MiB');
		env[key] = entry;
	}
	if (textBytes > MAX_TEXT_BYTES) invalid('Invocation text exceeds one MiB');
	return Object.freeze({ executable: value.executable, argv, cwd, env: Object.freeze(env) });
}
const isPromise = (value: unknown): boolean => Boolean(value && (typeof value === 'object' || typeof value === 'function') && typeof (value as { then?: unknown }).then === 'function');

type PreparedTool = { identity: LlvmToolIdentity; module: WebAssembly.Module };

export async function compilePinnedTool(
	tool: { executable: LlvmToolExecutable; bytes: Uint8Array<ArrayBuffer>; sha256: string },
	signal?: AbortSignal
): Promise<PreparedTool> {
	signal?.throwIfAborted();
	let module: WebAssembly.Module;
	try {
		module = await waitForRuntimeAssetOperation(WebAssembly.compile(tool.bytes), signal);
	} catch (cause) {
		signal?.throwIfAborted();
		throw new LlvmToolHostError('COMPILE_FAILED', `Pinned ${tool.executable} is not a supported Wasm module`, { cause });
	}
	return { identity: { executable: tool.executable, sha256: tool.sha256, bytes: tool.bytes.length }, module };
}

export async function createToolHost(
	options: Omit<CreateLlvmToolHostOptions, 'tools'>,
	prepare: () => Promise<readonly PreparedTool[]>
): Promise<LlvmToolHost> {
	if (!options || typeof options.createBindings !== 'function') invalid('A synchronous bindings factory is required');
	const createBindings = options.createBindings;
	const validateModule = options.validateModule;
	if (options.allowClangCc1 !== undefined && typeof options.allowClangCc1 !== 'boolean') invalid('allowClangCc1 must be boolean');
	const allowClangCc1 = options.allowClangCc1 === true;
	if (validateModule !== undefined && typeof validateModule !== 'function') invalid('validateModule must be a synchronous function');
	if (options.linkerPaths !== undefined && (!Array.isArray(options.linkerPaths) || options.linkerPaths.length > 16)) invalid('Too many linker paths');
	const allowedLinkers = new Set(linkers);
	for (const path of options.linkerPaths ?? []) {
		if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\0') || path.includes('\\') || path.slice(1).split('/').some((part) => !part || part === '.' || part === '..') || encoder.encode(path).length > 4096) invalid('Linker paths must be canonical absolute filesystem paths');
		allowedLinkers.add(path);
	}
	if (options.compilerPaths !== undefined && (!Array.isArray(options.compilerPaths) || options.compilerPaths.length > 16 || !allowClangCc1)) invalid('Compiler paths require allowClangCc1 and at most 16 entries');
	const allowedCompilers = new Set<string>();
	for (const path of options.compilerPaths ?? []) {
		const value = safeText(path, 'Compiler path');
		if (!value.startsWith('/') || value.includes('\\') || value.slice(1).split('/').some((part) => !part || part === '.' || part === '..') || encoder.encode(value).length > 4096 || allowedLinkers.has(value)) invalid('Compiler paths must be distinct canonical absolute filesystem paths');
		allowedCompilers.add(value);
	}
	const prepared = await prepare();
	const modules = new Map<LlvmToolExecutable, WebAssembly.Module>();
	for (const tool of prepared) {
		try {
			if (isPromise(validateModule?.(tool.identity.executable, tool.module))) invalid('Module validation must be synchronous');
			modules.set(tool.identity.executable, tool.module);
		}
		catch (cause) { throw new LlvmToolHostError('COMPILE_FAILED', `Pinned ${tool.identity.executable} is not a supported Wasm module`, { cause }); }
	}
	const identities = Object.freeze(Object.fromEntries(prepared.map((tool) => [tool.identity.executable,
		Object.freeze(tool.identity)
	])) as Record<LlvmToolExecutable, LlvmToolIdentity>);
	let disposed = false, running = false;

	const childError = (error: unknown) =>
		error instanceof LlvmToolHostError && error.code === 'STARTUP_FAILED' ? -1 : -2;

	// Keep the ABI decoder, child admission, exit validation and provenance identical
	// across both entry points. Only the JSPI driver can yield between these phases.
	function frame(invocation: LlvmToolInvocation, depth: number, trace: LlvmToolInvocationProvenance[]) {
		const identity = identities[invocation.executable];
		const context = Object.freeze({ ...invocation, identity, depth });
		let started = false;
		let code: number | null = null;
		let failure: LlvmToolHostError | undefined;

		function instantiate(
			bindings: LlvmToolBindings | LlvmAsyncToolBindings,
			runChild: (child: LlvmToolInvocation) => number | Promise<number>,
			jspi?: Jspi
		) {
			let instance: WebAssembly.Instance | undefined;
			if (!bindings || isPromise(bindings) || typeof bindings.run !== 'function' || typeof bindings.dispose !== 'function' || !bindings.imports || typeof bindings.imports !== 'object') {
				throw new LlvmToolHostError('STARTUP_FAILED', 'Bindings must provide imports, run and dispose');
			}
			if (Object.hasOwn(bindings.imports, 'wasm_idle_tool_host')) throw new LlvmToolHostError('STARTUP_FAILED', 'The tool host owns wasm_idle_tool_host imports');
			const exec = (programPtr: number, programLen: number, argvPtr: number, argc: number, envPtr: number, envc: number, flags: number): number | Promise<number> => {
				try {
					if (!instance || invocation.executable !== 'clang' || depth !== 1 || disposed) return -1;
					const memory = instance.exports.memory;
					if (!(memory instanceof WebAssembly.Memory)) return -1;
					const u32 = (value: number) => {
						if (!Number.isInteger(value) || value < -2147483648 || value > 0xffffffff) invalid('Invalid exec_v1 integer');
						return value >>> 0;
					};
					let textBytes = 0;
					const span = (pointer: number, length: number) => {
						const offset = u32(pointer), bytes = u32(length), buffer = memory.buffer;
						if (offset + bytes > buffer.byteLength) invalid('exec_v1 memory range is outside the caller');
						return new Uint8Array(buffer, offset, bytes);
					};
					const text = (pointer: number, length: number) => {
						textBytes += u32(length);
						if (textBytes > MAX_TEXT_BYTES) invalid('exec_v1 text exceeds one MiB');
						const value = decoder.decode(span(pointer, length));
						if (value.includes('\0')) invalid('exec_v1 text includes NUL');
						return value;
					};
					const table = (pointer: number, count: number) => {
						const n = u32(count);
						if (n > MAX_ENTRIES) invalid('exec_v1 table exceeds 4096 entries');
						const bytes = span(pointer, n * 8);
						const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
						return Array.from({ length: n }, (_, i) => text(view.getUint32(i * 8, true), view.getUint32(i * 8 + 4, true)));
					};
					if (flags !== 0 && flags !== 1) return -1;
					const program = text(programPtr, programLen);
					const argv = table(argvPtr, argc);
					// The multicall driver uses an empty self path without a command
					// namespace, or its exact resolved path when PATH contains one.
					// Both forms execute the same pinned module and preserve native argv.
					const compilerChild = allowClangCc1 && argv[0] === program && (program === '' || allowedCompilers.has(program)) && argv[1] === 'clang' && (argv[2] === '-cc1' || argv[2] === '-cc1as');
					if (!compilerChild && !allowedLinkers.has(program)) return -1;
					let env: Readonly<Record<string, string>>;
					if (flags === 1) {
						u32(envPtr); // An empty SmallVector may still have a non-null data pointer.
						if (u32(envc) !== 0) return -1;
						env = invocation.env;
					} else {
						const explicit: Record<string, string> = Object.create(null);
						for (const entry of table(envPtr, envc)) {
							const separator = entry.indexOf('=');
							if (separator < 1) return -1;
							const name = entry.slice(0, separator);
							if (Object.hasOwn(explicit, name)) return -1;
							explicit[name] = entry.slice(separator + 1);
						}
						env = explicit;
					}
					const child = snapshotInvocation({ executable: compilerChild ? 'clang' : 'wasm-ld', argv, cwd: invocation.cwd, env }, compilerChild);
					try {
						const result = runChild(child);
						return typeof result === 'number' ? result : result.catch(childError);
					} catch (error) { return childError(error); }
				} catch { return -1; }
			};
			instance = new WebAssembly.Instance(modules.get(invocation.executable)!, {
				...bindings.imports,
				wasm_idle_tool_host: { exec_v1: jspi ? new jspi.Suspending(exec) : exec }
			});
			started = true;
			return instance;
		}

		function exit(result: { readonly code: number }) {
			if (!result || isPromise(result) || !Number.isSafeInteger(result.code) || result.code < 0 || result.code > 0x7fffffff) {
				throw new LlvmToolHostError('RUNTIME_ERROR', 'Tool result must contain a nonnegative int32 exit code');
			}
			code = result.code;
		}
		function fail(cause: unknown) {
			const phase = started ? 'RUNTIME_ERROR' : 'STARTUP_FAILED';
			failure = cause instanceof LlvmToolHostError && cause.code === phase ? cause :
				new LlvmToolHostError(phase, `Cannot ${started ? 'run' : 'start'} pinned ${invocation.executable}`, { cause });
		}
		function disposalFailed(cause: unknown) {
			failure = new LlvmToolHostError('RUNTIME_ERROR', `Cannot dispose pinned ${invocation.executable} bindings`, { cause });
		}
		function finish() {
			trace.push(Object.freeze({ identity, depth, code: failure ? null : code,
				reason: failure ? (failure.code === 'STARTUP_FAILED' ? 'startup-failure' : 'runtime-error') : 'exited' }));
			if (failure) throw failure;
			return code!;
		}
		return { context, instantiate, exit, fail, disposalFailed, finish };
	}

	function begin(value: LlvmToolInvocation) {
		if (disposed) throw new LlvmToolHostError('DISPOSED', 'LLVM tool host has been disposed');
		if (running) throw new LlvmToolHostError('BUSY', 'Public run() is not reentrant');
		const invocation = snapshotInvocation(value);
		const trace: LlvmToolInvocationProvenance[] = [];
		const result = (code: number) => Object.freeze({
			code, provenance: Object.freeze({ root: identities[invocation.executable], invocations: Object.freeze(trace) })
		});
		running = true;
		return { invocation, trace, result };
	}

	return Object.freeze({
		identities,
		run(value: LlvmToolInvocation) {
			const job = begin(value);
			function execute(invocation: LlvmToolInvocation, depth: number): number {
				const task = frame(invocation, depth, job.trace);
				let bindings: LlvmToolBindings | undefined;
				try {
					bindings = createBindings(task.context);
					const instance = task.instantiate(bindings, child => execute(child, depth + 1));
					task.exit(bindings.run(instance));
				} catch (cause) { task.fail(cause); }
				try {
					if (typeof bindings?.dispose === 'function' && isPromise(bindings.dispose()))
						throw new Error('Bindings disposal must be synchronous');
				} catch (cause) { task.disposalFailed(cause); }
				return task.finish();
			}
			try { return job.result(execute(job.invocation, 1)); }
			finally { running = false; }
		},
		async runAsync(value: LlvmToolInvocation, create: CreateLlvmAsyncToolBindings) {
			if (typeof create !== 'function') invalid('An asynchronous bindings factory is required');
			const jspi = getJspi();
			if (!jspi) throw new LlvmToolHostError('STARTUP_FAILED', 'Async LLVM execution requires WebAssembly JSPI');
			const job = begin(value);
			async function execute(invocation: LlvmToolInvocation, depth: number): Promise<number> {
				const task = frame(invocation, depth, job.trace);
				let bindings: LlvmAsyncToolBindings | undefined;
				try {
					bindings = await create(task.context);
					const instance = task.instantiate(bindings, child => execute(child, depth + 1), jspi);
					task.exit(await bindings.run(instance));
				} catch (cause) { task.fail(cause); }
				// The parent must not resume until the child's files and descriptors close.
				try { if (typeof bindings?.dispose === 'function') await bindings.dispose(); }
				catch (cause) { task.disposalFailed(cause); }
				return task.finish();
			}
			try { return job.result(await execute(job.invocation, 1)); }
			finally { running = false; }
		},
		dispose() {
			if (running) throw new LlvmToolHostError('BUSY', 'Dispose the owning Worker to stop an active tool');
			disposed = true; modules.clear();
		}
	});
}
