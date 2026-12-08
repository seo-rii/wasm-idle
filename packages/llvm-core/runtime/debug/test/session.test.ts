import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';

import { beforeAll, describe, expect, it, vi } from 'vitest';

import { DapMessageParser, DebugPortStream, encodeDapMessage } from '../src/dap-client.js';
import { BrowserLldbSession, DapProtocolError } from '../src/session.js';
import { SharedByteQueue } from '../src/shared-byte-queue.js';
import type {
	BrowserLldbCallbackKind,
	BrowserLldbSessionOptions,
	DapRequest,
	DapResponse,
	DapEvent,
	DebugWorkerInboundMessage,
	DebugWorkerOutboundMessage,
	RuntimeManifestV2,
	SharedByteQueueDescriptor,
	WorkerLike
} from '../src/types.js';

const hash = 'a'.repeat(64);
const assetHash = 'a647260c0a2f386cdb893fdc303169041dcf2955da1fa881501863ec8b968785';
const validWasmModule = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
const debuggerStartupOutput = [
	{ channel: 'stdout', data: 'the module name is /workspace/program.wasm\n' },
	{ channel: 'stderr', data: 'LLDB diagnostic: ' },
	{ channel: 'stderr', data: 'starting adapter\n' }
] as const;
const manifest: RuntimeManifestV2 = {
	manifestVersion: 2,
	version: 'test',
	defaultTarget: 'wasm32-wasi',
	compiler: {
		memfs: { asset: 'memfs.zip', argv0: 'memfs' },
		clang: { asset: 'clang.zip', argv0: 'clang' },
		lld: { asset: 'lld.zip', argv0: 'wasm-ld' },
		sysroot: { asset: 'sysroot.tar.zip' },
		provenance: {
			name: 'clang',
			version: '22.1.8',
			revision: 'ca7933e47d3a3451d81e72ac174dcb5aa28b59d1'
		}
	},
	targets: {
		'wasm32-wasi': {
			artifactFormat: 'wasi-core-wasm',
			execution: { kind: 'wasi-preview1' }
		}
	},
	clangd: { js: 'clangd.js', wasm: 'clangd.wasm' },
	debugger: {
		protocolVersion: 1,
		transport: 'shared-ring-v1',
		lldb: {
			js: 'lldb.js',
			wasm: 'lldb.wasm',
			worker: 'lldb.pthread.mjs',
			jsSha256: assetHash,
			wasmSha256: assetHash,
			workerSha256: assetHash,
			llvmVersion: '22.1.8',
			llvmRevision: 'ca7933e47d3a3451d81e72ac174dcb5aa28b59d1',
			patchesSha256: hash
		},
		targetRuntime: {
			name: 'wamr',
			js: 'wamr.js',
			wasm: 'wamr.wasm',
			worker: 'wamr.worker.mjs',
			jsSha256: assetHash,
			wasmSha256: assetHash,
			workerSha256: assetHash,
			revision: '25bd7eb63e828e4bd242cc9b38d260b4b31c6605'
		},
		capabilities: {
			breakpoints: true,
			stepping: true,
			stackTrace: true,
			locals: true,
			globals: true,
			readMemory: true,
			writeMemory: true,
			evaluateExpressions: false,
			dataBreakpoints: false,
			wasmThreads: false
		}
	}
};

class FakeWorker implements WorkerLike {
	readonly received: DebugWorkerInboundMessage[] = [];
	readonly transferLists: Transferable[][] = [];
	readonly requests: DapRequest[] = [];
	readonly responseDelayMs = new Map<string, number>();
	private readonly listeners = new Set<
		(event: MessageEvent<DebugWorkerOutboundMessage>) => void
	>();
	private readonly errorListeners = new Set<(event: ErrorEvent) => void>();
	private readonly messageErrorListeners = new Set<(event: MessageEvent<unknown>) => void>();
	private terminated = false;
	private dapOutput?: SharedByteQueue | DebugPortStream;

	constructor(
		readonly kind: 'lldb' | 'target',
		readonly commands: string[],
		private readonly failAfterReady = false,
		private readonly suppressReady = false,
		private readonly suppressedResponses = new Set<string>(),
		private readonly initializeBody: unknown = {
			supportsConfigurationDoneRequest: true,
			supportsReadMemoryRequest: true,
			supportsWriteMemoryRequest: true
		}
	) {}

	postMessage(message: DebugWorkerInboundMessage, transfer: Transferable[] = []) {
		this.received.push(message);
		this.transferLists.push(transfer);
		if (message.type === 'initialize-target-private') {
			this.emit({ type: 'ready', worker: 'target', generation: message.generation });
		}
		if (message.type === 'initialize-lldb-private') {
			this.dapOutput = new DebugPortStream(message.dapPort);
			void this.runAdapter(this.dapOutput, this.dapOutput).catch(() => undefined);
			this.emit({ type: 'ready', worker: 'lldb', generation: message.generation });
		}
		if (message.type === 'initialize-target') {
			const stdout = new SharedByteQueue(message.stdout);
			stdout.tryWrite(new TextEncoder().encode('target output\n'));
			stdout.close();
			if (!this.suppressReady) {
				this.emit({
					type: 'memory',
					worker: 'target',
					bytes: 256,
					generation: message.generation
				});
				this.emit({
					type: 'ready',
					worker: 'target',
					generation: message.generation
				});
				if (this.failAfterReady) {
					this.emit({
						type: 'error',
						worker: 'target',
						generation: message.generation,
						message: 'target failed after ready'
					});
				}
			}
		}
		if (message.type === 'initialize-lldb') {
			if (!this.suppressReady) {
				for (const output of debuggerStartupOutput) {
					this.emit({ type: 'output', ...output, generation: message.generation });
				}
				this.emit({
					type: 'memory',
					worker: 'lldb',
					bytes: 512,
					generation: message.generation
				});
				this.emit({
					type: 'ready',
					worker: 'lldb',
					generation: message.generation
				});
				this.dapOutput = new SharedByteQueue(message.dapOutput);
				void this.runAdapter(new SharedByteQueue(message.dapInput), this.dapOutput).catch(
					() => undefined
				);
			}
		}
	}

	addEventListener(
		type: 'message',
		listener: (event: MessageEvent<DebugWorkerOutboundMessage>) => void
	): void;
	addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
	addEventListener(type: 'messageerror', listener: (event: MessageEvent<unknown>) => void): void;
	addEventListener(
		type: 'message' | 'error' | 'messageerror',
		listener:
			| ((event: MessageEvent<DebugWorkerOutboundMessage>) => void)
			| ((event: ErrorEvent) => void)
			| ((event: MessageEvent<unknown>) => void)
	) {
		if (type === 'message') {
			this.listeners.add(
				listener as (event: MessageEvent<DebugWorkerOutboundMessage>) => void
			);
		} else if (type === 'error') {
			this.errorListeners.add(listener as (event: ErrorEvent) => void);
		} else {
			this.messageErrorListeners.add(listener as (event: MessageEvent<unknown>) => void);
		}
	}

	removeEventListener(
		type: 'message',
		listener: (event: MessageEvent<DebugWorkerOutboundMessage>) => void
	): void;
	removeEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
	removeEventListener(
		type: 'messageerror',
		listener: (event: MessageEvent<unknown>) => void
	): void;
	removeEventListener(
		type: 'message' | 'error' | 'messageerror',
		listener:
			| ((event: MessageEvent<DebugWorkerOutboundMessage>) => void)
			| ((event: ErrorEvent) => void)
			| ((event: MessageEvent<unknown>) => void)
	) {
		if (type === 'message') {
			this.listeners.delete(
				listener as (event: MessageEvent<DebugWorkerOutboundMessage>) => void
			);
		} else if (type === 'error') {
			this.errorListeners.delete(listener as (event: ErrorEvent) => void);
		} else {
			this.messageErrorListeners.delete(listener as (event: MessageEvent<unknown>) => void);
		}
	}

	terminate() {
		this.terminated = true;
	}

	get isTerminated() {
		return this.terminated;
	}

	emitFinalOutputAndExit(output: string, exitCode = 0) {
		const initialization = this.received.find(
			(message) => message.type === 'initialize-target'
		);
		if (!initialization || initialization.type !== 'initialize-target') {
			throw new Error('target worker was not initialized');
		}
		const stderr = new SharedByteQueue(initialization.stderr);
		stderr.tryWrite(new TextEncoder().encode(output));
		stderr.close();
		this.emit({
			type: 'exit',
			exitCode,
			generation: initialization.generation
		});
	}

	emitRaw(message: unknown) {
		this.emit(message as DebugWorkerOutboundMessage);
	}

	async emitDapEvent(event: DapEvent) {
		if (!this.dapOutput) throw new Error('LLDB DAP output was not initialized');
		await this.dapOutput.write(encodeDapMessage(event));
	}

	async respondDapRequest(
		request: DapRequest,
		response: { success?: boolean; body?: unknown; message?: string } = {}
	) {
		if (!this.dapOutput) throw new Error('LLDB DAP output was not initialized');
		const message: DapResponse = {
			seq: this.commands.length + 1_000,
			type: 'response',
			request_seq: request.seq,
			command: request.command,
			success: response.success !== false,
			...(response.body === undefined ? {} : { body: response.body }),
			...(response.message === undefined ? {} : { message: response.message })
		};
		await this.dapOutput.write(encodeDapMessage(message));
	}

	private emit(message: DebugWorkerOutboundMessage) {
		for (const listener of this.listeners) {
			listener({ data: message } as MessageEvent<DebugWorkerOutboundMessage>);
		}
	}

	private async runAdapter(
		input: Pick<SharedByteQueue, 'read'>,
		output: Pick<SharedByteQueue, 'write'>
	) {
		const parser = new DapMessageParser();
		const chunk = new Uint8Array(31);
		let pendingAttach: DapRequest | undefined;
		while (!this.terminated) {
			const length = await input.read(chunk);
			if (length === 0) return;
			for (const message of parser.push(chunk.slice(0, length))) {
				if (message.type !== 'request') continue;
				const request = message as DapRequest;
				this.requests.push(request);
				this.commands.push(request.command);
				if (request.command === 'attach') {
					pendingAttach = request;
					const initialized: DapEvent = {
						seq: this.commands.length + 100,
						type: 'event',
						event: 'initialized'
					};
					await output.write(encodeDapMessage(initialized));
					continue;
				}
				if (this.suppressedResponses.has(request.command)) continue;
				const responseDelayMs = this.responseDelayMs.get(request.command);
				if (responseDelayMs !== undefined) {
					await new Promise((resolve) => setTimeout(resolve, responseDelayMs));
				}
				const response: DapResponse = {
					seq: this.commands.length + 100,
					type: 'response',
					request_seq: request.seq,
					command: request.command,
					success: true,
					body:
						request.command === 'initialize'
							? this.initializeBody
							: request.command === 'setBreakpoints'
								? {
										breakpoints: (
											(request.arguments as { lines?: number[] } | undefined)
												?.lines ?? []
										).map((line) => ({ verified: false, line }))
									}
								: {}
				};
				await output.write(encodeDapMessage(response));
				if (
					request.command === 'configurationDone' &&
					pendingAttach &&
					!this.suppressedResponses.has('attach')
				) {
					const attachResponse: DapResponse = {
						seq: this.commands.length + 101,
						type: 'response',
						request_seq: pendingAttach.seq,
						command: pendingAttach.command,
						success: true,
						body: {}
					};
					pendingAttach = undefined;
					await output.write(encodeDapMessage(attachResponse));
				}
			}
		}
	}
}

describe('BrowserLldbSession', () => {
	beforeAll(async () => {
		// Node's first Response use can compile Undici's llhttp Wasm. Initialize it
		// before the spies so exact compile counts cover only debugger runtimes.
		await new Response('initialize fetch globals').text();
	});

	it('gates compiled modules on the producer contract and creates fresh workers and queues', async () => {
		const runtimeBytes = Uint8Array.of(...validWasmModule, 0, 2, 1, 77);
		const wasmSha256 = createHash('sha256').update(runtimeBytes).digest('hex');
		const runtimeManifest = structuredClone(manifest);
		for (const asset of [
			runtimeManifest.debugger.lldb,
			runtimeManifest.debugger.targetRuntime
		]) {
			asset.moduleInstantiation = 'emscripten-instantiate-wasm-v1';
			asset.wasmSha256 = wasmSha256;
		}
		const sessions: BrowserLldbSession[] = [];
		const workers: FakeWorker[] = [];
		const createdAfter: number[] = [];
		let fetches = 0;
		const compile = vi.spyOn(WebAssembly, 'compile');
		try {
			for (const cacheEnabled of [undefined, false, true, true]) {
				const session = new BrowserLldbSession({
					manifest: runtimeManifest,
					compiledModuleCache: cacheEnabled,
					runtimeBaseUrl: 'https://cdn.example/debug/',
					module: validWasmModule.slice(),
					sources: [],
					fetchImpl: async (url) => {
						fetches++;
						return new Response(
							String(url).endsWith('.wasm') ? runtimeBytes : 'debug-asset'
						);
					},
					workerFactory: (kind) => {
						createdAfter.push(fetches);
						const worker = new FakeWorker(kind, []);
						workers.push(worker);
						return worker;
					},
					requestTimeoutMs: 1_000,
					readyTimeoutMs: 1_000
				});
				sessions.push(session);
				await session.initialize();
				await session.dispose();
			}
			const initializations = workers.map((worker) =>
				worker.received.find(
					(message) =>
						message.type === 'initialize-lldb' || message.type === 'initialize-target'
				)!
			);
			const modules = initializations.map((message) =>
				'compiledModule' in message ? message.compiledModule : undefined
			);
			expect(modules.slice(0, 4)).toEqual([undefined, undefined, undefined, undefined]);
			expect(modules[4]).toBeInstanceOf(WebAssembly.Module);
			expect(modules.slice(4).every((module) => module === modules[4])).toBe(true);
			expect(compile).toHaveBeenCalledTimes(1);
			expect(createdAfter).toEqual([6, 6, 12, 12, 18, 18, 24, 24]);
			expect(new Set(workers).size).toBe(8);
			const queues = initializations.map((message) =>
				message.type === 'initialize-lldb'
					? message.dapInput.data
					: message.type === 'initialize-target'
						? message.stdin!.data
						: undefined
			);
			expect(new Set(queues).size).toBe(8);
			for (const worker of workers) {
				expect(
					worker.transferLists.flat().some((value) => value instanceof WebAssembly.Module)
				).toBe(false);
			}
		} finally {
			compile.mockRestore();
			await Promise.all(sessions.map((session) => session.dispose()));
		}
	});

	it('does not compile unsupported legacy glue or bypass integrity after a module-cache hit', async () => {
		const runtimeBytes = Uint8Array.of(...validWasmModule, 0, 2, 1, 78);
		const runtimeManifest = structuredClone(manifest);
		for (const asset of [
			runtimeManifest.debugger.lldb,
			runtimeManifest.debugger.targetRuntime
		]) {
			asset.wasmSha256 = createHash('sha256').update(runtimeBytes).digest('hex');
		}
		const compile = vi.spyOn(WebAssembly, 'compile');
		const workers: FakeWorker[] = [];
		try {
			for (const mode of ['legacy', 'enabled', 'corrupt']) {
				if (mode !== 'legacy')
					for (const asset of [
						runtimeManifest.debugger.lldb,
						runtimeManifest.debugger.targetRuntime
					])
						asset.moduleInstantiation = 'emscripten-instantiate-wasm-v1';
				const session = new BrowserLldbSession({
					manifest: runtimeManifest,
					compiledModuleCache: true,
					runtimeBaseUrl: 'https://cdn.example/debug/',
					module: validWasmModule.slice(),
					sources: [],
					fetchImpl: async (url) =>
						new Response(
							String(url).endsWith('.wasm')
								? runtimeBytes
								: mode === 'corrupt' && String(url).endsWith('wamr.worker.mjs')
									? 'changed-worker'
									: 'debug-asset'
						),
					workerFactory: (kind) => {
						const worker = new FakeWorker(kind, []);
						workers.push(worker);
						return worker;
					},
					requestTimeoutMs: 1_000,
					readyTimeoutMs: 1_000
				});
				try {
					if (mode === 'corrupt')
						await expect(session.initialize()).rejects.toThrow(/SHA-256 mismatch/u);
					else await session.initialize();
					if (mode === 'legacy') expect(compile).not.toHaveBeenCalled();
				} finally {
					await session.dispose();
				}
			}
			expect(workers).toHaveLength(4);
			expect(compile).toHaveBeenCalledTimes(1);
		} finally {
			compile.mockRestore();
		}
	});

	it('does not create workers when disposal races a shared pending compile', async () => {
		const runtimeBytes = Uint8Array.of(...validWasmModule, 0, 2, 1, 79);
		const runtimeManifest = structuredClone(manifest);
		for (const asset of [
			runtimeManifest.debugger.lldb,
			runtimeManifest.debugger.targetRuntime
		]) {
			asset.moduleInstantiation = 'emscripten-instantiate-wasm-v1';
			asset.wasmSha256 = createHash('sha256').update(runtimeBytes).digest('hex');
		}
		let resolveCompile!: (module: WebAssembly.Module) => void;
		let notifyCompile!: () => void;
		const began = new Promise<void>((resolve) => {
			notifyCompile = resolve;
		});
		const compile = vi.spyOn(WebAssembly, 'compile').mockImplementation(() => {
			notifyCompile();
			return new Promise((resolve) => {
				resolveCompile = resolve;
			});
		});
		const workerFactory = vi.fn((kind: 'lldb' | 'target') => new FakeWorker(kind, []));
		const session = new BrowserLldbSession({
			manifest: runtimeManifest,
			compiledModuleCache: true,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			fetchImpl: async (url) =>
				new Response(String(url).endsWith('.wasm') ? runtimeBytes : 'debug-asset'),
			workerFactory
		});
		try {
			const initializing = session.initialize();
			const rejected = expect(initializing).rejects.toThrow(/disposed/u);
			await began;
			await session.dispose();
			await rejected;
			resolveCompile(new WebAssembly.Module(runtimeBytes));
			await Promise.resolve();
			expect(workerFactory).not.toHaveBeenCalled();
		} finally {
			compile.mockRestore();
			await session.dispose();
		}
	});

	it('keeps replacement session buffers isolated from delayed previous-session cleanup', async () => {
		const sessions: BrowserLldbSession[] = [];
		const queues: SharedByteQueueDescriptor[][] = [];
		try {
			for (let index = 0; index < 2; index += 1) {
				const workers: FakeWorker[] = [];
				const session = new BrowserLldbSession({
					manifest,
					runtimeBaseUrl: 'https://cdn.example/debug/',
					module: validWasmModule.slice(),
					sources: [],
					workerFactory: (kind) => {
						const worker = new FakeWorker(kind, []);
						workers.push(worker);
						return worker;
					},
					fetchImpl: async () => new Response('debug-asset'),
					requestTimeoutMs: 1_000,
					readyTimeoutMs: 1_000
				});
				sessions.push(session);
				await session.initialize();
				const messages = workers.flatMap((worker) => worker.received);
				const target = messages.find((message) => message.type === 'initialize-target');
				const lldb = messages.find((message) => message.type === 'initialize-lldb');
				if (!target || !lldb) throw new Error('session workers were not initialized');
				queues.push([
					lldb.dapInput,
					lldb.dapOutput,
					target.rspInput,
					target.rspOutput,
					target.stdin,
					target.stdout,
					target.stderr
				]);
				if (index === 0) await session.dispose();
			}
			expect(
				new Set(queues.flat().flatMap(({ control, data }) => [control, data])).size
			).toBe(28);
			const replacementHeaders = queues[1].map(({ control }) =>
				Array.from(new Int32Array(control))
			);
			for (const descriptor of queues[0]) new SharedByteQueue(descriptor).close();
			expect(queues[1].map(({ control }) => Array.from(new Int32Array(control)))).toEqual(
				replacementHeaders
			);
		} finally {
			await Promise.all(sessions.map((session) => session.dispose()));
		}
	});

	it.each([
		['null body', null],
		['array body', []],
		['non-boolean read capability', { supportsReadMemoryRequest: 'yes' }],
		['non-boolean write capability', { supportsWriteMemoryRequest: 'yes' }]
	])('rejects an invalid DAP initialize capability %s', async (_label, initializeBody) => {
		const workers: FakeWorker[] = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [{ path: '/workspace/main.cpp', content: 'int main() { return 0; }' }],
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, [], false, false, new Set(), initializeBody);
				workers.push(worker);
				return worker;
			},
			fetchImpl: async () => new Response('debug-asset'),
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});

		await expect(session.initialize()).rejects.toBeInstanceOf(DapProtocolError);
		expect(workers).toHaveLength(2);
		expect(workers.every((worker) => worker.isTerminated)).toBe(true);
	});

	it('connects before breakpoints and starts the target only after configurationDone', async () => {
		const commands: string[] = [];
		const workers: FakeWorker[] = [];
		const output: string[] = [];
		const memory: string[] = [];
		const deferredResponses = new Set<string>();
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [{ path: '/workspace/main.cpp', content: 'int main() { return 0; }' }],
			breakpoints: [
				{
					source: { path: '/workspace/main.cpp' },
					lines: [1]
				}
			],
			launch: {
				program: '/workspace/program.wasm',
				args: ['first', 'second'],
				env: { MODE: 'debug' },
				cwd: '/workspace'
			},
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, commands, false, false, deferredResponses);
				workers.push(worker);
				return worker;
			},
			fetchImpl: async () => new Response('debug-asset'),
			onOutput: (channel, value) => output.push(`${channel}:${value}`),
			onMemory: (worker, bytes) => memory.push(`${worker}:${bytes}`),
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});

		await expect(session.initialize()).resolves.toMatchObject({
			supportsConfigurationDoneRequest: true,
			supportsReadMemoryRequest: true,
			supportsWriteMemoryRequest: true
		});
		expect(commands).toEqual(['initialize', 'attach', 'setBreakpoints', 'configurationDone']);
		expect(memory).toEqual(['target:256', 'lldb:512']);
		const lldbWorker = workers.find((worker) => worker.kind === 'lldb');
		expect(
			lldbWorker?.requests.find((request) => request.command === 'attach')?.arguments
		).toMatchObject({
			program: '/workspace/program.wasm',
			attachCommands: [
				expect.stringMatching(/^process connect --plugin wasm wasm-messageport:\/\//)
			]
		});
		await expect.poll(() => output.join('')).toContain('stdout:target output\n');
		const targetInit = workers
			.flatMap((worker) => worker.received)
			.find((message) => message.type === 'initialize-target');
		const lldbInit = workers
			.flatMap((worker) => worker.received)
			.find((message) => message.type === 'initialize-lldb');
		expect(targetInit).toMatchObject({
			type: 'initialize-target',
			args: ['first', 'second'],
			env: { MODE: 'debug' },
			cwd: '/workspace',
			workspaceFiles: [
				{
					path: '/workspace/main.cpp',
					content: 'int main() { return 0; }'
				}
			]
		});
		expect(lldbInit).toMatchObject({
			type: 'initialize-lldb',
			sources: [{ path: '/workspace/main.cpp' }]
		});
		expect(session.getResolvedBreakpoints('/workspace/main.cpp')).toEqual([
			{
				verified: false,
				line: 1,
				source: { path: '/workspace/main.cpp' }
			}
		]);
		await lldbWorker?.emitDapEvent({
			seq: 500,
			type: 'event',
			event: 'breakpoint',
			body: {
				reason: 'changed',
				breakpoint: {
					verified: true,
					line: 1,
					source: { path: '/workspace/main.cpp' }
				}
			}
		});
		await expect
			.poll(() => session.getResolvedBreakpoints('/workspace/main.cpp'))
			.toEqual([
				{
					verified: true,
					line: 1,
					source: { path: '/workspace/main.cpp' }
				}
			]);
		const dynamicBreakpoints = await session.setBreakpoints(
			{ path: '/workspace/main.cpp' },
			[7]
		);
		expect(dynamicBreakpoints).toEqual([
			{
				verified: false,
				line: 7,
				source: { path: '/workspace/main.cpp' }
			}
		]);
		dynamicBreakpoints[0]!.verified = true;
		dynamicBreakpoints[0]!.source!.path = '/workspace/caller-mutated.cpp';
		expect(session.getResolvedBreakpoints('/workspace/main.cpp')).toEqual([
			{
				verified: false,
				line: 7,
				source: { path: '/workspace/main.cpp' }
			}
		]);
		const breakpointSnapshot = session.getResolvedBreakpoints('/workspace/main.cpp');
		breakpointSnapshot[0]!.verified = true;
		breakpointSnapshot[0]!.source!.path = '/workspace/snapshot-mutated.cpp';
		expect(session.getResolvedBreakpoints('/workspace/main.cpp')).toEqual([
			{
				verified: false,
				line: 7,
				source: { path: '/workspace/main.cpp' }
			}
		]);
		const disposeMutatingEventListener = session.onEvent((event) => {
			if (event.seq !== 501) return;
			const body = event.body as { breakpoint?: { source?: { path: string } } } | undefined;
			if (body?.breakpoint?.source) {
				body.breakpoint.source.path = '/workspace/listener-mutated.cpp';
			}
			disposeMutatingEventListener();
		});
		await lldbWorker?.emitDapEvent({
			seq: 501,
			type: 'event',
			event: 'breakpoint',
			body: {
				reason: 'changed',
				breakpoint: {
					id: 77,
					verified: true,
					line: 7,
					source: { path: '/workspace/main.cpp' }
				}
			}
		});
		await expect
			.poll(() => session.getResolvedBreakpoints('/workspace/main.cpp'))
			.toEqual([
				{
					id: 77,
					verified: true,
					line: 7,
					source: { path: '/workspace/main.cpp' }
				}
			]);
		await lldbWorker?.emitDapEvent({
			seq: 502,
			type: 'event',
			event: 'breakpoint',
			body: {
				reason: 'changed',
				breakpoint: {
					id: 77,
					verified: true,
					line: 9,
					source: { path: '/workspace/helper.cpp' }
				}
			}
		});
		await expect
			.poll(() => session.getResolvedBreakpoints('/workspace/main.cpp'))
			.toEqual([
				{
					id: 77,
					verified: true,
					line: 9,
					source: { path: '/workspace/helper.cpp' }
				}
			]);
		expect(session.getResolvedBreakpoints('/workspace/helper.cpp')).toEqual([]);
		await session.setBreakpoints({ path: '/workspace/main.cpp' }, [7]);
		const staleEventReceived = new Promise<void>((resolve) => {
			const dispose = session.onEvent((event) => {
				if (event.seq !== 503) return;
				dispose();
				resolve();
			});
		});
		await lldbWorker?.emitDapEvent({
			seq: 503,
			type: 'event',
			event: 'breakpoint',
			body: {
				reason: 'changed',
				breakpoint: {
					id: 77,
					verified: true,
					line: 7,
					source: { path: '/workspace/main.cpp' }
				}
			}
		});
		await staleEventReceived;
		expect(session.getResolvedBreakpoints('/workspace/main.cpp')).toEqual([
			{
				verified: false,
				line: 7,
				source: { path: '/workspace/main.cpp' }
			}
		]);
		const malformedEventReceived = new Promise<void>((resolve) => {
			const dispose = session.onEvent((event) => {
				if (event.seq !== 504) return;
				dispose();
				resolve();
			});
		});
		await lldbWorker?.emitDapEvent({
			seq: 504,
			type: 'event',
			event: 'breakpoint',
			body: {
				reason: 'unexpected',
				breakpoint: {
					verified: true,
					line: 7,
					source: { path: '/workspace/main.cpp' }
				}
			}
		});
		await malformedEventReceived;
		expect(session.getResolvedBreakpoints('/workspace/main.cpp')).toEqual([
			{
				verified: false,
				line: 7,
				source: { path: '/workspace/main.cpp' }
			}
		]);
		const malformedBreakpointReceived = new Promise<void>((resolve) => {
			const dispose = session.onEvent((event) => {
				if (event.seq !== 505) return;
				dispose();
				resolve();
			});
		});
		await lldbWorker?.emitDapEvent({
			seq: 505,
			type: 'event',
			event: 'breakpoint',
			body: {
				reason: 'changed',
				breakpoint: {
					verified: true,
					line: 7,
					column: '3',
					source: { path: '/workspace/main.cpp' }
				}
			}
		});
		await malformedBreakpointReceived;
		expect(session.getResolvedBreakpoints('/workspace/main.cpp')).toEqual([
			{
				verified: false,
				line: 7,
				source: { path: '/workspace/main.cpp' }
			}
		]);
		const invalidLineRequestCount = lldbWorker!.requests.length;
		const invalidLineResults = await Promise.allSettled(
			[0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1].map(
				(line) => session.setBreakpoints({ path: '/workspace/main.cpp' }, [line])
			)
		);
		expect(invalidLineResults.map((result) => result.status)).toEqual(
			Array.from({ length: invalidLineResults.length }, () => 'rejected')
		);
		for (const result of invalidLineResults) {
			if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(RangeError);
		}
		expect(lldbWorker!.requests).toHaveLength(invalidLineRequestCount);
		const mutableSource = { path: '/workspace/main.cpp' };
		const sourceMutationRequestCount = lldbWorker!.requests.filter(
			(request) => request.command === 'setBreakpoints'
		).length;
		deferredResponses.add('setBreakpoints');
		const sourceMutationUpdate = session.setBreakpoints(mutableSource, [29]);
		mutableSource.path = '/workspace/caller-mutated.cpp';
		await expect
			.poll(
				() =>
					lldbWorker!.requests.filter((request) => request.command === 'setBreakpoints')
						.length
			)
			.toBe(sourceMutationRequestCount + 1);
		await lldbWorker!.respondDapRequest(
			lldbWorker!.requests.filter((request) => request.command === 'setBreakpoints').at(-1)!,
			{
				body: { breakpoints: [{ id: 129, verified: true, line: 29 }] }
			}
		);
		await expect(sourceMutationUpdate).resolves.toEqual([
			{
				id: 129,
				verified: true,
				line: 29,
				source: { path: '/workspace/main.cpp' }
			}
		]);
		const setBreakpointRequestCount = lldbWorker!.requests.filter(
			(request) => request.command === 'setBreakpoints'
		).length;
		const olderBreakpointUpdate = session.setBreakpoints({ path: '/workspace/main.cpp' }, [11]);
		const newerBreakpointUpdate = session.setBreakpoints({ path: '/workspace/main.cpp' }, [13]);
		await expect
			.poll(
				() =>
					lldbWorker!.requests.filter((request) => request.command === 'setBreakpoints')
						.length
			)
			.toBe(setBreakpointRequestCount + 2);
		const successfulRequests = lldbWorker!.requests
			.filter((request) => request.command === 'setBreakpoints')
			.slice(-2);
		const currentBreakpoints = [
			{
				id: 113,
				verified: true,
				line: 13,
				source: { path: '/workspace/main.cpp' }
			}
		];
		await lldbWorker!.respondDapRequest(successfulRequests[1]!, {
			body: { breakpoints: [{ id: 113, verified: true, line: 13 }] }
		});
		await expect(newerBreakpointUpdate).resolves.toEqual(currentBreakpoints);
		await lldbWorker!.respondDapRequest(successfulRequests[0]!, {
			body: { breakpoints: [{ id: 111, verified: true, line: 11 }] }
		});
		await expect(olderBreakpointUpdate).resolves.toEqual(currentBreakpoints);
		expect(session.getResolvedBreakpoints('/workspace/main.cpp')).toEqual(currentBreakpoints);

		const staleFailure = session.setBreakpoints({ path: '/workspace/main.cpp' }, [17]);
		const latestSuccess = session.setBreakpoints({ path: '/workspace/main.cpp' }, [19]);
		await expect
			.poll(
				() =>
					lldbWorker!.requests.filter((request) => request.command === 'setBreakpoints')
						.length
			)
			.toBe(setBreakpointRequestCount + 4);
		const failureRequests = lldbWorker!.requests
			.filter((request) => request.command === 'setBreakpoints')
			.slice(-2);
		const latestBreakpoints = [
			{
				id: 119,
				verified: true,
				line: 19,
				source: { path: '/workspace/main.cpp' }
			}
		];
		await lldbWorker!.respondDapRequest(failureRequests[1]!, {
			body: { breakpoints: [{ id: 119, verified: true, line: 19 }] }
		});
		await expect(latestSuccess).resolves.toEqual(latestBreakpoints);
		await lldbWorker!.respondDapRequest(failureRequests[0]!, {
			success: false,
			message: 'obsolete breakpoint failure'
		});
		await expect(staleFailure).resolves.toEqual(latestBreakpoints);

		const currentFailure = session.setBreakpoints({ path: '/workspace/main.cpp' }, [23]);
		await expect
			.poll(
				() =>
					lldbWorker!.requests.filter((request) => request.command === 'setBreakpoints')
						.length
			)
			.toBe(setBreakpointRequestCount + 5);
		const currentFailureRequest = lldbWorker!.requests
			.filter((request) => request.command === 'setBreakpoints')
			.at(-1)!;
		await lldbWorker!.respondDapRequest(currentFailureRequest, {
			success: false,
			message: 'current breakpoint failure'
		});
		await expect(currentFailure).rejects.toThrow('current breakpoint failure');

		const malformedResponse = session.setBreakpoints({ path: '/workspace/main.cpp' }, [31]);
		const malformedResponseError = malformedResponse.then(
			() => null,
			(error: unknown) => error
		);
		await expect
			.poll(
				() =>
					lldbWorker!.requests.filter((request) => request.command === 'setBreakpoints')
						.length
			)
			.toBe(setBreakpointRequestCount + 6);
		const malformedResponseRequest = lldbWorker!.requests
			.filter((request) => request.command === 'setBreakpoints')
			.at(-1)!;
		await lldbWorker!.respondDapRequest(malformedResponseRequest, {
			body: {
				breakpoints: [{ verified: true, line: 31, column: '3' }]
			}
		});
		await expect(malformedResponseError).resolves.toMatchObject({
			name: 'DapProtocolError',
			command: 'setBreakpoints',
			path: 'breakpoints[0].column',
			message:
				'Invalid DAP setBreakpoints response at breakpoints[0].column: expected a non-negative safe integer.'
		});
		await expect(malformedResponseError).resolves.toBeInstanceOf(DapProtocolError);
		expect(session.getResolvedBreakpoints('/workspace/main.cpp')).toEqual(latestBreakpoints);

		const omittedBreakpointResponse = session.setBreakpoints(
			{ path: '/workspace/main.cpp' },
			[33]
		);
		await expect
			.poll(
				() =>
					lldbWorker!.requests.filter((request) => request.command === 'setBreakpoints')
						.length
			)
			.toBe(setBreakpointRequestCount + 7);
		await lldbWorker!.respondDapRequest(
			lldbWorker!.requests.filter((request) => request.command === 'setBreakpoints').at(-1)!,
			{ body: { breakpoints: [] } }
		);
		await expect(omittedBreakpointResponse).resolves.toEqual([
			{
				verified: false,
				line: 33,
				source: { path: '/workspace/main.cpp' }
			}
		]);
		expect(targetInit).toMatchObject({ stdin: { generation: expect.any(Number) } });
		if (!targetInit || targetInit.type !== 'initialize-target' || !targetInit.stdin) {
			throw new Error('target stdin queue was not initialized');
		}
		await session.writeStdin('hello');
		const stdin = new SharedByteQueue(targetInit.stdin);
		const input = new Uint8Array(5);
		expect(stdin.tryRead(input)).toBe(5);
		expect(new TextDecoder().decode(input)).toBe('hello');
		await session.closeStdin();
		expect(stdin.closed).toBe(true);

		await session.disconnect();
		expect(commands).toContain('disconnect');
	});

	it('retires a saturated stdin write with the session disposal reason', async () => {
		const commands: string[] = [];
		const workers: FakeWorker[] = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [{ path: '/workspace/main.cpp', content: 'int main() { return 0; }' }],
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, commands);
				workers.push(worker);
				return worker;
			},
			fetchImpl: async () => new Response('debug-asset'),
			queueCapacity: 4 * 1024,
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});
		await session.initialize();
		const targetWorker = workers.find((worker) => worker.kind === 'target');
		const targetInit = targetWorker?.received.find(
			(message) => message.type === 'initialize-target'
		);
		if (!targetInit || targetInit.type !== 'initialize-target') {
			throw new Error('target stdin queue was not initialized');
		}
		const stdin = new SharedByteQueue(targetInit.stdin);

		const writeOutcome = session.writeStdin('x'.repeat(8 * 1024)).then<Error | undefined>(
			() => undefined,
			(error: unknown) => error as Error
		);
		await expect.poll(() => stdin.available).toBe(4 * 1024);
		const eofOutcome = session.closeStdin().then(
			() => 'settled' as const,
			(error: unknown) => error
		);
		await session.disconnect();

		await expect(writeOutcome).resolves.toMatchObject({
			message: 'LLDB debug session is disposed'
		});
		await expect(eofOutcome).resolves.toBe('settled');
		expect(stdin.closed).toBe(true);
		expect(workers).toHaveLength(2);
		expect(workers.every((worker) => worker.isTerminated)).toBe(true);
	});

	it('allows attach to outlive the request timeout while initial breakpoints are configured', async () => {
		const commands: string[] = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [
				{ path: '/workspace/main.cpp', content: 'int main() { return 0; }' },
				{ path: '/workspace/first.cpp', content: 'void first() {}' },
				{ path: '/workspace/second.cpp', content: 'void second() {}' }
			],
			breakpoints: [
				{ source: { path: '/workspace/main.cpp' }, lines: [1] },
				{ source: { path: '/workspace/first.cpp' }, lines: [1] },
				{ source: { path: '/workspace/second.cpp' }, lines: [1] }
			],
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, commands);
				if (kind === 'lldb') worker.responseDelayMs.set('setBreakpoints', 200);
				return worker;
			},
			fetchImpl: async () => new Response('debug-asset'),
			requestTimeoutMs: 500,
			readyTimeoutMs: 1_000
		});

		try {
			await expect(session.initialize()).resolves.toMatchObject({
				supportsConfigurationDoneRequest: true
			});
			expect(commands).toEqual([
				'initialize',
				'attach',
				'setBreakpoints',
				'setBreakpoints',
				'setBreakpoints',
				'configurationDone'
			]);
		} finally {
			await session.disconnect();
		}
	});

	it('bounds a missing attach response after configuration is complete', async () => {
		const commands: string[] = [];
		const workers: FakeWorker[] = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [{ path: '/workspace/main.cpp', content: 'int main() { return 0; }' }],
			breakpoints: [{ source: { path: '/workspace/main.cpp' }, lines: [1] }],
			workerFactory: (kind) => {
				const worker = new FakeWorker(
					kind,
					commands,
					false,
					false,
					kind === 'lldb' ? new Set(['attach']) : new Set()
				);
				workers.push(worker);
				return worker;
			},
			fetchImpl: async () => new Response('debug-asset'),
			requestTimeoutMs: 50,
			readyTimeoutMs: 1_000
		});
		const initialization = session.initialize();

		try {
			await expect(
				Promise.race([
					initialization,
					new Promise<never>((_, reject) => {
						setTimeout(() => reject(new Error('test attach deadline expired')), 500);
					})
				])
			).rejects.toThrow('DAP attach response did not complete after configurationDone');
			expect(commands).toEqual([
				'initialize',
				'attach',
				'setBreakpoints',
				'configurationDone'
			]);
		} finally {
			await session.dispose();
			await initialization.catch(() => undefined);
		}

		expect(workers).toHaveLength(2);
		expect(workers.every((worker) => worker.isTerminated)).toBe(true);
	});

	it('transfers owned verified asset bytes to workers without retaining runtime URLs', async () => {
		const commands: string[] = [];
		const workers: FakeWorker[] = [];
		const requested = new Map<string, number>();
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, commands);
				workers.push(worker);
				return worker;
			},
			fetchImpl: async (input) => {
				const url = String(input);
				const count = (requested.get(url) ?? 0) + 1;
				requested.set(url, count);
				return new Response(count === 1 ? 'debug-asset' : 'changed-after-verification');
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});

		try {
			await session.initialize();
			expect([...requested.values()]).toEqual([1, 1, 1, 1, 1, 1]);
			for (const worker of workers) {
				const initialization = worker.received.find((message) =>
					message.type.startsWith('initialize-')
				);
				if (!initialization || !('assets' in initialization)) {
					throw new Error(`${worker.kind} worker was not initialized`);
				}
				expect(initialization.assets.js).toBeInstanceOf(ArrayBuffer);
				expect(initialization.assets.wasm).toBeInstanceOf(ArrayBuffer);
				expect(initialization.assets.worker).toBeInstanceOf(ArrayBuffer);
				expect(worker.transferLists[0]).toEqual([
					initialization.assets.js,
					initialization.assets.wasm,
					initialization.assets.worker
				]);
			}
		} finally {
			await session.dispose();
		}
	});

	it('snapshots mutable initialization inputs before awaiting runtime assets', async () => {
		const commands: string[] = [];
		const workers: FakeWorker[] = [];
		let releaseAssets!: () => void;
		const assetGate = new Promise<void>((resolve) => {
			releaseAssets = resolve;
		});
		let reportAssetFetchStarted!: () => void;
		const assetFetchStarted = new Promise<void>((resolve) => {
			reportAssetFetchStarted = resolve;
		});
		let reportedAssetFetch = false;
		const options: BrowserLldbSessionOptions = {
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [
				{
					path: '/workspace/main.cpp',
					content: 'int main() { return 0; }',
					contentSha256:
						'80a7161009ffaf868641acac3f5e49bc5f86021ee1d177f3b1cbb47573513649'
				}
			],
			breakpoints: [
				{
					source: { path: '/workspace/main.cpp' },
					lines: [1]
				}
			],
			launch: {
				program: '/workspace/program.wasm',
				args: ['original'],
				env: { MODE: 'original' },
				cwd: '/workspace'
			},
			fetchImpl: async () => {
				if (!reportedAssetFetch) {
					reportedAssetFetch = true;
					reportAssetFetchStarted();
				}
				await assetGate;
				return new Response('debug-asset');
			},
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, commands);
				workers.push(worker);
				return worker;
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		};
		const session = new BrowserLldbSession(options);
		const initialization = session.initialize();
		await assetFetchStarted;

		options.sources[0]!.content = 'int main() { return 1; }';
		options.sources.push({
			path: '/workspace/injected.cpp',
			content: 'int injected;'
		});
		options.breakpoints![0]!.source.path = '/workspace/injected.cpp';
		options.breakpoints![0]!.lines[0] = 9;
		options.launch!.args!.push('mutated');
		options.launch!.env!.MODE = 'mutated';
		releaseAssets();

		try {
			await initialization;
			const targetInit = workers
				.flatMap((worker) => worker.received)
				.find((message) => message.type === 'initialize-target');
			const lldbInit = workers
				.flatMap((worker) => worker.received)
				.find((message) => message.type === 'initialize-lldb');
			expect(targetInit).toMatchObject({
				type: 'initialize-target',
				args: ['original'],
				env: { MODE: 'original' },
				workspaceFiles: [
					{
						path: '/workspace/main.cpp',
						content: 'int main() { return 0; }'
					}
				]
			});
			expect(lldbInit).toMatchObject({
				type: 'initialize-lldb',
				sources: [
					{
						path: '/workspace/main.cpp',
						content: 'int main() { return 0; }'
					}
				]
			});
			const lldbWorker = workers.find((worker) => worker.kind === 'lldb');
			expect(
				lldbWorker?.requests.find((request) => request.command === 'attach')?.arguments
			).toMatchObject({
				args: ['original'],
				env: { MODE: 'original' }
			});
			expect(
				lldbWorker?.requests.find((request) => request.command === 'setBreakpoints')
					?.arguments
			).toMatchObject({
				source: { path: '/workspace/main.cpp' },
				lines: [1]
			});
		} finally {
			releaseAssets();
			await session.dispose();
		}
	});

	it('snapshots transport and embedding hooks before source verification awaits', async () => {
		const commands: string[] = [];
		const workers: FakeWorker[] = [];
		let assetFetchCount = 0;
		const options: BrowserLldbSessionOptions = {
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [
				{
					path: '/workspace/main.cpp',
					content: 'int main() { return 0; }',
					contentSha256:
						'80a7161009ffaf868641acac3f5e49bc5f86021ee1d177f3b1cbb47573513649'
				}
			],
			queueCapacity: 4 * 1024,
			fetchImpl: async () => {
				assetFetchCount += 1;
				return new Response('debug-asset');
			},
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, commands);
				workers.push(worker);
				return worker;
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		};
		const session = new BrowserLldbSession(options);
		const initialization = session.initialize();

		options.queueCapacity = 8 * 1024;
		options.fetchImpl = async () => {
			throw new Error('mutated fetch implementation was used');
		};
		options.workerFactory = () => {
			throw new Error('mutated worker factory was used');
		};

		try {
			await initialization;
			expect(assetFetchCount).toBe(6);
			expect(workers.map((worker) => worker.kind)).toEqual(['lldb', 'target']);
			const lldbInit = workers
				.flatMap((worker) => worker.received)
				.find((message) => message.type === 'initialize-lldb');
			if (!lldbInit || lldbInit.type !== 'initialize-lldb') {
				throw new Error('LLDB worker was not initialized');
			}
			expect(new SharedByteQueue(lldbInit.dapInput).capacity).toBe(4 * 1024);
		} finally {
			await session.dispose();
		}
	});

	it.each([false, true])(
		'keeps LLDB diagnostics separate from target output with a diagnostic listener: %s',
		async (captureDiagnostics) => {
			const workers: FakeWorker[] = [];
			const output: Array<{ channel: 'stdout' | 'stderr'; data: string }> = [];
			const diagnostics: Array<{ channel: 'stdout' | 'stderr'; data: string }> = [];
			const lifecycle: unknown[] = [];
			const session = new BrowserLldbSession({
				manifest,
				runtimeBaseUrl: 'https://cdn.example/debug/',
				module: validWasmModule.slice(),
				sources: [],
				fetchImpl: async () => new Response('debug-asset'),
				workerFactory: (kind) => {
					const worker = new FakeWorker(kind, []);
					workers.push(worker);
					return worker;
				},
				onOutput: (channel, data) => output.push({ channel, data }),
				onDebuggerOutput: captureDiagnostics
					? (channel, data) => diagnostics.push({ channel, data })
					: undefined,
				onLifecycle: (event) => lifecycle.push(event),
				requestTimeoutMs: 1_000,
				readyTimeoutMs: 1_000
			});

			try {
				await session.initialize();
				await expect
					.poll(() => output)
					.toEqual([{ channel: 'stdout', data: 'target output\n' }]);
				expect(diagnostics).toEqual(captureDiagnostics ? debuggerStartupOutput : []);

				const lldbWorker = workers.find((worker) => worker.kind === 'lldb');
				const targetWorker = workers.find((worker) => worker.kind === 'target');
				if (!lldbWorker || !targetWorker) throw new Error('workers were not initialized');
				const targetOutput = [
					{ channel: 'stdout', data: 'Running attachCommands:\n' },
					{ channel: 'stderr', data: 'program error\n' }
				] as const;
				for (const chunk of targetOutput) {
					targetWorker.emitRaw({
						type: 'output',
						...chunk,
						generation: session.generation
					});
				}
				expect(output).toEqual([
					{ channel: 'stdout', data: 'target output\n' },
					...targetOutput
				]);
				expect(diagnostics).toEqual(captureDiagnostics ? debuggerStartupOutput : []);

				for (const worker of workers) {
					worker.emitRaw({
						type: 'output',
						channel: 'stderr',
						data: 'stale output\n',
						generation: 'stale-generation'
					});
				}
				expect(lifecycle).toEqual([]);
				lldbWorker.emitRaw({
					type: 'error',
					worker: 'lldb',
					message: 'adapter failed',
					generation: session.generation
				});
				expect(lifecycle).toEqual([
					{ type: 'worker-error', worker: 'lldb', message: 'adapter failed' }
				]);
				await session.dispose();
				expect(workers.every((worker) => worker.isTerminated)).toBe(true);
				for (const worker of workers) {
					worker.emitRaw({
						type: 'output',
						channel: 'stderr',
						data: 'disposed output\n',
						generation: session.generation
					});
				}
				expect(output).toEqual([
					{ channel: 'stdout', data: 'target output\n' },
					...targetOutput
				]);
				expect(diagnostics).toEqual(captureDiagnostics ? debuggerStartupOutput : []);
			} finally {
				await session.dispose();
			}
		}
	);

	it('isolates consumer callback exceptions from the debug session lifecycle', async () => {
		const commands: string[] = [];
		const workers: FakeWorker[] = [];
		const callbackErrors: Array<{ callback: string; message: string }> = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			fetchImpl: async () => new Response('debug-asset'),
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, commands);
				workers.push(worker);
				return worker;
			},
			onOutput: () => {
				throw new Error('output callback failed');
			},
			onDebuggerOutput: () => {
				throw new Error('debugger output callback failed');
			},
			onMemory: (worker) => {
				throw new Error(`${worker} memory callback failed`);
			},
			onLifecycle: (event) => {
				throw new Error(`${event.type} callback failed`);
			},
			onCallbackError: (error: unknown, callback: BrowserLldbCallbackKind) => {
				callbackErrors.push({
					callback,
					message: error instanceof Error ? error.message : String(error)
				});
				throw new Error('callback error reporter failed');
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});

		try {
			await expect(session.initialize()).resolves.toBeDefined();
			await expect
				.poll(() => callbackErrors)
				.toEqual(
					expect.arrayContaining([
						{ callback: 'output', message: 'output callback failed' },
						{ callback: 'debugger-output', message: 'debugger output callback failed' },
						{ callback: 'memory', message: 'target memory callback failed' },
						{ callback: 'memory', message: 'lldb memory callback failed' }
					])
				);

			const observedEvents: string[] = [];
			session.onEvent(() => {
				throw new Error('event callback failed');
			});
			session.onEvent((event) => observedEvents.push(event.event));
			const lldbWorker = workers.find((worker) => worker.kind === 'lldb');
			if (!lldbWorker) throw new Error('LLDB worker was not initialized');
			await lldbWorker.emitDapEvent({
				seq: 600,
				type: 'event',
				event: 'continued'
			});
			await expect.poll(() => observedEvents).toContain('continued');
			await expect(session.request('threads')).resolves.toEqual({});

			const targetWorker = workers.find((worker) => worker.kind === 'target');
			if (!targetWorker) throw new Error('target worker was not initialized');
			targetWorker.emitFinalOutputAndExit('final output\n');
			await expect
				.poll(() => callbackErrors)
				.toEqual(
					expect.arrayContaining([
						{ callback: 'event', message: 'event callback failed' },
						{ callback: 'lifecycle', message: 'target-exit callback failed' }
					])
				);
		} finally {
			await session.dispose();
		}
	});

	it('defers session listeners registered during dispatch until the next event', async () => {
		const commands: string[] = [];
		const workers: FakeWorker[] = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			fetchImpl: async () => new Response('debug-asset'),
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, commands);
				workers.push(worker);
				return worker;
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});

		try {
			await session.initialize();
			const observed: string[] = [];
			const lateListener = (event: DapEvent) => observed.push(`late:${event.seq}`);
			session.onEvent(() => {
				session.onEvent(lateListener);
			});
			session.onEvent((event) => observed.push(`existing:${event.seq}`));
			const lldbWorker = workers.find((worker) => worker.kind === 'lldb');
			if (!lldbWorker) throw new Error('LLDB worker was not initialized');

			await lldbWorker.emitDapEvent({
				seq: 700,
				type: 'event',
				event: 'continued'
			});
			await expect.poll(() => observed).toEqual(['existing:700']);

			await lldbWorker.emitDapEvent({
				seq: 701,
				type: 'event',
				event: 'continued'
			});
			await expect.poll(() => observed).toEqual(['existing:700', 'existing:701', 'late:701']);
		} finally {
			await session.dispose();
		}
	});

	it('disposes a running target without waiting for the disconnect response', async () => {
		const commands: string[] = [];
		const workers: FakeWorker[] = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			fetchImpl: async () => new Response('debug-asset'),
			workerFactory: (kind) => {
				const worker = new FakeWorker(
					kind,
					commands,
					false,
					false,
					new Set(['disconnect'])
				);
				workers.push(worker);
				return worker;
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});
		await session.initialize();

		const disconnect = session.disconnect({ terminateTarget: true });
		try {
			await expect(
				Promise.race([
					disconnect.then(() => 'disconnected' as const),
					new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), 100))
				])
			).resolves.toBe('disconnected');
			expect(commands).toContain('disconnect');
			expect(workers.every((worker) => worker.isTerminated)).toBe(true);
		} finally {
			await session.dispose();
			await disconnect;
		}
	});

	it('verifies large debug assets with at most three concurrent requests before creating workers', async () => {
		const workers: FakeWorker[] = [];
		let activeFetches = 0;
		let maximumActiveFetches = 0;
		let fetchCount = 0;
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, []);
				workers.push(worker);
				return worker;
			},
			fetchImpl: async () => {
				activeFetches += 1;
				maximumActiveFetches = Math.max(maximumActiveFetches, activeFetches);
				await Promise.resolve();
				activeFetches -= 1;
				fetchCount += 1;
				return new Response('debug-asset');
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});

		await session.initialize();

		expect(fetchCount).toBe(6);
		expect(maximumActiveFetches).toBe(3);
		expect(workers).toHaveLength(2);
		await session.dispose();
	});

	it('snapshots the runtime manifest and base URL before source verification awaits', async () => {
		const mutableManifest = structuredClone(manifest);
		const runtimeBaseUrl = new URL('https://cdn.example/original/');
		const requestedUrls: string[] = [];
		const workers: FakeWorker[] = [];
		const session = new BrowserLldbSession({
			manifest: mutableManifest,
			runtimeBaseUrl,
			module: validWasmModule.slice(),
			sources: [
				{
					path: '/workspace/main.cpp',
					content: 'int main() { return 0; }',
					contentSha256:
						'80a7161009ffaf868641acac3f5e49bc5f86021ee1d177f3b1cbb47573513649'
				}
			],
			fetchImpl: async (input) => {
				requestedUrls.push(String(input));
				return new Response('debug-asset');
			},
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, []);
				workers.push(worker);
				return worker;
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});
		const initialization = session.initialize();
		mutableManifest.debugger.lldb.js = 'mutated/lldb.js';
		runtimeBaseUrl.pathname = '/mutated/';

		try {
			await initialization;
			expect(requestedUrls).toHaveLength(6);
			expect(requestedUrls[0]).toBe('https://cdn.example/original/lldb.js');
			const lldbInit = workers
				.flatMap((worker) => worker.received)
				.find((message) => message.type === 'initialize-lldb');
			if (!lldbInit || lldbInit.type !== 'initialize-lldb') {
				throw new Error('LLDB worker was not initialized');
			}
			expect(new TextDecoder().decode(lldbInit.assets.js)).toBe('debug-asset');
		} finally {
			await session.dispose();
		}
	});

	it('drains final target output before publishing the target exit', async () => {
		const workers: FakeWorker[] = [];
		const output: string[] = [];
		const lifecycleOutput: string[] = [];
		let session!: BrowserLldbSession;
		session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, []);
				workers.push(worker);
				return worker;
			},
			fetchImpl: async () => new Response('debug-asset'),
			onOutput: (channel, value) => output.push(`${channel}:${value}`),
			onLifecycle: (event) => {
				if (event.type !== 'target-exit') return;
				lifecycleOutput.push(output.join(''));
				void session.dispose();
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});

		await session.initialize();
		const targetWorker = workers.find((worker) => worker.kind === 'target');
		if (!targetWorker) throw new Error('target worker was not created');
		targetWorker.emitFinalOutputAndExit('final output\n');

		await expect
			.poll(() => lifecycleOutput)
			.toEqual([expect.stringContaining('stderr:final output\n')]);
		await session.dispose();
	});

	it('publishes target exit when one final output queue is stale', async () => {
		const workers: FakeWorker[] = [];
		const lifecycle: string[] = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, []);
				workers.push(worker);
				return worker;
			},
			fetchImpl: async () => new Response('debug-asset'),
			onLifecycle: (event) => lifecycle.push(event.type),
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});

		await session.initialize();
		const targetWorker = workers.find((worker) => worker.kind === 'target');
		const targetInit = targetWorker?.received.find(
			(message) => message.type === 'initialize-target'
		);
		if (!targetWorker || !targetInit || targetInit.type !== 'initialize-target') {
			throw new Error('target worker was not initialized');
		}
		Atomics.store(
			new Int32Array(targetInit.stdout.control),
			6,
			targetInit.stdout.generation + 1
		);

		expect(() =>
			targetWorker.emitRaw({
				type: 'exit',
				exitCode: 0,
				generation: session.generation
			})
		).not.toThrow();
		await expect.poll(() => lifecycle).toContain('target-exit');
		expect(new SharedByteQueue(targetInit.stderr).closed).toBe(true);
		await session.dispose();
	});

	it('fails instead of publishing a malformed current-generation worker message', async () => {
		const workers: FakeWorker[] = [];
		const lifecycle: Array<
			| { type: 'worker-error'; worker: 'lldb' | 'target'; message: string }
			| { type: 'target-exit'; exitCode: number | null }
		> = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, []);
				workers.push(worker);
				return worker;
			},
			fetchImpl: async () => new Response('debug-asset'),
			onLifecycle: (event) => lifecycle.push(event),
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});

		await session.initialize();
		const targetWorker = workers.find((worker) => worker.kind === 'target');
		if (!targetWorker) throw new Error('target worker was not created');
		targetWorker.emitRaw({
			type: 'exit',
			exitCode: 'stale',
			generation: 'stale-generation'
		});
		await Promise.resolve();
		expect(lifecycle).toEqual([]);
		targetWorker.emitRaw({
			type: 'exit',
			exitCode: '0',
			generation: session.generation
		});

		await expect.poll(() => lifecycle).toHaveLength(1);
		expect(lifecycle[0]).toMatchObject({
			type: 'worker-error',
			worker: 'target',
			message: expect.stringContaining('invalid exitCode')
		});
		expect(lifecycle).not.toContainEqual(expect.objectContaining({ type: 'target-exit' }));
		await session.dispose();
		expect(workers.every((worker) => worker.isTerminated)).toBe(true);
	});

	it('rejects stale module bytes before creating workers', async () => {
		let created = false;
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			moduleSha256: hash,
			sources: [],
			workerFactory: () => {
				created = true;
				return new FakeWorker('lldb', []);
			}
		});
		await expect(session.initialize()).rejects.toThrow(/SHA-256 mismatch/u);
		expect(created).toBe(false);
	});

	it('rejects an unsupported WAMR module before fetching assets or creating workers', async () => {
		let assetFetches = 0;
		let workersCreated = 0;
		const sharedMemoryModule = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 5, 4, 1, 3, 1, 1);
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: sharedMemoryModule,
			sources: [],
			fetchImpl: async () => {
				assetFetches += 1;
				return new Response('debug-asset');
			},
			workerFactory: (kind) => {
				workersCreated += 1;
				return new FakeWorker(kind, []);
			}
		});

		await expect(session.initialize()).rejects.toThrow(/shared memory/u);
		expect(assetFetches).toBe(0);
		expect(workersCreated).toBe(0);
	});

	it('rejects SharedArrayBuffer-backed modules before copying or hashing them', async () => {
		let assetFetches = 0;
		let workersCreated = 0;
		const sharedModule = new Uint8Array(new SharedArrayBuffer(validWasmModule.byteLength));
		sharedModule.set(validWasmModule);
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: sharedModule,
			moduleSha256: hash,
			sources: [],
			fetchImpl: async () => {
				assetFetches += 1;
				return new Response('debug-asset');
			},
			workerFactory: (kind) => {
				workersCreated += 1;
				return new FakeWorker(kind, []);
			}
		});

		await expect(session.initialize()).rejects.toThrow(/SharedArrayBuffer-backed/u);
		expect(assetFetches).toBe(0);
		expect(workersCreated).toBe(0);
	});

	it('accepts cross-realm Uint8Array modules without copying before preflight', async () => {
		const foreignModule = runInNewContext(
			'Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0])'
		) as Uint8Array;
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: foreignModule,
			moduleSha256: hash,
			sources: []
		});

		await expect(session.initialize()).rejects.toThrow(/SHA-256 mismatch/u);
	});

	it('rejects cross-realm SharedArrayBuffer module views before copying or hashing them', async () => {
		const foreignSharedModule = runInNewContext(`
			const module = new Uint8Array(new SharedArrayBuffer(8));
			module.set([0, 97, 115, 109, 1, 0, 0, 0]);
			module;
		`) as Uint8Array;
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: foreignSharedModule,
			moduleSha256: hash,
			sources: []
		});

		await expect(session.initialize()).rejects.toThrow(/SharedArrayBuffer-backed/u);
	});

	it.each([
		{
			caseName: 'module type',
			override: { module: 'not wasm bytes' as unknown as Uint8Array },
			error: /module must be a Uint8Array or ArrayBuffer/u
		},
		{
			caseName: 'source content type',
			override: {
				sources: [
					{ path: '/workspace/main.cpp', content: 42 }
				] as unknown as BrowserLldbSessionOptions['sources']
			},
			error: /source content must be a string/u
		},
		{
			caseName: 'module hash',
			override: { moduleSha256: '' },
			error: /module SHA-256 must be 64 lowercase hexadecimal characters/u
		},
		{
			caseName: 'source hash',
			override: {
				sources: [
					{ path: '/workspace/main.cpp', content: 'int main() {}', contentSha256: '' }
				]
			},
			error: /source SHA-256 must be 64 lowercase hexadecimal characters/u
		}
	] as const)(
		'rejects invalid artifact $caseName before runtime preflight',
		async ({ override, error }) => {
			let assetFetches = 0;
			let created = false;
			const session = new BrowserLldbSession({
				manifest,
				runtimeBaseUrl: 'https://cdn.example/debug/',
				module: validWasmModule.slice(),
				sources: [],
				fetchImpl: async () => {
					assetFetches += 1;
					return new Response('debug-asset');
				},
				workerFactory: (kind) => {
					created = true;
					return new FakeWorker(kind, []);
				},
				requestTimeoutMs: 1_000,
				readyTimeoutMs: 1_000,
				...override
			});

			try {
				await expect(session.initialize()).rejects.toThrow(error);
				expect(assetFetches).toBe(0);
				expect(created).toBe(false);
			} finally {
				await session.dispose();
			}
		}
	);

	it.each([
		{
			caseName: 'NUL guest argument',
			launch: { args: ['invalid\0argument'] },
			error: /arguments cannot contain NUL/u
		},
		{
			caseName: 'environment key',
			launch: { env: { 'INVALID=KEY': 'value' } },
			error: /invalid WAMR environment variable/u
		},
		{
			caseName: 'NUL environment value',
			launch: { env: { MODE: 'invalid\0value' } },
			error: /invalid WAMR environment variable/u
		},
		{
			caseName: 'working directory',
			launch: { cwd: '/tmp' },
			error: /working directory must be \/workspace/u
		},
		{
			caseName: 'program path',
			launch: { program: '/workspace/other.wasm' },
			error: /program must be \/workspace\/program\.wasm/u
		},
		{
			caseName: 'stopOnEntry value',
			launch: { stopOnEntry: 'true' },
			error: /stopOnEntry must be a boolean/u
		}
	])('rejects an invalid $caseName before runtime preflight', async ({ launch, error }) => {
		let assetFetches = 0;
		let created = false;
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			launch: launch as BrowserLldbSessionOptions['launch'],
			fetchImpl: async () => {
				assetFetches += 1;
				return new Response('debug-asset');
			},
			workerFactory: (kind) => {
				created = true;
				return new FakeWorker(kind, []);
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});

		try {
			await expect(session.initialize()).rejects.toThrow(error);
			expect(assetFetches).toBe(0);
			expect(created).toBe(false);
		} finally {
			await session.dispose();
		}
	});

	it('keeps the module hash expectation fixed while its digest is pending', async () => {
		let created = false;
		const options: BrowserLldbSessionOptions = {
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			moduleSha256: hash,
			sources: [],
			fetchImpl: async () => new Response('debug-asset'),
			workerFactory: (kind) => {
				created = true;
				return new FakeWorker(kind, []);
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		};
		const session = new BrowserLldbSession(options);
		const initialization = session.initialize();
		options.moduleSha256 = 'cd5d4935a48c0672cb06407bb443bc0087aff947c6b864bac886982c73b3027f';

		try {
			await expect(initialization).rejects.toThrow(
				`debug module SHA-256 mismatch: expected ${hash}`
			);
			expect(created).toBe(false);
		} finally {
			await session.dispose();
		}
	});

	it('rejects corrupt runtime assets before creating workers', async () => {
		let created = false;
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			fetchImpl: async () => new Response('corrupt'),
			workerFactory: () => {
				created = true;
				return new FakeWorker('lldb', []);
			}
		});
		await expect(session.initialize()).rejects.toThrow(/SHA-256 mismatch/u);
		expect(created).toBe(false);
	});

	it('rejects non-canonical or stale source content before creating workers', async () => {
		for (const source of [
			{
				path: '/workspace/../workspace/program.wasm' as `/workspace/${string}`,
				content: 'overwrite'
			},
			{
				path: '/workspace/main.cpp' as const,
				content: 'int main() {}',
				contentSha256: hash
			}
		]) {
			let created = false;
			const session = new BrowserLldbSession({
				manifest,
				runtimeBaseUrl: 'https://cdn.example/debug/',
				module: validWasmModule.slice(),
				sources: [source],
				workerFactory: () => {
					created = true;
					return new FakeWorker('lldb', []);
				}
			});
			await expect(session.initialize()).rejects.toThrow(/canonical|SHA-256 mismatch/u);
			expect(created).toBe(false);
		}
	});

	it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
		'rejects configured breakpoint line $line before creating workers',
		async (line) => {
			let created = false;
			const session = new BrowserLldbSession({
				manifest,
				runtimeBaseUrl: 'https://cdn.example/debug/',
				module: validWasmModule.slice(),
				sources: [
					{
						path: '/workspace/main.cpp',
						content: 'int main() { return 0; }'
					}
				],
				breakpoints: [
					{
						source: { path: '/workspace/main.cpp' },
						lines: [line]
					}
				],
				fetchImpl: async () => new Response('debug-asset'),
				workerFactory: (kind) => {
					created = true;
					return new FakeWorker(kind, []);
				},
				requestTimeoutMs: 1_000,
				readyTimeoutMs: 1_000
			});

			const result = await session.initialize().then(
				() => undefined,
				(error: unknown) => error
			);
			await session.dispose();
			expect(result).toBeInstanceOf(RangeError);
			expect(created).toBe(false);
		}
	);

	it('accepts the documented initial source and breakpoint limits', async () => {
		const commands: string[] = [];
		const sources = Array.from({ length: 256 }, (_, index) => ({
			path: `/workspace/source-${index}.cpp` as `/workspace/${string}`,
			content: ''
		}));
		const breakpoints = sources.map((source, index) => {
			const length = index === 0 ? 1_024 : index <= 12 ? 13 : 12;
			return {
				source: { path: source.path },
				lines: Array.from({ length }, (_, line) => line + 1)
			};
		});
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources,
			breakpoints,
			fetchImpl: async () => new Response('debug-asset'),
			workerFactory: (kind) => new FakeWorker(kind, commands),
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});

		try {
			await expect(session.initialize()).resolves.toBeDefined();
			expect(
				breakpoints.reduce((total, breakpoint) => total + breakpoint.lines.length, 0)
			).toBe(4_096);
			expect(commands.filter((command) => command === 'setBreakpoints')).toHaveLength(256);
		} finally {
			await session.dispose();
		}
	});

	it.each([
		{
			name: 'source-file count',
			sources: Array.from({ length: 257 }, (_, index) => ({
				path: `/workspace/source-${index}.cpp` as `/workspace/${string}`,
				content: ''
			})),
			breakpoints: [],
			expected: 'debug source count must not exceed 256; received 257'
		},
		{
			name: 'per-source breakpoint count',
			sources: [{ path: '/workspace/main.cpp' as const, content: '' }],
			breakpoints: [
				{
					source: { path: '/workspace/main.cpp' },
					lines: Array.from({ length: 1_025 }, (_, index) => index + 1)
				}
			],
			expected:
				'breakpoints for /workspace/main.cpp must not exceed 1024 lines; received 1025'
		},
		{
			name: 'aggregate per-source breakpoint count',
			sources: [{ path: '/workspace/main.cpp' as const, content: '' }],
			breakpoints: [
				{
					source: { path: '/workspace/main.cpp' },
					lines: Array.from({ length: 1_024 }, (_, index) => index + 1)
				},
				{ source: { path: '/workspace/main.cpp' }, lines: [1_025] }
			],
			expected:
				'breakpoints for /workspace/main.cpp must not exceed 1024 lines; received 1025'
		},
		{
			name: 'initial breakpoint source count',
			sources: [{ path: '/workspace/main.cpp' as const, content: '' }],
			breakpoints: Array.from({ length: 257 }, (_, index) => ({
				source: { path: `/workspace/source-${index}.cpp` },
				lines: []
			})),
			expected: 'initial breakpoint source count must not exceed 256; received 257'
		},
		{
			name: 'total initial breakpoint count',
			sources: [{ path: '/workspace/main.cpp' as const, content: '' }],
			breakpoints: [1_024, 1_024, 1_024, 1_024, 1].map((length, index) => ({
				source: { path: `/workspace/source-${index}.cpp` },
				lines: Array.from({ length }, (_, line) => line + 1)
			})),
			expected: 'initial breakpoint count must not exceed 4096; received 4097'
		}
	])(
		'rejects an excessive $name before fetching assets or creating workers',
		async ({ sources, breakpoints, expected }) => {
			let fetched = false;
			let created = false;
			const session = new BrowserLldbSession({
				manifest,
				runtimeBaseUrl: 'https://cdn.example/debug/',
				module: validWasmModule.slice(),
				sources,
				breakpoints,
				fetchImpl: async () => {
					fetched = true;
					return new Response('debug-asset');
				},
				workerFactory: (kind) => {
					created = true;
					return new FakeWorker(kind, []);
				},
				requestTimeoutMs: 1_000,
				readyTimeoutMs: 1_000
			});

			try {
				await expect(session.initialize()).rejects.toThrow(expected);
				expect(fetched).toBe(false);
				expect(created).toBe(false);
			} finally {
				await session.dispose();
			}
		}
	);

	it.each([
		['requestTimeoutMs', 0],
		['requestTimeoutMs', Number.NaN],
		['transportWriteTimeoutMs', -1],
		['transportWriteTimeoutMs', Number.POSITIVE_INFINITY],
		['readyTimeoutMs', 0],
		['readyTimeoutMs', Number.NaN]
	] as const)('rejects invalid %s value %s before loading assets', async (option, value) => {
		let fetched = false;
		let created = false;
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			[option]: value,
			fetchImpl: async () => {
				fetched = true;
				return new Response('debug-asset');
			},
			workerFactory: (kind) => {
				created = true;
				return new FakeWorker(kind, []);
			}
		});

		try {
			await expect(session.initialize()).rejects.toThrow(/positive finite timeout/u);
			expect(fetched).toBe(false);
			expect(created).toBe(false);
		} finally {
			await session.dispose();
		}
	});

	it('shares one initialization flight across concurrent callers', async () => {
		const commands: string[] = [];
		const workers: FakeWorker[] = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			fetchImpl: async () => new Response('debug-asset'),
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, commands);
				workers.push(worker);
				return worker;
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});

		const first = session.initialize();
		const second = session.initialize();
		await expect(Promise.all([first, second])).resolves.toHaveLength(2);
		expect(workers.map((worker) => worker.kind)).toEqual(['lldb', 'target']);
		await expect(session.initialize()).rejects.toThrow(/already initialized/u);
		await session.dispose();
	});

	it('cancels initialization during asset verification before workers are created', async () => {
		let releaseAssets!: () => void;
		const assetGate = new Promise<void>((resolve) => {
			releaseAssets = resolve;
		});
		let workersCreated = 0;
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			fetchImpl: async () => {
				await assetGate;
				return new Response('debug-asset');
			},
			workerFactory: () => {
				workersCreated += 1;
				return new FakeWorker('lldb', []);
			}
		});
		const initialization = session.initialize();
		const releaseTimer = setTimeout(releaseAssets, 100);

		try {
			await session.dispose();
			await expect(initialization).rejects.toThrow(/disposed/u);
			expect(workersCreated).toBe(0);
		} finally {
			clearTimeout(releaseTimer);
			releaseAssets();
			await session.dispose();
		}
	});

	it('observes worker failures emitted immediately after ready', async () => {
		const lifecycle: string[] = [];
		const workers: FakeWorker[] = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			fetchImpl: async () => new Response('debug-asset'),
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, [], kind === 'target');
				workers.push(worker);
				return worker;
			},
			onLifecycle: (event) => {
				if (event.type === 'worker-error')
					lifecycle.push(`${event.worker}:${event.message}`);
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});

		try {
			await expect(session.initialize()).rejects.toThrow(
				/disposed|target failed after ready/u
			);
			expect(lifecycle).toEqual(['target:target failed after ready']);
		} finally {
			await session.dispose();
		}
		expect(workers.every((worker) => worker.isTerminated)).toBe(true);
	});

	it('closes every transport queue when disposed before workers are ready', async () => {
		const workers: FakeWorker[] = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			fetchImpl: async () => new Response('debug-asset'),
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, [], false, kind === 'lldb');
				workers.push(worker);
				return worker;
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});
		const initialization = session.initialize();
		await expect
			.poll(() =>
				workers.some((worker) =>
					worker.received.some((message) => message.type === 'initialize-lldb')
				)
			)
			.toBe(true);
		const targetInit = workers
			.flatMap((worker) => worker.received)
			.find((message) => message.type === 'initialize-target');
		const lldbInit = workers
			.flatMap((worker) => worker.received)
			.find((message) => message.type === 'initialize-lldb');
		if (
			!targetInit ||
			targetInit.type !== 'initialize-target' ||
			!targetInit.stdin ||
			!lldbInit ||
			lldbInit.type !== 'initialize-lldb'
		) {
			throw new Error('debug workers were not initialized');
		}
		const queues = [
			lldbInit.dapInput,
			lldbInit.dapOutput,
			lldbInit.rspInput,
			lldbInit.rspOutput,
			targetInit.stdin
		].map((descriptor) => new SharedByteQueue(descriptor));
		const rejected = expect(initialization).rejects.toThrow(/disposed/u);

		const disposal = session.dispose();
		expect(queues.every((queue) => queue.closed)).toBe(true);
		await rejected;
		await disposal;
		expect(workers.every((worker) => worker.isTerminated)).toBe(true);
	});

	it('continues disposal when one transport queue generation becomes stale', async () => {
		const workers: FakeWorker[] = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			fetchImpl: async () => new Response('debug-asset'),
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, [], false, kind === 'lldb');
				workers.push(worker);
				return worker;
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});
		const initialization = session.initialize();
		await expect
			.poll(() =>
				workers.some((worker) =>
					worker.received.some((message) => message.type === 'initialize-lldb')
				)
			)
			.toBe(true);
		const lldbInit = workers
			.flatMap((worker) => worker.received)
			.find((message) => message.type === 'initialize-lldb');
		if (!lldbInit || lldbInit.type !== 'initialize-lldb') {
			throw new Error('LLDB worker was not initialized');
		}
		const survivingQueue = new SharedByteQueue(lldbInit.rspInput);
		Atomics.store(
			new Int32Array(lldbInit.rspOutput.control),
			6,
			lldbInit.rspOutput.generation + 1
		);
		const [disposeResult, initializationResult] = await Promise.allSettled([
			session.dispose(),
			initialization
		]);

		expect(disposeResult).toEqual({ status: 'fulfilled', value: undefined });
		expect(initializationResult.status).toBe('rejected');
		if (initializationResult.status === 'rejected') {
			expect(initializationResult.reason).toMatchObject({
				message: expect.stringMatching(/disposed/u)
			});
		}
		expect(survivingQueue.closed).toBe(true);
		expect(workers.every((worker) => worker.isTerminated)).toBe(true);
	});

	it('closes session-owned RSP queues before gracefully terminating workers', async () => {
		const commands: string[] = [];
		const workers: FakeWorker[] = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			fetchImpl: async () => new Response('debug-asset'),
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, commands);
				workers.push(worker);
				return worker;
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});
		await session.initialize();
		const targetInit = workers
			.flatMap((worker) => worker.received)
			.find((message) => message.type === 'initialize-target');
		if (!targetInit || targetInit.type !== 'initialize-target') {
			throw new Error('target worker was not initialized');
		}
		const rspQueues = [
			new SharedByteQueue(targetInit.rspInput),
			new SharedByteQueue(targetInit.rspOutput)
		];

		const disposal = session.dispose();
		expect(rspQueues.every((queue) => queue.closed)).toBe(true);
		expect(workers.every((worker) => !worker.isTerminated)).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(
			workers.every((worker) => worker.received.some((message) => message.type === 'dispose'))
		).toBe(true);
		expect(workers.every((worker) => !worker.isTerminated)).toBe(true);

		await disposal;
		expect(workers.every((worker) => worker.isTerminated)).toBe(true);
	});

	it('hard-terminates every worker when DAP transport cleanup rejects', async () => {
		const workers: FakeWorker[] = [];
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			fetchImpl: async () => new Response('debug-asset'),
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, []);
				workers.push(worker);
				return worker;
			},
			requestTimeoutMs: 1_000,
			readyTimeoutMs: 1_000
		});
		await session.initialize();
		const internalSession = session as unknown as {
			dap?: { close(error?: Error): Promise<void> };
		};
		if (!internalSession.dap) throw new Error('DAP client was not initialized');
		const cleanupError = new Error('forced DAP cleanup failure');
		internalSession.dap.close = async () => {
			throw cleanupError;
		};

		await expect(session.dispose()).rejects.toBe(cleanupError);
		expect(workers.every((worker) => worker.isTerminated)).toBe(true);
		expect(
			workers.every((worker) => worker.received.some((message) => message.type === 'dispose'))
		).toBe(true);
	});

	it('shares one in-flight disposal across concurrent callers', async () => {
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: []
		});

		const first = session.dispose();
		const second = session.dispose();

		expect(second).toBe(first);
		await expect(first).resolves.toBeUndefined();
	});
	it('carries only enabled qualified breakpoint specifications through initialization', async () => {
		const workers: FakeWorker[] = [];
		const session = new BrowserLldbSession({
			manifest: {
				...manifest,
				debugger: {
					...manifest.debugger,
					capabilities: {
						...manifest.debugger.capabilities,
						hitConditionalBreakpoints: true,
						skipLibraryCode: true
					}
				}
			},
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [{ path: '/workspace/main.cpp', content: 'int main() {}' }],
			breakpoints: [
				{
					source: { path: '/workspace/main.cpp' },
					lines: [],
					breakpoints: [
						{ line: 5, enabled: false },
						{ line: 7, hitCondition: '3' }
					]
				}
			],
			steppingOptions: { skipLibraryCode: false },
			workerFactory: (kind) => {
				const worker = new FakeWorker(kind, [], false, false, new Set(), {
					supportsHitConditionalBreakpoints: true
				});
				workers.push(worker);
				return worker;
			},
			fetchImpl: async () => new Response('debug-asset'),
			requestTimeoutMs: 1000,
			readyTimeoutMs: 1000
		});
		await session.initialize();
		const requests = workers.find((worker) => worker.kind === 'lldb')!.requests;
		expect(requests.find((request) => request.command === 'attach')?.arguments).toMatchObject({
			initCommands: ['settings set target.process.thread.step-avoid-regexp ^$']
		});
		expect(
			requests.find((request) => request.command === 'setBreakpoints')?.arguments
		).toMatchObject({ breakpoints: [{ line: 7, hitCondition: '3' }], lines: [7] });
		await session.setSteppingOptions({ skipLibraryCode: true });
		expect(requests.at(-1)).toMatchObject({
			command: 'evaluate',
			arguments: {
				expression: '`settings set target.process.thread.step-avoid-regexp ^std::',
				context: 'repl'
			}
		});
		await session.dispose();
	});

	it('rejects advanced source conditions before creating workers when the producer is unqualified', async () => {
		let workers = 0;
		const session = new BrowserLldbSession({
			manifest,
			runtimeBaseUrl: 'https://cdn.example/debug/',
			module: validWasmModule.slice(),
			sources: [],
			breakpoints: [
				{
					source: { path: '/workspace/main.cpp' },
					lines: [],
					breakpoints: [{ line: 1, condition: 'ready' }]
				}
			],
			workerFactory: (kind) => {
				workers++;
				return new FakeWorker(kind, []);
			},
			fetchImpl: async () => new Response('debug-asset')
		});
		await expect(session.initialize()).rejects.toThrow('condition');
		expect(workers).toBe(0);
		await session.dispose();
	});
});

it('transfers separate private DAP, RSP and stdin ports without allocating shared memory', async () => {
	const runtimeManifest = structuredClone(manifest);
	runtimeManifest.debugger.transport = 'message-port-jspi-v1';
	for (const asset of [runtimeManifest.debugger.lldb, runtimeManifest.debugger.targetRuntime]) {
		asset.worker = asset.js;
		asset.workerSha256 = asset.jsSha256;
	}
	const workers = { lldb: new FakeWorker('lldb', []), target: new FakeWorker('target', []) };
	const session = new BrowserLldbSession({
		manifest: runtimeManifest,
		module: validWasmModule,
		sources: [],
		runtimeBaseUrl: 'https://cdn.example/debug/',
		fetchImpl: async () => new Response('debug-asset'),
		workerFactory: (kind) => workers[kind]
	});
	vi.stubGlobal('SharedArrayBuffer', undefined);
	try {
		await session.initialize();
		expect(workers.lldb.commands).toContain('initialize');
		const lldb = workers.lldb.received[0];
		const target = workers.target.received[0];
		if (
			lldb.type !== 'initialize-lldb-private' ||
			target.type !== 'initialize-target-private' ||
			!target.stdinPort
		)
			throw new Error('expected private worker transports');
		expect(workers.lldb.transferLists[0]).toEqual([
			lldb.dapPort,
			lldb.rspPort,
			lldb.assets.js,
			lldb.assets.wasm
		]);
		expect(workers.target.transferLists[0]).toEqual([
			target.rspPort,
			target.stdinPort,
			target.assets.js,
			target.assets.wasm
		]);
		expect(Object.keys(lldb.assets).sort()).toEqual(['js', 'wasm']);
		const input = new DebugPortStream(target.stdinPort);
		await session.writeStdin('한글');
		await session.closeStdin();
		const buffer = new Uint8Array(32);
		const count = await input.read(buffer);
		expect(new TextDecoder().decode(buffer.subarray(0, count))).toBe('한글');
		expect(await input.read(buffer)).toBe(0);
		input.close();
		const received = new Promise<unknown>((resolve) => {
			target.rspPort.onmessage = (event) => resolve(event.data);
		});
		lldb.rspPort.postMessage('RSP packet');
		await expect(received).resolves.toBe('RSP packet');
	} finally {
		await session.dispose();
		vi.unstubAllGlobals();
	}
});
