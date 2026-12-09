const uri = 'file:///workspace/Main.v';
const timeout = 45000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function expect(value, description) {
	if (!value) throw Error('Failed: ' + description);
}

// The full build accepts JSON-RPC strings and structured filesystem requests.
class RocqSession {
	worker = new Worker('/worker.js');
	pending = new Map();
	diagnostics = [];
	status = '';
	logs = [];
	sequence = 0;
	version = 0;
	interrupt = crossOriginIsolated ? new Int32Array(new SharedArrayBuffer(4)) : null;

	constructor() {
		this.worker.onmessage = ({ data }) => {
			if (data.rocqWebAbort) return this.stop(Error('Worker aborted: ' + data.rocqWebAbort));
			if (data.rocqWebVersion) this.libraryVersion = data.rocqWebVersion;
			const message = typeof data === 'string' ? JSON.parse(data) : data.rocqWebFsReply;
			if (!message) return;
			if (message.method === 'window/logMessage') this.logs.push(message.params.message);
			if (message.method === 'textDocument/publishDiagnostics')
				this.diagnostics = message.params.diagnostics;
			if (message.method === '$/coq/serverStatus') this.status = message.params.status;
			const reply = this.pending.get(message.id);
			if (reply) {
				this.pending.delete(message.id);
				if (message.error) reply.fail(Error(JSON.stringify(message.error)));
				else reply.ok(message.result);
			}
		};
		this.worker.onerror = (e) => this.stop(Error(e.message || 'Worker script error'));
		if (this.interrupt) this.worker.postMessage({ interrupt: this.interrupt });
	}

	stop(error = Error('Worker terminated')) {
		this.worker.terminate();
		for (const item of this.pending.values()) item.fail(error);
		this.pending.clear();
	}

	exchange(send) {
		const id = ++this.sequence;
		let timer;
		return new Promise((ok, fail) => {
			timer = setTimeout(
				() => this.stop(Error('Timed out waiting for worker response ' + id)),
				timeout
			);
			this.pending.set(id, { ok, fail });
			send(id);
		}).finally(() => clearTimeout(timer));
	}

	rpc(method, params) {
		return this.exchange((id) =>
			this.worker.postMessage(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
		);
	}

	notify(method, params) {
		this.worker.postMessage(JSON.stringify({ jsonrpc: '2.0', method, params }));
	}

	fs(op, path, data) {
		return this.exchange((id) =>
			this.worker.postMessage({ rocqWebFs: { id, op, path, data } })
		);
	}

	async start() {
		const result = await this.rpc('initialize', {
			processId: null,
			rootUri: null,
			workspaceFolders: [{ uri: 'file:///workspace', name: 'workspace' }],
			capabilities: {},
			initializationOptions: { check_only_on_request: false }
		});
		this.notify('initialized', {});
		return result.serverInfo;
	}

	document(text) {
		this.diagnostics = [];
		this.status = '';
		this.version++;
		const textDocument = { uri, version: this.version };
		if (this.version === 1)
			this.notify('textDocument/didOpen', {
				textDocument: { ...textDocument, languageId: 'rocq', text }
			});
		else this.notify('textDocument/didChange', { textDocument, contentChanges: [{ text }] });
	}

	async goals(text) {
		const lines = text.split('\n');
		const position = {
			line: lines.length - 1,
			character: Math.max(0, lines.at(-1).length - 1)
		};
		return this.rpc('proof/goals', {
			textDocument: { uri, version: this.version },
			position,
			pp_format: 'Str',
			mode: 'After'
		});
	}
}

function feedback(result) {
	if (result.error) throw Error(result.error);
	return result.messages.map((message) => message.text).join('\n');
}

async function check(session, text) {
	session.document(text);
	return feedback(await session.goals(text));
}

export async function probe(candidate) {
	let session = new RocqSession();
	try {
		const server = await session.start();
		expect(server.version === '0.2.5', 'pinned coq-lsp version');
		expect(
			candidate
				? Boolean(session.libraryVersion)
				: session.libraryVersion === 'c1e50914435ef074',
			'worker library manifest'
		);
		expect(
			session.logs.some((line) => line.includes('Coq version: 9.2')),
			'Rocq 9.2 initialization'
		);

		const main = 'Load "program".';
		await session.fs(
			'write',
			'/workspace/program.v',
			[
				'Definition twice (n : nat) := n + n.',
				'Eval cbv in twice 21.',
				'Theorem plus_zero : forall n : nat, n + 0 = n.',
				'Proof. intros n; induction n; simpl; congruence. Qed.',
				'Print plus_zero.'
			].join('\n')
		);
		const proof = await check(session, main);
		expect(
			proof.includes('= 42') && proof.includes('plus_zero ='),
			'Eval and Print from source before EOF'
		);

		// The host waits for EOF. Rocq parses the complete file, including Unicode
		// split between chunks and periods inside comments and string literals.
		let writer;
		const input = new ReadableStream({
			start(controller) {
				writer = controller;
			}
		});
		const eof = new Response(input)
			.text()
			.then((text) => session.fs('write', '/workspace/stdin.v', text));
		const bytes = new TextEncoder().encode(
			'(* A period . inside a comment. *)\nCheck twice. Compute twice 7.\n' +
				'Goal True. Proof. idtac "Coq 입력. 안녕". exact I. Qed.'
		);
		const split = bytes.indexOf(0xec) + 1;
		writer.enqueue(bytes.slice(0, split));
		expect(
			!(await session.fs('list', '/workspace')).some(([file]) => file.endsWith('stdin.v')),
			'stdin held until EOF'
		);
		writer.enqueue(bytes.slice(split));
		writer.close();
		await eof;
		const stdin = await check(session, main + '\nLoad "stdin".');
		expect(
			stdin.includes('twice') && stdin.includes('= 14') && stdin.includes('Coq 입력. 안녕'),
			'whole stdin feedback'
		);

		await session.fs('write', '/workspace/helpers.v', 'Definition helper_answer := 37.');
		await session.fs(
			'write',
			'/workspace/imports.v',
			[
				'Load "helpers".',
				'Eval cbv in helper_answer.',
				'Require Import Coq.Logic.FunctionalExtensionality.',
				'Check functional_extensionality.'
			].join('\n')
		);
		const imports = await check(session, 'Load "imports".');
		expect(
			imports.includes('= 37') && imports.includes('functional_extensionality'),
			'workspace and stdlib imports'
		);

		const wrong = 'Definition broken : nat := true.';
		session.document(wrong);
		expect(
			(await session.goals(wrong)).error?.includes('expected to have type "nat"'),
			'type error'
		);
		expect(
			session.diagnostics.some((d) => d.severity === 1 && d.range.start.character === 27),
			'located diagnostic'
		);
		expect((await check(session, 'Eval cbv in 2+2.')).includes('= 4'), 'same-worker recovery');

		await check(
			session,
			[
				'Require Import Coq.extraction.Extraction.',
				'Definition answer := 42.',
				'Extraction Language OCaml.',
				'Extraction "answer.ml" answer.'
			].join('\n')
		);
		const decode = async (path) =>
			new TextDecoder().decode(await session.fs('read', '/workspace/' + path));
		expect(
			(await decode('answer.ml')).includes('let answer'),
			'generated OCaml implementation'
		);
		expect((await decode('answer.mli')).includes('val answer'), 'generated OCaml interface');
		const printed = /answer\s*=\s*42\s*:\s*nat/;
		const printFeedback = await check(session, 'Definition answer := 42.\nPrint answer.');
		expect(printed.test(printFeedback), 'direct Print returns its value and type');
		const query = async (command) => {
			const result = await session.rpc('petanque/run_at_point', {
				textDocument: { uri, version: session.version },
				position: { line: 1, character: 0 },
				command
			});
			return result.feedback.map(([, text]) => text).join('\n');
		};
		const queryFeedback = await query('Print answer.');
		expect(printed.test(queryFeedback), 'Print query returns its value and type');
		const queryRedirectFeedback = await query('Redirect "query-output" Print answer.');
		const queryOutput = await decode('query-output.out');
		const redirectFeedback = await check(
			session,
			'Definition answer := 42.\nRedirect "proof-output" Print answer.'
		);
		const docOutput = await decode('proof-output.out');
		if (candidate) {
			expect(
				printed.test(queryOutput) && printed.test(docOutput),
				'query and document Redirect write their files'
			);
			expect(
				!printed.test(queryRedirectFeedback),
				'redirected query output stays in its file'
			);
		} else {
			expect(
				printed.test(queryRedirectFeedback) && queryOutput === '' && docOutput === '',
				'pinned worker loses Redirect file output'
			);
		}
		expect(
			!printed.test(redirectFeedback),
			'redirected document output stays out of sentence feedback'
		);

		// A busy worker has begun checking a deliberately slow Ltac command.
		const slow = 'Goal True.\ndo 1000 (do 1000 (do 1000 idtac)); idtac "loop completed".';
		async function confirmBusy() {
			const deadline = Date.now() + 5000;
			while (session.status !== 'Busy' && Date.now() < deadline) await sleep(10);
			await sleep(1000);
			expect(session.status === 'Busy', 'Rocq is still checking the slow document');
		}
		let backgroundEditMs;
		if (session.interrupt) {
			session.document(slow);
			await confirmBusy();
			const start = performance.now();
			Atomics.store(session.interrupt, 0, 1);
			expect(
				(await check(session, 'Compute 7 * 6.')).includes('= 42'),
				'edit interrupts background checking'
			);
			backgroundEditMs = Math.round(performance.now() - start);
		}
		session.document(slow);
		let settled = false;
		const running = session
			.goals(slow)
			.then(
				(result) => result.error || feedback(result),
				(error) => error.message
			)
			.finally(() => {
				settled = true;
			});
		await confirmBusy();
		expect(!settled, 'slow command still in flight at cancellation');
		const recovery = 'Compute 6 * 7.';
		let cancellation = 'worker terminated and restarted';
		let recovered;
		if (session.interrupt) {
			Atomics.store(session.interrupt, 0, 1);
			const next = check(session, recovery).catch(() => null);
			recovered = await Promise.race([next, sleep(5000).then(() => null)]);
			if (recovered) cancellation = 'shared interrupt, reused worker';
		}
		if (!recovered) {
			session.stop();
			session = new RocqSession();
			await session.start();
			recovered = await check(session, recovery);
		}
		expect(recovered.includes('= 42'), 'recovery after cancellation');
		const previousRequest = await running;
		expect(
			!previousRequest.includes('loop completed'),
			'cancelled Ltac command did not finish'
		);
		return {
			isolated: crossOriginIsolated,
			rocq: '9.2',
			lsp: server.version,
			libraries: session.libraryVersion,
			sourceOutput: 42,
			stdinOutput: 14,
			importOutput: 37,
			diagnostic: 'type error at character 27',
			extraction: ['answer.ml', 'answer.mli'],
			printFeedback,
			queryFeedback,
			redirectFileBytes: new TextEncoder().encode(docOutput).length,
			redirectFeedback,
			queryRedirectFileBytes: new TextEncoder().encode(queryOutput).length,
			queryRedirectFeedback,
			backgroundEditMs,
			cancellation,
			previousRequest,
			afterCancellation: 42
		};
	} finally {
		session.stop();
	}
}
