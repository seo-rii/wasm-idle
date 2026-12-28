// Builds the Blood compiler for WASI together with its sealed standard library and proof cache.
// See README.md for the requirements and the output layout.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Directory, File } from '@bjorn3/browser_wasi_shim';
import { emitIrArgs, runBlood } from '../../scripts/runtime-workers/blood-toolchain.js';

const recipe = fileURLToPath(new URL('./', import.meta.url));
// Blood refuses a build cache inside a Git checkout, so the default is in the home directory.
const cache = resolve(
	process.env.WASM_IDLE_BLOOD_CACHE || join(homedir(), '.cache/wasm-idle-blood')
);
const lock = JSON.parse(await readFile(join(recipe, 'inputs.lock.json'), 'utf8'));
const seed = {
	'package.blood':
		'Package {\n    name: "submission"\n    version: "0.1.0"\n    entry: "main"\n}\n',
	'main.blood': 'pub fn main() {}\n'
};

function run(command, args, options) {
	console.log(`$ ${command} ${args.join(' ')}`);
	execFileSync(command, args, { stdio: 'inherit', ...options });
}

async function download({ url, bytes, sha256 }) {
	const path = join(cache, 'downloads', sha256);
	if (!existsSync(path)) {
		console.log(`Downloading ${url}`);
		const response = await fetch(url);
		if (!response.ok) throw new Error(`Download failed: ${url} (${response.status})`);
		await mkdir(dirname(path), { recursive: true });
		await writeFile(`${path}.partial`, new Uint8Array(await response.arrayBuffer()));
		await rename(`${path}.partial`, path);
	}
	const content = await readFile(path);
	if (content.length !== bytes || createHash('sha256').update(content).digest('hex') !== sha256)
		throw new Error(`Receipt mismatch: ${url}`);
	return path;
}

async function extract(archive, name, ...options) {
	const target = join(cache, name);
	await rm(target, { recursive: true, force: true });
	await mkdir(target, { recursive: true });
	run('tar', ['-xzf', archive, '-C', target, '--no-same-owner', ...options]);
	return target;
}

async function readTree(path) {
	const entries = await readdir(path, { withFileTypes: true });
	return new Directory(
		await Promise.all(
			entries
				.filter((entry) => entry.isDirectory() || entry.isFile())
				.map(async (entry) => {
					const child = join(path, entry.name);
					return [
						entry.name,
						entry.isDirectory()
							? await readTree(child)
							: new File(await readFile(child))
					];
				})
		)
	);
}

async function writeTree(path, directory) {
	await mkdir(path, { recursive: true });
	for (const [name, entry] of directory.contents)
		if (entry instanceof Directory) await writeTree(join(path, name), entry);
		else await writeFile(join(path, name), entry.data);
}

function requireLlvm() {
	for (const tool of ['clang-18', 'wasm-ld-18', 'llvm-dis-18', 'llvm-as-18', 'llvm-nm-18']) {
		const version = execFileSync(tool, ['--version'], { encoding: 'utf8' });
		if (!version.includes(lock.llvm)) throw new Error(`${tool} ${lock.llvm} is required`);
	}
}

/** Compile Blood's own compiler with the official Linux release. */
async function buildCompiler(sourceArchive, releaseArchive) {
	const release = await extract(releaseArchive, 'release');
	const source = await extract(sourceArchive, 'patched', '--strip-components=1');
	run('patch', ['-p1', '-i', join(recipe, 'browser.patch')], { cwd: source });
	const files = join(cache, 'wasi-files.o');
	run('clang-18', [
		'--target=wasm32-wasip1',
		'-O2',
		'-mbulk-memory',
		'-nostdlib',
		'-ffreestanding',
		'-Wall',
		'-Werror',
		'-Wno-incompatible-library-redeclaration',
		'-c',
		join(recipe, 'wasi-files.c'),
		'-o',
		files
	]);
	const output = join(cache, 'blood.wasm');
	const home = join(cache, 'home');
	await mkdir(home, { recursive: true });
	run(
		join(release, 'blood'),
		['build', 'blood.drive.main', '--release', '--target', 'wasm32-wasip1', '-o', output],
		{
			cwd: source,
			env: {
				PATH: process.env.PATH,
				HOME: home,
				BLOOD_CACHE_DIR: join(home, 'cache'),
				BLOOD_TOOLCHAIN: 'local',
				BLOOD_WASM_LD: join(recipe, 'wasm-ld.mjs'),
				BLOOD_WASI_FILES: files
			}
		}
	);
	return output;
}

async function blood(module, args, root, cwd, expectedExitCode = 0) {
	const start = Date.now();
	const { exitCode, output } = await runBlood(module, args, root, cwd);
	console.log(
		`blood ${args.join(' ')}: ${((Date.now() - start) / 1000).toFixed(1)} s\n${output}`
	);
	if (exitCode !== expectedExitCode) throw new Error(`Blood exited with status ${exitCode}`);
	return output;
}

requireLlvm();
const [sourceArchive, releaseArchive] = await Promise.all([
	download(lock.source),
	download(lock.release)
]);
const compiler = await readFile(await buildCompiler(sourceArchive, releaseArchive));
const module = await WebAssembly.compile(compiler);

// Seal the unmodified library: user programs get upstream's std, not the compiler's file support.
const source = await extract(sourceArchive, 'source', '--strip-components=1');
const store = new Directory([]);
await blood(
	module,
	['build', '--std-store', '/std-store'],
	{ src: await readTree(source), 'std-store': store, cache: new Directory([]) },
	'/src'
);
const generations = store.contents.get('k2-std').contents;
if (generations.size !== 1) throw new Error('Expected one sealed library');
// std.pack is only read to describe errors.
const generationFiles = ['backing.pack', 'std.names', 'std.pack', 'std.sources', 'genesis.k2'];
for (const generation of generations.values())
	for (const name of [...generation.contents.keys()])
		if (!generationFiles.includes(name)) generation.contents.delete(name);
for (const name of [...store.contents.keys()])
	if (!['k2-std', 'sysroot.k2'].includes(name)) store.contents.delete(name);

// The first compilation checks and lowers the whole library, whatever the program uses. Shipping
// that result turns a minute and 1.3 GB of memory into seconds and 170 MB.
const createWork = (files) =>
	new Directory(
		Object.entries(files).map(([name, text]) => [
			name,
			new File(new TextEncoder().encode(text))
		])
	);
const compile = async (proofs) => {
	const work = createWork(seed);
	await blood(module, emitIrArgs, { 'std-store': store, cache: proofs, work }, '/work');
	return [...work.contents.get('out').contents]
		.filter(([name]) => name.endsWith('.ll'))
		.map(([name, file]) => name + createHash('sha256').update(file.data).digest('hex'))
		.sort()
		.join('\n');
};
const proofs = new Directory([]);
const cold = await compile(proofs);
for (const name of [...proofs.contents.keys()]) if (name !== 'k2-std') proofs.contents.delete(name);
if ((await compile(proofs)) !== cold) throw new Error('The proof cache changed the output');

const faulty = createWork({ ...seed, 'main.blood': 'pub fn main() -> u8 {\n    missing\n}\n' });
const root = { 'std-store': store, cache: proofs, work: faulty };
const diagnostics = await blood(module, emitIrArgs, root, '/work', 1);
if (!diagnostics.includes('rejected unbound_name: missing (main.blood) at main.blood:2:5'))
	throw new Error('The shipped library cannot describe an error');

const output = join(cache, 'browser');
await rm(output, { recursive: true, force: true });
await writeTree(
	output,
	new Directory([
		['std-store', store],
		['cache', proofs]
	])
);
await writeFile(join(output, 'blood.wasm'), compiler);
const notices = join(output, 'licenses');
await mkdir(notices);
for (const name of ['LICENSE', 'THIRD-PARTY-NOTICES.md', 'UNICODE-LICENSE.txt'])
	await writeFile(join(notices, name), await readFile(join(source, name)));
console.log(`Wrote ${output}`);
