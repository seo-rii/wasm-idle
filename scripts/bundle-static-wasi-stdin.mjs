import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

/** Share the WASI input adapter with verified standalone workers served as single scripts. */
export async function withStaticWasiStdin(source) {
	const { outputFiles } = await build({
		stdin: {
			contents:
				"import { createStaticWasiStdin } from './runtime-workers/jspi-wasi-stdin.ts'; self.createStaticWasiStdin = createStaticWasiStdin;",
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
