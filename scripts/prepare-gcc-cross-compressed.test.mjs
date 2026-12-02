import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { digest } from './gcc-wasi-artifact.mjs';

test('publishes an alternate x86 manifest only after checking the pinned source assets', async (t) => {
	const dir = await mkdtemp(path.join(os.tmpdir(), 'gcc-compressed-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const entries = Object.fromEntries(
		['cc1', 'cc1plus', 'as', 'ld'].flatMap((tool) => [
			[`${tool}Js`, `${tool}.mjs`],
			[`${tool}Wasm`, `${tool}.wasm`]
		])
	);
	entries.sysroot = 'sysroot.tar';
	const assets = {};
	const source = Buffer.alloc(256, 97);
	for (const [role, name] of Object.entries(entries)) {
		await writeFile(path.join(dir, name), source);
		assets[role] = { path: name, bytes: source.length, sha256: digest(source) };
	}
	const qualification = { status: 'verified', note: 'Receipt for original manifest only.' };
	const manifest = JSON.stringify({
		schemaVersion: 1,
		kind: 'gcc-x86_64-linux-gnu',
		host: 'wasm32-emscripten',
		target: 'x86_64-linux-gnu',
		assets,
		provenance: 'fixture',
		qualification
	});
	const input = path.join(dir, 'gcc-toolchain.v1.json');
	await writeFile(input, manifest);
	const output = path.join(dir, 'gcc-toolchain.gzip.v1.json');
	const script = fileURLToPath(new URL('./prepare-gcc-cross-compressed.mjs', import.meta.url));
	const run = (pin = digest(manifest)) =>
		promisify(execFile)(process.execPath, [script, input, pin]);
	const originalFiles = await readdir(dir);
	await assert.rejects(run('0'.repeat(64)), /manifest SHA-256 mismatch/);
	await rm(path.join(dir, 'ld.wasm'));
	await assert.rejects(run(), /ENOENT/);
	assert.deepEqual(
		await readdir(dir),
		originalFiles.filter((name) => name !== 'ld.wasm')
	);
	await writeFile(path.join(dir, 'ld.wasm'), source);
	await writeFile(path.join(dir, 'ld.mjs'), Buffer.alloc(256, 98));
	await assert.rejects(run(), /ld.mjs: SHA-256 mismatch/);
	assert.deepEqual(await readdir(dir), originalFiles);
	await writeFile(path.join(dir, 'ld.mjs'), source);
	await writeFile(output, 'existing manifest');
	await assert.rejects(run(), /Conflicting existing/);
	assert.deepEqual(await readdir(dir), [...originalFiles, path.basename(output)].sort());
	assert.equal(await readFile(output, 'utf8'), 'existing manifest');
	await rm(output);
	const [first, second] = await Promise.all([run(), run()]);
	assert.equal(first.stdout, second.stdout);
	const bytes = await readFile(output);
	assert(first.stdout.startsWith(digest(bytes)));
	const alternate = JSON.parse(bytes);
	assert.equal(alternate.qualification.status, 'unverified');
	assert.deepEqual(alternate.qualification.sourceQualification, qualification);
	assert.equal(alternate.qualification.sourceManifestSha256, digest(manifest));
	assert.equal(alternate.provenance, 'fixture');
	for (const [role, receipt] of Object.entries(assets)) {
		const compressed = role === 'sysroot' || role.endsWith('Wasm');
		const name = compressed ? receipt.path + '.gz' : receipt.path;
		assert.deepEqual(alternate.assets[role], { ...receipt, path: name });
		if (compressed) assert.deepEqual(gunzipSync(await readFile(path.join(dir, name))), source);
	}
	assert.equal(await readFile(input, 'utf8'), manifest);
	await writeFile(path.join(dir, 'cc1.wasm.gz'), 'existing');
	await assert.rejects(run());
	assert.equal(await readFile(path.join(dir, 'cc1.wasm.gz'), 'utf8'), 'existing');
	assert.deepEqual(await readFile(output), bytes);
});
