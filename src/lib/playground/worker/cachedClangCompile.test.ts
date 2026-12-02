import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractCompilerDiagnostics } from '../../../../packages/llvm-core/runtime/clang/src/compiler-diagnostics';
import type { ClangCompileWorkerRequest, ClangCompileWorkerResponse } from '../clangWorkerProtocol';

const state = vi.hoisted(() => ({
	fail: false,
	onCompile: vi.fn(),
	bytes: undefined as Uint8Array | ArrayBuffer | undefined,
	wasm: undefined as WebAssembly.Module | undefined,
	header: undefined as Uint8Array<ArrayBuffer> | undefined
}));
vi.mock('@wasm-idle/llvm-core/clang', () => {
	return {
		extractCompilerDiagnostics,
		resolveRuntimeManifestUrl: (base: string) => `${base}/manifest.json`,
		loadRuntimeManifest: async () => ({
			compiler: {
				clang: { asset: 'clang.gz' },
				lld: { asset: 'lld.gz' },
				sysroot: {}
			}
		}),
		BrowserClangRuntime: class {
			ready = Promise.resolve();
			cacheTranslationUnits: boolean | 'auto' = 'auto';
			precompiledHeaderPlan = state.header && { key: 'header' };
			constructor(private options: { stdout(chunk: string): void }) {}
			async compileArtifact() {
				state.onCompile(this.cacheTranslationUnits);
				this.options.stdout('\x1b[1mmain.c:2:3: \x1b[35mwarning: \x1b[0munused value\n');
				if (state.fail) throw new Error('compile failed');
				return {
					bytes: state.bytes ?? new Uint8Array(8),
					wasm: state.wasm,
					target: 'wasm32-wasi',
					format: 'wasi-core-wasm'
				};
			}
			async buildPrecompiledHeader() {
				return { key: 'header', bytes: state.header };
			}
		}
	};
});
vi.mock('./assets', () => ({
	configureWorkerRuntimeAssets: vi.fn(),
	handleWorkerAssetMessage: () => false
}));
vi.mock('./runtimeModule', () => ({ compileWorkerRuntimeAsset: vi.fn() }));
vi.mock('../clangAssetIntegrity', () => ({
	BUNDLED_CLANG_ASSET_INTEGRITY: {},
	BUNDLED_CLANG_LANGUAGE_SYSROOT_PROFILES: {}
}));

afterEach(() => {
	state.fail = false;
	state.onCompile.mockClear();
	state.bytes = undefined;
	state.wasm = undefined;
	state.header = undefined;
	vi.unstubAllGlobals();
	vi.resetModules();
});

async function compile(
	request: ClangCompileWorkerRequest['request'] = { code: 'int main(void) {}', language: 'C' }
) {
	vi.stubGlobal('onmessage', null);
	await import('./cachedClangCompile');
	const handle = globalThis.onmessage as unknown as (event: { data: unknown }) => Promise<void>;
	await handle({
		data: {
			request,
			runtimeBaseUrl: 'https://assets.test/',
			assets: {}
		}
	});
}

describe('cached compile worker protocol', () => {
	it('skips the session-local object cache for a one-shot C++ workspace build', async () => {
		vi.stubGlobal('postMessage', vi.fn());
		await compile({
			code: 'int answer(); int main() { return answer(); }',
			language: 'CPP',
			workspaceFiles: [{ path: 'answer.cpp', content: 'int answer() { return 42; }' }]
		});
		expect(state.onCompile).toHaveBeenCalledExactlyOnceWith(false);
	});

	it.each([false, true])('includes structured output when compile fails=%s', async (fail) => {
		state.fail = fail;
		const posted: any[] = [];
		vi.stubGlobal('postMessage', (message: unknown) => posted.push(message));
		await compile();
		const response = posted.find((message) => message.type === (fail ? 'error' : 'compiled'));
		expect(response.diagnostics).toEqual([
			{
				fileName: 'main.c',
				lineNumber: 2,
				columnNumber: 3,
				severity: 'warning',
				message: 'unused value'
			}
		]);
		expect(response.stdout).toContain('unused value');
	});

	it.each(['owned view', 'array buffer', 'partial view', 'shared view'] as const)(
		'delivers compiled bytes (%s) and the subsequent precompiled header',
		async (kind) => {
			const source =
				kind === 'shared view'
					? new Uint8Array(new SharedArrayBuffer(2))
					: new Uint8Array(kind === 'partial view' ? 4 : 2);
			const view = kind === 'partial view' ? source.subarray(1, 3) : source;
			view.set([42, 43]);
			state.bytes = kind === 'array buffer' ? (source.buffer as ArrayBuffer) : view;
			state.wasm = await WebAssembly.compile(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
			state.header = Uint8Array.of(7, 8);
			const received: ClangCompileWorkerResponse[] = [];
			vi.stubGlobal(
				'postMessage',
				(message: ClangCompileWorkerResponse, transfer?: Transferable[]) =>
					received.push(structuredClone(message, { transfer }))
			);
			await compile();
			const compiled = received.find((message) => message.type === 'compiled');
			if (!compiled) throw new Error('Missing compiled artifact');
			expect(Array.from(new Uint8Array(compiled.artifact.bytes))).toEqual([42, 43]);
			expect(compiled?.artifact.wasm).toBeInstanceOf(WebAssembly.Module);
			const shouldTransfer = kind === 'owned view' || kind === 'array buffer';
			expect(source.byteLength === 0).toBe(shouldTransfer);
			expect(compiled?.precompiledHeader).toBe('building');
			const header = received.find((message) => message.type === 'precompiled-header');
			expect(Array.from(header?.header?.bytes ?? [])).toEqual([7, 8]);
		}
	);
});
