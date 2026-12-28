import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { gzipSync } from 'fflate';
import { format, resolveConfig } from 'prettier';

const root = fileURLToPath(new URL('../', import.meta.url));
const lockPath = join(root, 'scripts/wasm-blood-assets.lock.json');
const profilePath = join(root, 'src/lib/playground/wasmBloodVersion.ts');
const target = join(root, 'static/wasm-blood');
const chunkBytes = 32 * 1024 ** 2;
const worker = 'runner-worker.js';
const receipt = (bytes) => ({
	bytes: bytes.length,
	sha256: createHash('sha256').update(bytes).digest('hex')
});

function verify(bytes, expected, name) {
	const actual = receipt(bytes);
	if (expected?.bytes !== actual.bytes || expected.sha256 !== actual.sha256)
		throw new Error(`Blood ${name} receipt mismatch`);
}

async function listFiles(directory) {
	const entries = await readdir(directory, { recursive: true, withFileTypes: true });
	return entries
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1))
		.sort();
}

/** Pack the output of producers/wasm-blood into independently verified gzip deliveries. */
async function packToolchain(sourceDir) {
	const output = new Map();
	const assets = {};
	const encode = (key, bytes) => {
		const path = `${key}.gz.bin`;
		const compressed = gzipSync(bytes, { mtime: 0, level: 9 });
		assets[key] = { ...receipt(bytes), path, compressed: receipt(compressed) };
		output.set(path, compressed);
	};
	encode('blood.wasm', await readFile(join(sourceDir, 'blood.wasm')));

	const files = (await listFiles(sourceDir)).filter((path) =>
		/^(?:cache|std-store)\//u.test(path)
	);
	const contents = await Promise.all(files.map((path) => readFile(join(sourceDir, path))));
	const image = Buffer.concat(contents);
	for (let start = 0; start < image.length; start += chunkBytes)
		encode(`library.${start / chunkBytes}`, image.subarray(start, start + chunkBytes));

	const shim = createRequire(import.meta.url).resolve('@bjorn3/browser_wasi_shim');
	const notices = [
		['wasm-idle/LICENSE', join(root, 'LICENSE')],
		...['LICENSE-APACHE', 'LICENSE-MIT'].map((name) => [
			`@bjorn3/browser_wasi_shim/${name}`,
			join(dirname(shim), '..', name)
		]),
		...['LICENSE', 'THIRD-PARTY-NOTICES.md', 'UNICODE-LICENSE.txt'].map((name) => [
			`blood/${name}`,
			join(sourceDir, 'licenses', name)
		])
	];
	let text = '';
	for (const [name, path] of notices)
		text += `\n=== ${name} ===\n\n${await readFile(path, 'utf8')}`;
	output.set('NOTICE.txt.gz', gzipSync(Buffer.from(text), { mtime: 0, level: 9 }));
	return { assets, output, library: files.map((path, i) => [path, contents[i].length]) };
}

async function bundleWorker(library) {
	const result = await build({
		absWorkingDir: root,
		entryPoints: [`scripts/runtime-workers/wasm-blood-${worker}`],
		bundle: true,
		format: 'esm',
		target: 'es2022',
		minify: true,
		write: false,
		metafile: true,
		tsconfigRaw: {},
		alias: {
			'@wasm-idle/core': join(root, 'packages/core/src'),
			'@wasm-idle/llvm-core/clang': join(
				root,
				'packages/llvm-core/runtime/clang/src/browser-execution.ts'
			)
		},
		define: { __WASM_IDLE_BLOOD_ASSET_LOCK__: JSON.stringify(library) }
	});
	if (Object.values(result.metafile.outputs).some((output) => output.imports.length))
		throw new Error('The Blood worker must be self-contained');
	return result.outputFiles[0].contents;
}

/**
 * `--record` accepts new producer output, `--check` writes nothing, and `--worker-only` leaves the
 * toolchain deliveries alone, so it works without producers/wasm-blood.
 */
export async function syncWasmBloodAssets({
	sourceDir = process.env.BLOOD_BROWSER_DIR || join(homedir(), '.cache/wasm-idle-blood/browser'),
	targetDir = target
} = {}) {
	const [record, check, workerOnly] = ['--record', '--check', '--worker-only'].map((option) =>
		process.argv.includes(option)
	);
	if (check && record) throw new Error('Choose --check or --record');
	const lock = JSON.parse(await readFile(lockPath, 'utf8'));
	const output = new Map();
	if (!workerOnly) {
		const packed = await packToolchain(sourceDir);
		if (record) {
			lock.library = packed.library;
			lock.assets = packed.assets;
			lock.storage = {};
		} else if (
			JSON.stringify([lock.library, lock.assets]) !==
			JSON.stringify([packed.library, packed.assets])
		)
			throw new Error('Blood toolchain receipt mismatch');
		for (const entry of packed.output) output.set(...entry);
	}
	output.set(worker, await bundleWorker(lock.library));
	for (const [name, bytes] of output)
		if (record) lock.storage[name] = receipt(bytes);
		else verify(bytes, lock.storage[name], name);

	const inputs = JSON.parse(
		await readFile(join(root, 'producers/wasm-blood/inputs.lock.json'), 'utf8')
	);
	const profile = {
		profileId: `blood-${inputs.version}-wasi`,
		version: inputs.version,
		assets: lock.assets,
		workerReceipt: lock.storage[worker]
	};
	const version = await format(
		`// Generated by sync:wasm-blood.\nexport const WASM_BLOOD_PROFILE = ${JSON.stringify(profile)} as const;\n`,
		{ ...(await resolveConfig(profilePath)), parser: 'typescript' }
	);
	if (check) {
		for (const name of Object.keys(lock.storage))
			verify(await readFile(join(targetDir, name)), lock.storage[name], name);
		if ((await readFile(profilePath, 'utf8')) !== version)
			throw new Error('Stale Blood profile');
		return { targetDir };
	}
	await mkdir(targetDir, { recursive: true });
	for (const [name, bytes] of output) await writeFile(join(targetDir, name), bytes);
	await writeFile(profilePath, version);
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

if (process.argv[1] === fileURLToPath(import.meta.url)) await syncWasmBloodAssets();
