// @vitest-environment node
import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { describe, it, expect } from 'vitest';
import {
	deriveMiniZincLoader,
	removeLegacyMiniZincLoader,
	syncWasmMiniZincAssets
} from '../../scripts/sync-wasm-minizinc.mjs';
import { WASM_MINIZINC_PROFILE as profile } from './playground/wasmMiniZincVersion';

const lockUrl = new URL('../../scripts/wasm-minizinc-assets.lock.json', import.meta.url);
const loaderUrl = new URL('../../static/wasm-minizinc/minizinc.mjs.gz.bin', import.meta.url);

describe('MiniZinc pinned sync', () => {
	it('retires only the unchanged uncompressed loader from an older sync', async () => {
		const dir = await mkdtemp(path.join(tmpdir(), 'minizinc-sync-'));
		const file = path.join(dir, 'minizinc.mjs');
		const loader = gunzipSync(await readFile(loaderUrl));
		try {
			await writeFile(file, loader);
			await removeLegacyMiniZincLoader(dir, loader);
			await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
			await removeLegacyMiniZincLoader(dir, loader);

			const edited = Buffer.from(loader);
			edited[0] ^= 1;
			await writeFile(file, edited);
			await removeLegacyMiniZincLoader(dir, loader);
			expect((await readFile(file)).equals(edited)).toBe(true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('preserves a directory or symlink at the old loader path', async () => {
		const dir = await mkdtemp(path.join(tmpdir(), 'minizinc-sync-'));
		const file = path.join(dir, 'minizinc.mjs');
		const loader = gunzipSync(await readFile(loaderUrl));
		try {
			await mkdir(file);
			const data = path.join(file, 'notes.txt');
			await writeFile(data, 'keep');
			await removeLegacyMiniZincLoader(dir, loader);
			expect(await readFile(data, 'utf8')).toBe('keep');

			await rm(file, { recursive: true });
			const target = path.join(dir, 'local.mjs');
			await writeFile(target, loader);
			await symlink(target, file);
			await removeLegacyMiniZincLoader(dir, loader);
			expect(await readlink(file)).toBe(target);
			expect((await readFile(target)).equals(loader)).toBe(true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('rejects a changed npm tarball before publishing any executable', async () => {
		const dir = await mkdtemp(path.join(tmpdir(), 'minizinc-sync-'));
		try {
			const file = path.join(dir, 'minizinc.mjs');
			const loader = gunzipSync(await readFile(loaderUrl));
			await writeFile(file, loader);
			await expect(
				syncWasmMiniZincAssets({
					targetDir: dir,
					versionModulePath: path.join(dir, 'version.ts'),
					fetchImpl: async () => new Response('changed')
				})
			).rejects.toThrow(/tarball receipt mismatch/);
			const tarball = path.join(dir, 'minizinc.tgz');
			await writeFile(tarball, 'changed');
			await expect(
				syncWasmMiniZincAssets({
					sourceTarball: tarball,
					targetDir: dir,
					versionModulePath: path.join(dir, 'version.ts')
				})
			).rejects.toThrow(/tarball receipt mismatch/);
			await expect(readFile(path.join(dir, 'minizinc.mjs.gz.bin'))).rejects.toMatchObject({
				code: 'ENOENT'
			});
			expect((await readFile(file)).equals(loader)).toBe(true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('removes only the upstream postMessage bridge from the loader', () => {
		const loader = (bridge: string) =>
			Buffer.from(
				'!function(){"use strict";var t=1,i=e(t);' +
					bridge +
					'async e=>{postMessage(e)})}();\n'
			);
		expect(
			deriveMiniZincLoader(loader('let s=null;addEventListener("message",')).toString()
		).toBe(
			'const createMiniZincModule=function(){"use strict";var t=1,i=e(t);return i}();\nexport default createMiniZincModule;\n'
		);
		expect(() => deriveMiniZincLoader(loader('self.onmessage=('))).toThrow(/layout changed/);
		expect(() =>
			deriveMiniZincLoader(
				loader(
					'let s=null;addEventListener("message",let s=null;addEventListener("message",'
				)
			)
		).toThrow(/layout changed/);
	});

	it('keeps the generated profile and worker receipt coherent with the reviewed sources', async () => {
		const lock = JSON.parse(await readFile(lockUrl, 'utf8'));
		const { workerReceipt, ...generated } = profile;
		expect(generated).toEqual(lock);
		const source = await readFile(
			new URL(
				'../../scripts/runtime-workers/wasm-minizinc-runner-worker.js',
				import.meta.url
			),
			'utf8'
		);
		const worker = Buffer.from(
			source.replace(
				'__WASM_IDLE_MINIZINC_ASSET_LOCK__',
				JSON.stringify({ assets: lock.assets })
			)
		);
		expect(createHash('sha256').update(worker).digest('hex')).toBe(workerReceipt.sha256);
		expect(worker.length).toBe(workerReceipt.bytes);
		for (const [name, receipt] of Object.entries(
			lock.notices as Record<string, { bytes: number; sha256: string }>
		)) {
			const bytes = await readFile(
				new URL(`../../runtimes/wasm-minizinc/${name}`, import.meta.url)
			);
			expect({
				bytes: bytes.length,
				sha256: createHash('sha256').update(bytes).digest('hex')
			}).toEqual(receipt);
		}
	});
});
