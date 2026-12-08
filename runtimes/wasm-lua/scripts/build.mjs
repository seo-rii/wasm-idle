import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');
const require = createRequire(import.meta.url);

// Wasmoon 1.16 does not expose its Emscripten import table or the raw lua_resume
// export. Keep synchronous methods intact and opt in only for the execution factory.
const wasmoonJspi = {
	name: 'wasmoon-jspi',
	setup(builder) {
		builder.onLoad(
			{ filter: /wasmoon[/\\]dist[/\\]index\.js$/ },
			async ({ path: filename }) => {
				let source = await readFile(filename, 'utf8');
				const replacements = [
					[
						'function Ta(a,b){var c=M;',
						'function Ta(a,b){if(e.wasmIdleBinary)return WebAssembly.instantiate(e.wasmIdleBinary,a).then(b);var c=M;'
					],
					[
						'constructor(customWasmUri, environmentVariables)',
						'constructor(customWasmUri, environmentVariables, guest)'
					],
					[
						'LuaWasm.initialize(customWasmUri, environmentVariables)',
						'LuaWasm.initialize(customWasmUri, environmentVariables, guest)'
					],
					[
						'static async initialize(customWasmFileLocation, environmentVariables)',
						'static async initialize(customWasmFileLocation, environmentVariables, guest)'
					],
					[
						'const module = await initWasmModule({',
						'const module = await initWasmModule({ wasmIdleIo: guest?.io, wasmIdleBinary: await guest?.binary,'
					],
					[
						'var a={env:oc,wasi_snapshot_preview1:oc};',
						'if(e.wasmIdleIo)e.wasmIdleIo.link(oc,()=>L);var a={env:oc,wasi_snapshot_preview1:oc};'
					],
					[
						'L=c.instance.exports;ra=L.memory;',
						'L=c.instance.exports;if(e.wasmIdleIo)e.wasmIdleResume=e.wasmIdleIo.bindResume(L.lua_resume);ra=L.memory;'
					],
					[
						'let resumeResult = this.resume(argCount);',
						'const resume = this.lua.module.wasmIdleResume ? (count) => this.lua.module.wasmIdleResume(this, count) : (count) => this.resume(count); let resumeResult = await resume(argCount);'
					],
					['resumeResult = this.resume(0);', 'resumeResult = await resume(0);']
				];
				for (const [before, after] of replacements) {
					if (source.split(before).length !== 2)
						throw new Error('Unsupported Wasmoon glue: ' + before);
					source = source.replace(before, after);
				}
				return { loader: 'js', contents: source };
			}
		);
	}
};

const rawLuaPlugin = {
	name: 'raw-lua',
	setup(esbuild) {
		esbuild.onResolve({ filter: /\.lua\?raw$/ }, (args) => ({
			path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')),
			namespace: 'raw-lua'
		}));
		esbuild.onLoad({ filter: /.*/, namespace: 'raw-lua' }, async (args) => ({
			loader: 'text',
			contents: await readFile(args.path, 'utf8')
		}));
	}
};

const emptyNodeBuiltinPlugin = {
	name: 'empty-node-builtins',
	setup(esbuild) {
		esbuild.onResolve(
			{
				filter: /^(fs|node:fs|path|node:path|child_process|node:child_process|crypto|node:crypto|url|node:url|module|node:module)$/
			},
			(args) => ({
				path: args.path,
				namespace: 'empty-node-builtin'
			})
		);
		esbuild.onLoad({ filter: /.*/, namespace: 'empty-node-builtin' }, () => ({
			loader: 'js',
			contents: `
				const empty = {};
				export default empty;
				export const readFileSync = () => undefined;
				export const existsSync = () => false;
				export const statSync = () => ({ isFile: () => false, isDirectory: () => false });
				export const pathToFileURL = (value) => String(value);
			`
		}));
	}
};

await mkdir(path.join(REPO_ROOT, 'dist'), { recursive: true });
await copyFile(
	require.resolve('wasmoon/dist/glue.wasm'),
	path.join(REPO_ROOT, 'dist', 'glue.wasm')
);
await copyFile(
	path.join(REPO_ROOT, 'src', 'vendor', 'MobDebug.LICENSE'),
	path.join(REPO_ROOT, 'dist', 'MobDebug.LICENSE')
);
await copyFile(
	path.join(REPO_ROOT, 'src', 'vendor', 'mobdebug.provenance.json'),
	path.join(REPO_ROOT, 'dist', 'mobdebug.provenance.json')
);

await build({
	entryPoints: [path.join(REPO_ROOT, 'src', 'index.ts')],
	outfile: path.join(REPO_ROOT, 'dist', 'index.js'),
	bundle: true,
	format: 'esm',
	platform: 'browser',
	target: 'es2022',
	sourcemap: false,
	minify: true,
	plugins: [wasmoonJspi, rawLuaPlugin, emptyNodeBuiltinPlugin],
	define: {
		__WASM_IDLE_LUA_WASM_SHA256: JSON.stringify(
			createHash('sha256')
				.update(await readFile(require.resolve('wasmoon/dist/glue.wasm')))
				.digest('hex')
		),
		__WASM_IDLE_LUA_PROTECTED_CALL: JSON.stringify(
			(await readFile(path.join(REPO_ROOT, 'src/protected-call.wasm'))).toString('base64')
		),
		__WASM_IDLE_LUA_READ_DISPATCHER: JSON.stringify(
			(
				await readFile(
					path.join(REPO_ROOT, '../../src/lib/playground/worker/conditional-fd-read.wasm')
				)
			).toString('base64')
		)
	},
	banner: {
		js: '/* wasm-lua browser bundle */'
	}
});
