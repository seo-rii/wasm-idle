import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import type { Plugin } from 'vite';
import type { PrivateToolProfiles } from '../packages/lsp/src/private-profile';
import {
	singleThreadClangdSource,
	usePrivateClangdMemory
} from '../packages/lsp/src/clangd/single-thread';
import { privateNimSource, usePrivateNimMemory } from '../packages/lsp/src/nim/private';
import { NIM_LSP_PROFILE } from '../packages/lsp/src/nim/profile';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export async function preparePrivateLspProfiles(root: string) {
	const profiles: PrivateToolProfiles = {};
	const assets = new Map<string, Uint8Array>();
	const store = (path: string, logical: Uint8Array, gzip = true) => {
		const data = gzip ? gzipSync(logical, { level: 9 }) : logical;
		assets.set(path, data);
		return {
			bytes: data.byteLength,
			sha256: sha(data),
			uncompressedBytes: logical.byteLength,
			uncompressedSha256: sha(logical)
		};
	};
	for (const tool of ['clangd', 'nim'] as const) {
		const nim = tool === 'nim';
		const folder = nim ? 'wasm-nim-lsp' : 'clangd';
		const script = nim ? 'nimlsp.mjs.gz.bin' : 'clangd.js';
		const wasm = nim ? 'nimlsp.wasm.gz.bin' : 'clangd.wasm.gz';
		const path = join(root, 'static', folder);
		// SDK-only and reduced builds may not ship either language server.
		if (!existsSync(join(path, script)) || !existsSync(join(path, wasm))) continue;
		const glue = await readFile(join(path, script));
		const moduleBytes = await readFile(join(path, wasm));
		const bytes = Uint8Array.from(
			gunzipSync(moduleBytes, { maxOutputLength: 128 * 1024 * 1024 })
		);
		const originalSha256 = sha(bytes);
		let render: (jspi: boolean) => Promise<string> | string;
		if (nim) {
			if (
				sha(glue) !== NIM_LSP_PROFILE.assets['nimlsp.mjs.gz.bin'].sha256 ||
				sha(moduleBytes) !== NIM_LSP_PROFILE.assets['nimlsp.wasm.gz.bin'].sha256
			)
				throw new Error('Nim private LSP inputs differ from the pinned producer outputs');
			usePrivateNimMemory(bytes);
			const source = gunzipSync(glue).toString();
			render = (jspi) => privateNimSource(source, jspi);
		} else {
			usePrivateClangdMemory(bytes, originalSha256);
			render = (jspi) => singleThreadClangdSource(Uint8Array.from(glue), jspi);
		}
		const module = await WebAssembly.compile(bytes);
		const imports = WebAssembly.Module.imports(module);
		const memory = imports.filter((entry) => entry.kind === 'memory');
		if (
			memory.length !== 1 ||
			memory[0].module !== (nim ? 'env' : 'a') ||
			memory[0].name !== (nim ? 'memory' : 'a')
		)
			throw new Error(`Unexpected ${tool} memory import`);
		const prefix = folder + '/private/';
		profiles[tool] = {
			wasm: store(prefix + wasm, bytes),
			jspi: store(prefix + 'jspi/' + script, Buffer.from(await render(true)), nim),
			sync: store(prefix + 'sync/' + script, Buffer.from(await render(false)), nim)
		};
		assets.set(
			prefix + 'profile.json',
			Buffer.from(
				JSON.stringify({
					abi: 1,
					memory: 'private',
					originalSha256,
					imports,
					exports: WebAssembly.Module.exports(module),
					stdin: { jspi: 'JSPI', sync: nim ? 'channel' : 'Asyncify' },
					assets: profiles[tool]
				})
			)
		);
	}
	return { profiles, assets };
}

/** Build only the pinned page's variants. Do not modify the release inputs in static/. */
export function privateLspProfiles(root: string): Plugin {
	let output: Awaited<ReturnType<typeof preparePrivateLspProfiles>> | undefined;
	return {
		name: 'wasm-idle-private-lsp',
		apply: 'build',
		applyToEnvironment: (environment) => environment.name === 'client',
		async config(_, env) {
			if (env.isSsrBuild) return;
			output = await preparePrivateLspProfiles(root);
			return { define: { __WASM_IDLE_PRIVATE_LSP__: JSON.stringify(output.profiles) } };
		},
		buildStart() {
			for (const [fileName, source] of output?.assets ?? [])
				this.emitFile({ type: 'asset', fileName, source });
		}
	};
}
