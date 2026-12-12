import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { RuntimeConfigurationError } from '@wasm-idle/core';
const ts = createRequire(import.meta.url)('typescript');
function load(file, imports = {}, extra = {}) {
	const exports = {};
	const result = ts.transpileModule(readFileSync(file, 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
		reportDiagnostics: true
	});
	assert.equal(result.diagnostics.length, 0);
	vm.runInNewContext(result.outputText, {
		exports,
		Uint8Array,
		WebAssembly,
		...extra,
		require(id) {
			if (!(id in imports)) throw new Error(id);
			return imports[id];
		}
	});
	return exports;
}
const dir = new URL('../packages/llvm-core/runtime/clang/src/', import.meta.url);
const normalize = (s) =>
	s
		.replaceAll('\\', '/')
		.split('/')
		.filter((part) => part && part !== '.' && part !== '..')
		.join('/');
const workspace = {
	normalizeWorkspacePath: normalize,
	normalizeDwarfWorkspacePath: (s) => normalize(s).replace(/^workspace\//, ''),
	resolveBuildArtifactNames(language, input) {
		input ||= language === 'C' ? 'main.c' : 'main.cc';
		const stem = input
			.split('/')
			.pop()
			.replace(/\.[^.]+$/, '');
		return { input, obj: stem + '.o', wasm: stem + '.wasm' };
	}
};
const { resolveDebugMode } = load(new URL('types.ts', dir));
const memoryLimit = load(new URL('memory-limit.ts', dir), {
	'@wasm-idle/core': { RuntimeConfigurationError }
});
const wasmBytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
class LegacyRuntime {
	constructor() {
		this.ready = Promise.resolve();
		this.assetUrls = { lld: 'lld' };
		this.compiles = [];
		this.cachePolicies = [];
		this.links = [];
		this.runs = [];
		this.files = new Map();
		this.mountedWorkspace = new Map();
		this.memfs = {
			addFile: (name, bytes) => this.files.set(name, bytes),
			setFile: (name, bytes) => this.files.set(name, bytes),
			hasFile: (name) => this.files.has(name),
			removeFile: (name) => this.files.delete(name),
			getFileContents: (name) => this.files.get(name),
			addDirectory() {}
		};
	}
	async compile(options) {
		this.compiles.push(options);
		this.cachePolicies.push(this.objectCacheEnabled);
		if (this.failCompile) throw new Error('compile failure');
		this.files.set(options.obj, wasmBytes);
	}
	async link(objects, output, mode, language) {
		this.links.push({ objects, output, mode, language });
		await this.run({}, false, 'wasm-ld', '--export-dynamic', ...objects, '-o', output);
		if (this.failLink) throw new Error('link failure');
		this.files.set(output, wasmBytes);
	}
	async run(module, out, ...args) {
		this.runs.push(args);
		return null;
	}
	async getModule() {
		return {};
	}
	addWorkspaceFiles(files) {
		for (const file of files) this.files.set(file.path, file.content);
	}
	beginTrace() {}
	trace() {}
	async hostLogAsync(message, promise) {
		return promise;
	}
}
let moduleCompiles = 0;
const moduleCompiler = load(
	new URL('artifact-module.ts', dir),
	{},
	{
		WebAssembly: {
			compile: async (bytes) => {
				moduleCompiles++;
				return WebAssembly.compile(bytes);
			}
		}
	}
);
const Runtime = load(new URL('artifact-runtime.ts', dir), {
	'./incremental-runtime.js': { __esModule: true, default: LegacyRuntime },
	'../../core/src/clang-profile.js': load(new URL('../../core/src/clang-profile.ts', dir)),
	'./workspace.js': workspace,
	'./types.js': { resolveDebugMode },
	'./memory-limit.js': memoryLimit,
	'./artifact-module.js': moduleCompiler,
	'./dwarf.js': {
		createDwarfDebugDescriptor: async (request) => ({
			kind: 'dwarf',
			sourceRoot: '/workspace',
			files: [],
			requested: request
		})
	}
}).default;

test('LLDB returns defensive bytes and a descriptor without browser compilation', async () => {
	const r = new Runtime();
	const before = moduleCompiles;
	const a = await r.compileArtifact('int main(){}', { debugMode: 'lldb' });
	assert.equal(a.wasm, undefined);
	assert.equal(a.debug.kind, 'dwarf');
	assert.equal(moduleCompiles, before);
	a.bytes[0] = 99;
	const b = await r.compileArtifact('int main(){}', { debugMode: 'lldb' });
	assert.equal(b.bytes[0], 0);
	assert.equal(r.compiles.length, 1);
	assert.equal(r.links.length, 1);
});
test('normal compile caches both linked bytes and a real native V8 Module', async () => {
	const r = new Runtime();
	const before = moduleCompiles;
	const a = await r.compileArtifact('int main(){}');
	const b = await r.compileArtifact('int main(){}');
	assert.ok(a.wasm instanceof WebAssembly.Module);
	assert.equal(a.wasm, b.wasm);
	assert.equal(moduleCompiles, before + 1);
	assert.equal(r.compiles.length, 1);
	assert.ok(!r.runs[0].includes('--export-dynamic'));
});
test('bytes-only builds reserve intermediates and compile only on demand', async () => {
	const r = new Runtime();
	const before = moduleCompiles;
	const result = await r.compileArtifact('main', { bytesOnly: true });
	assert.equal(result.wasm, undefined);
	assert.equal(result.fileName, 'main.wasm');
	assert.equal(moduleCompiles, before);
	assert.match(r.compiles[0].obj, /^__wasm_idle_build\//);
	assert.equal(r.links[0].output, '__wasm_idle_build/main.wasm');
	await r.compileArtifact('main');
	assert.equal(moduleCompiles, before + 1);
	assert.equal(r.links.length, 1);
});

test('debug links preserve exports and changing export policy invalidates the build', async () => {
	const r = new Runtime();
	await r.compileArtifact('source', { debugMode: 'trace' });
	assert.ok(r.runs[0].includes('--export-dynamic'));
	assert.ok(r.debugBreakpoints);
	await r.compileArtifact('source');
	r.exportDynamic = true;
	await r.compileArtifact('source');
	assert.equal(r.links.length, 3);
	assert.ok(r.runs.at(-1).includes('--export-dynamic'));
});
test('minimal export filtering cannot affect user program argv or compiler flags', async () => {
	const r = new Runtime();
	await r.run({}, true, 'main.wasm', '--export-dynamic');
	assert.ok(r.runs[0].includes('--export-dynamic'));
	r.failLink = true;
	await assert.rejects(r.link(['a.o'], 'a.wasm'), /link failure/);
	await r.run({}, false, 'wasm-ld', '--export-dynamic');
	assert.ok(r.runs.at(-1).includes('--export-dynamic'));
});
test('failed rebuilds invalidate the prior result and never return stale bytes', async () => {
	const r = new Runtime();
	await r.compileArtifact('A');
	r.failCompile = true;
	await assert.rejects(r.compileArtifact('B'), /compile failure/);
	r.failCompile = false;
	await r.compileArtifact('A');
	assert.equal(r.compiles.length, 3);
	r.failLink = true;
	await assert.rejects(r.compileArtifact('C'), /link failure/);
	r.failLink = false;
	await r.compileArtifact('A');
	assert.equal(r.compiles.length, 5);
});
test('direct compile and direct link invalidate immutable build reuse', async () => {
	const r = new Runtime();
	await r.compileArtifact('A');
	await r.compile({ code: 'B', obj: 'other.o' });
	await r.compileArtifact('A');
	assert.equal(r.compiles.length, 3);
	await r.link(['other.o'], 'other.wasm');
	await r.compileArtifact('A');
	assert.equal(r.compiles.length, 4);
});
test('multi-file compilation keeps per-unit languages and selects C++ linking conservatively', async () => {
	const r = new Runtime();
	await r.compileArtifact('A', {
		language: 'C',
		activePath: 'src/main.c',
		workspaceFiles: [{ path: 'helper.cpp', content: 'B' }]
	});
	assert.equal(r.compiles.length, 2);
	assert.equal(r.links[0].language, 'CPP');
	assert.deepEqual(
		r.compiles.map((o) => o.language),
		['CPP', 'C']
	);
	const c = new Runtime();
	await c.compileArtifact('A', { language: 'C' });
	assert.equal(c.links[0].language, 'C');
	const overridden = new Runtime();
	await overridden.compileArtifact('A', { language: 'C', compileArgs: ['-xc++'] });
	assert.equal(overridden.links[0].language, 'CPP');
});
test('public auto policy caches only multi-file C++ units and restores the policy after failure', async () => {
	for (const [language, policy, expected] of [
		['C', 'auto', [false, false]],
		['CPP', 'auto', [true, true]],
		['C', true, [true, true]],
		['CPP', false, [false, false]]
	]) {
		const runtime = new Runtime();
		assert.equal(runtime.cacheTranslationUnits, 'auto');
		runtime.cacheTranslationUnits = policy;
		const extension = language === 'C' ? 'c' : 'cpp';
		const options = {
			language,
			activePath: `main.${extension}`,
			workspaceFiles: [{ path: `helper.${extension}`, content: 'helper' }]
		};
		await runtime.compileArtifact('main', options);
		assert.deepEqual(runtime.cachePolicies, expected);
		assert.equal(runtime.objectCacheEnabled, false);
		runtime.cachePolicies = [];
		await runtime.compileArtifact('debug', { ...options, debugMode: 'lldb' });
		assert.deepEqual(runtime.cachePolicies, [false, false]);
		runtime.failCompile = true;
		await assert.rejects(runtime.compileArtifact('failure', options), /compile failure/);
		assert.equal(runtime.objectCacheEnabled, false);
	}
	const single = new Runtime();
	await single.compileArtifact('single', { language: 'CPP' });
	assert.deepEqual(single.cachePolicies, [false]);
	const mixed = new Runtime();
	await mixed.compileArtifact('main', {
		language: 'C',
		activePath: 'main.c',
		workspaceFiles: [{ path: 'helper.cpp', content: 'helper' }]
	});
	assert.deepEqual(mixed.cachePolicies, [true, false]);
});
test('a new workspace snapshot removes omitted headers and restores overridden mounted files', async () => {
	const r = new Runtime();
	const original = Uint8Array.of(1, 2, 3);
	r.files.set('include/existing.h', original);
	await r.compileArtifact('A', {
		workspaceFiles: [
			{ path: 'optional.h', content: 'new' },
			{ path: 'include/existing.h', content: 'override' }
		]
	});
	await r.compileArtifact('B');
	assert.equal(r.files.has('optional.h'), false);
	assert.deepEqual(r.files.get('include/existing.h'), original);
});
test('reserved paths and multi-file trace debug are rejected', async () => {
	const r = new Runtime();
	await assert.rejects(
		r.compileArtifact('A', { activePath: '__wasm_idle_build/a.c' }),
		/reserved/
	);
	await assert.rejects(
		r.compileArtifact('A', {
			debugMode: 'trace',
			workspaceFiles: [{ path: 'helper.c', content: 'B' }]
		}),
		/multiple/
	);
	assert.equal(r.compiles.length, 0);
});
test('rejected build requests invalidate an earlier executable before returning an error', async () => {
	for (const request of [
		{ activePath: '__wasm_idle_build/a.c' },
		{ debugMode: 'trace', workspaceFiles: [{ path: 'helper.c', content: 'B' }] },
		{ debugMode: 'unsupported' }
	]) {
		const r = new Runtime();
		await r.compileArtifact('A');
		await assert.rejects(r.compileArtifact('B', request));
		assert.ok(r.wasm === undefined);
		assert.equal(r.lastBuildKey, '');
		await r.compileArtifact('A');
		assert.equal(r.compiles.length, 2);
	}
});
test('browser Module compilation failures invalidate linked artifact reuse', async () => {
	const r = new Runtime();
	await r.compileArtifact('A');
	const getFileContents = r.memfs.getFileContents;
	r.memfs.getFileContents = () => Uint8Array.of(0, 97, 115, 109, 255, 0, 0, 0);
	await assert.rejects(r.compileArtifact('B'), /WebAssembly/);
	assert.ok(r.wasm === undefined);
	assert.equal(r.lastBuildKey, '');
	r.memfs.getFileContents = getFileContents;
	await r.compileArtifact('B');
	assert.equal(r.compiles.length, 3);
});
test('LLVM native producer experiment verifies export removal and execution equivalence', async (t) => {
	let clang, lld;
	try {
		clang = execFileSync('clang', ['--version'], { encoding: 'utf8' });
		lld = execFileSync('wasm-ld', ['--version'], { encoding: 'utf8' });
	} catch {
		t.skip('native clang/wasm-ld unavailable');
		return;
	}
	const dir = mkdtempSync(path.join(tmpdir(), 'clang-export-'));
	try {
		writeFileSync(
			path.join(dir, 'main.c'),
			'int result; int unused(int x){return x*7;} void _start(void){result=42;}'
		);
		execFileSync('clang', [
			'--target=wasm32-unknown-unknown',
			'-fvisibility=default',
			'-O2',
			'-c',
			path.join(dir, 'main.c'),
			'-o',
			path.join(dir, 'main.o')
		]);
		for (const [name, flags] of [
			['dynamic', ['--export-dynamic']],
			['minimal', []]
		]) {
			execFileSync('wasm-ld', [
				path.join(dir, 'main.o'),
				'--export=result',
				...flags,
				'-o',
				path.join(dir, name + '.wasm')
			]);
		}
		const dynamic = readFileSync(path.join(dir, 'dynamic.wasm')),
			minimal = readFileSync(path.join(dir, 'minimal.wasm'));
		const a = await WebAssembly.compile(dynamic),
			b = await WebAssembly.compile(minimal);
		assert.ok(WebAssembly.Module.exports(a).some((e) => e.name === 'unused'));
		assert.ok(!WebAssembly.Module.exports(b).some((e) => e.name === 'unused'));
		assert.ok(minimal.length < dynamic.length);
		for (const module of [a, b]) {
			const instance = await WebAssembly.instantiate(module);
			instance.exports._start();
			assert.equal(
				new DataView(instance.exports.memory.buffer).getInt32(
					Number(instance.exports.result.value),
					true
				),
				42
			);
		}
		t.diagnostic(
			JSON.stringify({
				nativeClang: clang.split('\n')[0],
				nativeLld: lld.trim(),
				dynamicBytes: dynamic.length,
				minimalBytes: minimal.length,
				browserMeasurement: false
			})
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
