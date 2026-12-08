// Embedded ahead of the pinned webR worker. R owns the console until R_tryEval
// returns, including while its stack is suspended in the native read callback.
export function installWebRConsole(callbackModule) {
	let slots;
	let active = false;
	const encoder = new TextEncoder();

	self.addEventListener(
		'message',
		(event) => {
			if (event.data?.type !== 'wasm-idle-open-r-console') return;
			event.stopImmediatePropagation();
			const port = event.ports[0];
			const native = globalThis.wasmExports;
			if (
				!native?.ptr_R_ReadConsole ||
				typeof WebAssembly.Suspending !== 'function' ||
				typeof WebAssembly.promising !== 'function'
			) {
				port.postMessage({ type: 'unavailable' });
				port.close();
				return;
			}
			const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
			const heap = () => new Uint8Array(native.memory.buffer);
			const word = (address) =>
				new DataView(native.memory.buffer).getUint32(Number(address), true);
			const store = (address, value) =>
				new DataView(native.memory.buffer).setUint32(Number(address), value, true);
			const cString = (address) => {
				if (!address) return '';
				const bytes = heap();
				return new TextDecoder().decode(bytes.subarray(address, bytes.indexOf(0, address)));
			};
			let pending = new Uint8Array();
			let offset = 0;
			let eof = false;
			let wake;
			const postOutput = (output) => {
				if (output) port.postMessage({ type: 'output', output });
			};
			async function read(prompt, destination, length) {
				if (length <= 1) return 0;
				postOutput(cString(prompt));
				let written = 0;
				while (written < length - 1) {
					if (offset === pending.length) {
						if (eof) break;
						const chunk = await new Promise((resolve) => {
							wake = resolve;
							port.postMessage({ type: 'read' });
						});
						if (chunk === null) {
							eof = true;
							break;
						}
						pending = encoder.encode(chunk);
						offset = 0;
						if (!pending.length) continue;
					}
					const max = Math.min(offset + length - 1 - written, pending.length);
					const bytes = pending.subarray(offset, max);
					const newline = bytes.indexOf(10);
					const count = newline < 0 ? bytes.length : newline + 1;
					heap().set(bytes.subarray(0, count), destination + written);
					offset += count;
					written += count;
					if (newline >= 0) break;
				}
				heap()[destination + written] = 0;
				return Number(written > 0);
			}

			async function run(source) {
				if (active) throw new Error('R console is busy.');
				active = true;
				const table = native.__indirect_function_table;
				const originals = new Map();
				let scratch = 0;
				let protections = 0;
				try {
					if (!slots) {
						const module = new WebAssembly.Module(
							Uint8Array.from(atob(callbackModule), (c) => c.charCodeAt(0))
						);
						slots = { module, first: table.grow(2) };
					}
					const callbacks = new WebAssembly.Instance(slots.module, {
						console: {
							read: new WebAssembly.Suspending(read),
							write: (ptr, len) =>
								postOutput(
									decoder.decode(heap().subarray(ptr, ptr + len), {
										stream: true
									})
								)
						}
					});
					table.set(slots.first, callbacks.exports.read);
					table.set(slots.first + 1, callbacks.exports.write);
					const configure = (name, value) => {
						originals.set(name, word(native[name]));
						store(native[name], value);
					};
					configure('ptr_R_ReadConsole', slots.first);
					configure('ptr_R_WriteConsole', 0);
					configure('ptr_R_WriteConsoleEx', slots.first + 1);
					configure('R_Consolefile', 0);
					configure('R_Outputfile', 0);
					configure('R_Interactive', 1);
					const text = encoder.encode(source);
					scratch = native.malloc(text.length + 5);
					if (!scratch) throw new Error('Unable to allocate native R source.');
					heap().set(text, scratch + 4);
					heap()[scratch + 4 + text.length] = 0;
					const expression = native.Rf_protect(native.Rf_mkString(scratch + 4));
					protections++;
					const parsed = native.Rf_protect(
						native.R_ParseVector(expression, -1, scratch, word(native.R_NilValue))
					);
					protections++;
					if (word(scratch) !== 1)
						throw new Error('Unable to parse R execution entry point.');
					store(scratch, 0);
					await WebAssembly.promising(native.R_tryEvalSilent)(
						native.VECTOR_ELT(parsed, 0),
						word(native.R_GlobalEnv),
						scratch
					);
					if (word(scratch))
						throw new Error(
							cString(native.R_curErrorBuf()).trim() || 'R execution failed.'
						);
				} finally {
					if (protections) native.Rf_unprotect(protections);
					if (scratch) native.free(scratch);
					for (const [name, value] of originals) store(native[name], value);
					if (slots) {
						table.set(slots.first, null);
						table.set(slots.first + 1, null);
					}
					active = false;
					postOutput(decoder.decode());
				}
			}
			let started = false;
			port.onmessage = async ({ data }) => {
				if (
					data?.type === 'stdin' &&
					wake &&
					(typeof data.chunk === 'string' || data.chunk === null)
				) {
					const resolve = wake;
					wake = undefined;
					resolve(data.chunk);
				} else if (data?.type === 'run' && !started && typeof data.source === 'string') {
					started = true;
					try {
						await run(data.source);
						port.postMessage({ type: 'done' });
					} catch (error) {
						port.postMessage({
							type: 'error',
							message: error?.message || String(error)
						});
					} finally {
						port.close();
					}
				}
			};
			port.postMessage({ type: 'ready' });
		},
		true
	);
}

// Default WebR distributions may contain only the gzip storage objects on a
// plain static host. Check the logical bytes before loading its script or Wasm.
export async function loadWebRModule(baseUrl, module, loadScript, digests) {
	async function fetchAsset(name) {
		const response = await fetch(baseUrl + name + '.gz');
		if (
			response.status === 404 ||
			response.status === 410 ||
			response.headers.get('content-type')?.includes('text/html')
		)
			return undefined;
		if (!response.ok) throw new Error('Unable to fetch ' + name + ': ' + response.status);
		let bytes = new Uint8Array(await response.arrayBuffer());
		if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
			const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
			bytes = new Uint8Array(await new Response(stream).arrayBuffer());
		}
		const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
		if (Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') !== digests[name])
			throw new Error('Bundled WebR ' + name + ' digest mismatch.');
		return bytes;
	}
	const [script, wasm, lapack] = await Promise.all(
		['R.js', 'R.wasm', 'libRlapack.so'].map(fetchAsset)
	);
	if (wasm) module.wasmBinary = wasm;
	if (lapack) {
		const library = URL.createObjectURL(new Blob([lapack], { type: 'application/wasm' }));
		const locate = module.locateFile;
		module.locateFile = (path, ...args) =>
			path === 'libRlapack.so' ? library : locate(path, ...args);
	}
	if (!script) return loadScript(baseUrl + 'R.js');
	const url = URL.createObjectURL(new Blob([script], { type: 'application/javascript' }));
	try {
		await loadScript(url);
	} finally {
		URL.revokeObjectURL(url);
	}
}
