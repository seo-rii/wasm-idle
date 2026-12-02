import { expect, it, vi } from 'vitest';
import { createOcamlWorkerService } from '../src/ocaml/service.js';
import { startWorkerLanguageServer } from '../src/lsp.js';

it('clears importer diagnostics after editing only the dependency', async () => {
	const service = createOcamlWorkerService(async () => ({
		compile: async ({ activePath, workspaceFiles }) => {
			const invalid =
				activePath === 'entry.ml' &&
				workspaceFiles.some((f) => f.path === 'dep.ml' && f.content.includes('"bad"'));
			return {
				success: !invalid,
				diagnostics: invalid ? [{ fileName: 'entry.ml', message: 'Type mismatch' }] : []
			};
		}
	}));
	type Published = { method: string; params: { uri: string; diagnostics: unknown[] } };
	const messages: unknown[] = [];
	const published: Published[] = [];
	let listen!: (e: MessageEvent) => void;
	startWorkerLanguageServer(service, {
		postMessage: (message) => {
			messages.push(message);
			if ((message as { method?: string }).method === 'textDocument/publishDiagnostics')
				published.push(message as Published);
		},
		addEventListener: (_, f) => {
			listen = f;
		}
	});
	const send = (data: unknown) => listen({ data } as MessageEvent);
	const entry = 'file:///workspace/entry.ml';
	const dep = 'file:///workspace/dep.ml';
	const emit = (method: string, params: unknown) => send({ jsonrpc: '2.0', method, params });
	send({ type: 'init', options: { moduleUrl: 'local:compiler', manifestUrl: 'local:manifest' } });
	await vi.waitFor(() => expect(messages).toContainEqual({ type: 'ready' }));
	for (const [uri, text] of [
		[dep, 'let value = "bad"'],
		[entry, 'let value : int = Dep.value']
	])
		emit('textDocument/didOpen', {
			textDocument: { uri, languageId: 'ocaml', version: 1, text }
		});
	const last = () => published.filter((m) => m.params.uri === entry).at(-1)?.params.diagnostics;
	await vi.waitFor(() => expect(last()).toMatchObject([{ message: 'Type mismatch' }]), {
		timeout: 4000
	});
	emit('textDocument/didChange', {
		textDocument: { uri: dep, version: 2 },
		contentChanges: [{ text: 'let value = 1' }]
	});
	await vi.waitFor(() => expect(last()).toEqual([]), { timeout: 4000 });
	emit('exit', {});
});
