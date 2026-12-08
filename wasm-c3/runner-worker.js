(()=>{var g=e=>e.reason??new DOMException("Runtime Wasm module request aborted","AbortError");var l=e=>{try{e.onmessage=null}catch{}try{e.onmessageerror=null}catch{}try{e.close()}catch{}};function d(e,n,u={}){return M(n,u,()=>{let i=e.buffer instanceof ArrayBuffer&&e.byteOffset===0&&e.byteLength===e.buffer.byteLength?e.buffer:Uint8Array.from(e).buffer;n.postMessage({type:"compile",bytes:i},[i])})}function M(e,n,u,i){let o=n.timeoutMs??12e4;if(!Number.isSafeInteger(o)||o<=0||o>2147483647)return l(e),Promise.reject(new TypeError("Runtime Wasm module timeout must be a positive integer"));let a=n.signal;return new Promise((f,y)=>{let c=!1,s=(r,t,p=!1)=>{if(!c){if(c=!0,clearTimeout(b),a?.removeEventListener("abort",m),p)try{e.postMessage({type:"cancel"})}catch{}l(e),r!==void 0?y(r):f(t)}},m=()=>s(g(a),void 0,!0),b=setTimeout(()=>s(new Error("Runtime Wasm module service timed out"),void 0,!0),o);if(e.onmessageerror=()=>s(new Error("Runtime Wasm module response could not be cloned"),void 0,!0),e.onmessage=r=>{let t=r.data;t?.type==="module"&&t.module instanceof WebAssembly.Module?i&&!i(t)?s(new Error("Runtime Wasm module receipt or profile mismatch"),void 0,!0):s(void 0,t.module):s(new Error(t?.type==="error"&&typeof t.message=="string"?t.message:"Invalid runtime Wasm module response"),void 0,!0)},a?.addEventListener("abort",m,{once:!0}),a?.aborted){m();return}try{u(),e.start()}catch(r){s(r instanceof Error?r:new Error(String(r)),void 0,!0)}})}globalThis.__wasmIdleRequestRuntimeWasmModule=d;})();

(()=>{var m=class{constructor(e){this.readInput=e}readInput;bytes=new Uint8Array(0);offset=0;eof=!1;accept(e){if(e===null){this.eof=!0;return}this.bytes=typeof e=="string"?new TextEncoder().encode(e):new Uint8Array(e),this.offset=0}read(e,o=!0){if(e===0)return new Uint8Array(0);for(;!this.eof&&this.offset>=this.bytes.length;){let n=this.readInput?.()??null;if(n!==null&&typeof n=="object"&&"then"in n){if(!o)throw Promise.resolve(n).catch(()=>{}),new Error("Asynchronous stdin requires WebAssembly JSPI.");return Promise.resolve(n).then(r=>(this.accept(r),this.read(e)))}this.accept(n)}let i=this.bytes.subarray(this.offset,this.offset+e);return this.offset+=i.byteLength,i}readIovecs(e,o,i,n){let r=new DataView(e.buffer),p=[],c=0;for(let u=0;u<i>>>0;++u){let a=(o>>>0)+8*u,f=r.getUint32(a,!0),d=r.getUint32(a+4,!0);d>0&&(p.push({address:f,length:d}),c+=d)}let y=u=>{let a=new Uint8Array(e.buffer),f=0;for(let{address:d,length:w}of p){if(f===u.length)break;let h=u.subarray(f,f+w);a.set(h,d),f+=h.byteLength}return new DataView(a.buffer).setUint32(n>>>0,f,!0),0},t=this.read(c);return t instanceof Promise?t.then(y):y(t)}};function l(){if(typeof WebAssembly>"u")return;let s=WebAssembly;if(typeof s.Suspending=="function"&&typeof s.promising=="function")return s}function b(s,e){return new Promise(o=>{let i=n=>{let r=n.data;!n.isTrusted||r?.type!=="stdin-response"||r.runId!==s||r.chunk!==null&&typeof r.chunk!="string"||(self.removeEventListener("message",i),o(r.chunk))};self.addEventListener("message",i);try{e()}catch(n){throw self.removeEventListener("message",i),n}})}function A(s,e){let o=l();if(!o||typeof s!="string")throw new Error("Message stdin requires WebAssembly JSPI and a run ID.");return{input:new m(()=>b(s,()=>{e?.(),self.postMessage({type:"stdin-request",runId:s})})),jspi:o}}function g(s,e){let{input:o,jspi:i}=A(s,e),n=new TextDecoder,r=[],p=t=>t.length?t[0]:-1,c=()=>{let t=o.read(1);return t instanceof Promise?t.then(p):p(t)};return{readByte:c,readChar:async()=>{for(;!r.length;){let t=await c(),u=t<0?n.decode():n.decode(Uint8Array.of(t),{stream:!0});for(let a of u)r.push(a.codePointAt(0));if(t<0&&!r.length)return-1}return r.shift()},suspending:t=>new i.Suspending(t),start:t=>i.promising(t)()}}self.createStaticByteStdin=g;})();

const C3_WASM_PAGE_BYTES = 65536;

/** @param {Uint8Array<ArrayBuffer>} bytes */
async function c3Digest(bytes) {
	return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (value) =>
		value.toString(16).padStart(2, '0')
	).join('');
}

// Only lower the limit of one defined, unshared wasm32 memory. Instructions and data stay intact.
/**
 * @param {Uint8Array<ArrayBuffer>} bytes
 * @param {number} maximumBytes
 * @param {{verifyModules?: boolean}} [options]
 */
async function limitC3WasmMemory(bytes, maximumBytes, { verifyModules = true } = {}) {
	if (
		!(bytes instanceof Uint8Array) ||
		bytes.length < 8 ||
		!Number.isSafeInteger(maximumBytes) ||
		maximumBytes < 0
	) {
		throw new Error('Invalid C3 Wasm memory limit request');
	}
	const header = [0, 97, 115, 109, 1, 0, 0, 0];
	if (!header.every((byte, index) => bytes[index] === byte))
		throw new Error('Invalid Wasm header');
	let offset = 8;
	const u32 = (end = bytes.length) => {
		let result = 0;
		for (let index = 0; index < 5; index++) {
			if (offset >= end) throw new Error('Truncated Wasm integer');
			const byte = bytes[offset++];
			if (index === 4 && byte > 15) throw new Error('Invalid Wasm u32');
			result += (byte & 127) * 2 ** (7 * index);
			if (!(byte & 128)) return result;
		}
		throw new Error('Invalid Wasm integer');
	};
	/** @param {number} value */
	const encode = (value) => {
		const result = [];
		do {
			const low = value % 128;
			value = Math.floor(value / 128);
			result.push(low | (value ? 128 : 0));
		} while (value);
		return result;
	};
	let memory;
	while (offset < bytes.length) {
		const start = offset;
		const id = bytes[offset++];
		const size = u32();
		const end = offset + size;
		if (end > bytes.length) throw new Error('Truncated Wasm section');
		if (id === 5) {
			if (memory || u32(end) !== 1)
				throw new Error('C3 supports exactly one defined Wasm memory');
			const flags = u32(end);
			if (flags !== 0 && flags !== 1)
				throw new Error('Shared and memory64 C3 memories are unsupported');
			const minimum = u32(end);
			const originalMaximum = flags === 1 ? u32(end) : null;
			if (
				offset !== end ||
				minimum > 65536 ||
				(originalMaximum !== null && (originalMaximum < minimum || originalMaximum > 65536))
			) {
				throw new Error('Invalid Wasm memory section');
			}
			const maximum = Math.min(
				Math.floor(maximumBytes / C3_WASM_PAGE_BYTES),
				originalMaximum ?? 65536
			);
			if (minimum > maximum) {
				const error = new Error(
					'C3 Wasm initial memory exceeds the configured memory limit'
				);
				Object.assign(error, {
					code: 'resource-limit',
					resource: 'wasm-memory',
					actual: minimum * C3_WASM_PAGE_BYTES,
					limit: maximumBytes
				});
				throw error;
			}
			memory = { start, end, minimum, maximum, originalMaximum };
		}
		offset = end;
	}
	if (!memory) throw new Error('C3 requires one defined Wasm memory');
	if (verifyModules) {
		const module = await WebAssembly.compile(bytes);
		if (WebAssembly.Module.imports(module).some((item) => item.kind === 'memory')) {
			throw new Error('Imported C3 Wasm memories are unsupported');
		}
	}
	const payload = [1, 1, ...encode(memory.minimum), ...encode(memory.maximum)];
	const section = Uint8Array.from([5, ...encode(payload.length), ...payload]);
	const limited = new Uint8Array(bytes.length - (memory.end - memory.start) + section.length);
	limited.set(bytes.subarray(0, memory.start));
	limited.set(section, memory.start);
	limited.set(bytes.subarray(memory.end), memory.start + section.length);
	if (verifyModules) await WebAssembly.compile(limited);
	return {
		bytes: limited,
		evidence: {
			originalSha256: await c3Digest(bytes),
			limitedSha256: await c3Digest(limited),
			initialBytes: memory.minimum * C3_WASM_PAGE_BYTES,
			maximumBytes: memory.maximum * C3_WASM_PAGE_BYTES,
			originalMaximumBytes:
				memory.originalMaximum === null ? null : memory.originalMaximum * C3_WASM_PAGE_BYTES
		}
	};
}

// The local sync step includes c3-memory.mjs and binds this worker to one producer receipt.
const c3Profile = {"profileId":"c3-0.8.5_1-wasm32-byte-v1","producerManifestSha256":"e138fc873d706e9d7042cc3419c32206bcb58c647e7e7b2c769ac369eb9fe2c1","compilerJavaScriptReceipt":{"bytes":101743,"sha256":"2174a9b00c8b412c1162683a232d20af3640336b9abfad5a61af872f7d792e45"},"compilerWasmReceipt":{"bytes":39987618,"sha256":"b3b874078d9f5f06c91aac7556052da74ed45efbe66f756509fd85e1bb7e415b"},"producerReceipt":{"bytes":14199,"sha256":"df8c29d31d8522a1f5ce19e2a6b228d02a392181e4971cc04206be7f49cecc34"}};
let c3Consumed = false;

function c3CompilerDiagnostic(line) {
	const match =
		/^(.*):(\d+):(\d+): (error|warning): (.*)$/u.exec(line) ||
		/^\((.*):(\d+):(\d+)\) (Error|Warning): (.*)$/u.exec(line);
	if (!match) return null;
	return {
		fileName: match[1].replace(/^\/work\//u, ''),
		lineNumber: Number(match[2]),
		columnNumber: Number(match[3]),
		severity: match[4].toLowerCase(),
		message: match[5]
	};
}

function c3Stdin(source, channel) {
	if (channel?.reader) return () => channel.reader.readByte() ?? -1;
	const input = new TextEncoder().encode(source || '');
	let offset = 0;
	if (!channel) return () => (offset < input.length ? input[offset++] : -1);
	if (
		channel.protocol !== 'wasm-idle-static-stdin-ring' ||
		channel.protocolVersion !== 2 ||
		channel.controlBytes !== 16 ||
		!Number.isSafeInteger(channel.capacity) ||
		channel.capacity <= 0 ||
		channel.capacity > 2 ** 31 ||
		typeof SharedArrayBuffer !== 'function' ||
		!(channel.buffer instanceof SharedArrayBuffer) ||
		channel.buffer.byteLength !== 16 + channel.capacity
	)
		throw new Error('Invalid C3 stdin ring');
	const control = new Int32Array(channel.buffer, 0, 4);
	// Keep rollover aligned with byte offsets, including non-power-of-two capacities.
	const counterRange = Math.floor(2 ** 32 / channel.capacity) * channel.capacity;
	const bytes = new Uint8Array(channel.buffer, 16, channel.capacity);
	return () => {
		while (true) {
			if (Atomics.load(control, 3)) throw new Error('C3 stdin cancelled');
			const write = Atomics.load(control, 0) >>> 0;
			const read = Atomics.load(control, 1) >>> 0;
			const count = (write - read + counterRange) % counterRange;
			if (write >= counterRange || read >= counterRange || count > bytes.length)
				throw new Error('Invalid C3 stdin counters');
			if (count) {
				const value = bytes[read % bytes.length];
				Atomics.store(control, 1, (read + 1) % counterRange);
				// Wake the producer once per batch, rather than posting one message per byte.
				if (count === 1 || (read + 1) % 4096 === 0)
					self.postMessage({ type: 'stdin-request' });
				return value;
			}
			if (Atomics.load(control, 2)) return -1;
			self.postMessage({ type: 'stdin-request' });
			// EOF changes a different slot; recheck after a bounded wait if its notification raced this call.
			Atomics.wait(control, 0, write, 100);
		}
	};
}

self.onmessage = async ({ data }) => {
	if (data?.run !== true || c3Consumed) return;
	c3Consumed = true;
	const urls = [];
	let phase = 'compile';
	let compilerLog = '';
	let compilerLogBytes = 0;
	const encoder = new TextEncoder();
	try {
		const { limits, runtimePreflight: assets, activePath, workspaceFiles, code } = data;
		if (
			!limits ||
			typeof code !== 'string' ||
			typeof activePath !== 'string' ||
			!assets ||
			assets.protocol !== 'wasm-idle-c3-preflight' ||
			assets.profileId !== c3Profile.profileId
		)
			throw new Error('Invalid C3 execution payload');
		for (const [key, receipt] of [
			['compilerJavaScriptBytes', c3Profile.compilerJavaScriptReceipt],
			['compilerWasmBytes', c3Profile.compilerWasmReceipt],
			['producerReceiptBytes', c3Profile.producerReceipt]
		]) {
			const bytes = assets[key];
			if (
				!(bytes instanceof Uint8Array) ||
				bytes.length !== receipt.bytes ||
				bytes.length > data.maxAssetBytes ||
				(await c3Digest(bytes)) !== receipt.sha256
			) {
				throw new Error('C3 verified asset changed: ' + key);
			}
		}
		if ((data.args?.length || 0) !== 0)
			throw new Error('C3 byte-ABI programs do not accept program arguments');
		for (const key of [
			'maxWasmMemoryBytes',
			'maxOutputBytes',
			'maxDiagnostics',
			'maxWorkspaceBytes'
		]) {
			if (!Number.isSafeInteger(limits[key]) || limits[key] <= 0)
				throw new Error('Invalid C3 execution limit');
		}
		const totalCap = Math.min(limits.maxWasmMemoryBytes, 2 * 1024 ** 3);
		const guestCap = Math.min(64 * 1024 ** 2, Math.floor(totalCap / 8 / 65536) * 65536);
		const compilerCap = totalCap - guestCap;
		const modulePorts = data.runtimeWasmModulePorts;
		const boundedCompiler = await limitC3WasmMemory(assets.compilerWasmBytes, compilerCap, {
			verifyModules: modulePorts === undefined
		});
		let compilerModule;
		if (modulePorts !== undefined) {
			if (
				!modulePorts ||
				!(modulePorts.compiler instanceof MessagePort) ||
				typeof __wasmIdleRequestRuntimeWasmModule !== 'function'
			)
				throw new Error('C3 compiler module service is invalid');
			compilerModule = await __wasmIdleRequestRuntimeWasmModule(
				assets.compilerWasmBytes,
				modulePorts.compiler,
				{ timeoutMs: Math.min(limits.compileTimeoutMs, 2_147_483_647) }
			);
			if (WebAssembly.Module.imports(compilerModule).some((item) => item.kind === 'memory')) {
				throw new Error('Imported C3 Wasm memories are unsupported');
			}
		}
		self.postMessage({
			evidence: {
				kind: 'c3-memory-limits',
				limitBytes: limits.maxWasmMemoryBytes,
				compiler: boundedCompiler.evidence,
				guest: null
			}
		});
		const loaderUrl = URL.createObjectURL(
			new Blob([assets.compilerJavaScriptBytes], { type: 'text/javascript' })
		);
		urls.push(loaderUrl);
		const { default: createCompiler } = await import(loaderUrl);
		let diagnosticCount = 0;
		const diagnostic = (line) => {
			const parsed = c3CompilerDiagnostic(line);
			if (!parsed) return;
			if (++diagnosticCount > limits.maxDiagnostics)
				throw Object.assign(new Error('C3 diagnostic limit exceeded'), {
					code: 'diagnostic-limit',
					actual: diagnosticCount,
					limit: limits.maxDiagnostics
				});
			self.postMessage({ diagnostic: parsed });
		};
		const log = (line) => {
			line = String(line);
			diagnostic(line);
			compilerLogBytes += encoder.encode(line).length + 1;
			if (compilerLogBytes > limits.maxOutputBytes) {
				throw Object.assign(new Error('C3 compiler output limit exceeded'), {
					code: 'output-limit',
					actual: compilerLogBytes,
					limit: limits.maxOutputBytes
				});
			}
			compilerLog += line + '\n';
		};
		const compiler = await createCompiler({
			noInitialRun: true,
			wasmBinary: boundedCompiler.bytes,
			locateFile: () => loaderUrl,
			print: log,
			printErr: log,
			...(compilerModule
				? {
						instantiateWasm(imports, receive) {
							const instance = new WebAssembly.Instance(compilerModule, imports);
							receive(instance, compilerModule);
							return instance.exports;
						}
					}
				: {})
		});
		compiler.FS.mkdir('/work');
		compiler.FS.chdir('/work');
		const files = new Map((workspaceFiles || []).map((file) => [file.path, file.content]));
		files.set(activePath, code);
		let sourceBytes = 0;
		for (const [name, source] of files) {
			if (
				typeof name !== 'string' ||
				name.startsWith('/') ||
				name.includes('\\') ||
				name.split('/').some((part) => !part || part === '.' || part === '..') ||
				typeof source !== 'string'
			) {
				throw new Error('Invalid C3 workspace path');
			}
			sourceBytes += encoder.encode(source).length;
			if (sourceBytes > limits.maxWorkspaceBytes)
				throw new Error('C3 workspace limit exceeded');
			compiler.FS.mkdirTree('/work/' + name.split('/').slice(0, -1).join('/'));
			compiler.FS.writeFile('/work/' + name, source);
		}
		const sources = [...files.keys()]
			.filter((name) => name.endsWith('.c3'))
			.map((name) => '/work/' + name);
		if (!activePath.endsWith('.c3') || !sources.length)
			throw new Error('C3 source files must use the .c3 extension');
		let exitCode;
		const args = [
			'compile',
			'--target',
			'wasm32',
			'--stdlib',
			'/lib/std',
			'--threads',
			'1',
			'--max-mem',
			'64',
			'--reloc=none',
			'--link-libc=no',
			'--no-entry',
			'-g0',
			'--ansi=no',
			'--linker=builtin',
			'-o',
			'/work/program.wasm',
			...sources
		];
		try {
			exitCode = compiler.callMain(args) ?? 0;
		} catch (error) {
			if (!Number.isInteger(error?.status)) throw error;
			exitCode = error.status;
		}
		if (exitCode !== 0) throw new Error('C3 compilation failed (exit ' + exitCode + ')');
		const program = compiler.FS.readFile('/work/program.wasm');
		const boundedGuest = await limitC3WasmMemory(program, guestCap);
		const module = await WebAssembly.compile(boundedGuest.bytes);
		for (const imported of WebAssembly.Module.imports(module)) {
			if (
				imported.kind !== 'function' ||
				imported.module !== 'env' ||
				!['readByte', 'writeByte'].includes(imported.name)
			) {
				throw new Error(
					'Unsupported C3 guest import: ' + imported.module + '.' + imported.name
				);
			}
		}
		self.postMessage({
			evidence: {
				kind: 'c3-memory-limits',
				limitBytes: limits.maxWasmMemoryBytes,
				compiler: boundedCompiler.evidence,
				guest: boundedGuest.evidence
			}
		});
		let outputBytes = 0;
		const decoder = new TextDecoder();
		let buffered = [];
		const flush = (final = false) => {
			const text = decoder.decode(Uint8Array.from(buffered), { stream: !final });
			buffered = [];
			if (text) self.postMessage({ output: text, stream: 'stdout' });
		};
		const messageStdin = data.stdinChannel?.protocol === 'wasm-idle-message-stdin'
			? self.createStaticByteStdin(data.runId, flush) : undefined;
		const readByte = messageStdin?.readByte ?? c3Stdin(data.stdin, data.stdinChannel);
		if (
			!WebAssembly.Module.exports(module).some(
				(item) => item.name === 'main' && item.kind === 'function'
			)
		)
			throw new Error('Export fn void main() @wasm("main") for the C3 byte ABI');
		phase = 'execute';
		self.postMessage({ type: 'execution-ready' });
		const instance = await WebAssembly.instantiate(module, {
			env: {
				readByte: messageStdin ? messageStdin.suspending(readByte) : () => {
					flush();
					return readByte();
				},
				writeByte: (value) => {
					if (++outputBytes > limits.maxOutputBytes) {
						const error = new Error('C3 output limit exceeded');
						Object.assign(error, {
							code: 'output-limit',
							actual: outputBytes,
							limit: limits.maxOutputBytes
						});
						throw error;
					}
					buffered.push(value & 255);
					if (value === 10 || buffered.length === 1024) flush();
				}
			}
		});
		if (typeof instance.exports.main !== 'function')
			throw new Error('Export fn void main() @wasm("main") for the C3 byte ABI');
		try {
			if (instance.exports._initialize) {
				if (messageStdin) await messageStdin.start(instance.exports._initialize);
				else instance.exports._initialize();
			}
			const status = messageStdin ? await messageStdin.start(instance.exports.main) : instance.exports.main();
			if (status !== undefined && status !== 0) throw new Error('C3 main returned ' + status);
		} finally {
			flush(true);
		}
		self.postMessage({ results: true });
	} catch (error) {
		const memoryFailure =
			/^(?:growMemory:.*Maximum memory size exceeded|Failed to malloc \d+ bytes\.|Failed to grow the heap|⚠️Fatal Error! The compiler ran out of memory)/mu.test(
				compilerLog
			) || /^Aborted\(OOM\)/u.test(String(error.message || error));
		const code =
			error.code ||
			(memoryFailure ? 'resource-limit' : phase === 'compile' ? 'compile' : 'runtime');
		self.postMessage({
			error: String(error.message || error) + (compilerLog ? '\n' + compilerLog : ''),
			failure: {
				name: error.name || 'Error',
				message: String(error.message || error) + (compilerLog ? '\n' + compilerLog : ''),
				code,
				phase,
				runtimeId: 'C3',
				...(code === 'resource-limit'
					? {
							resource: 'wasm-memory',
							...(error.actual === undefined ? {} : { actual: error.actual }),
							limit: error.limit ?? data.limits.maxWasmMemoryBytes
						}
					: {}),
				...(['output-limit', 'diagnostic-limit'].includes(code)
					? { actual: error.actual, limit: error.limit }
					: {})
			}
		});
	} finally {
		for (const url of urls) URL.revokeObjectURL(url);
		self.close();
	}
};
