import { fileURLToPath } from 'node:url';

/** Bundle the stdin adapter into a verified standalone worker. @param {string} source */
export async function withStaticWasiStdin(source, byteImports = false) {
	const { build } = await import('esbuild');
	const name = byteImports ? 'createStaticByteStdin' : 'createStaticWasiStdin';
	const { outputFiles } = await build({
		stdin: {
			contents: `import { ${name} } from './runtime-workers/jspi-wasi-stdin.ts'; self.${name} = ${name};`,
			resolveDir: fileURLToPath(new URL('./', import.meta.url))
		},
		bundle: true,
		write: false,
		platform: 'browser',
		format: 'iife',
		target: 'es2022',
		minify: true,
		legalComments: 'none'
	});
	return outputFiles[0].text + '\n' + source;
}
