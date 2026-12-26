// Build a local, offline example from the pinned producer and in-tree Pyodide assets.
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { unzipSync } from 'fflate';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'dist');
const producer = resolve(process.argv[2] || '../wasm-llvm/artifacts/clang-browser');
const assets = resolve(here, '../../static');
const hashes = {
	clang: '32a750f8966d0bd356e1b39bc91d3b2722166fcc1f31f7c842d6db34f99f609e',
	lld: 'f8729099758f12ac62f27d9df4af24d2fdd7887d78c0a92a241c9bd765445eb8',
	memfs: '57b8cb610d22a8229cfb71fa67c1ba1bd8a552b8c32375d105e2ef1ca4a78a05',
	'sysroot.tar': '475b96511affd89fcf1bf4aa07c3d21609920c3facd4110a1079465217733c43'
};

await mkdir(join(out, 'bin'), { recursive: true });
await mkdir(join(out, 'python'), { recursive: true });
for (const [name, hash] of Object.entries(hashes)) {
	const archive = await readFile(join(producer, name + '.zip'));
	if (createHash('sha256').update(archive).digest('hex') !== hash)
		throw new Error('Unrecognized ' + name + '.zip. See README for the producer revision.');
	const data = unzipSync(archive)[name];
	const target = name.endsWith('.tar') ? name + '.gz' : name + '.wasm.gz';
	await writeFile(join(out, 'bin', target), gzipSync(data, { level: 1 }));
}
// The complete producer sysroot includes the long-double library.
const manifest = JSON.parse(await readFile(join(assets, 'clang/runtime-manifest.v1.json'), 'utf8'));
delete manifest.compiler.sysroot.printscanLongDouble;
await writeFile(join(out, 'runtime-manifest.v1.json'), JSON.stringify(manifest));
for (const file of [
	'pyodide.mjs',
	'pyodide.asm.mjs.gz',
	'pyodide.asm.wasm.gz',
	'pyodide-lock.json',
	'python_stdlib.zip'
]) {
	const data = await readFile(join(assets, 'pyodide', file));
	await writeFile(
		join(out, 'python', file.replace(/\.gz$/, '')),
		file.endsWith('.gz') ? gunzipSync(data) : data
	);
}
for (const file of ['index.html', 'page.js', 'record.py', 'smoke.html', 'smoke.js'])
	await copyFile(join(here, file), join(out, file));

await build({
	entryPoints: [join(here, 'worker.js')],
	format: 'esm',
	bundle: true,
	platform: 'browser',
	tsconfigRaw: {},
	outfile: join(out, 'worker.js'),
	external: ['./python/pyodide.mjs']
});
console.log('Serve the contents of ' + out + ' on localhost.');
