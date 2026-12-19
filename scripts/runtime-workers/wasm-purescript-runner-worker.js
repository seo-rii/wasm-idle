import { compilePureScript } from './purescript-compiler.mjs';
import quickJsAsync from '@jitl/quickjs-wasmfile-release-asyncify';
import { newQuickJSAsyncWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';
import { judgeInput } from './purescript-input.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const maxProgramBytes = 16 * 1024 ** 2;
const output = (text, stream = 'stdout') => self.postMessage({ output: text, stream });

// Console effects use the same streams as a noninteractive CLI. The terminal
// has no browser log history to clear, but groups and timing are observable.
function installConsole(ctx) {
	const timers = new Map();
	let depth = 0;
	const methods = [
		'log',
		'info',
		'debug',
		'error',
		'warn',
		'time',
		'timeLog',
		'timeEnd',
		'clear',
		'group',
		'groupCollapsed',
		'groupEnd'
	];
	const consoleObject = ctx.newObject();
	for (const method of methods) {
		ctx.newFunction(method, (text) => {
			const label = JSON.parse(ctx.getString(text));
			if (typeof label !== 'string') throw new Error('Invalid console message');
			let message = label;
			if (method === 'clear') return;
			if (method === 'groupEnd') {
				depth = Math.max(0, depth - 1);
				return;
			}
			if (method === 'time') {
				if (label.length > 4096 || (!timers.has(label) && timers.size >= 256))
					throw new Error('Too many console timers or timer label too long');
				timers.set(label, performance.now());
				return;
			}
			if (method === 'timeLog' || method === 'timeEnd') {
				const started = timers.get(label);
				if (started === undefined) return;
				message += ': ' + (performance.now() - started).toFixed(3) + 'ms';
				if (method === 'timeEnd') timers.delete(label);
			}
			const stream = ['error', 'warn'].includes(method) ? 'stderr' : 'stdout';
			output('  '.repeat(Math.min(depth, 64)) + message + '\n', stream);
			if (method === 'group' || method === 'groupCollapsed') depth += 1;
		}).consume((fn) => ctx.setProp(consoleObject, method, fn));
	}
	consoleObject.consume((handle) => ctx.setProp(ctx.global, 'console', handle));
	// The QuickJS bridge uses NUL-terminated strings. Encode the full line in
	// the guest so embedded NULs survive the same way as they do on stdin.
	ctx.unwrapResult(
		ctx.evalCode(
			`
        for (const [method, write] of Object.entries(console)) {
            console[method] = (...args) => write(JSON.stringify(args.map(String).join(" ")));
        }
    `,
			'console.js'
		)
	).dispose();
}

// FFI can queue promise callbacks that call Judge effects. In the pinned
// quickjs-emscripten 0.32.0 binding, executePendingJobs uses a synchronous
// numeric cwrap. Use the same QuickJS job API with Asyncify enabled, so the
// worker waits for each continuation before disposing its single context.
async function drainJobs(ctx) {
	if (!ctx.runtime.hasPendingJob()) return true;
	const { ffi, rt, memory } = ctx.runtime;
	const executeJobs = ffi.module.cwrap(
		'QTS_ExecutePendingJob',
		'number',
		['number', 'number', 'number'],
		{ async: true }
	);
	const jobContext = memory.newMutablePointerArray(1);
	try {
		const pointer = await executeJobs(rt.value, -1, jobContext.value.ptr);
		if (!pointer) throw new Error('QuickJS job execution failed');
		const result = ctx.getMemory(rt.value).heapValueHandle(pointer);
		try {
			if (ctx.typeof(result) === 'number') return true;
			output(ctx.getString(result) + '\n', 'stderr');
			return false;
		} finally {
			result.dispose();
		}
	} finally {
		jobContext.dispose();
	}
}

// The only loader is an in-memory map of emitted ES modules, including user FFI.
// No generated code ever executes in the host worker or page.
async function execute({ quickjs }, modules, input) {
	const wasmMemory = new WebAssembly.Memory({ initial: 256, maximum: __QUICKJS_PAGES__ });
	const engine = await newQuickJSAsyncWASMModuleFromVariant(
		newVariant(quickJsAsync, { wasmModule: quickjs, wasmMemory })
	);
	const ctx = engine.newContext();
	try {
		ctx.runtime.setMemoryLimit(48 * 1024 ** 2);
		ctx.runtime.setModuleLoader((name) => {
			if (!modules.has(name)) throw new Error('Unknown PureScript ES module: ' + name);
			return modules.get(name);
		});
		for (const [key, read] of Object.entries(input)) {
			const name = '__judge' + key[0].toUpperCase() + key.slice(1);
			ctx.newAsyncifiedFunction(name, async () => {
				const value = await read();
				return typeof value === 'number'
					? ctx.newNumber(value)
					: ctx.newString(JSON.stringify(value));
			}).consume((fn) => ctx.setProp(ctx.global, name, fn));
		}
		installConsole(ctx);
		self.postMessage({ type: 'execution-ready' });
		const result = await ctx.evalCodeAsync(
			'import { main } from "./Main/index.js"; main();',
			'entry.js',
			{ type: 'module' }
		);
		try {
			if (result.error) {
				output(ctx.getString(result.error) + '\n', 'stderr');
				return false;
			}
			return await drainJobs(ctx);
		} finally {
			result.dispose();
		}
	} finally {
		ctx.dispose();
	}
}

let inputRequest;
async function run(data) {
	if (!data.activePath.endsWith('.purs'))
		throw new Error('PureScript entry paths must end in .purs');
	const sources = [...data.workspaceFiles, { path: data.activePath, content: data.code }]
		.filter(({ path }) => /\.(purs|js)$/u.test(path))
		.map(({ path, content }) => [
			'workspace/' + path,
			typeof content === 'string' ? content : decoder.decode(content)
		]);
	const { prepared } = data.runtimePreflight;
	const hash = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(sources)));
	const cacheKey = Array.from(new Uint8Array(hash), (byte) =>
		byte.toString(16).padStart(2, '0')
	).join('');
	let modules;
	if (prepared?.cacheKey === cacheKey) {
		if (data.prepare) return true;
		modules = new Map(JSON.parse(decoder.decode(prepared.bytes)));
	} else {
		self.postMessage({ progress: { percent: 10, stage: 'Compiling with PureScript' } });
		const { compiler, libraries } = data.runtimePreflight;
		const result = await compilePureScript(compiler, [
			...Object.entries(libraries),
			...sources
		]);
		if (result.error) {
			output(result.error, 'stderr');
			return false;
		}
		modules = result.modules;
		const bytes = encoder.encode(JSON.stringify([...modules]));
		if (bytes.length > maxProgramBytes) throw new Error('PureScript output exceeds 16 MiB');
		self.postMessage({ evidence: { cacheKey, bytes } }, [bytes.buffer]);
	}
	if (data.prepare) return true;
	const input = judgeInput(
		() =>
			new Promise((resolve) => {
				inputRequest = { runId: data.runId, resolve };
				self.postMessage({ type: 'stdin-request' });
			}),
		data.limits.maxWorkspaceBytes
	);
	return execute(data.runtimePreflight, modules, input);
}

let started = false;
self.onmessage = async ({ data, isTrusted }) => {
	if (!isTrusted) return;
	if (data?.type === 'stdin-response') {
		if (
			inputRequest &&
			inputRequest.runId === data.runId &&
			(data.chunk === null || typeof data.chunk === 'string')
		) {
			const { resolve } = inputRequest;
			inputRequest = undefined;
			resolve(data.chunk);
		}
		return;
	}
	if (!data?.run || started) return;
	started = true;
	try {
		self.postMessage({ results: await run(data) });
	} catch (error) {
		self.postMessage({ error: 'PureScript execution failed: ' + (error.message || error) });
	}
};
