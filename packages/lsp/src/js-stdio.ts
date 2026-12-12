import { openLspInput, type LspInputDescriptor } from './stdio-input.js';

export type JsLspInputDescriptor = LspInputDescriptor | { stream: ReadableStream<Uint8Array> };

/** The two JS servers call readSync repeatedly while processing a single LSP message.
 * Yield before the first read and keep the entire frame available until its last byte. */
export function openJsLspInput(descriptor: JsLspInputDescriptor, ready: () => void) {
	let started = false;
	const start = () => {
		if (!started) {
			started = true;
			ready();
		}
	};
	if (!('stream' in descriptor)) {
		const queue = openLspInput(descriptor);
		return {
			readBlocking(buffer: Uint8Array) {
				start();
				return queue.readBlocking(buffer);
			}
		};
	}
	const reader = descriptor.stream.getReader();
	const empty = new Uint8Array(0);
	let header: Uint8Array = empty;
	let body: Uint8Array = empty;
	return {
		async nextFrame() {
			start();
			if (header.length || body.length) throw new Error('Incomplete LSP frame consumption');
			// vscode-jsonrpc serializes each write as an ASCII header and a UTF-8 payload.
			const head = await reader.read();
			if (head.done) return false;
			const data = await reader.read();
			if (
				data.done ||
				new TextDecoder().decode(head.value) !==
					'Content-Length: ' + data.value.length + '\r\n\r\n'
			)
				throw new Error('Invalid LSP message frame');
			header = head.value;
			body = data.value;
			return true;
		},
		readBlocking(buffer: Uint8Array) {
			const n = Math.min(header.length, buffer.length);
			buffer.set(header.subarray(0, n));
			header = n === header.length ? empty : header.subarray(n);
			const m = Math.min(body.length, buffer.length - n);
			buffer.set(body.subarray(0, m), n);
			body = m === body.length ? empty : body.subarray(m);
			return n + m;
		}
	};
}

// All offsets refer to the SHA-256 verified *decompressed* releases. Slice the
// 10–20 MiB scripts in the Blob to avoid decoding and rewriting them as strings.
function cooperativeModule(bytes: Uint8Array<ArrayBuffer>, server: 'grain' | 'cobol') {
	const parts: BlobPart[] = ['let __run, __next, __finish;\n'];
	let cursor = 0;
	function replace(at: number, expected: string, replacement: string) {
		if (new TextDecoder().decode(bytes.subarray(at, at + expected.length)) !== expected)
			throw new Error('Unexpected ' + server + ' LSP input loop');
		parts.push(bytes.subarray(cursor, at), replacement);
		cursor = at + expected.length;
	}
	if (server === 'grain') {
		// Grain's js_of_ocaml 6 executable has effects disabled. Defer the CLI
		// callback, await one frame per iteration and retain its at-exit hook.
		replace(
			20974050,
			'byF(function(a){try{ekL(ae7,1);ekL(XU,1);for(;;){',
			'byF(function(a){__run=async (__wait)=>{try{ekL(ae7,1);ekL(XU,1);for(;;){if(!await __wait())return 0;'
		);
		replace(20985027, 'return bwT(2)}}),eSa)', 'return bwT(2)}};return 0}),eSa)');
		replace(
			20985213,
			';a1T(0);return}(globalThis));',
			';__finish=()=>a1T(0);return}(globalThis));'
		);
		parts.push(
			bytes.subarray(cursor),
			'\nexport default async function(wait){await __run(wait);__finish()}'
		);
	} else {
		// SuperBOL is compiled with js_of_ocaml 5.3 effects. Preserve its trap
		// stack and fiber across the callback trampoline at each message boundary.
		replace(
			207538,
			'eB=0,ar=0,dh;function',
			'eB=0,ar=0,dh;function __park(read){const traps=ar,fibers=dh;__next=()=>d(function(_){ar=traps;dh=fibers;return read()},[]);return 0} function'
		);
		replace(
			10748963,
			'c(b,c){z(function(a){if(a===rb)return s(aH4,b,',
			'c(b,c){return __park(()=>__read(b,c))}function __read(b,c){z(function(a){if(a===rb)return s(aH4,b,'
		);
		replace(
			10842241,
			'cpK,cpJ]);d(as5,[0]);return',
			'cpK,cpJ]);__finish=()=>d(as5,[0]);return'
		);
		parts.push(
			bytes.subarray(cursor),
			'\nexport default async function(wait){while(__next){const resume=__next;__next=null;if(!await wait())break;resume()}__finish()}'
		);
	}
	return new Blob(parts, { type: 'text/javascript' });
}

export async function runJsLsp(
	bytes: Uint8Array<ArrayBuffer>,
	stdin: ReturnType<typeof openJsLspInput>,
	server: 'grain' | 'cobol'
) {
	const source = stdin.nextFrame
		? cooperativeModule(bytes, server)
		: new Blob([bytes], { type: 'text/javascript' });
	const url = URL.createObjectURL(source);
	try {
		const runtime = await import(/* @vite-ignore */ url);
		if (stdin.nextFrame) await runtime.default(stdin.nextFrame);
	} finally {
		URL.revokeObjectURL(url);
	}
}
