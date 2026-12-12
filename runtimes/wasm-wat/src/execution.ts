import { WASIProcExit } from '@bjorn3/browser_wasi_shim';
import { createWatWasi } from './wasi.js';

import type { BrowserWatArtifact } from './index.js';
export interface BrowserWatExecutionOptions {
	imports?: WebAssembly.Imports;
	/** Wrap host calls and entry points together for a suspending execution host. */
	installWasi?: (wasi: ReturnType<typeof createWatWasi>) => WebAssembly.ModuleImports;
	invoke?: (entry: () => unknown) => Promise<unknown>;
	/** Arguments and byte input for modules importing WASI Preview 1. */
	args?: readonly string[];
	readStdin?: (length: number) => Uint8Array;
	onReady?: () => void;
	stdout?: (chunk: string) => void;
	stderr?: (chunk: string) => void;
}

export interface BrowserWatExecutionResult {
	exitCode: number | null;
	stdout: string;
	stderr: string;
}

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

export async function executeBrowserWatArtifact(
	artifact: BrowserWatArtifact,
	options: BrowserWatExecutionOptions = {}
): Promise<BrowserWatExecutionResult> {
	const stdoutChunks: string[] = [];
	const stderrChunks: string[] = [];
	const stdout = (chunk: string) => {
		stdoutChunks.push(chunk);
		options.stdout?.(chunk);
	};
	const stderr = (chunk: string) => {
		stderrChunks.push(chunk);
		options.stderr?.(chunk);
	};

	const outputDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
	const errorDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
	const finish = (exitCode: number) => {
		const tail = outputDecoder.decode(),
			errorTail = errorDecoder.decode();
		if (tail) stdout(tail);
		if (errorTail) stderr(errorTail);
		return { exitCode, stdout: stdoutChunks.join(''), stderr: stderrChunks.join('') };
	};

	try {
		const wasmBytes =
			artifact.wasm instanceof Uint8Array ? artifact.wasm : new Uint8Array(artifact.wasm);
		const wasm = new Uint8Array(wasmBytes.byteLength);
		wasm.set(wasmBytes);
		const compiledModule = await WebAssembly.compile(wasm);
		const imports = { ...options.imports };
		const namespaces = new Set(
			WebAssembly.Module.imports(compiledModule).map((entry) => entry.module)
		);
		const wantsWasi = ['wasi_snapshot_preview1', 'wasi_unstable'].some(
			(name) => namespaces.has(name) && !imports[name]
		);
		const wasiHost = wantsWasi
			? createWatWasi(
					options.args ?? [],
					options.readStdin ?? (() => new Uint8Array()),
					(bytes) => {
						const text = outputDecoder.decode(bytes, { stream: true });
						if (text) stdout(text);
					},
					(bytes) => {
						const text = errorDecoder.decode(bytes, { stream: true });
						if (text) stderr(text);
					}
				)
			: undefined;
		const wasiImports = wasiHost && (options.installWasi?.(wasiHost) ?? wasiHost.wasiImport);
		if (wasiImports)
			for (const name of ['wasi_snapshot_preview1', 'wasi_unstable'])
				imports[name] ??= wasiImports;
		// Instantiation executes the module start section, which may already read stdin.
		options.onReady?.();
		const instance = await WebAssembly.instantiate(compiledModule, imports);
		const exports = instance.exports;
		const invoke = options.invoke ?? ((entry: () => unknown) => entry());
		const preferredExportName =
			typeof exports._start === 'function' && exports._start.length === 0
				? '_start'
				: typeof exports.main === 'function' && exports.main.length === 0
					? 'main'
					: '';
		let printed = false;

		if (wasiHost && options.invoke) {
			wasiHost.inst = instance as Parameters<typeof wasiHost.start>[0];
			if (preferredExportName === '_start') {
				await invoke(exports._start as () => unknown);
				return finish(0);
			}
			if (typeof exports._initialize === 'function')
				await invoke(exports._initialize as () => unknown);
		} else if (wasiHost) {
			if (preferredExportName === '_start') {
				return finish(wasiHost.start(instance as Parameters<typeof wasiHost.start>[0]));
			}
			wasiHost.initialize(instance as Parameters<typeof wasiHost.initialize>[0]);
		}
		if (preferredExportName) {
			const value = numericResult(
				await invoke(exports[preferredExportName] as () => unknown)
			);
			if (value !== undefined) {
				stdout(`${preferredExportName}=${value}\n`);
				printed = true;
			}
		} else {
			for (const [name, value] of Object.entries(exports)) {
				if (name.startsWith('_') || typeof value !== 'function' || value.length !== 0)
					continue;
				const result = numericResult(await invoke(value as () => unknown));
				if (result !== undefined) {
					stdout(`${name}=${result}\n`);
					printed = true;
				}
			}
		}

		if (!printed && !preferredExportName) {
			const exportNames = Object.keys(exports).sort().join(', ');
			stdout(exportNames ? `exports: ${exportNames}\n` : 'compiled WebAssembly module\n');
		}

		return finish(0);
	} catch (error) {
		if (error instanceof WASIProcExit) return finish(error.code);
		const message = error instanceof Error ? error.message : String(error);
		stderr(`${message}\n`);
		return finish(1);
	}
}
