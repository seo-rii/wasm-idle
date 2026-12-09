import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, link, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { haskellPackageTreeReceipt, patchHaskellDyldSource } from '../sync-wasm-haskell.mjs';

// GHC 56abdcf4b1134ff1017a6d6248c0d72a2cf1ed5e, utils/jsffi.
const sourceDigests = {
	'dyld.mjs': '8b19edade7351b5662cd3e94613f50ff1b1a873d795fca40118c7c982f9e0d56',
	'post-link.mjs': '51ac4bc2018002fdd482cede7aae7321f57d5edc02542faad8c7beedc6d321e2',
	'prelude.mjs': '23b7b0432a3b9ff0b96212faa8af3060129b6478e00eadd2f4a9200f6753a32d'
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const [sourceDir, shimDir, output] = process.argv.slice(2);
if (process.argv.length !== 5) {
	throw Error(
		'Usage: node scripts/haskell-candidate/build-loader.mjs GHC_JSFFI_DIR SHIM_PACKAGE_DIR NEW_LOADER_FILE'
	);
}

const scratch = await mkdtemp(path.join(tmpdir(), 'wasm-idle-ghc-candidate-'));
try {
	// Snapshot before verifying so the bundled modules are the bytes we checked.
	const shim = path.join(scratch, 'shim');
	await cp(await realpath(shimDir), shim, { recursive: true });
	const receipt = await haskellPackageTreeReceipt(shim);
	assert.equal(
		receipt.treeSha256,
		'4454a5e0d68941440b947fdb705f8aa8fca789c5a3d040902bfe2cda8ffde248',
		'Unexpected browser_wasi_shim 0.4.2 source tree'
	);

	for (const [name, digest] of Object.entries(sourceDigests)) {
		const bytes = await readFile(path.join(sourceDir, name));
		assert.equal(sha256(bytes), digest, 'Unexpected candidate GHC source: ' + name);
		let source = bytes.toString('utf8');
		if (name === 'dyld.mjs') {
			source = patchHaskellDyldSource(source).replace(
				'./browser_wasi_shim/index.js',
				'./shim/dist/index.js'
			);
			// GHC locates each package's extra C libraries before trying DyLD's system resolver.
			const emptyEnv = 'new wasi.WASI(\n        args,\n        [],';
			assert.equal(source.split(emptyEnv).length, 2, 'Missing browser WASI environment');
			source = source.replace(
				emptyEnv,
				'new wasi.WASI(\n        args,\n        ["LIBRARY_PATH=/tmp/clib"],'
			);
		}
		await writeFile(path.join(scratch, name), source);
	}

	const nodeImports = ['node:fs/promises', 'node:module', 'node:path', 'node:util'];
	const bundled = await build({
		absWorkingDir: scratch,
		entryPoints: ['dyld.mjs'],
		outfile: 'loader.mjs',
		bundle: true,
		write: false,
		metafile: true,
		format: 'esm',
		platform: 'neutral',
		target: 'es2022',
		external: nodeImports,
		define: { 'import.meta.filename': JSON.stringify('dyld.mjs') }
	});
	const info = bundled.metafile.outputs['loader.mjs'];
	assert.deepEqual(info.exports.slice().sort(), [
		'DyLDBrowserHost',
		'DyLDHost',
		'DyLDRPC',
		'main'
	]);
	assert.deepEqual([...new Set(info.imports.map((i) => i.path))].sort(), nodeImports);
	const shimFiles = ['debug', 'fd', 'fs_mem', 'fs_opfs', 'index', 'strace', 'wasi', 'wasi_defs'];
	assert.deepEqual(
		Object.keys(info.inputs).sort(),
		[
			...Object.keys(sourceDigests),
			...shimFiles.map((file) => 'shim/dist/' + file + '.js')
		].sort()
	);
	const bytes = bundled.outputFiles[0].contents;

	// Publish only a new file, after all checks finish and its bytes are complete.
	const staging = await mkdtemp(path.join(path.dirname(path.resolve(output)), '.ghc-loader-'));
	try {
		const ready = path.join(staging, 'dyld.mjs');
		await writeFile(ready, bytes);
		await link(ready, output);
	} finally {
		await rm(staging, { recursive: true, force: true });
	}
	console.log(sha256(bytes), output);
} finally {
	await rm(scratch, { recursive: true, force: true });
}
