// @vitest-environment node
import { expect, it, vi } from 'vitest';
import type { EditorLanguageServerHandle } from '@wasm-idle/lsp';
import { ProjectLanguageServer, projectDiagnosticArgs } from './project-lsp';

it('retains one compiler through a model change and drops late results with reused client IDs', async () => {
	let receive!: (message: unknown) => void;
	const write = vi.fn(async (_message: unknown) => {});
	const dispose = vi.fn();
	const project = new ProjectLanguageServer({
		transport: {
			reader: {
				listen(callback: typeof receive) {
					receive = callback;
					return { dispose: vi.fn() };
				}
			},
			writer: { write }
		},
		dispose
	} as unknown as EditorLanguageServerHandle);
	const a = 'file:///workspace/main.ts';
	const b = 'file:///workspace/lib.ts';
	const connect = async (active: string, siblings: Map<string, string>) => {
		const handle = project.connect('typescript', active, siblings);
		const client = vi.fn();
		handle.transport.reader.listen(client);
		const send = (method: string, params: unknown = {}, id?: number) => {
			const message = { jsonrpc: '2.0', method, params, id };
			return handle.transport.writer.write(message);
		};
		await send('initialized');
		await send('textDocument/didOpen', {
			textDocument: { uri: active, text: 'open', version: 1 }
		});
		await send('textDocument/completion', { textDocument: { uri: active } }, 1);
		return { handle, client, send };
	};
	const first = await connect(
		a,
		new Map([
			[b, 'before'],
			['file:///old.ts', 'stale']
		])
	);
	await first.send('textDocument/didChange', {
		textDocument: { uri: a, version: 2 },
		contentChanges: [{ text: 'new content' }]
	});
	project.pauseDiagnostics(true);
	project.pauseDiagnostics(true);
	expect(write).toHaveBeenLastCalledWith({
		jsonrpc: '2.0',
		method: '$/wasmIdle/diagnosticsPaused',
		params: { paused: true }
	});
	first.handle.dispose();
	expect(dispose).not.toHaveBeenCalled();
	const second = await connect(b, new Map([[a, 'new content']]));
	expect(write).toHaveBeenCalledWith(
		expect.objectContaining({ method: '$/cancelRequest', params: { id: 1 } })
	);
	expect(write).toHaveBeenCalledWith(
		expect.objectContaining({
			method: 'textDocument/didClose',
			params: { textDocument: { uri: 'file:///old.ts' } }
		})
	);
	expect(write).toHaveBeenCalledWith(
		expect.objectContaining({
			method: 'textDocument/didChange',
			params: {
				textDocument: { uri: a, version: 3 },
				contentChanges: [{ text: 'new content' }]
			}
		})
	);
	receive({ jsonrpc: '2.0', id: 1, result: 'old' });
	receive({ jsonrpc: '2.0', id: 2, result: 'new' });
	expect(first.client).not.toHaveBeenCalled();
	expect(second.client).toHaveBeenCalledExactlyOnceWith({ jsonrpc: '2.0', id: 1, result: 'new' });
	project.dispose();
	project.dispose();
	expect(dispose).toHaveBeenCalledOnce();
});

it('keeps frontend flags while excluding execution, linker and output options', () => {
	expect(
		projectDiagnosticArgs('HASKELL', [
			'-O2',
			'-Wall',
			'-XGHC2021',
			'-Wno-unused-imports',
			'-e',
			'main',
			'-fobject-code',
			'-o',
			'a.out'
		])
	).toEqual(['-fno-code', '-O2', '-Wall', '-XGHC2021', '-Wno-unused-imports']);
	expect(
		projectDiagnosticArgs('ZIG', [
			'-O',
			'ReleaseFast',
			'-I',
			'headers with spaces',
			'-DFOO=1',
			'-femit-bin=output.wasm',
			'-target',
			'other',
			'-I',
			'-femit-bin'
		])
	).toEqual(['-O', 'ReleaseFast', '-I', 'headers with spaces', '-DFOO=1']);
});

it.each(['haskell', 'zig'])(
	'selects the active %s compiler entry before synchronizing imports',
	async (language) => {
		const write = vi.fn(async (_message: unknown) => {});
		const project = new ProjectLanguageServer({
			transport: { reader: { listen: () => ({ dispose: vi.fn() }) }, writer: { write } },
			dispose: vi.fn()
		} as unknown as EditorLanguageServerHandle);
		const uri = 'file:///workspace/main';
		const view = project.connect(
			language,
			uri,
			new Map([['file:///workspace/helper', 'source']])
		);
		const message = { jsonrpc: '2.0', method: 'initialized' };
		await view.transport.writer.write(message);
		expect(write).toHaveBeenNthCalledWith(2, {
			jsonrpc: '2.0',
			method: '$/wasmIdle/diagnosticEntry',
			params: { uri }
		});
		expect(write).toHaveBeenNthCalledWith(
			3,
			expect.objectContaining({ method: 'textDocument/didOpen' })
		);
		project.dispose();
	}
);
