import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';
import { minify } from 'terser';

const source = fileURLToPath(
	new URL('../packages/core/src/runtime-asset-lock.generated.ts', import.meta.url)
);
const output = fileURLToPath(
	new URL('../packages/core/dist/runtime-asset-lock.generated.js', import.meta.url)
);

/** Compile the release receipt table from its canonical TypeScript source. */
export async function compileRuntimeAssetLockModule(outfile = output) {
	const name = path.basename(outfile);
	const compiled = await transform(await readFile(source, 'utf8'), {
		loader: 'ts',
		format: 'esm',
		target: 'es2022',
		sourcefile: path.relative(path.dirname(outfile), source),
		sourcemap: 'external',
		sourcesContent: false
	});
	// Whitespace can be dropped, but bundlers need the pure initializer annotation.
	const compact = await minify(compiled.code, {
		module: true,
		compress: false,
		mangle: false,
		format: { preserve_annotations: true },
		sourceMap: { content: compiled.map, filename: name, url: `${name}.map` }
	});
	await mkdir(path.dirname(outfile), { recursive: true });
	await Promise.all([
		writeFile(outfile, compact.code),
		writeFile(`${outfile}.map`, compact.map)
	]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	await compileRuntimeAssetLockModule();
}
