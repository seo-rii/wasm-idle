#!/usr/bin/env node
import assert from 'node:assert/strict';
import { link, lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { digest, readBundleFile } from './gcc-wasi-artifact.mjs';

const args = process.argv.slice(2);
if (args.includes('--help') || args.length !== 2) {
	console.log(
		'Usage: node scripts/prepare-gcc-cross-compressed.mjs SOURCE_MANIFEST TRUSTED_SHA256'
	);
	process.exit(args.includes('--help') ? 0 : 1);
}
const [manifestPath, expectedSha] = args;
const original = await readFile(manifestPath);
assert.match(expectedSha, /^[a-f0-9]{64}$/);
assert.equal(digest(original), expectedSha, 'Source manifest SHA-256 mismatch');
const manifest = JSON.parse(original);
assert(
	manifest.schemaVersion === 1 &&
		manifest.kind === 'gcc-x86_64-linux-gnu' &&
		manifest.host === 'wasm32-emscripten' &&
		manifest.target === 'x86_64-linux-gnu',
	'Expected an x86-64 GCC v1 manifest'
);
const directory = await realpath(path.dirname(manifestPath));
const manifestName = 'gcc-toolchain.gzip.v1.json';
assert.notEqual(
	path.basename(manifestPath),
	manifestName,
	'Expected the original producer manifest'
);
const stage = await mkdtemp(path.join(directory, '.gcc-gzip-'));

// Accept existing representations made with another gzip encoder if the pinned bytes match.
async function validateExisting(name, receipt) {
	const file = path.join(directory, name);
	let info;
	try {
		info = await lstat(file);
	} catch (error) {
		if (error.code === 'ENOENT') return false;
		throw error;
	}
	assert(info.isFile() && info.size <= receipt.bytes, `Conflicting existing ${name}`);
	const stored = await readFile(file);
	const bytes =
		name === manifestName ? stored : gunzipSync(stored, { maxOutputLength: receipt.bytes });
	assert(
		bytes.length === receipt.bytes && digest(bytes) === receipt.sha256,
		`Conflicting existing ${name}`
	);
	return true;
}

try {
	const outputs = new Map();
	const roles = [['sysroot', 'sysroot.tar']];
	for (const tool of ['cc1', 'cc1plus', 'as', 'ld']) {
		roles.push([`${tool}Js`, `${tool}.mjs`], [`${tool}Wasm`, `${tool}.wasm`]);
	}
	const packs = manifest.sysrootPacks;
	if (packs !== undefined) {
		assert(
			manifest.compiler?.family === 'gcc' &&
				manifest.compiler.version === '16.2.0' &&
				manifest.referenceDriver?.profile === 'aonohako',
			'GCC sysroot packs require the Aonohako reference profile'
		);
		assert(
			packs &&
				typeof packs === 'object' &&
				!Array.isArray(packs) &&
				Object.keys(packs).length,
			'Invalid GCC sysroot packs'
		);
		for (const key of Object.keys(packs)) {
			assert(
				['gcc14', 'libraries', 'stdcxxexp'].includes(key),
				'Unsupported GCC sysroot pack'
			);
			roles.push([key, `sysroot-${key}.tar`, packs]);
		}
	}
	for (const [role, name, receipts = manifest.assets] of roles) {
		const receipt = receipts[role];
		assert.equal(receipt?.path, name, `Expected original ${role} path`);
		assert(Number.isSafeInteger(receipt.bytes) && receipt.bytes >= 8, `Invalid ${role} size`);
		const bytes = await readBundleFile(directory, receipt);
		if (name.endsWith('.mjs')) continue;
		const gzip = gzipSync(bytes, { level: 9 });
		if (gzip.length >= bytes.length) continue;
		const target = name + '.gz';
		await writeFile(path.join(stage, target), gzip);
		receipt.path = target;
		outputs.set(target, receipt);
	}
	manifest.qualification = {
		status: 'unverified',
		sourceManifestSha256: expectedSha,
		sourceQualification: manifest.qualification
	};
	const encoded = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
	const sha256 = digest(encoded);
	await writeFile(path.join(stage, manifestName), encoded);
	outputs.set(manifestName, { bytes: encoded.length, sha256 });
	for (const [name, receipt] of outputs) await validateExisting(name, receipt);

	// Publish complete files atomically, then the manifest that advertises them.
	for (const [name, receipt] of outputs) {
		try {
			await link(path.join(stage, name), path.join(directory, name));
		} catch (error) {
			if (error.code !== 'EEXIST') throw error;
			assert(
				await validateExisting(name, receipt),
				`Missing ${name} after concurrent preparation`
			);
		}
	}
	console.log(`${sha256}  ${path.join(directory, manifestName)}`);
} finally {
	await rm(stage, { recursive: true, force: true });
}
