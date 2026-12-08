import { LuaFactory, type LuaThread } from 'wasmoon';

declare const __WASM_IDLE_LUA_READ_DISPATCHER: string;
declare const __WASM_IDLE_LUA_PROTECTED_CALL: string;
declare const __WASM_IDLE_LUA_WASM_SHA256: string;

interface LuaNativeExports {
	memory: WebAssembly.Memory;
	__indirect_function_table: WebAssembly.Table;
	stackSave(): number;
	stackRestore(pointer: number): void;
	setThrew(threw: number, value: number): void;
}

const wasm = WebAssembly as typeof WebAssembly & {
	Suspending?: new (fn: (...args: number[]) => unknown) => WebAssembly.ImportValue;
	promising?: (fn: Function) => (...args: number[]) => Promise<number>;
};

export const supportsLuaMessageInput =
	typeof __WASM_IDLE_LUA_READ_DISPATCHER === 'string' &&
	typeof wasm.Suspending === 'function' &&
	typeof wasm.promising === 'function';

function decodeModule(base64: string) {
	return new WebAssembly.Module(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
}
let dispatcher: WebAssembly.Module | undefined;
let protectedCall: WebAssembly.Module | undefined;
export class LuaInput {
	private bytes = new Uint8Array();
	private cursor = 0;
	private eof = false;
	constructor(private readonly provider?: () => string | null | Promise<string | null>) {}
	private accept(value: string | null) {
		if (value === null) this.eof = true;
		else {
			this.bytes = new TextEncoder().encode(value);
			this.cursor = 0;
		}
	}
	ready(asynchronous = true): void | Promise<void> {
		while (!this.eof && this.cursor === this.bytes.length) {
			const value = this.provider?.() ?? null;
			if (typeof value === 'object' && value !== null) {
				if (!asynchronous) {
					void Promise.resolve(value).catch(() => {});
					throw new Error('Asynchronous Lua stdin requires JSPI.');
				}
				return Promise.resolve(value).then((chunk) => {
					this.accept(chunk);
					return this.ready();
				});
			}
			this.accept(value);
		}
	}
	take(length: number) {
		const result = this.bytes.subarray(this.cursor, this.cursor + length);
		this.cursor += result.length;
		return result;
	}
}

export function luaIoBridge(device: (fd: number) => LuaInput | undefined) {
	return {
		link(imports: Record<string, WebAssembly.ImportValue>, native: () => LuaNativeExports) {
			protectedCall ??= decodeModule(__WASM_IDLE_LUA_PROTECTED_CALL);
			const trampoline = new WebAssembly.Instance(protectedCall, {
				host: {
					resolve(index: number) {
						(trampoline.exports.callee as WebAssembly.Table).set(
							0,
							native().__indirect_function_table.get(index)
						);
					},
					save: () => native().stackSave(),
					restore: (sp: number) => native().stackRestore(sp),
					caught: () => native().setThrew(1, 0)
				}
			});
			imports.invoke_vii = trampoline.exports.invoke;
			imports._emscripten_throw_longjmp = trampoline.exports.longjmp;
			const sync = imports.fd_read as (...args: number[]) => number;
			dispatcher ??= decodeModule(__WASM_IDLE_LUA_READ_DISPATCHER);
			const suspending = new wasm.Suspending!(async (fd, iovs, count, nread) => {
				const view = new DataView(native().memory.buffer);
				for (let i = 0; i < count >>> 0; i++) {
					if (view.getUint32((iovs >>> 0) + i * 8 + 4, true)) {
						await device(fd)!.ready();
						break;
					}
				}
				return sync(fd, iovs, count, nread);
			});
			imports.fd_read = new WebAssembly.Instance(dispatcher, {
				io: { interactive: (fd: number) => Number(!!device(fd)), sync, suspend: suspending }
			}).exports.fd_read;
		},
		bindResume(rawResume: Function) {
			const resume = wasm.promising!(rawResume);
			return async (thread: LuaThread, count: number) => {
				const module = thread.lua.module;
				const pointer = module._malloc(4);
				try {
					const result = await resume(thread.address, 0, count, pointer);
					return { result, resultCount: module.getValue(pointer, 'i32') };
				} finally {
					module._free(pointer);
				}
			};
		}
	};
}

const luaFactories = new Map<string, LuaFactory>();

function defaultLuaWasmUrl() {
	if (/\/src\/wasmoon\.ts(?:$|\?)/u.test(import.meta.url)) {
		return new URL('../dist/glue.wasm', import.meta.url).href;
	}
	return new URL('./glue.wasm', import.meta.url).href;
}

function normalizeWasmUrl(value?: string) {
	return value && value.trim() ? value.trim() : defaultLuaWasmUrl();
}

// The published demo retains only glue.wasm.gz. Some hosts decode the
// Content-Encoding themselves; ordinary static servers deliver the gzip bytes.
let bundledWasm: Promise<Uint8Array | undefined> | undefined;
async function fetchBundledWasm() {
	const url = new URL('./glue.wasm.gz', import.meta.url);
	url.searchParams.set('v', __WASM_IDLE_LUA_WASM_SHA256.slice(0, 16));
	const response = await fetch(url);
	if (
		response.status === 404 ||
		response.status === 410 ||
		response.headers.get('content-type')?.includes('text/html')
	)
		return undefined;
	if (!response.ok) throw new Error('Unable to fetch Lua Wasm: ' + response.status);
	const body = new Uint8Array(await response.arrayBuffer());
	const bytes =
		body[0] === 0x1f && body[1] === 0x8b
			? new Uint8Array(
					await new Response(
						new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'))
					).arrayBuffer()
				)
			: body;
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	if (
		Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') !==
		__WASM_IDLE_LUA_WASM_SHA256
	)
		throw new Error('Bundled Lua Wasm digest mismatch.');
	return bytes;
}

export function createFactory(wasmUrl?: string, io?: ReturnType<typeof luaIoBridge>) {
	const Factory = LuaFactory as new (
		url: string,
		env: undefined,
		guest: {
			io?: ReturnType<typeof luaIoBridge>;
			binary?: Promise<Uint8Array | undefined>;
		}
	) => LuaFactory;
	const binary =
		!wasmUrl &&
		typeof __WASM_IDLE_LUA_WASM_SHA256 === 'string' &&
		/^https?:/u.test(import.meta.url)
			? (bundledWasm ??= fetchBundledWasm().catch((error) => {
					bundledWasm = undefined;
					throw error;
				}))
			: undefined;
	return new Factory(normalizeWasmUrl(wasmUrl), undefined, { io, binary });
}

export async function getLuaFactory(wasmUrl?: string) {
	const normalized = normalizeWasmUrl(wasmUrl);
	let factory = luaFactories.get(normalized);
	if (!factory) {
		factory = createFactory(wasmUrl);
		luaFactories.set(normalized, factory);
	}
	try {
		await factory.getLuaModule();
	} catch (error) {
		if (luaFactories.get(normalized) === factory) luaFactories.delete(normalized);
		throw error;
	}
	return factory;
}
