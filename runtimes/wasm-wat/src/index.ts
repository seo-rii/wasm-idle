import wabtFactory from 'wabt';
import { WASIProcExit } from '@bjorn3/browser_wasi_shim';
import { createWatWasi } from './wasi.js';

export type BrowserWatDiagnosticSeverity = 'error' | 'warning' | 'other';

export interface BrowserWatDiagnostic {
	fileName?: string | null;
	lineNumber: number;
	columnNumber?: number;
	endColumnNumber?: number;
	severity: BrowserWatDiagnosticSeverity;
	message: string;
}

export interface BrowserWatCompileRequest {
	code: string;
	fileName?: string;
	log?: boolean;
	features?: Record<string, boolean>;
}

export interface BrowserWatArtifact {
	wasm: Uint8Array;
	source: string;
	fileName: string;
	log: string;
}

export interface BrowserWatCompileResult {
	success: boolean;
	artifact?: BrowserWatArtifact;
	diagnostics: BrowserWatDiagnostic[];
	stdout: string;
	stderr: string;
}

export interface BrowserWatCompiler {
	compile(request: BrowserWatCompileRequest): Promise<BrowserWatCompileResult>;
}

export type BrowserWatCompilerFactory = () => Promise<BrowserWatCompiler>;

export interface BrowserWatExecutionOptions {
	imports?: WebAssembly.Imports;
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

let wabtPromise: ReturnType<typeof wabtFactory> | null = null;
const utf8 = new TextEncoder();
const decodeUtf8 = new TextDecoder('utf-8', { ignoreBOM: true });

export async function compileWat(
	request: BrowserWatCompileRequest
): Promise<BrowserWatCompileResult> {
	const fileName = request.fileName || 'main.wat';
	let parsedModule: any = null;
	try {
		const wabt = await (wabtPromise ??= wabtFactory());
		parsedModule = wabt.parseWat(
			fileName,
			utf8.encode(request.code.replace(/\r\n?/gu, '\n')),
			request.features as never
		);
		parsedModule.resolveNames();
		parsedModule.validate();
		const binary = parsedModule.toBinary({
			log: Boolean(request.log),
			write_debug_names: true
		});
		return {
			success: true,
			artifact: {
				wasm: binary.buffer,
				source: request.code,
				fileName,
				log: binary.log || ''
			},
			diagnostics: [],
			stdout: request.log && binary.log ? binary.log : '',
			stderr: ''
		};
	} catch (error) {
		const rawMessage = error instanceof Error ? error.message : String(error);
		const cleanMessage = rawMessage.replace(/^parseWat failed:\n?/u, '').trim();
		const matches = Array.from(
			cleanMessage.matchAll(/^(.+?):(\d+):(\d+):\s*(error|warning):[ \t]*/gmu)
		);
		const lines = request.code.split(/\r\n|[\r\n]/u);
		const diagnostics: BrowserWatDiagnostic[] = matches.map((match, i) => {
			const lineNumber = Number(match[2]);
			const line = lines[lineNumber - 1] ?? '';
			const byteColumn = Number(match[3]) - 1;
			return {
				fileName: match[1] || fileName,
				lineNumber,
				columnNumber:
					decodeUtf8.decode(utf8.encode(line).subarray(0, byteColumn)).length + 1,
				severity: match[4] === 'warning' ? 'warning' : 'error',
				message: cleanMessage
					.slice(match.index! + match[0].length, matches[i + 1]?.index)
					.trim()
			};
		});
		if (!diagnostics.length)
			diagnostics.push({
				fileName,
				lineNumber: 1,
				severity: 'error',
				message: cleanMessage || rawMessage
			});
		return {
			success: false,
			diagnostics,
			stdout: '',
			stderr: diagnostics.map((item) => item.message).join('\n')
		};
	} finally {
		parsedModule?.destroy();
	}
}

export async function createWatCompiler(): Promise<BrowserWatCompiler> {
	await (wabtPromise ??= wabtFactory());
	return {
		compile: compileWat
	};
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
		if (wasiHost)
			for (const name of ['wasi_snapshot_preview1', 'wasi_unstable'])
				imports[name] ??= wasiHost.wasiImport;
		// Instantiation executes the module start section, which may already read stdin.
		options.onReady?.();
		const instance = await WebAssembly.instantiate(compiledModule, imports);
		const exports = instance.exports;
		const preferredExportName =
			typeof exports._start === 'function' && exports._start.length === 0
				? '_start'
				: typeof exports.main === 'function' && exports.main.length === 0
					? 'main'
					: '';
		let printed = false;

		if (wasiHost) {
			if (typeof exports._start === 'function') {
				return finish(wasiHost.start(instance as Parameters<typeof wasiHost.start>[0]));
			}
			wasiHost.initialize(instance as Parameters<typeof wasiHost.initialize>[0]);
		}
		if (preferredExportName) {
			const value = numericResult((exports[preferredExportName] as () => unknown)());
			if (value !== undefined) {
				stdout(`${preferredExportName}=${value}\n`);
				printed = true;
			}
		} else {
			for (const [name, value] of Object.entries(exports)) {
				if (name.startsWith('_') || typeof value !== 'function' || value.length !== 0)
					continue;
				const result = numericResult((value as () => unknown)());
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

export default createWatCompiler;
