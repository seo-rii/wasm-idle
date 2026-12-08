import {
	LuaInput,
	createFactory,
	getLuaFactory,
	luaIoBridge,
	supportsLuaMessageInput
} from './wasmoon';
export { supportsLuaMessageInput } from './wasmoon';
import { runLuaWithMobDebug, type LuaDebugOptions } from './mobdebug';

export type { LuaDebugOptions, LuaDebugEvent, LuaDebugFrame, LuaDebugVariable } from './mobdebug';

export type BrowserLuaDiagnosticSeverity = 'error' | 'warning' | 'other';

export interface BrowserLuaDiagnostic {
	fileName?: string | null;
	lineNumber: number;
	columnNumber?: number;
	endColumnNumber?: number;
	severity: BrowserLuaDiagnosticSeverity;
	message: string;
}

export interface BrowserLuaCompileRequest {
	code: string;
	fileName?: string;
	log?: boolean;
	wasmUrl?: string;
}

export interface BrowserLuaArtifact {
	source: string;
	fileName: string;
}

export interface BrowserLuaCompileResult {
	success: boolean;
	artifact?: BrowserLuaArtifact;
	diagnostics: BrowserLuaDiagnostic[];
	stdout: string;
	stderr: string;
}

export interface BrowserLuaCompiler {
	compile(request: BrowserLuaCompileRequest): Promise<BrowserLuaCompileResult>;
}

export interface BrowserLuaCompilerOptions {
	wasmUrl?: string;
}

export type BrowserLuaCompilerFactory = (
	options?: BrowserLuaCompilerOptions | string
) => Promise<BrowserLuaCompiler>;

export interface BrowserLuaExecutionOptions {
	args?: string[];
	workspaceFiles?: readonly { path: string; content: string | Uint8Array }[];
	onReady?: () => void;
	stdin?: () => string | null | Promise<string | null>;
	stdout?: (chunk: string) => void;
	stderr?: (chunk: string) => void;
	wasmUrl?: string;
	debug?: LuaDebugOptions;
}

export interface BrowserLuaExecutionResult {
	exitCode: number | null;
	stdout: string;
	stderr: string;
}

function parseLuaDiagnostic(error: unknown, fileName: string): BrowserLuaDiagnostic {
	const rawMessage = error instanceof Error ? error.message : String(error);
	const cleanMessage = rawMessage.replace(/^Error:\s*/u, '').trim();
	// Lua shortens long source names when it renders a diagnostic.
	const detail = cleanMessage.startsWith(fileName + ':')
		? cleanMessage.slice(fileName.length + 1)
		: cleanMessage.replace(/^.+?:(?=\d+:\s)/u, '');
	const match = /^(\d+):\s*([\s\S]*)$/u.exec(detail);
	return {
		fileName,
		lineNumber: Number(match?.[1] || 1),
		severity: 'error',
		message: (match?.[2] || cleanMessage || rawMessage).trim()
	};
}

function luaStringLiteral(value: string) {
	return `"${value
		.replace(/\\/gu, '\\\\')
		.replace(/"/gu, '\\"')
		.replace(/\n/gu, '\\n')
		.replace(/\r/gu, '\\r')
		.replace(/\t/gu, '\\t')}"`;
}

function createLuaArgBootstrap(fileName: string, args: string[]) {
	const entries = [`[0] = ${luaStringLiteral(fileName)}`];
	for (const [index, arg] of args.entries()) {
		entries.push(`[${index + 1}] = ${luaStringLiteral(arg)}`);
	}
	return `arg = { ${entries.join(', ')} }`;
}

export async function compileLua(
	request: BrowserLuaCompileRequest
): Promise<BrowserLuaCompileResult> {
	const fileName = request.fileName || 'main.lua';
	const factory = await getLuaFactory(request.wasmUrl);
	const lua = await factory.createEngine();
	try {
		lua.global.set('__wasm_idle_source', request.code);
		lua.global.set('__wasm_idle_chunk_name', `@${fileName}`);
		await lua.doString(`
local chunk, err = load(__wasm_idle_source, __wasm_idle_chunk_name)
if not chunk then
  error(err, 0)
end
`);
		return {
			success: true,
			artifact: {
				source: request.code,
				fileName
			},
			diagnostics: [],
			stdout: '',
			stderr: ''
		};
	} catch (error) {
		const diagnostic = parseLuaDiagnostic(error, fileName);
		return {
			success: false,
			diagnostics: [diagnostic],
			stdout: '',
			stderr: diagnostic.message
		};
	} finally {
		lua.global.close();
	}
}

export async function createLuaCompiler(
	options: BrowserLuaCompilerOptions | string = {}
): Promise<BrowserLuaCompiler> {
	const wasmUrl = typeof options === 'string' ? options : options.wasmUrl;
	await getLuaFactory(wasmUrl);
	return {
		compile: (request) =>
			compileLua({
				...request,
				wasmUrl: request.wasmUrl || wasmUrl
			})
	};
}

export async function executeBrowserLuaArtifact(
	artifact: BrowserLuaArtifact,
	options: BrowserLuaExecutionOptions = {}
): Promise<BrowserLuaExecutionResult> {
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

	// Wasmoon stores its filesystem on the factory rather than the Lua state.
	const direct = supportsLuaMessageInput;
	if (options.debug?.waitForCommand && !direct)
		throw new Error('Asynchronous Lua debugging requires JSPI.');
	const stdin = new LuaInput(options.stdin);
	let debugBlocking = false;
	const debugPath = options.debug?.waitForCommand
		? '/.wasm-idle-debug-' + crypto.randomUUID()
		: undefined;
	const debugInput = debugPath
		? new LuaInput(async () => {
				await options.debug!.waitForCommand!(debugBlocking);
				return 'x';
			})
		: undefined;
	let deviceFor: (fd: number) => LuaInput | undefined = () => undefined;
	const factory = createFactory(
		options.wasmUrl,
		direct ? luaIoBridge((fd) => deviceFor(fd)) : undefined
	);
	const module = await factory.getLuaModule();
	const fs = module.module.FS;
	fs.mkdir('/workspace');
	fs.chdir('/workspace');
	for (const file of options.workspaceFiles ?? []) {
		const parts = file.path.split('/');
		if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\0'))) {
			throw new Error('Invalid Lua workspace path: ' + file.path);
		}
		factory.mountFileSync(module, '/workspace/' + file.path, file.content);
	}
	if (debugPath) factory.mountFileSync(module, debugPath, '');
	const lua = await factory.createEngine();
	const { streams } = fs as typeof fs & { streams: Parameters<typeof fs.write>[0][] };
	const [stdinStream, stdoutStream, stderrStream] = streams;
	const streamInput = (stream: (typeof streams)[number]) =>
		stream === stdinStream
			? stdin
			: debugPath && (stream as { path?: string } | undefined)?.path === debugPath
				? debugInput
				: undefined;
	deviceFor = (fd) => streamInput(streams[fd]);
	const read = fs.read.bind(fs);
	fs.read = (stream, buffer, offset, length, position) => {
		const input = streamInput(stream);
		if (!input) return read(stream, buffer, offset, length, position);
		if (!length) return 0;
		if (!direct) input.ready(false);
		const data = input.take(length);
		new Uint8Array(buffer.buffer, buffer.byteOffset + offset, data.length).set(data);
		return data.length;
	};
	const stdoutDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
	const stderrDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
	const write = fs.write.bind(fs);
	fs.write = (stream, buffer, offset, length, ...rest) => {
		if (stream !== stdoutStream && stream !== stderrStream) {
			return write(stream, buffer, offset, length, ...rest);
		}
		const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length);
		const decoder = stream === stdoutStream ? stdoutDecoder : stderrDecoder;
		const text = decoder.decode(bytes, { stream: true });
		if (text) (stream === stdoutStream ? stdout : stderr)(text);
		return length;
	};
	let exitCode = 0;
	try {
		await lua.doString('io.stdout:setvbuf("no"); io.stderr:setvbuf("no")');
		await lua.doString(String.raw`
local output, write = io.stdout, io.stdout.write
local stringify, concat, select = tostring, table.concat, select
function print(...)
  local values = {}
  for i = 1, select("#", ...) do
    values[i] = stringify((select(i, ...)))
  end
  write(output, concat(values, "\t") .. "\n")
end
`);
		await lua.doString(createLuaArgBootstrap(artifact.fileName, options.args || []));
		options.onReady?.();
		if (options.debug) {
			await runLuaWithMobDebug(
				lua,
				artifact.source,
				artifact.fileName,
				options.debug,
				debugPath,
				(blocking) => {
					debugBlocking = blocking;
				}
			);
		} else {
			const thread = lua.global.newThread();
			try {
				thread.loadString(artifact.source, '@' + artifact.fileName);
				const args = options.args ?? [];
				for (const argument of args) thread.pushValue(argument);
				await thread.run(args.length);
			} finally {
				lua.global.pop(1);
			}
		}
	} catch (error) {
		exitCode = 1;
		const message = error instanceof Error ? error.message : String(error);
		stderr(message + '\n');
	} finally {
		lua.global.close();
		const lastOutput = stdoutDecoder.decode();
		const lastError = stderrDecoder.decode();
		if (lastOutput) stdout(lastOutput);
		if (lastError) stderr(lastError);
	}
	return { exitCode, stdout: stdoutChunks.join(''), stderr: stderrChunks.join('') };
}

export default createLuaCompiler;
