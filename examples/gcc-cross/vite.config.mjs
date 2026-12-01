import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('../../', import.meta.url));
const headers = {
	'Cross-Origin-Opener-Policy': 'same-origin',
	'Cross-Origin-Embedder-Policy': 'require-corp'
};

export default defineConfig({
	root,
	publicDir: path.join(root, 'examples/gcc-cross/public'),
	cacheDir: path.join(root, '.cache/gcc-example-vite'),
	optimizeDeps: { noDiscovery: true },
	resolve: {
		alias: [
			{
				find: /^@wasm-idle\/gcc$/,
				replacement: path.join(root, 'packages/gcc/src/index.ts')
			},
			{
				find: /^@wasm-idle\/core$/,
				replacement: path.join(root, 'packages/core/src/index.ts')
			},
			{
				find: /^@wasm-idle\/core\/runtime-asset-loader$/,
				replacement: path.join(root, 'packages/core/src/runtime-asset-loader.ts')
			},
			{
				find: /^@wasm-idle\/core\/runtime-tar$/,
				replacement: path.join(root, 'packages/core/src/runtime-tar.ts')
			}
		]
	},
	server: { host: '127.0.0.1', headers, fs: { allow: [root] } },
	preview: { host: '127.0.0.1', headers },
	build: {
		outDir: path.join(root, '.cache/gcc-example-build'),
		rollupOptions: { input: path.join(root, 'examples/gcc-cross/index.html') }
	}
});
