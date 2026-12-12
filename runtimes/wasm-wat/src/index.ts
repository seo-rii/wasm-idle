import wabtFactory from 'wabt';

/** The executor accepts async WASI imports and promising entry points. */
export const supportsSuspendingImports = true;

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

export {
	executeBrowserWatArtifact,
	type BrowserWatExecutionOptions,
	type BrowserWatExecutionResult
} from './execution.js';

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

export default createWatCompiler;
