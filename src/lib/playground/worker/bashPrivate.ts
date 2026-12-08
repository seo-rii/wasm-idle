import {
	OutputLimitError,
	WasmIdleError,
	verifyRuntimeAssetIntegrity,
	validateExecutionWorkspace
} from '@wasm-idle/core';
import { gunzipSync } from 'fflate';
import { bashPrivateProfile } from '../bashPrivateProfile';
import {
	BASH_WORKER_PROTOCOL_VERSION,
	isBashHostToWorkerMessage,
	type BashPrivateLoadMessage,
	type BashWorkerRunMessage
} from '../bashWorkerProtocol';
import { limitWasmMemory } from '../wasmMemory.js';
import { readSyncChannel } from '../syncWorkerChannel';

interface BashModule {
	jspi: boolean;
	wasmBinary: Uint8Array;
	thisProgram: string;
	stdin(): null;
	readInput(capacity: number): Uint8Array | Promise<Uint8Array>;
	stdout(byte: number): void;
	stderr(byte: number): void;
	onRuntimeInitialized(): void;
	onAbort(reason: string): void;
	FS?: {
		mkdirTree(path: string): void;
		writeFile(path: string, content: string | Uint8Array): void;
		chdir(path: string): void;
	};
	sliccRunMain?(args: string[]): Promise<number>;
}
type Factory = (module: BashModule) => void;
function supportsJspi() {
	return (
		typeof (WebAssembly as { Suspending?: unknown }).Suspending === 'function' &&
		typeof (WebAssembly as { promising?: unknown }).promising === 'function'
	);
}
const encoder = new TextEncoder();
const empty = new Uint8Array();
let factory: Factory | undefined;
let wasm: Uint8Array<ArrayBuffer> | undefined;
let sessionId = 0;
let requestId = 0;
let active: { write(bytes: Uint8Array): void; eof(): void } | undefined;

async function load(message: BashPrivateLoadMessage) {
	const unpack = async (key: 'glue' | 'wasm') => {
		const receipt = bashPrivateProfile[key];
		const bytes = message.image[key];
		const check = { asset: receipt.filename, expected: receipt, runtimeId: 'BASH' };
		if (receipt.uncompressedBytes > message.limits.maxAssetBytes)
			throw new Error('GNU Bash exceeds the asset byte limit');
		await verifyRuntimeAssetIntegrity({ ...check, bytes });
		const decoded = new Uint8Array(receipt.uncompressedBytes);
		gunzipSync(bytes, { out: decoded });
		await verifyRuntimeAssetIntegrity({ ...check, bytes: decoded, stage: 'uncompressed' });
		return decoded;
	};
	const [glue, binary] = await Promise.all([unpack('glue'), unpack('wasm')]);
	const url = URL.createObjectURL(new Blob([glue], { type: 'text/javascript' }));
	try {
		factory = (await import(/* @vite-ignore */ url)).default;
		wasm = binary;
	} finally {
		URL.revokeObjectURL(url);
	}
}

async function run(message: BashWorkerRunMessage, send: (event: object) => void) {
	if (!factory || !wasm) throw new Error('GNU Bash has not been loaded');
	const workspace = validateExecutionWorkspace(
		message.code,
		[...message.workspaceFiles],
		message.activePath,
		message.workspaceLimits
	);
	const limited = await limitWasmMemory(wasm, message.limits.maxWasmMemoryBytes, {
		runtimeLabel: 'GNU Bash'
	});
	const jspi = !message.stdinChannel && supportsJspi();
	let chunks: Uint8Array[] = message.stdin ? [encoder.encode(message.stdin)] : [];
	let eof = message.stdin !== undefined;
	let wake: (() => void) | undefined;
	const stream = {
		write(bytes: Uint8Array) {
			if (bytes.length && !eof) chunks.push(bytes);
			wake?.();
		},
		eof() {
			eof = true;
			wake?.();
		}
	};
	active = stream;
	let stdout: number[] = [];
	let stderr: number[] = [];
	let outputBytes = 0;
	const flush = () => {
		if (stdout.length)
			send({ type: 'output', stream: 'stdout', bytes: Uint8Array.from(stdout) });
		if (stderr.length)
			send({ type: 'output', stream: 'stderr', bytes: Uint8Array.from(stderr) });
		stdout = [];
		stderr = [];
	};
	const output = (stream: 'stdout' | 'stderr', byte: number) => {
		if (++outputBytes > message.limits.maxOutputBytes)
			throw new OutputLimitError('GNU Bash exceeded its output byte limit', {
				actual: outputBytes,
				limit: message.limits.maxOutputBytes,
				runtimeId: 'BASH'
			});
		if (stream === 'stdout') {
			if (stderr.length) flush();
			stdout.push(byte);
		} else {
			if (stdout.length) flush();
			stderr.push(byte);
		}
		if (byte === 10 || stdout.length + stderr.length >= 4096) flush();
	};
	const take = (capacity: number) => {
		const chunk = chunks[0];
		if (!chunk || !capacity) return empty;
		const part = chunk.subarray(0, capacity);
		if (part.length === chunk.length) chunks.shift();
		else chunks[0] = chunk.subarray(part.length);
		return part;
	};
	let ready!: () => void;
	let reject!: (reason: unknown) => void;
	const initialized = new Promise<void>((resolve, fail) => {
		ready = resolve;
		reject = fail;
	});
	const module: BashModule = {
		jspi,
		wasmBinary: limited.bytes,
		thisProgram: '/bin/bash',
		stdin: () => null,
		stdout: (byte) => output('stdout', byte),
		stderr: (byte) => output('stderr', byte),
		readInput(capacity) {
			flush();
			if (!capacity || chunks.length || eof) return take(capacity);
			if (jspi)
				return new Promise<void>((resolve) => {
					wake = resolve;
				}).then(() => {
					wake = undefined;
					return take(capacity);
				});
			if (!message.stdinChannel)
				throw new Error(
					'GNU Bash interactive input needs JSPI or the active stdin service worker'
				);
			while (!eof && !chunks.length) {
				const text = readSyncChannel(message.stdinChannel);
				if (text === null) eof = true;
				else if (text) chunks.push(encoder.encode(text));
			}
			return take(capacity);
		},
		onRuntimeInitialized: ready,
		onAbort: reject
	};
	try {
		factory(module);
		await initialized;
		const fs = module.FS!;
		fs.mkdirTree('/workspace');
		fs.chdir('/workspace');
		for (const { path, content } of workspace.workspaceFiles) {
			const slash = path.lastIndexOf('/');
			if (slash >= 0) fs.mkdirTree(path.slice(0, slash));
			fs.writeFile(path, content);
		}
		fs.writeFile(message.activePath, message.code);
		send({
			type: 'execution-ready',
			progress: { kind: 'ready', state: 'running', reason: 'started' }
		});
		if (message.stdin === undefined) send({ type: 'stdin-ready' });
		const code = await module.sliccRunMain!([
			'--noprofile',
			'--norc',
			'--',
			'/workspace/' + message.activePath,
			...message.programArgs
		]);
		flush();
		if (code !== 0) throw new Error(`Bash exited with status ${code}.`);
		send({ type: 'result', result: true });
	} finally {
		active = undefined;
		chunks = [];
	}
}

self.onmessage = async ({ data }: MessageEvent<unknown>) => {
	if (!isBashHostToWorkerMessage(data)) return;
	const message = data;
	const send = (event: object) =>
		postMessage({
			...event,
			protocolVersion: BASH_WORKER_PROTOCOL_VERSION,
			sessionId: message.sessionId,
			requestId: message.requestId
		});
	try {
		if (message.type === 'load-private') {
			sessionId = message.sessionId;
			await load(message);
			send({ type: 'loaded', jspi: supportsJspi() });
		} else if (message.sessionId === sessionId) {
			if (message.type === 'run') {
				requestId = message.requestId;
				await run(message, send);
			} else if (message.requestId === requestId) {
				if (message.type === 'stdin') active?.write(message.bytes);
				if (message.type === 'stdin-eof') active?.eof();
			}
		}
	} catch (error) {
		send({
			type: 'error',
			phase: message.type === 'load-private' ? 'startup' : 'execute',
			error: {
				name: error instanceof Error ? error.name : 'Error',
				message: String(error instanceof Error ? error.message : error),
				...(error instanceof WasmIdleError
					? { code: error.code, recoverable: error.recoverable }
					: {}),
				...(error instanceof OutputLimitError
					? { actual: error.actual, limit: error.limit }
					: {})
			}
		});
	}
};
