import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	buildRustcArguments,
	fetchRuntimeAssetBytes,
	validateRuntimeAssetBytes
} from '../src/compiler-worker.js';
import { resolveBrowserRustThreadPoolSize } from '../src/compiler-support.js';
import { normalizeRuntimeManifest } from '../src/runtime-manifest.js';
import { createIntegratedRuntimeManifestV3 } from './helpers.js';

describe('compiler-worker runtime asset validation', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('accepts ar-formatted rust runtime archives', () => {
		expect(() =>
			validateRuntimeAssetBytes(
				'sysroot/lib/rustlib/wasm32-wasip1/lib/libcore.rlib',
				new Uint8Array([0x21, 0x3c, 0x61, 0x72, 0x63, 0x68, 0x3e, 0x0a, 0x41])
			)
		).not.toThrow();
	});

	it.each([
		[undefined, 4],
		[{ maxWorkers: 1, maxThreads: 1 }, 1],
		[{ maxWorkers: 2, maxThreads: 3 }, 3],
		[{ maxWorkers: 1, maxThreads: 4 }, 4],
		[{ maxWorkers: 1, maxThreads: 9 }, 4]
	] as const)('sizes the helper pool within maxThreads for %j', (workerLimits, expected) => {
		expect(resolveBrowserRustThreadPoolSize(workerLimits)).toBe(expected);
	});

	it('ignores non-archive runtime assets', () => {
		expect(() =>
			validateRuntimeAssetBytes(
				'rustc/rustc.wasm.gz',
				new Uint8Array([0x00, 0x61, 0x73, 0x6d])
			)
		).not.toThrow();
	});

	it('fails early with a stale-bundle hint when an rlib fetch returns html', () => {
		expect(() =>
			validateRuntimeAssetBytes(
				'sysroot/lib/rustlib/wasm32-wasip1/lib/libcore.rlib',
				new TextEncoder().encode('<!doctype html><html><body>login</body></html>')
			)
		).toThrowError(/stale or wrong wasm-rust bundle/);
	});

	it('adds the asset URL and a refresh hint when a nested runtime fetch throws', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new TypeError('Failed to fetch');
			})
		);

		await expect(
			fetchRuntimeAssetBytes(
				new URL(
					'https://example.test/wasm-rust/runtime/sysroot/lib/rustlib/wasm32-wasip1/lib/libcore.rlib'
				),
				'wasm-rust sysroot asset sysroot/lib/rustlib/wasm32-wasip1/lib/libcore.rlib'
			)
		).rejects.toThrowError(
			/failed to fetch wasm-rust sysroot asset .*libcore\.rlib.*stale wasm-rust bundle|blocked a nested runtime asset request/i
		);
	});

	it('gunzips precompressed rustc runtime assets before compiling them', async () => {
		const rustcBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01]);
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(gzipSync(rustcBytes), {
						status: 200
					})
			)
		);

		await expect(
			fetchRuntimeAssetBytes(
				new URL('https://example.test/wasm-rust/runtime/rustc/rustc.wasm.gz'),
				'rustc.wasm'
			)
		).resolves.toEqual(rustcBytes);
	});

	it('asks integrated rustc to link directly into the mirrored wasm output', () => {
		const manifest = normalizeRuntimeManifest(createIntegratedRuntimeManifestV3());
		const args = buildRustcArguments(
			{
				code: 'fn main() {}',
				targetTriple: 'wasm32-wasip1'
			},
			manifest
		);

		expect(args).toContain('--emit=link');
		expect(buildRustcArguments({ code: 'fn main() {}' }, manifest, true)).toContain(
			'-Clink-arg=--threads=1'
		);
		expect(args).toContain('/work/main.wasm');
		expect(args).not.toContain('-Csave-temps');
		expect(args).not.toContain('--emit=obj');
	});

	it('emits unoptimized embedded DWARF with a stable workspace source path for LLDB', () => {
		const manifest = normalizeRuntimeManifest(createIntegratedRuntimeManifestV3());
		const args = buildRustcArguments(
			{
				code: 'fn main() {}',
				debugMode: 'lldb',
				targetTriple: 'wasm32-wasip1'
			},
			manifest
		);

		expect(args).toEqual(
			expect.arrayContaining([
				'/work/main.rs',
				'-Cdebuginfo=2',
				'-Copt-level=0',
				'-Cstrip=none',
				'--remap-path-prefix=/work=/workspace'
			])
		);
	});

	it('keeps trace compilation unoptimized without DWARF', () => {
		const manifest = normalizeRuntimeManifest(createIntegratedRuntimeManifestV3());
		const args = buildRustcArguments(
			{
				code: 'fn main() {}',
				debugMode: 'trace',
				targetTriple: 'wasm32-wasip1'
			},
			manifest
		);

		expect(args).not.toContain('-Cdebuginfo=2');
		expect(args).toContain('-Copt-level=0');
		expect(args).not.toContain('-Cstrip=none');
		expect(args).not.toContain('--remap-path-prefix=/work=/workspace');
	});
});
