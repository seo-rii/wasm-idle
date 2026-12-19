import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { gzipSync } from 'fflate';
import { format, resolveConfig } from 'prettier';
import { limitWasmMemory } from '../src/lib/playground/wasmMemory.js';
import { readTarFiles } from './sync-wasm-rescript.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const lockPath = join(root, 'scripts/wasm-rattle-assets.lock.json');
const target = join(root, 'static/wasm-rattle');
const profilePath = join(root, 'src/lib/playground/wasmRattleVersion.ts');
const lock = JSON.parse(await readFile(lockPath, 'utf8'));
const receipt = (bytes) => ({
	bytes: bytes.length,
	sha256: createHash('sha256').update(bytes).digest('hex')
});

function verify(bytes, expected, name) {
	if (!expected || expected.bytes !== bytes.length || expected.sha256 !== receipt(bytes).sha256)
		throw new Error(`Rattle ${name} receipt mismatch`);
	return bytes;
}

async function archive(source, local) {
	let bytes;
	if (local) bytes = await readFile(local);
	else {
		const response = await fetch(source.url, { signal: AbortSignal.timeout(180_000) });
		if (!response.ok) throw new Error(`Download failed: ${source.url} (${response.status})`);
		bytes = new Uint8Array(await response.arrayBuffer());
	}
	return readTarFiles(gunzipSync(verify(bytes, source, source.url)));
}

function replaceOnce(text, anchor, replacement) {
	if (text.split(anchor).length !== 2) throw new Error(`Roomette source changed: ${anchor}`);
	return text.replace(anchor, () => replacement);
}

// Extract regular files by name from a verified archive. The upstream ELF is data only.
// EROFS lets Linux page in the compiler and libraries from an immutable Blob on demand.
async function buildImage(dir, files) {
	const guest = join(dir, 'guest');
	for (const directory of ['', 'bin', 'lib']) {
		await mkdir(join(guest, directory));
		await chmod(join(guest, directory), 0o755);
	}
	const put = async (name, source, mode) => {
		const path = join(guest, name);
		await writeFile(path, files.get('rattle/' + source));
		await chmod(path, mode);
	};
	if (receipt(files.get('rattle/bin/rattle')).sha256 !== lock.rattle.compilerSha256)
		throw new Error('Unexpected Rattle compiler');
	await put('bin/rattle', 'bin/rattle', 0o755);
	for (const crate of lock.rattle.crates)
		for (const ext of ['rtc', 'rtg', 'rti', 'rts']) {
			// The release uses .rts symlinks to .rto. Only keep the name opened by rattle build.
			const name = `lib/${crate}.${ext}`;
			await put(name, ext === 'rts' ? `lib/${crate}.rto` : name, 0o644);
		}
	const disk = join(dir, 'rattle.erofs');
	execFileSync(process.env.MKFS_EROFS || 'mkfs.erofs', [
		'--quiet',
		'-T0',
		'-U3237c149-6bb7-5666-37d2-bacf51c67d8c',
		'--all-root',
		disk,
		guest
	]);
	return readFile(disk);
}

async function buildRoomette(dir, files) {
	const source = join(dir, 'roomette');
	const browser = join(source, 'browser');
	const prefix = 'roomette-' + lock.roomette.url.split('/').at(-1) + '/';
	for (const [key, bytes] of files) {
		if (!key.startsWith(prefix)) continue;
		const name = key.slice(prefix.length);
		if (!name || name.includes('..') || name.startsWith('/') || name.includes('\\'))
			throw new Error('Invalid Roomette path');
		const path = join(source, name);
		await mkdir(join(path, '..'), { recursive: true });
		await writeFile(path, bytes);
	}
	verify(await readFile(join(source, 'bundle/roomette32.wasm')), lock.kernel, 'Linux kernel');
	// Roomette's Go glue constructs two constant JavaScript functions. Bundle their unchanged
	// bodies statically so that the worker never needs permission to evaluate JS strings.
	let host = '';
	for (const [path, name, args] of [
		['browser/cpu/main.go', 'pagerJS', ['memory']],
		['internal/wasm/js.go', 'loaderJS', ['imports', 'table']]
	]) {
		const file = join(source, path);
		const go = await readFile(file, 'utf8');
		const body = go.split('const ' + name + ' = `')[1].split('`')[0];
		host += `globalThis.__roomette_${name} = function(${args.join(',')}) {${body}};\n`;
		await writeFile(
			file,
			replaceOnce(
				go,
				`js.Global().Get("Function").New(${args.map((a) => JSON.stringify(a)).join(', ')}, ${name})`,
				`js.Global().Get("__roomette_${name}")`
			)
		);
	}
	const go = (...args) =>
		execFileSync('go', args, {
			cwd: source,
			encoding: 'utf8',
			env: {
				...process.env,
				GOTOOLCHAIN: lock.roomette.go,
				GOOS: 'js',
				GOARCH: 'wasm',
				GOWORK: 'off'
			}
		}).trim();
	const goRoot = go('env', 'GOROOT');
	go(
		'build',
		'-mod=readonly',
		'-trimpath',
		'-buildvcs=false',
		'-ldflags=-s -w -buildid=',
		'-o',
		'cpu.wasm',
		'./browser/cpu'
	);
	const arch = go('list', '-mod=readonly', '-m', '-f', '{{.Dir}}', 'golang.org/x/arch');
	if (!arch) throw new Error('Roomette CPU module license path is unavailable');
	const { bytes: cpu } = await limitWasmMemory(
		new Uint8Array(await readFile(join(source, 'cpu.wasm'))),
		lock.memoryMiB.cpu * 1024 ** 2,
		{ runtimeLabel: 'Roomette' }
	);

	// One verified Worker owns both sides. Roomette's private protocol stays on a
	// MessageChannel and cannot be confused with sandbox input, output or completion.
	await writeFile(
		join(browser, 'wasm_exec.js'),
		await readFile(join(goRoot, 'lib/wasm/wasm_exec.js'))
	);
	let worker = await readFile(join(browser, 'worker.js'), 'utf8');
	worker = replaceOnce(worker, 'onmessage = async (e) => {', 'port2.onmessage = async (e) => {');
	worker = replaceOnce(worker, ', import(loader)', '');
	await writeFile(
		join(browser, 'worker.js'),
		`import "./wasm_exec.js";
${host}
const {port1, port2} = new MessageChannel();
export const guestThread = Object.assign(port1, {terminate(){port1.close(); port2.close();}});
const postMessage = port2.postMessage.bind(port2);
${worker}`
	);
	const runner = await bundle('scripts/runtime-workers/wasm-rattle-runner-worker.js', {
		alias: { roomette: browser },
		define: {
			__RATTLE_CRATES__: JSON.stringify(lock.rattle.crates),
			__RATTLE_MEMORY_MIB__: String(lock.memoryMiB.guest)
		}
	});
	const notices = new Map();
	for (const [name, base] of [
		['roomette', source],
		['go', goRoot],
		['golang.org/x/arch', arch]
	])
		notices.set(name + '/LICENSE', await readFile(join(base, 'LICENSE')));
	return { cpu, runner, notices };
}

async function bundle(entry, options) {
	const result = await build({
		absWorkingDir: root,
		entryPoints: [entry],
		bundle: true,
		format: 'esm',
		target: 'es2022',
		minify: true,
		write: false,
		metafile: true,
		tsconfigRaw: {},
		...options
	});
	if (Object.values(result.metafile.outputs).some((output) => output.imports.length))
		throw new Error('Rattle bundles must be self-contained');
	return result.outputFiles[0].contents;
}

async function buildAdapter() {
	return bundle('src/lib/playground/rattle.ts', {
		alias: { '@wasm-idle/core': join(root, 'packages/core/src'), $lib: join(root, 'src/lib') },
		plugins: [
			{
				name: 'rattle-standalone',
				setup(builder) {
					builder.onResolve({ filter: /\?raw$/ }, ({ path, resolveDir }) => ({
						path: resolve(resolveDir, path.slice(0, -4)),
						namespace: 'raw'
					}));
					builder.onLoad({ filter: /.*/, namespace: 'raw' }, async ({ path }) => ({
						contents: await readFile(path, 'utf8'),
						loader: 'text'
					}));
				}
			}
		]
	});
}

async function buildAssets(dir, sourceTarball) {
	const files = await archive(lock.rattle, sourceTarball);
	const disk = await buildImage(dir, files);
	const { cpu, runner, notices } = await buildRoomette(
		dir,
		await archive(lock.roomette, process.env.ROOMETTE_TARBALL)
	);
	notices.set('wasm-idle/LICENSE', await readFile(join(root, 'LICENSE')));
	for (const [name, bytes] of files)
		if (name === 'rattle/LICENSE' || name.startsWith('rattle/notices/'))
			notices.set(name, bytes);
	const license = Buffer.concat(
		[...notices].flatMap(([name, bytes]) => [Buffer.from(`\n=== ${name} ===\n\n`), bytes])
	);
	const assets = {};
	const output = new Map([
		['runner-worker.js', runner],
		['NOTICE.txt.gz', gzipSync(license, { mtime: 0, level: 9 })]
	]);
	const encode = (key, bytes) => {
		const path = key + '.gz.bin';
		const compressed = gzipSync(bytes, { mtime: 0, level: 9 });
		assets[key] = { ...receipt(bytes), path, compressed: receipt(compressed) };
		output.set(path, compressed);
	};
	encode('cpu.wasm', cpu);
	const size = 32 * 1024 ** 2;
	for (let start = 0; start < disk.length; start += size)
		encode('rattle.erofs.' + start / size, disk.subarray(start, start + size));
	return { output, assets };
}

export async function syncWasmRattleAssets({
	sourceTarball = process.env.RATTLE_TARBALL,
	targetDir = target
} = {}) {
	const record = process.argv.includes('--record');
	const adapterOnly = process.argv.includes('--adapter-only');
	const check = process.argv.includes('--check');
	if (check && record) throw new Error('Choose --check or --record');
	if (!check) await mkdir(targetDir, { recursive: true });
	const install = async (name, bytes) => {
		if (record) lock.storage[name] = receipt(bytes);
		else verify(bytes, lock.storage[name], name);
		const path = join(targetDir, name);
		if (check) verify(await readFile(path), lock.storage[name], name);
		else await writeFile(path, bytes);
	};
	if (!adapterOnly) {
		const dir = await mkdtemp(join(tmpdir(), 'wasm-idle-rattle-'));
		try {
			const { assets, output } = await buildAssets(dir, sourceTarball);
			if (record) {
				lock.assets = assets;
				lock.storage = {};
			} else if (JSON.stringify(lock.assets) !== JSON.stringify(assets))
				throw new Error('Rattle payload mismatch');
			for (const [name, bytes] of output) await install(name, bytes);
		} finally {
			await rm(dir, { recursive: true });
		}
	}
	const profile = {
		profileId: lock.profileId,
		version: lock.rattle.sourceRevision,
		memoryMiB: lock.memoryMiB,
		kernel: lock.kernel,
		assets: lock.assets,
		workerReceipt: lock.storage['runner-worker.js']
	};
	const version = await format(
		`// Generated by sync:wasm-rattle.\nexport const WASM_RATTLE_PROFILE = ${JSON.stringify(profile)} as const;\n`,
		{ ...(await resolveConfig(profilePath)), parser: 'typescript' }
	);
	if (check) {
		if ((await readFile(profilePath, 'utf8')) !== version)
			throw new Error('Stale Rattle profile');
	} else await writeFile(profilePath, version);
	await install('sandbox.mjs', await buildAdapter());
	if (record)
		await writeFile(
			lockPath,
			await format(JSON.stringify(lock), {
				...(await resolveConfig(lockPath)),
				parser: 'json'
			})
		);
	return { targetDir };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await syncWasmRattleAssets();
