import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	chmod,
	link,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	writeFile
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { from: { type: 'string' }, help: { type: 'boolean' } } });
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
		url: 'https://dl-cdn.alpinelinux.org/alpine/v3.24/community/aarch64/qemu-x86_64-11.0.5-r0.apk',
		size: 1410591,
		sha256: 'e8645c19f4ef7719a15786cdf7eacfa8fab1420abd0346fde84727aed7991b0e'
	},
	{
		// Debian trixie libc-bin_2.41-12+deb13u6_amd64.deb, preserved after mirror updates.
		name: 'libc-bin.deb',
		url: 'https://snapshot.debian.org/file/c422c75c6b688b7af1f0d807de528ef16e42c783',
		size: 640492,
		sha256: 'dd40c7d860e114b554160c0c2834b91dd2d8f01d0ed20c7c429621aee15dd3b0'
	}
];
if (values.help) {
	console.log('Usage: node scripts/prepare-gcc-cross-unkernel.mjs [--from DIRECTORY]');
	console.log('Offline inputs:', assets.map(({ name }) => name).join(', '));
	process.exit(0);
}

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

async function extractLocale(bytes) {
	// Extract only the verified Debian locale and its notice. No host glibc or dpkg required.
	const deb = path.join(stage, 'libc-bin.deb');
	await writeFile(deb, bytes);
	const archive = execFileSync('ar', ['p', deb, 'data.tar.xz'], { maxBuffer: bytes.length });
	await rm(deb);
	execFileSync(
		'tar',
		[
			'-xJf',
			'-',
			'-C',
			stage,
			'--strip-components=4',
			'./usr/lib/locale/C.utf8',
			'./usr/share/doc/libc-bin/copyright'
		],
		{ input: archive }
	);
	await rename(path.join(stage, 'libc-bin/copyright'), path.join(stage, 'C.utf8/copyright'));
	await rm(path.join(stage, 'libc-bin'), { recursive: true });
}

async function publishDirectory(source, target) {
	try {
		await rename(source, target);
		return true;
	} catch (error) {
		if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
		return false;
	}
}

async function verifyInstalled(name) {
	const expected = path.join(stage, name);
	if ((await lstat(expected)).isDirectory()) {
		for (const child of await readdir(expected)) await verifyInstalled(path.join(name, child));
		return;
	}
	const file = path.join(destination, name);
	if (!(await readFile(file)).equals(await readFile(expected))) {
		throw new Error(`Existing ${file} differs from the pinned asset`);
	}
}

await mkdir(publicDir, { recursive: true });
const stage = await mkdtemp(path.join(exampleDir, '.unkernel-'));
const directoryMode = 0o777 & ~process.umask();
const executable = 'qemu-x86_64-11.0.5';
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
			execFileSync(
				'tar',
				['-xzf', '-', '-C', stage, '--strip-components=2', 'usr/bin/qemu-x86_64'],
				{ input: bytes }
			);
			await rename(path.join(stage, 'qemu-x86_64'), path.join(stage, executable));
		} else if (asset.name === 'libc-bin.deb') {
			await extractLocale(bytes);
		} else {
			await writeFile(path.join(stage, asset.name), bytes);
		}
	}
	// mkdtemp creates a private directory. Apply the installer's umask before publishing it.
	await chmod(stage, directoryMode);
	if (!(await publishDirectory(stage, destination))) {
		// A previous or concurrent preparation may already have installed these exact files.
		await verifyInstalled('sdk');
		await verifyInstalled('alpine.erofs');
		// Upgrade older installations with the complete locale in a single rename.
		if (
			!(await publishDirectory(path.join(stage, 'C.utf8'), path.join(destination, 'C.utf8')))
		) {
			await verifyInstalled('C.utf8');
		}
		// Existing Workers may still use the previous emulator. Install the verified update beside it.
		const qemu = path.join(stage, executable);
		try {
			await link(qemu, path.join(destination, executable));
		} catch (error) {
			if (error.code !== 'EEXIST') throw error;
		}
		await verifyInstalled(executable);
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
