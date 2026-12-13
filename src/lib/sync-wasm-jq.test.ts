// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { syncWasmJqAssets } from '../../scripts/sync-wasm-jq.mjs';
import { WASM_JQ_INTERPRETER } from './playground/wasmJqVersion';

const sourceDir = path.resolve('static/wasm-jq');

async function withCopy(action: (directory: string, versionFile: string) => Promise<void>) {
	const directory = await mkdtemp(path.join(tmpdir(), 'jq-sync-test-'));
	const versionFile = path.join(directory, 'version.ts');
	try {
		await syncWasmJqAssets({
			sourceDir,
			targetDir: directory,
			versionModulePath: versionFile
		});
		await action(directory, versionFile);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

describe('original jq runtime distribution', () => {
	it('verifies the committed interpreter, source/build inputs and generated profile', async () => {
		const result = await syncWasmJqAssets({ check: true });
		expect(result).toEqual({
			bytes: WASM_JQ_INTERPRETER.bytes,
			sha256: WASM_JQ_INTERPRETER.sha256
		});
		const manifest = JSON.parse(
			await readFile(path.join(sourceDir, 'runtime-build.json'), 'utf8')
		);
		expect(manifest.implementation).toMatchObject({
			name: 'jq',
			version: '1.8.2',
			license: 'MIT'
		});
		expect(manifest.producer).toMatchObject({
			name: 'zig',
			version: '0.17.1',
			target: 'wasm32-wasi',
			patches: []
		});
		expect(manifest.producer.configure).toContain('--with-oniguruma=builtin');
	});

	it('rejects corrupt runtime bytes without replacing the generated profile', async () => {
		await withCopy(async (directory, versionModulePath) => {
			const before = await readFile(versionModulePath);
			const wasm = await readFile(path.join(directory, 'jq.wasm'));
			wasm[wasm.length - 1] ^= 1;
			await writeFile(path.join(directory, 'jq.wasm'), wasm);
			await expect(
				syncWasmJqAssets({ targetDir: directory, versionModulePath })
			).rejects.toThrow('producer receipt');
			expect(await readFile(versionModulePath)).toEqual(before);
		});
	});

	it('rejects a stale producer recipe, a substituted toolchain and a substituted implementation', async () => {
		await withCopy(async (directory, versionModulePath) => {
			const file = path.join(directory, 'runtime-build.json');
			const original = JSON.parse(await readFile(file, 'utf8'));
			const stale = structuredClone(original);
			stale.producer.inputs['build.py'].sha256 = '0'.repeat(64);
			await writeFile(file, JSON.stringify(stale));
			await expect(
				syncWasmJqAssets({ targetDir: directory, versionModulePath })
			).rejects.toThrow('producer input changed');
			const toolchain = structuredClone(original);
			toolchain.producer.package.sha256 = '0'.repeat(64);
			await writeFile(file, JSON.stringify(toolchain));
			await expect(
				syncWasmJqAssets({ targetDir: directory, versionModulePath })
			).rejects.toThrow('pinned original');
			original.implementation.version = 'another-runtime';
			await writeFile(file, JSON.stringify(original));
			await expect(
				syncWasmJqAssets({ targetDir: directory, versionModulePath })
			).rejects.toThrow('pinned original');
		});
	});

	it('detects modified copyright notices', async () => {
		await withCopy(async (directory, versionModulePath) => {
			await writeFile(path.join(directory, 'THIRD_PARTY_NOTICES.txt'), 'changed');
			await expect(
				syncWasmJqAssets({ targetDir: directory, versionModulePath })
			).rejects.toThrow('THIRD_PARTY_NOTICES.txt');
		});
	});
});
