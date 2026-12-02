import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	chmod,
	link,
	lstat,
	mkdir,
	mkdtemp,
	readFile,
	rename,
	rm,
	writeFile
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { from: { type: 'string' }, help: { type: 'boolean' } } });
if (values.help) {
	console.log('Usage: node scripts/prepare-gcc-cross-unkernel.mjs [--from DIRECTORY]');
	console.log('Offline inputs: sdk.tgz, alpine.erofs and qemu-x86_64.apk');
	process.exit(0);
}

const version = '0.3.0-261130-3ef745b';
const assets = [
	{
		name: 'sdk.tgz',
		url: `https://registry.npmjs.org/unkernel/-/unkernel-${version}.tgz`,
		size: 6474628,
		sha256: '5c1c7de2663a6ef5a66ac527c8e5eb6cbc2b815f0f5d8d08a0f6275dab77ee90'
	},
	{
		name: 'alpine.erofs',
		url: `https://github.com/pithings/unkernel/releases/download/v${version}/alpine.erofs`,
		size: 4046848,
		sha256: 'b7f5c84d35dbcb999a8b59e57928fc3411e5f153d7cbf8422dd8efee60da15af'
	},
	{
		name: 'qemu-x86_64.apk',
		url: 'https://dl-cdn.alpinelinux.org/alpine/v3.24/community/aarch64/qemu-x86_64-11.0.3-r0.apk',
		size: 1408155,
		sha256: '3ccc698b81da078425115d531c23d328e9dd1c094fb1ac4dc9417d1687f4363f'
	}
];
const sdkFiles = [
	'LICENSE',
	'LICENSE-MIT',
	'THIRD-PARTY.md',
	'dist/web.mjs',
	'dist/_chunks/core.mjs',
	'dist/_chunks/client.mjs',
	'dist/unkernel.wasm'
];

async function readAsset({ name, url, size, sha256 }) {
	let bytes;
	if (values.from !== undefined) {
		bytes = await readFile(path.join(values.from, name));
	} else {
		const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });
		if (!response.ok) throw new Error(`Downloading ${url}: HTTP ${response.status}`);
		const chunks = [];
		let received = 0;
		for await (const chunk of response.body) {
			received += chunk.length;
			if (received > size) throw new Error(`${name} exceeds its pinned size`);
			chunks.push(chunk);
		}
		bytes = Buffer.concat(chunks, received);
	}
	if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== sha256) {
		throw new Error(`Size or SHA-256 mismatch for ${name}`);
	}
	return bytes;
}

const exampleDir = fileURLToPath(new URL('../examples/gcc-cross/', import.meta.url));
const publicDir = path.join(exampleDir, 'public');
const destination = path.join(publicDir, 'unkernel');
async function verifyInstalledFile(name, expected) {
	const file = path.join(destination, name);
	if (!(await readFile(file)).equals(expected)) {
		throw new Error(`Existing ${file} differs from the pinned asset`);
	}
}

await mkdir(publicDir, { recursive: true });
const stage = await mkdtemp(path.join(exampleDir, '.unkernel-'));
const directoryMode = 0o777 & ~process.umask();
let qemuApk;
try {
	for (const asset of assets) {
		const bytes = await readAsset(asset);
		if (asset.name === 'sdk.tgz') {
			await mkdir(path.join(stage, 'sdk'));
			// The pinned archive is verified before tar reads it. Keep only the headless runtime.
			execFileSync(
				'tar',
				[
					'-xzf',
					'-',
					'-C',
					path.join(stage, 'sdk'),
					'--strip-components=1',
					...sdkFiles.map((name) => `package/${name}`)
				],
				{ input: bytes }
			);
		} else if (asset.name === 'qemu-x86_64.apk') {
			qemuApk = bytes;
			execFileSync(
				'tar',
				['-xzf', '-', '-C', stage, '--strip-components=2', 'usr/bin/qemu-x86_64'],
				{ input: bytes }
			);
		} else {
			await writeFile(path.join(stage, asset.name), bytes);
		}
	}
	// mkdtemp creates a private directory. Apply the installer's umask before publishing it.
	await chmod(stage, directoryMode);
	try {
		await rename(stage, destination);
	} catch (error) {
		if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
		// A previous or concurrent preparation may already have installed these exact files.
		for (const name of [...sdkFiles.map((file) => `sdk/${file}`), 'alpine.erofs']) {
			await verifyInstalledFile(name, await readFile(path.join(stage, name)));
		}
		const qemu = path.join(stage, 'qemu-x86_64');
		// An older installation has the verified APK. Keep it for older Workers, and
		// publish the new executable atomically without replacing an existing file.
		try {
			await verifyInstalledFile('qemu-x86_64.apk', qemuApk);
			try {
				await link(qemu, path.join(destination, 'qemu-x86_64'));
			} catch (error) {
				if (error.code !== 'EEXIST') throw error;
			}
		} catch (error) {
			if (error.code !== 'ENOENT') throw error;
		}
		await verifyInstalledFile('qemu-x86_64', await readFile(qemu));
		// Older installations published mkdtemp's owner-only mode.
		const installed = await lstat(destination);
		if (installed.isDirectory() && (installed.mode & 0o7777) === 0o700) {
			await chmod(destination, directoryMode);
		}
	}
	console.log(`Prepared unkernel ${version} at ${destination}`);
} finally {
	await rm(stage, { recursive: true, force: true });
}
