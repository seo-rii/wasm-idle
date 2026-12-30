// Optional offline build for a development browser or dedicated Worker.
// Do not ship TypeScript with the playground's normal operator runtime.
import { build } from 'esbuild';
import { builtinModules, createRequire } from 'node:module';
import { copyFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const compiler = dirname(require.resolve('typescript/package.json'));
const dest = join(root, 'node_modules/.cache/operator-browser-writer');
await mkdir(dest, { recursive: true });
const outfile = join(dest, 'browser-host-writes.mjs');
await build({
	stdin: {
		contents: `
            import ts from 'typescript';
            import {loadBrowserWriter as load} from './packages/llvm-core/scripts/browser-host-writes.mjs';
            export function loadBrowserWriter(input, options){
                return load(input,{typescript:ts,...options});
            }
        `,
		resolveDir: root
	},
	bundle: true,
	format: 'esm',
	platform: 'browser',
	outfile,
	minify: true,
	legalComments: 'inline',
	external: builtinModules,
	banner: {
		js: '// Offline development bundle. Includes TypeScript, bundled and minified under Apache-2.0.'
	}
});
await Promise.all([
	copyFile(join(root, 'packages/llvm-core/LICENSE.txt'), join(dest, 'LICENSE.txt')),
	copyFile(join(compiler, 'LICENSE.txt'), join(dest, 'LICENSE.typescript.txt')),
	copyFile(join(compiler, 'ThirdPartyNoticeText.txt'), join(dest, 'ThirdPartyNoticeText.txt'))
]);
console.log(outfile);
