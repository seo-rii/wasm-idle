import type { EditorLanguageServerHandle } from '@wasm-idle/lsp';

type Transport = EditorLanguageServerHandle['transport'];
type RpcMessage = Parameters<Transport['writer']['write']>[0] & {
	id?: RpcId;
	method?: string;
	params?: unknown;
	result?: unknown;
};
type Receive = (message: RpcMessage) => void;
type RpcId = number | string;

// Share the page's parsed flags without enabling execution, emit or linker options.
export function projectDiagnosticArgs(language: 'HASKELL' | 'ZIG', args: readonly string[]) {
	if (language === 'HASKELL') {
		return [
			'-fno-code',
			...(args.includes('-Wall') ? [] : ['-Wall']),
			...args.filter((arg) => /^-(?:X\w+|W[\w=-]*|w|O[0-2]?)$/u.test(arg))
		];
	}
	const result: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		const next = args[i + 1];
		if (
			arg === '-O' &&
			/^(?:Debug|ReleaseSafe|ReleaseFast|ReleaseSmall|fast|small|safe|debug)$/u.test(next)
		) {
			result.push(arg, next);
			i++;
		} else if ((arg === '-D' || arg === '-I') && next && !next.startsWith('-')) {
			result.push(arg, next);
			i++;
		} else if (/^-[DI][^-].*/u.test(arg)) result.push(arg);
	}
	return result;
}

/**
 * The page has one Monaco editor per project but the Monaco client owns a single
 * model at a time. Let it release its connection without ending the compiler.
 * Only used for the bundled multi-document servers (never arbitrary LSPs).
 */
export class ProjectLanguageServer {
	private readonly documents = new Map<string, { text?: string; version: number }>();
	private readonly pending = new Map<number, RpcId>();
	private readonly subscription: { dispose(): void };
	private nextId = 0;
	private release?: () => void;
	private receive?: Receive;
	private disposed = false;
	private paused = false;

	constructor(private readonly server: EditorLanguageServerHandle) {
		this.subscription = server.transport.reader.listen((message) => {
			const incoming = message as { id?: number; method?: string };
			if (incoming.id !== undefined && !incoming.method) {
				const id = this.pending.get(incoming.id);
				if (id === undefined) return;
				this.pending.delete(incoming.id);
				this.receive?.({ ...message, id });
			} else {
				this.receive?.(message);
			}
		});
	}

	private send(message: RpcMessage) {
		return this.server.transport.writer.write(message);
	}

	pauseDiagnostics(paused: boolean) {
		if (this.disposed || this.paused === paused) return;
		this.paused = paused;
		void this.send({
			jsonrpc: '2.0',
			method: '$/wasmIdle/diagnosticsPaused',
			params: { paused }
		}).catch(() => {
			// The transport can close while disposing the project.
		});
	}

	private async syncSiblings(languageId: string, active: string, siblings: Map<string, string>) {
		// BrowserMessageWriter posts synchronously. Queue this snapshot together
		// so a new view cannot interleave its sibling set between await points.
		const writes: Promise<void>[] = [];
		if (languageId === 'zig' || languageId === 'haskell') {
			writes.push(
				this.send({
					jsonrpc: '2.0',
					method: '$/wasmIdle/diagnosticEntry',
					params: { uri: active }
				})
			);
		}
		for (const uri of this.documents.keys()) {
			if (uri === active || siblings.has(uri)) continue;
			this.documents.delete(uri);
			writes.push(
				this.send({
					jsonrpc: '2.0',
					method: 'textDocument/didClose',
					params: { textDocument: { uri } }
				})
			);
		}
		for (const [uri, text] of siblings) {
			const previous = this.documents.get(uri);
			if (uri === active || previous?.text === text) continue;
			const version = (previous?.version ?? 0) + 1;
			this.documents.set(uri, { text, version });
			writes.push(
				this.send({
					jsonrpc: '2.0',
					method: previous ? 'textDocument/didChange' : 'textDocument/didOpen',
					params: previous
						? { textDocument: { uri, version }, contentChanges: [{ text }] }
						: { textDocument: { uri, version, languageId, text } }
				})
			);
		}
		await Promise.all(writes);
	}

	connect(
		languageId: string,
		active: string,
		siblings: Map<string, string>
	): EditorLanguageServerHandle {
		if (this.disposed) throw new Error('Project language server has closed');
		this.release?.();
		const { reader, writer } = this.server.transport;
		let closed = false;
		const release = () => {
			if (closed) return;
			closed = true;
			this.receive = undefined;
			this.release = undefined;
			for (const id of this.pending.keys()) {
				void this.send({ jsonrpc: '2.0', method: '$/cancelRequest', params: { id } }).catch(
					() => {}
				);
			}
			this.pending.clear();
		};
		this.release = release;
		const write: Transport['writer']['write'] = async (message) => {
			if (closed) return;
			const rpc = message as {
				id?: RpcId;
				method?: string;
				params?: { id?: RpcId; textDocument?: { version?: number; text?: string } };
			};
			if (rpc.method === 'exit' || rpc.method === 'textDocument/didClose') return;
			if (rpc.method === 'shutdown') {
				this.receive?.({ jsonrpc: '2.0', id: rpc.id, result: null });
				return;
			}
			if (rpc.id !== undefined) {
				const id = ++this.nextId;
				this.pending.set(id, rpc.id);
				await this.send({ ...message, id });
				return;
			}
			if (rpc.method === '$/cancelRequest') {
				for (const [id, original] of this.pending) {
					if (original === rpc.params?.id) {
						await this.send({ ...message, params: { id } });
						return;
					}
				}
				return;
			}
			if (rpc.method === 'textDocument/didOpen' || rpc.method === 'textDocument/didChange') {
				this.documents.set(active, {
					version: rpc.params?.textDocument?.version ?? 1,
					text:
						rpc.method === 'textDocument/didOpen'
							? rpc.params?.textDocument?.text
							: undefined
				});
			}
			await this.send(message);
			if (!closed && rpc.method === 'initialized')
				await this.syncSiblings(languageId, active, siblings);
		};
		return {
			transport: {
				reader: {
					onClose: reader.onClose,
					onError: reader.onError,
					onPartialMessage: reader.onPartialMessage,
					listen: (callback) => {
						if (!closed) this.receive = callback;
						return { dispose: release };
					},
					dispose: release
				},
				writer: {
					onClose: writer.onClose,
					onError: writer.onError,
					write,
					end: release,
					dispose: release
				}
			},
			dispose: release
		};
	}

	dispose() {
		if (this.disposed) return;
		this.disposed = true;
		this.release?.();
		this.subscription.dispose();
		this.documents.clear();
		this.server.dispose();
	}
}
