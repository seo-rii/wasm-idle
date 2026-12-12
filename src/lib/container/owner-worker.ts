import { acceptSyncWorkerRelay } from '../playground/syncWorkerChannel.js';
import { ContainerError, createContainer, type Container } from '@wasm-idle/container';
import { installWasixWorkerGroup } from '@wasm-idle/container/adapters/wasix';
import type { ProgressLike, WorkspaceFile } from '@wasm-idle/core';
import {
	createBashProfile,
	type BashProfileConfiguration,
	type BashProfileOptions
} from './bash-profile.js';
import { PrivateContainerShell } from './private-shell.js';
import { createShellControl } from './shell-control.js';
import { ContainerRuntimeAdapter, type ContainerRuntimeBindingFactory } from './runtime-adapter.js';
import { WebsiteClangRuntime } from './clang-runtime.js';
import {
	CONTAINER_WORKER_PROTOCOL,
	serializeContainerWorkerError,
	type ContainerExecutionSource,
	type ContainerWorkerRequest,
	type ContainerWorkerResponse,
	type ContainerWorkerEvent,
	type ContainerWorkerInitialization,
	type ContainerWorkspaceFileMetadata
} from './protocol.js';
import type { SandboxExecutionOptions } from '../playground/options.js';
import type { SandboxRuntimeAssets } from '../playground/sandbox.js';
import { readWorkspaceDirectories } from './workspace.js';

export interface ContainerWorkerOptions {
	languages: readonly string[];
	/** Application-owned real language registry, initialized lazily per language. */
	createBinding: ContainerRuntimeBindingFactory;
	/** Select the isolated profile and supply its pinned shell SDK or lazy loader. */
	createBashConfiguration(applicationRootURL: string): Promise<{
		config: BashProfileConfiguration;
		sdk: NonNullable<BashProfileOptions['sdk']>;
	}>;
	/** The app's pinned distribution supplies its BusyBox command list. */
	shellCommands?: readonly string[];
}

const servingScopes = new WeakSet<object>();
const shellStartupTimeoutMs = 10_000;

/** Install the owner protocol in the application's dedicated module Worker. */
export function serveContainerWorker(options: ContainerWorkerOptions): {
	dispose(): Promise<void>;
} {
	if (typeof globalThis.document !== 'undefined' || typeof globalThis.Worker !== 'function')
		throw new Error('The container owner requires a dedicated Worker realm');
	if (servingScopes.has(globalThis)) throw new Error('The container owner is already serving');
	servingScopes.add(globalThis);
	const scope = globalThis as unknown as {
		postMessage(message: ContainerWorkerResponse): void;
		onmessage: ((event: MessageEvent<ContainerWorkerRequest>) => void) | null;
	};
	let channel = '',
		initialized = false,
		retired = false;
	let container: Container,
		engines: ContainerRuntimeAdapter,
		clang: WebsiteClangRuntime | undefined;
	let profile: Awaited<ReturnType<typeof createBashProfile>> | undefined;
	let privateShell: PrivateContainerShell | undefined;
	let shellControl: ReturnType<typeof createShellControl> | undefined;
	let shell: Awaited<ReturnType<NonNullable<typeof profile>['startShell']>> | undefined;
	let shellStarting: Promise<void> | undefined,
		shellClosed = false;
	let shellWriter: WritableStreamDefaultWriter<Uint8Array> | undefined;
	let shellWrites: Promise<void> | undefined;
	let shellResizes = Promise.resolve();
	let shellClosingInput: Promise<void> | undefined;
	let shellInputClosed = false;
	let watcher: ReadableStreamDefaultReader | undefined;
	let disposal: Promise<void> | undefined;
	const lifetime = new AbortController();
	const requests = new Map<number, AbortController>();
	const executionMode = new Map<string, 'clang' | 'engine'>();
	const NativeWorker = globalThis.Worker,
		children = new Set<Worker>();
	let childrenClosed = false;
	class ApplicationWorker extends NativeWorker {
		constructor(url: string | URL, options?: WorkerOptions) {
			if (childrenClosed || children.size >= 64)
				throw new Error('Application worker admission limit reached');
			super(url, options);
			children.add(this);
		}
		override terminate() {
			if (!children.delete(this)) return;
			super.terminate();
		}
	}
	// Every engine Worker remains owned even after the one-shot SDK shell realm retires.
	globalThis.Worker = ApplicationWorker;
	type ResponsePayload<T> = T extends unknown ? Omit<T, 'version' | 'channel' | 'id'> : never;
	const respond = (id: number, result: ResponsePayload<ContainerWorkerResponse>) =>
		scope.postMessage({ version: CONTAINER_WORKER_PROTOCOL, channel, id, ...result });
	const emit = (event: ContainerWorkerEvent) => {
		if (!retired) respond(event.requestId ?? 0, { type: 'event', event } as never);
	};
	function absoluteAssets(value: unknown, root: string, key = ''): unknown {
		if (typeof value === 'string')
			return key === '' || /(?:urls?|URLs?)$/i.test(key) ? new URL(value, root).href : value;
		if (Array.isArray(value)) return value.map((item) => absoluteAssets(item, root, key));
		if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
			return Object.fromEntries(
				Object.entries(value).map(([name, item]) => [
					name,
					absoluteAssets(item, root, name)
				])
			);
		return value;
	}
	async function initialize(settings: ContainerWorkerInitialization) {
		lifetime.signal.throwIfAborted();
		if (typeof settings.workspaceId !== 'string' || settings.workspaceId.length > 4096)
			throw new Error('Invalid workspace identifier');
		const root = new URL(settings.applicationRootURL);
		if (root.origin !== location.origin || !root.pathname.endsWith('/'))
			throw new Error('Invalid application asset root');
		engines = new ContainerRuntimeAdapter({
			runtimeAssets: absoluteAssets(
				settings.runtimeAssets,
				root.href
			) as SandboxRuntimeAssets,
			emit,
			createBinding: options.createBinding
		});
		if (crossOriginIsolated && typeof SharedArrayBuffer === 'function') {
			const { config, sdk } = await options.createBashConfiguration(root.href);
			lifetime.signal.throwIfAborted();
			const sdkScope = { Worker: ApplicationWorker };
			const group = installWasixWorkerGroup({ scope: sdkScope, maxWorkers: 32 });
			const sdkWorkerURL = new URL(config.sdkWorkerUrl).href;
			// Only the fixed SDK thread entry belongs to the SDK's irrevocable lifetime.
			// Its late allocations keep hitting the closed constructor after shell exit.
			const RoutedWorker = function (url: string | URL, options?: WorkerOptions) {
				if (new URL(String(url), location.href).href !== sdkWorkerURL)
					return new ApplicationWorker(url, options);
				// Load both pinned modules before the SDK delivers init. A short-lived
				// pthread can then retire without cancelling an import inside its handler.
				return config.sdkThreadEntryUrl
					? new sdkScope.Worker(config.sdkThreadEntryUrl, { ...options, type: 'module' })
					: new sdkScope.Worker(url, options);
			} as unknown as typeof Worker;
			Object.setPrototypeOf(RoutedWorker, NativeWorker);
			Object.defineProperty(RoutedWorker, 'prototype', { value: NativeWorker.prototype });
			globalThis.Worker = RoutedWorker;
			shellControl = createShellControl({ languages: options.languages });
			try {
				const created = await createBashProfile({
					config,
					sdk,
					workerGroup: group,
					shellCommands: options.shellCommands,
					adapters: [engines.adapter, shellControl.adapter],
					commands: { ...engines.commands, ...shellControl.commands },
					shellRoutes: {
						[shellControl.route.path]: { command: shellControl.route.command }
					},
					onInvocation: (invocation) => {
						shellControl?.onInvocation(invocation);
					}
				});
				// Configuration and manifest validation can finish after retirement.
				// A late profile must never become the live resource owner.
				if (retired) {
					await Promise.allSettled([created.dispose(), group.dispose()]);
					lifetime.signal.throwIfAborted();
				}
				profile = created;
			} catch (error) {
				await group.dispose().catch(() => {});
				throw error;
			}
			container = profile.container;
			clang = new WebsiteClangRuntime(profile, engines, emit);
		} else
			container = createContainer({
				adapters: [engines.adapter],
				commands: engines.commands,
				maxBytes: 256 * 1024 * 1024,
				maxInodes: 16384,
				maxProcesses: 8,
				maxMemoryBytes: 2 ** 32
			});
		if (
			!profile &&
			typeof (WebAssembly as { Suspending?: unknown }).Suspending === 'function' &&
			typeof (WebAssembly as { promising?: unknown }).promising === 'function'
		) {
			privateShell = new PrivateContainerShell({
				root: root.href,
				loadToolchain: async () =>
					(await options.createBashConfiguration(root.href)).config,
				fs: container.fs,
				commands: options.shellCommands ?? [],
				languages: options.languages,
				output: (stream, bytes) => emit({ name: 'shell-output', data: { stream, bytes } })
			});
		}
		engines.attach(container);
		engines.restoreWorkspaceDirectories(
			readWorkspaceDirectories(settings.emptyDirectories, options.languages)
		);
		watcher = container.fs.watch({ maxQueuedEvents: 32, signal: lifetime.signal }).getReader();
		void (async () => {
			try {
				for (;;) {
					const { value, done } = await watcher!.read();
					if (done) break;
					emit({ name: 'workspace', data: value });
				}
			} catch (error) {
				if (!lifetime.signal.aborted)
					emit({ name: 'shell-output', data: { error: String(error) } });
			}
		})();
	}
	async function startShell(
		options: {
			cwd?: string;
			env?: Record<string, string>;
			args?: string[];
			columns?: number;
			rows?: number;
		} = {}
	) {
		if (options.columns !== undefined || options.rows !== undefined)
			checkTerminalSize(options.columns, options.rows);
		if (!profile)
			throw new Error(
				'Interactive shell requires cross-origin isolation. Batch Run is still available.'
			);
		if (shellClosed)
			throw new Error('Bash has exited. Reload this workspace to open a fresh shell.');
		if (shellStarting) return shellStarting;
		shellStarting = (async () => {
			const cwd = options.cwd ?? '/workspace';
			if (!/^\/workspace(?:\/[A-Z][A-Z0-9_]*)?$/.test(cwd))
				throw new Error('Invalid shell directory');
			container.fs.mkdir(cwd, { recursive: true });
			const control = shellControl!.setup(container.fs);
			const initialDirectory =
				cwd === '/workspace'
					? Promise.resolve()
					: shellControl!.requestDirectory(cwd.slice('/workspace/'.length));
			// Keep a rejection observed while the actual SDK startup is still pending.
			void initialDirectory.catch(() => {});
			try {
				shell = await profile!.startShell(
					{
						cwd,
						columns: options.columns,
						rows: options.rows,
						args: [...control.args],
						mounts: ['/workspace', '/tmp', '/home/user', control.mountPath],
						// Bash validates this canonical cwd before caching it. The pinned
						// libc's initial getcwd can otherwise retain trailing heap bytes.
						env: { ...options.env, PWD: cwd, ...control.env }
					},
					lifetime.signal
				);
			} catch (error) {
				shellControl?.dispose();
				throw error;
			}
			shellWriter = shell.stdin.getWriter();
			const drain = async (stream: ReadableStream<Uint8Array>, name: string) => {
				const reader = stream.getReader();
				try {
					for (;;) {
						const { value, done } = await reader.read();
						if (done) break;
						emit({ name: 'shell-output', data: { stream: name, bytes: value } });
					}
				} finally {
					reader.releaseLock();
				}
			};
			void Promise.all([
				shell.exited,
				drain(shell.stdout, 'stdout'),
				drain(shell.stderr, 'stderr')
			])
				.then(([result]) => {
					shellClosed = true;
					shellControl?.dispose();
					emit({
						name: 'shell-output',
						data: {
							stream: 'stderr',
							bytes: new TextEncoder().encode(
								`\nShell ${result.reason}; reload to open a new shell.\n`
							)
						}
					});
				})
				.catch((error) => {
					shellClosed = true;
					shellControl?.dispose();
					emit({
						name: 'shell-output',
						data: { error: error instanceof Error ? error.message : String(error) }
					});
				});
			let readyTimeout: ReturnType<typeof setTimeout> | undefined;
			try {
				await Promise.race([
					initialDirectory,
					new Promise<never>((_, reject) => {
						readyTimeout = setTimeout(
							() =>
								reject(
									new Error(
										'Bash workspace control did not become ready within 10 seconds'
									)
								),
							shellStartupTimeoutMs
						);
					})
				]);
			} catch (error) {
				shellControl?.dispose();
				await shell?.dispose();
				throw error;
			} finally {
				clearTimeout(readyTimeout);
			}
		})();
		return shellStarting;
	}
	async function shellWrite(text: string | Uint8Array) {
		if (!shellWriter || shellClosed) throw new Error('Shell is not running');
		if (shellInputClosed) throw new Error('Shell input is closed');
		const bytes =
			typeof text === 'string'
				? new TextEncoder().encode(text.replaceAll('\r\n', '\n').replaceAll('\r', '\n'))
				: text;
		if (!bytes.length) return;
		const writer = shellWriter;
		const next = Promise.resolve(shellWrites)
			.catch(() => {})
			.then(async () => {
				// The WASIX stream accepts at most 64 KiB per write. Preserve the paste
				// as one queued operation even when a Unicode character crosses a chunk.
				const chunkSize = 64 * 1024;
				for (let offset = 0; offset < bytes.length; offset += chunkSize)
					await writer.write(bytes.subarray(offset, offset + chunkSize));
			});
		shellWrites = next;
		await next;
	}
	function dispose(): Promise<void> {
		if (disposal) return disposal;
		retired = true;
		scope.onmessage = null;
		disposal = Promise.resolve().then(async () => {
			privateShell?.dispose();
			shellControl?.dispose();
			await Promise.allSettled([
				shell?.dispose(),
				clang?.dispose(),
				engines?.dispose(),
				profile?.dispose(),
				watcher?.cancel()
			]);
			try {
				await container?.dispose();
			} finally {
				childrenClosed = true;
				// Termination also removes children from the registry; close the captured group.
				for (const child of [...children]) child.terminate();
			}
		});
		lifetime.abort();
		for (const request of requests.values()) request.abort();
		return disposal;
	}
	const debugMethods = new Set([
		'debugCommand',
		'debugPause',
		'setBreakpoints',
		'setSourceBreakpoints',
		'debugEvaluate',
		'debugEvaluateValue',
		'debugSetSteppingOptions',
		'debugVariables',
		'debugScopes',
		'debugFrameScopes',
		'debugFrameName',
		'debugReadMemory',
		'debugWriteMemory',
		'debugDataBreakpointInfo',
		'debugSetDataBreakpoints'
	]);
	function checkTerminalSize(columns: unknown, rows: unknown) {
		if (
			![columns, rows].every(
				(value) =>
					typeof value === 'number' &&
					Number.isSafeInteger(value) &&
					value >= 1 &&
					value <= 65535
			)
		)
			throw new TypeError('Terminal columns and rows must be integers from 1 to 65535');
	}
	async function call(
		method: string,
		args: unknown[],
		signal: AbortSignal,
		id: number
	): Promise<unknown> {
		if (retired && method !== 'dispose') throw new Error('Container owner has been disposed');
		const language = args[0] as string;
		const progress: ProgressLike = {
			set: (value, stage) =>
				respond(id, { type: 'progress', progress: { kind: 'set', value, stage } } as never),
			report: (event) =>
				respond(id, { type: 'progress', progress: { kind: 'report', event } } as never)
		};
		if (method === 'prewarm') {
			// Warm the backend a default Run uses; debugging keeps its engine fallback.
			if (clang && (language === 'C' || language === 'CPP'))
				return await clang.prewarm(language, signal);
			return await engines.prewarm(language, signal);
		}
		if (['load', 'prepare', 'run'].includes(method)) {
			const [, code = '', log = true, argv = [], rawOptions = {}] = args as [
				string,
				ContainerExecutionSource?,
				boolean?,
				string[]?,
				SandboxExecutionOptions?
			];
			const options = rawOptions ?? {};
			const useClang =
				!!clang &&
				['C', 'CPP'].includes(language) &&
				!options.debug &&
				(!options.debugMode || options.debugMode === 'none');
			executionMode.set(language, useClang ? 'clang' : 'engine');
			if (useClang) {
				if (method === 'load') {
					engines.inputs(language, code, options);
					return;
				}
				return await clang![method as 'prepare' | 'run'](
					language,
					code,
					argv,
					options,
					signal,
					progress,
					id
				);
			}
			return await engines.execute(
				method as 'load' | 'prepare' | 'run',
				language,
				code,
				log,
				argv,
				options,
				signal,
				progress,
				id
			);
		}
		if (debugMethods.has(method)) return await engines.debug(language, method, args.slice(1));
		if (method === 'write' || method === 'eof') {
			const target = executionMode.get(language) === 'clang' && clang ? clang : engines;
			return method === 'write'
				? await target.write(language, args[1] as string)
				: await target.eof(language);
		}
		if (method === 'stop') {
			await Promise.all([clang?.stop(language), engines.stop(language)]);
			return;
		}
		if (method === 'clear') {
			clang?.clear(language);
			if (executionMode.get(language) === 'engine') await engines.clear(language);
			return;
		}
		if (method === 'restart') {
			await clang?.stop(language);
			clang?.clear(language);
			await engines.restart(language);
			return;
		}
		if (method === 'syncWorkspace')
			return engines.syncWorkspace(
				language,
				args[1] as WorkspaceFile[],
				args[2] as WorkspaceFile[] | undefined,
				undefined,
				args[3] == null ? args[3] : readWorkspaceDirectories(args[3], [language])
			);
		if (method === 'syncWorkspaceDelta') {
			if (!Array.isArray(args[2]) || !Array.isArray(args[3]))
				throw new TypeError('Workspace delta requires a baseline and project metadata');
			return engines.syncWorkspace(
				language,
				args[1] as WorkspaceFile[],
				args[2] as WorkspaceFile[],
				args[3] as ContainerWorkspaceFileMetadata[],
				args[4] == null ? args[4] : readWorkspaceDirectories(args[4], [language])
			);
		}
		if (method === 'readWorkspace') return engines.readWorkspace(language);
		if (method === 'readWorkspaceDelta')
			return engines.readWorkspaceDelta(language, args[1] as number | undefined);
		if (method === 'listWorkspaceFiles') return engines.listWorkspaceFiles();
		if (method === 'inspect')
			return {
				...(await container.inspect()),
				runtimeJobs: [...engines.inspect(), ...(clang?.inspect() ?? [])],
				shell: privateShell?.inspect() ?? {
					running: !!shell && !shellClosed,
					closed: shellClosed,
					control: shellControl?.inspect()
				},
				ownedWorkers: children.size
			};
		if (privateShell && method.startsWith('shell'))
			return await privateShell.call(method, args, signal);
		if (method === 'shellStart') return await startShell(args[0] as never);
		if (method === 'shellResize') {
			checkTerminalSize(args[0], args[1]);
			const resize = shellResizes
				.catch(() => {})
				.then(async () => {
					await shellStarting;
					if (shellClosed || shellInputClosed) return;
					const current = shell;
					if (!current || !shellControl) throw new Error('Shell is not running');
					signal.throwIfAborted();
					try {
						await current.resize(args[0] as number, args[1] as number);
						if (shellClosed || shellInputClosed) return;
						await shellControl.requestResize(
							AbortSignal.any([signal, lifetime.signal])
						);
					} catch (error) {
						// The SDK can retire the TTY before stdout/stderr finish draining.
						if (error instanceof ContainerError && error.code === 'DISPOSED') return;
						if (
							(shellClosed || shellInputClosed) &&
							(error as Error)?.name === 'AbortError'
						)
							return;
						throw error;
					}
				});
			shellResizes = resize;
			return await resize;
		}
		if (method === 'shellSetDirectory') {
			await shellStarting;
			if (shellClosed || shellInputClosed) return;
			if (!shell || !shellControl) throw new Error('Shell is not running');
			try {
				return await shellControl.requestDirectory(language);
			} catch (error) {
				if ((shellClosed || shellInputClosed) && (error as Error)?.name === 'AbortError')
					return;
				throw error;
			}
		}
		if (method === 'shellSuspend' || method === 'shellResume') {
			await shellStarting;
			if (!shell || shellClosed || !shellControl) return;
			// The native hook runs only after Readline's input queue is empty. Waiting
			// for a blocked foreground stdin writer here would defeat the deadline.
			try {
				return await shellControl.requestPrompt(
					method === 'shellSuspend' ? 'suspend' : 'resume',
					AbortSignal.any([
						signal,
						lifetime.signal,
						// An untouched shell cannot be running a user command. Its initial
						// directory and geometry handshakes can still be completing.
						AbortSignal.timeout(shellWrites ? 2_000 : shellStartupTimeoutMs)
					])
				);
			} catch (error) {
				if ((error as Error)?.name === 'TimeoutError')
					throw new Error('Finish the current shell command before running a program.');
				throw error;
			}
		}
		if (method === 'shellWrite') return await shellWrite(args[0] as string);
		if (method === 'shellEof') {
			const writer = shellWriter;
			if (!writer || shellClosed) return;
			shellInputClosed = true;
			// Finish admitted writes and give foreground programs actual pipe EOF.
			// A failed mailbox update must not prevent EOF or poison a later retry.
			await shellWrites;
			try {
				shellControl?.closeInput();
			} finally {
				await (shellClosingInput ??= writer.close());
			}
			return;
		}
		if (method === 'shellInterrupt') {
			const interrupted = shell?.interrupt() ?? 0;
			if (!interrupted) await shellWrite('\x03');
			return;
		}
		if (method === 'shellDispose') {
			await shell?.dispose();
			shellControl?.dispose();
			shellClosed = true;
			return;
		}
		if (method === 'dispose') return await dispose();
		throw new Error('Unknown container operation');
	}
	scope.onmessage = (event) => {
		if (retired) return;
		const request = event.data as ContainerWorkerRequest;
		if (
			!request ||
			request.version !== CONTAINER_WORKER_PROTOCOL ||
			typeof request.channel !== 'string' ||
			!Number.isSafeInteger(request.id)
		)
			return;
		if (request.type === 'init') {
			if (initialized) return;
			if (request.syncIO) acceptSyncWorkerRelay(request.syncIO);
			initialized = true;
			channel = request.channel;
			void initialize(request.settings).then(
				() => {
					if (!retired) respond(0, { type: 'result', value: undefined } as never);
				},
				(error) => {
					if (!retired)
						respond(0, {
							type: 'error',
							error: serializeContainerWorkerError(error)
						} as never);
					void dispose();
				}
			);
			return;
		}
		if (!initialized || request.channel !== channel) return;
		if (request.type === 'cancel') {
			requests.get(request.id)?.abort(new DOMException('Operation cancelled', 'AbortError'));
			return;
		}
		if (
			request.type !== 'call' ||
			typeof request.method !== 'string' ||
			!Array.isArray(request.args) ||
			requests.has(request.id)
		)
			return;
		const controller = new AbortController();
		requests.set(request.id, controller);
		void call(request.method, request.args, controller.signal, request.id)
			.then(
				(value) => respond(request.id, { type: 'result', value } as never),
				(error) =>
					respond(request.id, {
						type: 'error',
						error: serializeContainerWorkerError(error)
					} as never)
			)
			.finally(() => requests.delete(request.id));
	};
	return { dispose };
}
