import type { GccAonohakoOptions } from './types.js';
import type { GccFileSystem } from './module-loader.js';
import { gccLinuxNameTooLong } from './plan.js';

// The same inputs are used by the WebAssembly compiler and the Unkernel snapshot example.
// Only the host can choose them. Never accept paths or compiler arguments from a submission.
export function aonohakoOptions(value: GccAonohakoOptions): GccAonohakoOptions {
	const prototype = value && Object.getPrototypeOf(value);
	if (
		!value ||
		typeof value !== 'object' ||
		(prototype !== Object.prototype && prototype !== null) ||
		Object.keys(value).some(
			(key) => !['workRoot', 'compileId', 'epochSeconds', 'sourceMtimeSeconds'].includes(key)
		)
	)
		throw new Error('Invalid Aonohako compiler options');
	const {
		workRoot = '/work',
		compileId,
		epochSeconds,
		sourceMtimeSeconds = epochSeconds
	} = value;
	if (workRoot !== '/work' && workRoot !== '/tmp') throw new Error('Invalid Aonohako work root');
	for (const n of [compileId, epochSeconds, sourceMtimeSeconds]) {
		if (n !== undefined && (!Number.isInteger(n) || n < 0 || n > 0xffffffff))
			throw new Error('Expected an unsigned 32-bit Aonohako job value');
	}
	return Object.freeze({ workRoot, compileId, epochSeconds, sourceMtimeSeconds });
}

export function aonohakoDirectory(options: GccAonohakoOptions) {
	const id = options.compileId ?? crypto.getRandomValues(new Uint32Array(1))[0];
	return `${options.workRoot}/aonohako-compile-${id}`;
}

// internal/security.WorkspaceScopedDirs creates these before the compiler
// starts. Even empty directories matter to __has_include(".tmp/../Main.c").
export function prepareAonohakoDirectory(fs: GccFileSystem, directory: string, tool: string) {
	// Linux allows fds 0..63. The captured g++ driver uses -pipe, so cc1plus
	// writes to fd 1 there. Our sequential stages need one extra assembly fd.
	// Emscripten's nextfd uses an inclusive upper bound.
	fs.MAX_OPEN_FDS = tool === 'cc1plus' ? 64 : 63;
	const open = fs.open?.bind(fs);
	if (open) {
		// Linux reserves an fd before lookup, even for a missing candidate in
		// the include search path. MEMFS normally does this after lookup.
		fs.open = (...args) => {
			fs.nextfd();
			return open(...args);
		};
	}
	const lookupNode = fs.lookupNode?.bind(fs);
	if (lookupNode) {
		// The image keeps distribution notices private to root. Check the
		// directory itself, including before a following "." or "..".
		const share = fs.lookupPath?.('/usr/share').node;
		fs.lookupNode = (parent, name) => {
			if (parent === share && (name === 'doc' || name === 'common-licenses'))
				throw new fs.ErrnoError(2); // EACCES
			// Defer to the original ENOTDIR if the parent is a regular file.
			if ((parent.mode & 0o170000) === 0o040000 && gccLinuxNameTooLong(name))
				throw new fs.ErrnoError(37); // ENAMETOOLONG
			return lookupNode(parent, name);
		};
	}
	fs.symlink('/usr/lib', '/lib');
	// Emscripten counts its initial pass towards the 40-link traversal
	// budget. On ELOOP only, resolve one link and let it try the remaining 39.
	const lookup = fs.lookupPath?.bind(fs);
	if (lookup) {
		fs.lookupPath = (path, options) => {
			try {
				return lookup(path, options);
			} catch (error) {
				if ((error as { errno?: number })?.errno !== 32) throw error;
				for (const part of path.matchAll(/[^/]+/g)) {
					const end = part.index + part[0].length;
					const prefix = path.slice(0, end);
					const { node } = lookup(prefix, { follow: false });
					if (node && (node.mode & 0o170000) === 0o120000)
						return lookup(fs.readlink(prefix) + path.slice(end), options);
				}
				throw error;
			}
		};
	}
	for (const name of [
		'.home',
		'.tmp',
		'.cache',
		'.gocache',
		'.gomodcache',
		'.gopath',
		'.mpl',
		'.pip-cache',
		'.dotnet-home',
		'.nuget',
		'.nuget-scratch',
		'.nuget-http-cache',
		'.nuget-plugins-cache',
		'.konan-home',
		'.konan',
		'.mix',
		'.hex',
		'.julia',
		'__img__'
	])
		fs.mkdirTree(directory + '/' + name);
}

/**
 * The pinned GCC front ends use Emscripten's browser-local Date for localtime,
 * even with TZ=UTC. Use their own UTC conversion inside this instance. Loader
 * import keys differ between cc1 and cc1plus, so identify the host functions.
 */
export function installAonohakoImports(
	imports: WebAssembly.Imports,
	epochSeconds: number | undefined,
	heap: () => Uint8Array | undefined
) {
	const functions = new Map<string, { namespace: WebAssembly.ModuleImports; key: string }>();
	for (const namespace of Object.values(imports)) {
		for (const [key, fn] of Object.entries(namespace)) {
			if (typeof fn === 'function') functions.set(fn.name, { namespace, key });
		}
	}
	function binding(name: string) {
		const entry = functions.get(name);
		if (!entry) throw new Error(`Incompatible Aonohako GCC import: ${name}`);
		return entry;
	}
	const local = binding('__localtime_js');
	const utc = binding('__gmtime_js');
	local.namespace[local.key] = utc.namespace[utc.key];
	// Aonohako captures compiler output in files. A terminal would make GCC
	// clip long diagnostic lines to the width of Emscripten's virtual TTY.
	const stat = binding('_fd_fdstat_get');
	const fdstat = stat.namespace[stat.key] as (fd: number, address: number) => number;
	stat.namespace[stat.key] = (fd: number, address: number) => {
		const result = fdstat(fd, address);
		const bytes = heap();
		if (!result && (fd === 1 || fd === 2) && bytes && bytes[address] === 2) bytes[address] = 4; // WASI character device -> regular file
		return result;
	};
	if (epochSeconds === undefined) return;

	const date = binding('_emscripten_date_now');
	const clock = binding('_clock_time_get');
	const original = clock.namespace[clock.key] as (
		id: number,
		precision: bigint,
		result: number
	) => number;
	const nanos = BigInt(epochSeconds) * 1_000_000_000n;
	date.namespace[date.key] = () => epochSeconds * 1000;
	clock.namespace[clock.key] = (id: number, precision: bigint, result: number) => {
		// Keep monotonic time, initialization and the caller's clock untouched.
		const bytes = heap();
		if (id !== 0 || !bytes) return original(id, precision, result);
		const memory = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		memory.setBigUint64(result, nanos, true);
		return 0;
	};
}

// The original GCC 16.2 front ends were built without NLS. Their gcc/intl.cc
// defaults are ASCII even when LANG=C.UTF-8. Initialize GCC's own globals once
// per instance, before any source is read. Never rewrite user diagnostics.
// These offsets and Emscripten stackAlloc exports belong exclusively to the
// verified, decoded modules below. A rebuilt compiler must provide its own locale.
export function installAonohakoLocale(
	digest: string,
	exports: WebAssembly.Exports,
	heap: Uint8Array
) {
	let layout;
	switch (digest) {
		case 'd9a56e3ecace3a4bf8905ddf18b20a0ee2b2dea0658caf978c72fada60d61197': // cc1
			layout = {
				openQuote: 5901168,
				ascii: 0x17c762,
				localeUtf8: 7477540,
				key: 'Mh',
				messages: 5865428
			};
			break;
		case 'd766609543e363a919cb8dd1b176942498ce258442102d291ca35f70f01f7b51': // cc1plus
			layout = {
				openQuote: 6109296,
				ascii: 0x1a6943,
				localeUtf8: 7689172,
				key: 'ei',
				messages: 6071204
			};
			break;
		default:
			return;
	}
	const { openQuote, ascii, localeUtf8, key, messages } = layout;
	const view = new DataView(heap.buffer, heap.byteOffset, heap.byteLength);
	const allocate = exports[key];
	if (
		typeof allocate !== 'function' ||
		heap[localeUtf8] !== 0 ||
		view.getUint32(openQuote, true) !== ascii ||
		view.getUint32(openQuote + 4, true) !== ascii ||
		view.getUint16(ascii, true) !== 0x27
	)
		throw new Error('Incompatible Aonohako GCC locale');

	// These versions of musl strerror use 154 little-endian uint16 offsets
	// into a 1900-byte ASCII table. Keep every other errno's message intact.
	const index = messages - 154 * 2;
	const text = new TextDecoder().decode(heap.subarray(messages, messages + 1900));
	const errors = Array.from({ length: 154 }, (_, i) => {
		const start = view.getUint16(index + i * 2, true);
		return text.slice(start, text.indexOf('\0', start) + 1);
	});
	if (
		errors[0] !== 'Success\0' ||
		errors[32] !== 'Symbolic link loop\0' ||
		errors[33] !== 'No file descriptors available\0' ||
		errors[37] !== 'Filename too long\0' ||
		errors.some((s) => !s)
	)
		throw new Error('Incompatible Aonohako GCC error table');
	errors[32] = 'Too many levels of symbolic links\0';
	errors[33] = 'Too many open files\0';
	errors[37] = 'File name too long\0';
	// musl also uses offset zero for unmapped errors. Keep Success first
	// and share suffixes such as "I/O error" in "Remote I/O error".
	let packed = errors[0];
	for (const message of [...new Set(errors)].sort((a, b) => b.length - a.length))
		if (!packed.includes(message)) packed += message;
	const bytes = new TextEncoder().encode(packed);
	if (bytes.length !== packed.length || bytes.length > text.length)
		throw new Error('Invalid Aonohako GCC error table size');
	// callMain saves and restores the stack below this allocation. Each stage
	// owns its instance for exactly one invocation, including PCH generation.
	const ptr = allocate(8);
	if (!Number.isInteger(ptr) || ptr <= localeUtf8 || ptr > heap.length - 8)
		throw new Error('Invalid Aonohako GCC locale allocation');
	heap.set([0xe2, 0x80, 0x98, 0, 0xe2, 0x80, 0x99, 0], ptr);
	view.setUint32(openQuote, ptr, true);
	view.setUint32(openQuote + 4, ptr + 4, true);
	heap[localeUtf8] = 1;
	heap.set(bytes, messages);
	for (const [i, message] of errors.entries())
		view.setUint16(index + i * 2, packed.indexOf(message), true);
}
