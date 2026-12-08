import type {
	DotnetLanguage,
	DotnetReferenceAssembly,
	DotnetRuntimeCompileRequest,
	DotnetRuntimeCompileResponse,
	DotnetRuntimeRunRequest,
	DotnetRuntimeRunResponse
} from './types.js';
import { connectMonoDebugAgent, type MonoDebugAgentConnection } from './debug-agent.js';

export interface DotnetCompilerRuntimeOptions {
	language?: DotnetLanguage;
	/** Use the single-threaded managed compiler bundle and its live terminal. */
	singleThreaded?: boolean;
	runtimeBaseUrl?: string | URL;
	dotnetJsUrl?: string | URL;
	mainAssemblyName?: string;
	dotnetModule?: unknown;
	diagnosticTracing?: boolean;
	onFatalError?: (error: Error) => void;
	/** Enable the native Mono debugger at startup. Requires a compatible runtime build. */
	enableDebugging?: boolean;
}

export interface DotnetTerminal {
	read(): string | null;
	stdout?(chunk: string): void;
	stderr?(chunk: string): void;
}

export interface DotnetCompilerRuntime {
	debugAgent?: MonoDebugAgentConnection;
	prepareReferences?(references: DotnetReferenceAssembly[]): Promise<void>;
	compile(request: DotnetRuntimeCompileRequest): Promise<DotnetRuntimeCompileResponse>;
	run(
		request: DotnetRuntimeRunRequest,
		terminal?: DotnetTerminal
	): Promise<DotnetRuntimeRunResponse>;
}

type DotnetBuilder = {
	withModuleConfig?: (config: {
		onAbort: (reason: unknown) => void;
		onExit: (code: number) => void;
		onConfigLoaded?: (config: { debugLevel?: number }) => void;
	}) => DotnetBuilder;
	withConfig?: (config: Record<string, unknown>) => DotnetBuilder;
	withDiagnosticTracing?: (enabled: boolean) => DotnetBuilder;
	withDebugging?: (level: number) => DotnetBuilder;
	create: () => Promise<{
		getAssemblyExports?: (assemblyName: string) => Promise<Record<string, unknown>>;
		setModuleImports?: (name: string, imports: Record<string, Function>) => void;
		getConfig?: () => { mainAssemblyName?: string };
	}>;
};

type RuntimeBridge = {
	RegisterReferences?: (requestJson: string) => string | Promise<string>;
	Compile?: (requestJson: string) => string | Promise<string>;
	compile?: (requestJson: string) => string | Promise<string>;
	Run?: (requestJson: string) => string | Promise<string>;
	run?: (requestJson: string) => string | Promise<string>;
};

const runtimePromises = new Map<string, Promise<DotnetCompilerRuntime>>();

export function resolveDotnetRuntimeBaseUrl(options: DotnetCompilerRuntimeOptions = {}) {
	if (options.runtimeBaseUrl) {
		return new URL(options.runtimeBaseUrl, globalThis.location?.href || import.meta.url);
	}
	const single =
		options.singleThreaded ??
		(typeof crossOriginIsolated === 'boolean' && !crossOriginIsolated);
	return new URL(
		`./runtime/${options.language || 'fsharp'}${single ? '-single' : ''}/`,
		import.meta.url
	);
}

function resolveDotnetJsUrl(options: DotnetCompilerRuntimeOptions) {
	if (options.dotnetJsUrl) {
		return new URL(
			options.dotnetJsUrl,
			globalThis.location?.href || import.meta.url
		).toString();
	}
	return new URL('dotnet.js', resolveDotnetRuntimeBaseUrl(options)).toString();
}

function getDotnetBuilder(module: unknown): DotnetBuilder {
	const record = module as Record<string, unknown>;
	const dotnet =
		record?.dotnet || (record?.default as Record<string, unknown> | undefined)?.dotnet;
	if (!dotnet || typeof (dotnet as DotnetBuilder).create !== 'function') {
		throw new Error('wasm-dotnet expected a dotnet.js module exporting dotnet.create().');
	}
	return dotnet as DotnetBuilder;
}

function readPath(root: unknown, path: string[]) {
	let current = root;
	for (const part of path) {
		if (!current || typeof current !== 'object') return undefined;
		current = (current as Record<string, unknown>)[part];
	}
	return current;
}

function findBridge(exports: Record<string, unknown>): RuntimeBridge {
	const candidates = [
		readPath(exports, ['WasmDotnet', 'Compiler', 'CompilerHost']),
		readPath(exports, ['WasmDotnet.Compiler', 'CompilerHost']),
		readPath(exports, ['CompilerHost']),
		exports
	];
	for (const candidate of candidates) {
		const bridge = candidate as RuntimeBridge | undefined;
		if (
			bridge &&
			(typeof bridge.Compile === 'function' || typeof bridge.compile === 'function') &&
			(typeof bridge.Run === 'function' || typeof bridge.run === 'function')
		) {
			return bridge;
		}
	}
	throw new Error(
		'wasm-dotnet runtime did not export CompilerHost.Compile and CompilerHost.Run.'
	);
}

async function callJson<T>(
	method: (requestJson: string) => string | Promise<string>,
	payload: unknown
) {
	const response = await method(JSON.stringify(payload));
	return JSON.parse(response) as T;
}

export function resetDotnetCompilerRuntimeForTests() {
	runtimePromises.clear();
}

export async function loadDotnetCompilerRuntime(
	options: DotnetCompilerRuntimeOptions = {}
): Promise<DotnetCompilerRuntime> {
	const dotnetJsUrl = resolveDotnetJsUrl(options);
	const key = `${dotnetJsUrl}\n${options.mainAssemblyName || ''}\n${options.dotnetModule ? 'injected' : ''}\n${options.diagnosticTracing ? 'trace' : ''}\n${options.enableDebugging ? 'mono-debug' : ''}`;
	const cached = runtimePromises.get(key);
	if (cached) return await cached;
	const promise: Promise<DotnetCompilerRuntime> = Promise.resolve().then(async () => {
		const dotnetModule = options.dotnetModule || (await import(/* @vite-ignore */ dotnetJsUrl));
		let builder = getDotnetBuilder(dotnetModule);
		let fatalError: Error | undefined;
		const pending = new Set<(error: Error) => void>();
		const abort = (reason: unknown) => {
			if (fatalError) return;
			fatalError = reason instanceof Error ? reason : new Error(String(reason));
			for (const reject of pending) reject(fatalError);
			pending.clear();
			if (runtimePromises.get(key) === promise) runtimePromises.delete(key);
			try {
				options.onFatalError?.(fatalError);
			} catch {
				// Notification errors must not replace the original runtime failure.
			}
		};
		const call = <T>(action: () => Promise<T>): Promise<T> => {
			if (fatalError) return Promise.reject(fatalError);
			return new Promise<T>((resolve, reject) => {
				pending.add(reject);
				void Promise.resolve()
					.then(() => {
						if (fatalError) throw fatalError;
						return action();
					})
					.then(resolve, reject)
					.finally(() => pending.delete(reject));
			});
		};
		if (builder.withModuleConfig) {
			builder = builder.withModuleConfig({
				onAbort: abort,
				onExit: (code) => abort(new Error(`.NET runtime exited with code ${code}`)),
				...(options.enableDebugging
					? {
							// The boot manifest merges after withDebugging() and may contain zero.
							// This callback runs after that merge and before Mono initializes.
							onConfigLoaded: (config: { debugLevel?: number }) => {
								config.debugLevel = 1;
							}
						}
					: {})
			});
		}
		if (builder.withConfig) {
			builder = builder.withConfig({
				jsThreadBlockingMode: 'DangerousAllowBlockingWait'
			});
		}
		if (builder.withDiagnosticTracing) {
			builder = builder.withDiagnosticTracing(Boolean(options.diagnosticTracing));
		}
		if (options.enableDebugging) {
			if (!builder.withDebugging || !builder.withModuleConfig)
				throw new Error('The .NET runtime builder does not support native debugging.');
			builder = builder.withDebugging(1);
		}
		const runtime = await call(() => builder.create());
		let terminal: DotnetTerminal | undefined;
		let running = false;
		runtime.setModuleImports?.('wasm-idle-terminal', {
			read: () => terminal?.read() ?? null,
			stdout: (value: string) => terminal?.stdout?.(value),
			stderr: (value: string) => terminal?.stderr?.(value)
		});
		const debugAgent = options.enableDebugging ? connectMonoDebugAgent(runtime) : undefined;
		if (typeof runtime.getAssemblyExports !== 'function') {
			throw new Error('wasm-dotnet runtime did not expose getAssemblyExports().');
		}
		const assemblyName =
			options.mainAssemblyName ||
			runtime.getConfig?.().mainAssemblyName ||
			'WasmDotnet.Compiler.dll';
		const getAssemblyExports = runtime.getAssemblyExports.bind(runtime);
		const exports = await call(() => getAssemblyExports(assemblyName));
		const bridge = findBridge(exports);
		const compile = bridge.Compile || bridge.compile;
		const run = bridge.Run || bridge.run;
		if (!compile || !run) {
			throw new Error('wasm-dotnet compiler bridge is incomplete.');
		}
		// This cache belongs to this exact runtime instance, not a URL. A fatal restart
		// creates a new registry and cannot reuse an old managed reference-set ID.
		type ReferenceSetEntry = {
			snapshot: DotnetReferenceAssembly[];
			id: Promise<string>;
			failed: boolean;
		};
		const referenceSets = new WeakMap<DotnetReferenceAssembly[], ReferenceSetEntry>();
		const registeredReferenceSets: ReferenceSetEntry[] = [];
		const sameReferences = (
			left: DotnetReferenceAssembly[],
			right: DotnetReferenceAssembly[]
		) =>
			left.length === right.length &&
			left.every(
				(entry, i) =>
					entry.name === right[i].name && entry.bytesBase64 === right[i].bytesBase64
			);
		const register =
			typeof bridge.RegisterReferences === 'function' ? bridge.RegisterReferences : undefined;
		const referenceId = (references: DotnetReferenceAssembly[]): Promise<string> => {
			const snapshot = references.map(({ name, bytesBase64 }) => ({ name, bytesBase64 }));
			const previous = referenceSets.get(references);
			if (previous && !previous.failed && sameReferences(previous.snapshot, snapshot)) {
				return previous.id;
			}
			const equivalent = registeredReferenceSets.find(
				(entry) => !entry.failed && sameReferences(entry.snapshot, snapshot)
			);
			if (equivalent) {
				referenceSets.set(references, equivalent);
				return equivalent.id;
			}
			const id = call(async () => {
				const response = await callJson<{ referenceSetId?: string; error?: string }>(
					register!.bind(bridge),
					{ references: snapshot }
				);
				if (response.error || !/^[a-f0-9]{32}$/.test(response.referenceSetId || '')) {
					throw new Error(
						response.error || 'Invalid .NET reference registration response.'
					);
				}
				return response.referenceSetId!;
			});
			const entry = { snapshot, id, failed: false };
			registeredReferenceSets.push(entry);
			referenceSets.set(references, entry);
			void id.catch(() => {
				entry.failed = true;
				const index = registeredReferenceSets.indexOf(entry);
				if (index >= 0) registeredReferenceSets.splice(index, 1);
				if (referenceSets.get(references) === entry) referenceSets.delete(references);
			});
			return id;
		};
		return {
			...(debugAgent ? { debugAgent } : {}),
			...(register
				? {
						async prepareReferences(references: DotnetReferenceAssembly[]) {
							if (references.length) await referenceId(references);
						}
					}
				: {}),
			compile(request) {
				if (register && request.references?.length) {
					const { references, ...rest } = request;
					return call(async () =>
						callJson<DotnetRuntimeCompileResponse>(compile.bind(bridge), {
							...rest,
							referenceSetId: await referenceId(references)
						})
					);
				}
				return call(() =>
					callJson<DotnetRuntimeCompileResponse>(compile.bind(bridge), request)
				);
			},
			async run(request, io) {
				if (running) throw new Error('The .NET runtime is already running a program.');
				if (io && !runtime.setModuleImports)
					throw new Error('This .NET runtime does not support live terminal imports.');
				running = true;
				terminal = io;
				try {
					return await call(() =>
						callJson<DotnetRuntimeRunResponse>(
							run.bind(bridge),
							io ? { ...request, liveConsole: true } : request
						)
					);
				} finally {
					terminal = undefined;
					running = false;
				}
			}
		};
	});
	runtimePromises.set(key, promise);
	try {
		return await promise;
	} catch (error) {
		if (runtimePromises.get(key) === promise) {
			runtimePromises.delete(key);
		}
		throw error;
	}
}
