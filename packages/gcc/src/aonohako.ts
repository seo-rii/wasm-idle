import type { GccAonohakoOptions } from './types.js';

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

/**
 * The pinned GCC front ends use Emscripten's browser-local Date for localtime,
 * even with TZ=UTC. Use their own UTC conversion inside this instance. Loader
 * import keys differ between cc1 and cc1plus, so identify the host functions.
 */
export function installAonohakoClock(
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
		if (!entry) throw new Error(`Incompatible Aonohako GCC clock import: ${name}`);
		return entry;
	}
	const local = binding('__localtime_js');
	const utc = binding('__gmtime_js');
	local.namespace[local.key] = utc.namespace[utc.key];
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
