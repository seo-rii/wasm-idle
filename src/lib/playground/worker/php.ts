import { phpStreamRouter } from './phpStreamRouter.generated';
import { PHP_PRELOAD, PHP_PRELOAD_PATH, PHP_STDIN_MESSAGE } from './phpPreload';
import { createPhpAssetFetch } from './phpAssetFetch';
import { WorkerProgramInput } from './programInput';
import type { SandboxWorkspaceFile } from '$lib/playground/options';
import { importRuntimeModule } from '$lib/playground/runtimeModule';
import type { ImportLockedRuntimeModuleOptions, RuntimeAssetCacheOptions } from '@wasm-idle/core';
import { installModuleAssetCache } from './moduleAssetCache';

const programInput = new WorkerProgramInput();

// The runtime loader reads the global fetch at call time; each load installs the cached
// variant over the fetch this Worker started with.
let moduleCache: ImportLockedRuntimeModuleOptions | undefined;

declare var self: any;

let runtimeModuleUrl = '';
let phpPromise: Promise<PhpRuntime> | null = null;
let workspaceDirty = false;

// A superseded attempt must not send errors to a newer load or run's listener.
class SupersededPhpStartup extends Error {}

type DeviceWrite = (
	stream: unknown,
	bytes: Uint8Array,
	offset: number,
	length: number,
	...rest: unknown[]
) => number;
interface PhpDeviceFs {
	lookupPath(path: string): { node: { rdev: number } };
	getDevice(id: number): { stream_ops: { write: DeviceWrite } };
}

interface PhpRuntime {
	mount?(
		path: string,
		handler: (php: PhpRuntime, fs: PhpDeviceFs, path: string) => () => void
	): Promise<() => Promise<void>>;
	exit?(): void;
	onMessage(handler: (message: string) => string | Promise<string>): () => Promise<void> | void;
	mkdir(path: string): void;
	rmdir(path: string, options?: { recursive?: boolean }): void;
	readFileAsText(path: string): string;
	writeFile(path: string, content: string | Uint8Array): void;
	run(options: Record<string, unknown>): Promise<{
		bytes?: Uint8Array;
		text: string;
		errors: string;
		exitCode: number;
	}>;
}

const terminalOutput = new WeakMap<PhpRuntime, { flush(): void; finish(): void }>();

// The request API returns separate stdout and stderr buffers after execution.
// Observe writes on the two php-wasm request devices while their order is known.
// Mount handlers are reinstalled by php-wasm when it rotates a runtime.
async function connectTerminalOutput(php: PhpRuntime) {
	if (!php.mount) return;
	let pending = '';
	let scheduled = false;
	const flush = () => {
		scheduled = false;
		if (pending) postMessage({ output: pending });
		pending = '';
	};
	const append = (text: string) => {
		if (!text) return;
		pending += text;
		if (pending.length >= 16384) flush();
		else if (!scheduled) {
			scheduled = true;
			queueMicrotask(flush);
		}
	};
	const streams = ['stdout', 'stderr'].map((name) => ({
		name,
		decoder: new TextDecoder('utf-8', { ignoreBOM: true })
	}));
	await php.mount('/request', (_php, fs, directory) => {
		const devices = streams.map(({ name, decoder }) => {
			const id = fs.lookupPath(directory + '/' + name).node.rdev;
			const operations = fs.getDevice(id).stream_ops;
			return { operations, original: operations.write, decoder };
		});
		for (const { operations, original, decoder } of devices) {
			operations.write = (...args) => {
				const written = original.apply(operations, args);
				const [, bytes, offset] = args;
				const output = decoder.decode(bytes.subarray(offset, offset + written), {
					stream: true
				});
				append(output);
				return written;
			};
		}
		return () => {
			for (const { operations, original } of devices) operations.write = original;
		};
	});
	terminalOutput.set(php, {
		flush,
		finish() {
			for (const { decoder } of streams) append(decoder.decode());
			flush();
		}
	});
}

function disposePhp(php: PhpRuntime) {
	try {
		php.exit?.();
	} catch {
		// Preserve the startup failure or replacement that triggered cleanup.
	}
}

interface PhpRuntimeModule {
	createPhp84(): Promise<PhpRuntime>;
}

function postProgress(percent: number) {
	postMessage({ progress: { percent: Math.max(0, Math.min(100, percent)) } });
}

async function loadPhp(moduleUrl: string, log = true) {
	if (!moduleUrl) throw new Error('PHP runtime module URL is not configured.');
	if (runtimeModuleUrl !== moduleUrl) {
		const previous = phpPromise;
		runtimeModuleUrl = moduleUrl;
		phpPromise = null;
		workspaceDirty = false;
		void previous?.then(disposePhp, () => {});
	}
	if (phpPromise) return await phpPromise;
	const operation = Promise.resolve().then(async () => {
		let php: PhpRuntime | undefined;
		try {
			postProgress(5);
			const runtime = await importRuntimeModule<PhpRuntimeModule>(moduleUrl, moduleCache);
			if (phpPromise !== operation || runtimeModuleUrl !== moduleUrl) {
				throw new SupersededPhpStartup('PHP runtime startup was superseded.');
			}
			php = await runtime.createPhp84();
			// PHP loads extensions from this ini on its first request. Preserve SDK defaults.
			const extension = '/internal/shared/wasm-idle-streams.so';
			php.writeFile(
				extension,
				Uint8Array.from(atob(phpStreamRouter), (c) => c.charCodeAt(0))
			);
			const ini = '/internal/shared/php.ini';
			php.writeFile(ini, php.readFileAsText(ini) + '\nextension=' + extension + '\n');
			await connectTerminalOutput(php);
			if (phpPromise !== operation || runtimeModuleUrl !== moduleUrl) {
				throw new SupersededPhpStartup('PHP runtime startup was superseded.');
			}
			postProgress(95);
			php.mkdir('/workspace');
			php.writeFile(PHP_PRELOAD_PATH, PHP_PRELOAD);
			if (log) {
				console.log('[wasm-idle:php-worker] PHP 8.4 ready');
			}
			postProgress(100);
			return php;
		} catch (error) {
			if (php) disposePhp(php);
			throw error;
		}
	});
	phpPromise = operation;
	try {
		return await operation;
	} catch (error) {
		// Failed speculative startup must not poison the later explicit Run.
		// A stale attempt must never clear a newer configuration's runtime.
		if (phpPromise !== operation)
			throw new SupersededPhpStartup('PHP runtime startup was superseded.');
		phpPromise = null;
		throw error;
	}
}

function prepareWorkspace(php: PhpRuntime) {
	if (workspaceDirty) {
		php.rmdir('/workspace', { recursive: true });
		php.mkdir('/workspace');
	}
	workspaceDirty = true;
}

function normalizeWorkspacePath(path: string) {
	return path
		.replace(/^\/+/, '')
		.split('/')
		.filter((part) => part && part !== '.' && part !== '..' && !part.includes('\0'))
		.join('/');
}

function dirname(path: string) {
	const slashIndex = path.lastIndexOf('/');
	return slashIndex === -1 ? '' : path.slice(0, slashIndex);
}

function mkdirp(php: PhpRuntime, path: string) {
	const normalized = normalizeWorkspacePath(path);
	if (!normalized) return;
	let current = '';
	for (const part of normalized.split('/')) {
		current += `/${part}`;
		try {
			php.mkdir(current);
		} catch {
			// Existing directories throw from the Emscripten FS API.
		}
	}
}

function writeWorkspaceFile(php: PhpRuntime, path: string, content: string) {
	const normalized = normalizeWorkspacePath(path);
	if (!normalized) return;
	const fullPath = `/workspace/${normalized}`;
	mkdirp(php, dirname(`workspace/${normalized}`));
	php.writeFile(fullPath, content);
}

self.onmessage = async (event: { data: any }) => {
	if (programInput.handleMessage(event.data)) return;
	const {
		load,
		moduleUrl: nextModuleUrl,
		buffer,
		code,
		prepare,
		args = [],
		stdin,
		activePath = 'main.php',
		workspaceFiles = [],
		log,
		persistentCache
	} = event.data;
	try {
		if (load) {
			const moduleUrl = nextModuleUrl || runtimeModuleUrl;
			if (log) console.log(`[wasm-idle:php-worker] load PHP 8.4 module=${moduleUrl}`);
			moduleCache = installModuleAssetCache(
				moduleUrl,
				'wasm-php',
				persistentCache as RuntimeAssetCacheOptions | undefined
			);
			if (event.data.messageInput)
				globalThis.fetch = createPhpAssetFetch(
					moduleUrl,
					persistentCache,
					moduleCache.fetch!,
					globalThis.fetch
				);
			await loadPhp(moduleUrl, log);
			postMessage({ load: true, ...(event.data.messageInput ? { messageInput: true } : {}) });
			return;
		}

		const input = programInput.forRun(stdin, buffer, event.data.runId);
		const php = await loadPhp(runtimeModuleUrl, log);

		if (prepare) {
			postMessage({ results: true });
			return;
		}

		prepareWorkspace(php);
		for (const file of workspaceFiles as SandboxWorkspaceFile[]) {
			await writeWorkspaceFile(php, file.path, file.content);
		}
		const normalizedActivePath = normalizeWorkspacePath(activePath) || 'main.php';
		const scriptPath = `/workspace/${normalizedActivePath}`;
		writeWorkspaceFile(php, normalizedActivePath, code);

		if (log) {
			console.log(
				`[wasm-idle:php-worker] run start bytes=${code.length} activePath=${activePath}`
			);
		}
		postMessage({
			progress: {
				kind: 'ready',
				state: 'running',
				reason: 'started',
				label: 'PHP program started'
			}
		});
		const interactive = typeof stdin !== 'string';
		const removeInputHandler = interactive
			? php.onMessage((message) => {
					if (message !== PHP_STDIN_MESSAGE) return '';
					terminalOutput.get(php)?.flush();
					const chunk = input();
					return chunk instanceof Promise
						? chunk.then((value) => JSON.stringify(value))
						: JSON.stringify(chunk);
				})
			: undefined;
		let response;
		try {
			response = await php.run({
				scriptPath,
				body: interactive ? '' : stdin,
				env: { USER: 'jungol' },
				$_SERVER: {
					WASM_IDLE_ARGV: JSON.stringify([normalizedActivePath, ...args]),
					WASM_IDLE_TERMINAL_STDIN: interactive ? '1' : '0',
					SCRIPT_FILENAME: scriptPath,
					SCRIPT_NAME: `/${normalizedActivePath}`
				}
			});
		} catch (error) {
			// php-wasm includes the completed response on a nonzero process exit.
			const failure = error as {
				response?: Awaited<ReturnType<PhpRuntime['run']>>;
				source?: string;
			} | null;
			if (failure?.source !== 'request' || !failure.response?.exitCode) throw error;
			response = failure.response;
		} finally {
			terminalOutput.get(php)?.finish();
			await removeInputHandler?.();
		}
		if (!terminalOutput.has(php)) {
			const output = response.bytes
				? new TextDecoder('utf-8', { ignoreBOM: true }).decode(response.bytes)
				: response.text;
			if (output) postMessage({ output });
			if (response.errors) postMessage({ output: response.errors });
		}
		if (response.exitCode !== 0) {
			// response.errors was already posted as output above.
			throw new Error(`PHP program exited with code ${response.exitCode}`);
		}
		if (log) {
			console.log(`[wasm-idle:php-worker] run settled exitCode=${response.exitCode}`);
		}
		postMessage({ results: true });
	} catch (error: any) {
		if (error instanceof SupersededPhpStartup) return;
		if (log) {
			console.error('[wasm-idle:php-worker] failed', error);
		}
		postMessage({ error: error?.message || String(error) });
	}
};
