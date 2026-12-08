// @vitest-environment node

import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
	compressStaticRuntimeAssets,
	STATIC_RUNTIME_MIN_COMPRESS_BYTES
} from '../../scripts/compress-static-runtime-assets.mjs';

const tempDirs: string[] = [];

async function makeTempDir() {
	const dir = await mkdtemp(path.join(os.tmpdir(), 'wasm-idle-compress-assets-'));
	tempDirs.push(dir);
	return dir;
}

async function writeAsset(baseDir: string, relativePath: string, bytes: Uint8Array) {
	const targetPath = path.join(baseDir, relativePath);
	await mkdir(path.dirname(targetPath), { recursive: true });
	await writeFile(targetPath, bytes);
	return targetPath;
}

function repeatedBytes(size: number, value: number) {
	return Uint8Array.from({ length: size }, () => value);
}

function deterministicNoise(size: number) {
	const bytes = new Uint8Array(size);
	let state = 0x12345678;
	for (let index = 0; index < bytes.byteLength; index += 1) {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		bytes[index] = state & 0xff;
	}
	return bytes;
}

describe('compressStaticRuntimeAssets', () => {
	afterEach(async () => {
		await Promise.all(
			tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
		);
	});

	it('compresses large Swift compiler wasm assets and leaves precompressed SDK archives', async () => {
		const rootDir = await makeTempDir();
		await writeAsset(rootDir, 'wasm-swift/swiftc.wasm', repeatedBytes(1_000_001, 0));
		await writeAsset(rootDir, 'wasm-swift/swiftpm.wasm', repeatedBytes(1_000_001, 1));
		await writeAsset(rootDir, 'wasm-swift/sdk.tar.gz', repeatedBytes(1_000_001, 2));
		await writeAsset(rootDir, 'wasm-j/jamalgam.wasm.gz.bin', repeatedBytes(1_000_001, 4));
		await writeAsset(rootDir, 'not-a-runtime/tool.wasm', repeatedBytes(1_000_001, 3));

		const result = await compressStaticRuntimeAssets({ rootDir });

		expect(
			result.compressed.map((entry) => path.relative(rootDir, entry.originalPath)).sort()
		).toEqual([
			path.join('wasm-swift', 'swiftc.wasm'),
			path.join('wasm-swift', 'swiftpm.wasm')
		]);
		await expect(stat(path.join(rootDir, 'wasm-swift', 'swiftc.wasm'))).rejects.toThrow();
		await expect(stat(path.join(rootDir, 'wasm-swift', 'swiftpm.wasm'))).rejects.toThrow();
		await expect(stat(path.join(rootDir, 'wasm-swift', 'sdk.tar.gz'))).resolves.toMatchObject({
			size: 1_000_001
		});
		await expect(
			stat(path.join(rootDir, 'wasm-j', 'jamalgam.wasm.gz.bin'))
		).resolves.toMatchObject({ size: 1_000_001 });
		await expect(stat(path.join(rootDir, 'not-a-runtime', 'tool.wasm'))).resolves.toMatchObject(
			{
				size: 1_000_001
			}
		);

		expect(
			Array.from(
				gunzipSync(
					await readFile(path.join(rootDir, 'wasm-swift', 'swiftc.wasm.gz'))
				).subarray(0, 4)
			)
		).toEqual([0, 0, 0, 0]);
		const manifest = JSON.parse(
			await readFile(path.join(rootDir, 'compressed-runtime-assets.v1.json'), 'utf8')
		) as { assets: string[]; sizes: Record<string, number> };
		expect(manifest.assets).toContain('wasm-swift/swiftc.wasm');
		expect(manifest.assets).toContain('wasm-swift/swiftpm.wasm');
		expect(manifest.assets).not.toContain('wasm-swift/sdk.tar.gz');
		expect(manifest.assets).not.toContain('wasm-j/jamalgam.wasm.gz.bin');
		expect(manifest.assets).not.toContain('not-a-runtime/tool.wasm');
		expect(manifest.sizes['wasm-swift/swiftc.wasm']).toBe(1_000_001);
		expect(manifest.sizes['wasm-swift/swiftpm.wasm']).toBe(1_000_001);
	});

	it('preserves TinyGo executable identity URLs and removes stale compression entries', async () => {
		const rootDir = await makeTempDir();
		const graphPaths = [
			'wasm-tinygo/upstream.js',
			'wasm-tinygo/assets/upstream-compile-worker-Dat9LBTc.js',
			'wasm-tinygo/assets/upstream-compile-worker-nextHash.js'
		];
		const bytes = repeatedBytes(STATIC_RUNTIME_MIN_COMPRESS_BYTES + 1, 7);
		for (const graphPath of graphPaths) {
			await writeAsset(rootDir, graphPath, bytes);
			await writeAsset(rootDir, `${graphPath}.gz`, gzipSync(bytes));
		}
		await writeAsset(rootDir, 'wasm-tinygo/tools/upstream/tinygo-compiler.wasm', bytes);
		await writeAsset(
			rootDir,
			'compressed-runtime-assets.v1.json',
			new TextEncoder().encode(
				JSON.stringify({
					assets: graphPaths,
					sizes: Object.fromEntries(
						graphPaths.map((graphPath) => [graphPath, bytes.byteLength])
					)
				})
			)
		);

		const result = await compressStaticRuntimeAssets({ rootDir });

		expect(result.manifestAssets).toEqual(['wasm-tinygo/tools/upstream/tinygo-compiler.wasm']);
		expect(
			result.compressed.map((entry) => path.relative(rootDir, entry.originalPath))
		).toEqual([path.join('wasm-tinygo', 'tools', 'upstream', 'tinygo-compiler.wasm')]);
		for (const graphPath of graphPaths) {
			await expect(readFile(path.join(rootDir, graphPath))).resolves.toEqual(
				Buffer.from(bytes)
			);
		}
	}, 30_000);

	it('serves the verified Lean library index directly and through its gzip alias', async () => {
		const rootDir = await makeTempDir();
		const index = 'wasm-lean4/lean-init.index.json';
		const source = Buffer.from(
			JSON.stringify({ path: 'a'.repeat(STATIC_RUNTIME_MIN_COMPRESS_BYTES) })
		);
		const indexPath = await writeAsset(rootDir, index, source);
		const gzip = gzipSync(source, { level: 9 });

		// A build may start with a fresh producer index or only a previously compressed asset.
		for (const gzipOnly of [false, true]) {
			if (gzipOnly) await rm(indexPath);
			const { manifestAssets } = await compressStaticRuntimeAssets({ rootDir });
			expect(manifestAssets).toEqual([index]);
			expect(await readFile(indexPath)).toEqual(source);
			expect(await readFile(indexPath + '.gz')).toEqual(gzip);
		}
	});

	it('serves the workspace Worker, generated Worker entries and their imported chunks directly', async () => {
		const rootDir = await makeTempDir();
		const ownerPath = '_app/immutable/workers/owner.worker-coldStart.js';
		const entries = [
			'_app/immutable/workers/clang-hash.js',
			'_app/immutable/workers/editor.worker-hash.js',
			'_app/immutable/workers/chunks/hash.mjs'
		];
		const bytes = repeatedBytes(STATIC_RUNTIME_MIN_COMPRESS_BYTES + 1, 7);
		await writeAsset(rootDir, ownerPath, bytes);
		await writeAsset(rootDir, `${ownerPath}.gz`, gzipSync(bytes));
		for (const entry of entries) await writeAsset(rootDir, entry, bytes);
		await writeAsset(
			rootDir,
			'compressed-runtime-assets.v1.json',
			new TextEncoder().encode(JSON.stringify({ assets: [ownerPath] }))
		);

		for (const gzipOnly of [false, true]) {
			if (gzipOnly) {
				for (const entry of entries) await rm(path.join(rootDir, entry));
			}
			const result = await compressStaticRuntimeAssets({ rootDir });
			expect(result.manifestAssets).toEqual([...entries].sort());
			expect((await readFile(path.join(rootDir, ownerPath))).equals(bytes)).toBe(true);
			for (const entry of entries) {
				expect((await readFile(path.join(rootDir, entry))).equals(bytes)).toBe(true);
				const encoded = await readFile(path.join(rootDir, entry + '.gz'));
				expect(gunzipSync(encoded).equals(bytes)).toBe(true);
			}
		}
	});

	it('leaves inert Rust executable graph storage untouched and unregistered', async () => {
		const rootDir = await makeTempDir();
		const identityPath = 'wasm-rust/compiler-worker.js.bin';
		const gzipPath = 'wasm-rust/vendor/jco/obj/wasm-tools.js.gz.bin';
		const identityBytes = repeatedBytes(STATIC_RUNTIME_MIN_COMPRESS_BYTES + 1, 5);
		const gzipBytes = gzipSync(deterministicNoise(STATIC_RUNTIME_MIN_COMPRESS_BYTES + 4_096), {
			level: 9
		});
		expect(gzipBytes.byteLength).toBeGreaterThan(STATIC_RUNTIME_MIN_COMPRESS_BYTES);
		await writeAsset(rootDir, identityPath, identityBytes);
		await writeAsset(rootDir, gzipPath, gzipBytes);
		await writeAsset(
			rootDir,
			'compressed-runtime-assets.v1.json',
			new TextEncoder().encode(
				JSON.stringify({
					assets: [identityPath, gzipPath],
					sizes: { [identityPath]: 1, [gzipPath]: 2 }
				})
			)
		);

		const result = await compressStaticRuntimeAssets({ rootDir });

		expect(result.compressed).toEqual([]);
		expect(result.manifestAssets).toEqual([]);
		await expect(readFile(path.join(rootDir, identityPath))).resolves.toEqual(
			Buffer.from(identityBytes)
		);
		await expect(readFile(path.join(rootDir, gzipPath))).resolves.toEqual(
			Buffer.from(gzipBytes)
		);
		await expect(stat(path.join(rootDir, `${identityPath}.gz`))).rejects.toThrow();
		await expect(stat(path.join(rootDir, `${gzipPath}.gz`))).rejects.toThrow();
		await expect(
			readFile(path.join(rootDir, 'compressed-runtime-assets.v1.json'), 'utf8').then(
				(value) => JSON.parse(value)
			)
		).resolves.toEqual({ assets: [], sizes: {} });
	}, 15_000);

	it('compresses generic runtime payloads and immutable Vite assets', async () => {
		const rootDir = await makeTempDir();
		const compressiblePaths = [
			'wasm-bash/bash.webc',
			'wasm-nim/sysroot.tar',
			'wasm-octave/octave_interpreter.qch',
			'wasm-octave/doc-cache',
			'_app/immutable/assets/ruby-runtime.1234.wasm',
			'_app/immutable/assets/duckdb-mvp.1234.wasm',
			'_app/immutable/assets/wasmer.1234.wasm',
			'_app/immutable/workers/assets/compiler.1234.wasm'
		];
		for (const [index, relativePath] of compressiblePaths.entries()) {
			await writeAsset(rootDir, relativePath, repeatedBytes(1_000_001, index));
		}
		await writeAsset(
			rootDir,
			'_app/immutable/chunks/application.1234.js',
			repeatedBytes(1_000_001, 90)
		);

		const result = await compressStaticRuntimeAssets({ rootDir });

		expect(
			result.compressed
				.map((entry) => relativeToPortablePath(rootDir, entry.originalPath))
				.sort()
		).toEqual([...compressiblePaths].sort());
		for (const relativePath of compressiblePaths) {
			await expect(stat(path.join(rootDir, relativePath))).rejects.toThrow();
			await expect(stat(path.join(rootDir, `${relativePath}.gz`))).resolves.toBeTruthy();
		}
		await expect(
			stat(path.join(rootDir, '_app/immutable/chunks/application.1234.js'))
		).resolves.toMatchObject({ size: 1_000_001 });

		const manifest = JSON.parse(
			await readFile(path.join(rootDir, 'compressed-runtime-assets.v1.json'), 'utf8')
		) as { assets: string[]; sizes: Record<string, number> };
		expect(manifest.assets).toEqual([...compressiblePaths].sort());
		expect(Object.keys(manifest.sizes).sort()).toEqual([...compressiblePaths].sort());
		for (const relativePath of compressiblePaths) {
			expect(manifest.sizes[relativePath]).toBe(1_000_001);
		}
	});

	it('compresses assets at the 256 KiB boundary', async () => {
		const rootDir = await makeTempDir();
		const compressedPath = await writeAsset(
			rootDir,
			'wasm-wat/runtime.wasm',
			repeatedBytes(STATIC_RUNTIME_MIN_COMPRESS_BYTES, 1)
		);
		const retainedPath = await writeAsset(
			rootDir,
			'wasm-wat/helper.wasm',
			repeatedBytes(STATIC_RUNTIME_MIN_COMPRESS_BYTES - 1, 2)
		);

		const result = await compressStaticRuntimeAssets({ rootDir });

		expect(result.compressed.map((entry) => entry.originalPath)).toEqual([compressedPath]);
		await expect(stat(compressedPath)).rejects.toThrow();
		await expect(stat(`${compressedPath}.gz`)).resolves.toBeTruthy();
		await expect(stat(retainedPath)).resolves.toMatchObject({
			size: STATIC_RUNTIME_MIN_COMPRESS_BYTES - 1
		});
	});

	it('rebuilds complete and accurate sizes for existing gzip-only assets', async () => {
		const rootDir = await makeTempDir();
		const webcBytes = repeatedBytes(1_234, 1);
		const extensionlessBytes = repeatedBytes(4_321, 2);
		await writeAsset(rootDir, 'wasm-bash/bash.webc.gz', gzipSync(webcBytes));
		await writeAsset(rootDir, 'wasm-octave/doc-cache.gz', gzipSync(extensionlessBytes));
		await writeAsset(
			rootDir,
			'compressed-runtime-assets.v1.json',
			new TextEncoder().encode(
				JSON.stringify({
					assets: ['wasm-bash/bash.webc', 'wasm-octave/doc-cache'],
					sizes: { 'wasm-bash/bash.webc': 7, 'stale/runtime.wasm': 99 }
				})
			)
		);

		const result = await compressStaticRuntimeAssets({ rootDir });

		expect(result.compressed).toEqual([]);
		const manifest = JSON.parse(
			await readFile(path.join(rootDir, 'compressed-runtime-assets.v1.json'), 'utf8')
		) as { assets: string[]; sizes: Record<string, number> };
		expect(manifest).toEqual({
			assets: ['wasm-bash/bash.webc', 'wasm-octave/doc-cache'],
			sizes: {
				'wasm-bash/bash.webc': webcBytes.byteLength,
				'wasm-octave/doc-cache': extensionlessBytes.byteLength
			}
		});
	});

	it.each([
		['empty', []],
		['previous producer filename', ['wasm-ruby/assets/ruby_stdlib-old.wasm']]
	])('discovers a new producer-only gzip filename from an %s manifest', async (_, assets) => {
		const rootDir = await makeTempDir();
		const logicalPath = 'wasm-ruby/assets/ruby_stdlib-new.wasm';
		const original = repeatedBytes(STATIC_RUNTIME_MIN_COMPRESS_BYTES + 257, 3);
		const stored = gzipSync(original);
		await writeAsset(rootDir, `${logicalPath}.gz`, stored);
		await writeAsset(rootDir, `${logicalPath}.gz.bin`, stored);
		await writeAsset(
			rootDir,
			'compressed-runtime-assets.v1.json',
			new TextEncoder().encode(JSON.stringify({ assets, sizes: {} }))
		);

		const result = await compressStaticRuntimeAssets({ rootDir });

		expect(result.compressed).toEqual([]);
		expect(result.manifestAssets).toEqual([logicalPath]);
		const manifestPath = path.join(rootDir, 'compressed-runtime-assets.v1.json');
		const firstManifest = await readFile(manifestPath, 'utf8');
		expect(JSON.parse(firstManifest)).toEqual({
			assets: [logicalPath],
			sizes: { [logicalPath]: original.byteLength }
		});
		await expect(stat(path.join(rootDir, logicalPath))).rejects.toThrow();
		await expect(readFile(path.join(rootDir, `${logicalPath}.gz`))).resolves.toEqual(stored);
		await expect(readFile(path.join(rootDir, `${logicalPath}.gz.bin`))).resolves.toEqual(
			stored
		);

		const repeated = await compressStaticRuntimeAssets({ rootDir });
		expect(repeated.compressed).toEqual([]);
		expect(repeated.manifestAssets).toEqual([logicalPath]);
		await expect(readFile(manifestPath, 'utf8')).resolves.toBe(firstManifest);
	});

	it('discovers gzip aliases without classifying canonical archives or excluded storage as aliases', async () => {
		const rootDir = await makeTempDir();
		const stored = gzipSync(repeatedBytes(STATIC_RUNTIME_MIN_COMPRESS_BYTES + 1, 4));
		const excludedPaths = [
			'not-a-runtime/runtime.wasm.gz',
			'wasm-swift/sdk.tar.gz',
			'wasm-swift/sdk.tgz',
			'wasm-swift/runtime.wasm.br',
			'wasm-rust/compiler-worker.js.bin.gz',
			'wasm-rust/vendor/jco/obj/wasm-tools.js.gz.bin',
			'wasm-tinygo/upstream.js.gz',
			'wasm-tinygo/assets/upstream-compile-worker-newHash.js.gz',
			'_app/immutable/chunks/application.js.gz'
		];
		for (const excludedPath of excludedPaths) await writeAsset(rootDir, excludedPath, stored);
		const logicalPath = 'wasm-ruby/assets/ruby_stdlib-new.wasm';
		await writeAsset(rootDir, `${logicalPath}.gz`, stored);

		const result = await compressStaticRuntimeAssets({ rootDir });

		expect(result.compressed).toEqual([]);
		expect(result.manifestAssets).toEqual([logicalPath]);
		for (const excludedPath of excludedPaths) {
			await expect(readFile(path.join(rootDir, excludedPath))).resolves.toEqual(stored);
			await expect(stat(path.join(rootDir, `${excludedPath}.gz`))).rejects.toThrow();
		}
	});

	it('keeps original assets when the manifest cannot be committed', async () => {
		const rootDir = await makeTempDir();
		const assetPath = await writeAsset(
			rootDir,
			'wasm-swift/swiftc.wasm',
			repeatedBytes(1_000_001, 4)
		);
		const manifestPath = path.join(rootDir, 'compressed-runtime-assets.v1.json');
		await mkdir(manifestPath);

		await expect(compressStaticRuntimeAssets({ rootDir })).rejects.toThrow();
		await expect(stat(assetPath)).resolves.toMatchObject({ size: 1_000_001 });
		await expect(stat(`${assetPath}.gz`)).resolves.toBeTruthy();

		await rm(manifestPath, { recursive: true });
		await expect(compressStaticRuntimeAssets({ rootDir })).resolves.toMatchObject({
			manifestAssets: ['wasm-swift/swiftc.wasm']
		});
		await expect(stat(assetPath)).rejects.toThrow();
	});
});

function relativeToPortablePath(rootDir: string, filePath: string) {
	return path.relative(rootDir, filePath).split(path.sep).join('/');
}
