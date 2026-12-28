import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	chmod,
	copyFile,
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
import { gunzipSync } from 'node:zlib';

import {
	gconv,
	localeFiles,
	unkernelAssets,
	unkernelVersion as version,
	zoneinfo
} from '../packages/unkernel/src/asset-lock.ts';

const { values } = parseArgs({
	options: {
		from: { type: 'string' },
		'time-zones': { type: 'boolean' },
		durante: { type: 'boolean' },
		iconv: { type: 'boolean' },
		out: { type: 'string' },
		help: { type: 'boolean' }
	}
});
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
		// Debian trixie libc-bin_2.41-12+deb13u6_amd64.deb, preserved after mirror updates.
		name: 'libc-bin.deb',
		url: 'https://snapshot.debian.org/file/c422c75c6b688b7af1f0d807de528ef16e42c783',
		size: 640492,
		sha256: 'dd40c7d860e114b554160c0c2834b91dd2d8f01d0ed20c7c429621aee15dd3b0'
	}
];
if (values['time-zones']) {
	assets.push({
		// Debian trixie tzdata_2026b-0+deb13u1_all.deb
		name: 'tzdata.deb',
		url: 'https://snapshot.debian.org/file/47cec4da0609fa1ba1b38b6705c07b8578027cb6',
		size: 264316,
		sha256: '306013b77311e875620e89f43c447765a6c72b7b398e0baa8e5721bcbbdf66cf',
		archive: zoneinfo
	});
}
if (values.iconv) {
	assets.push({
		// Debian trixie libc6_2.41-12+deb13u6_amd64.deb, from the same build as libc-bin.
		name: 'libc6.deb',
		url: 'https://snapshot.debian.org/file/3bcd5b6e7a6002bfd91c797b3e0403dbe9e13696',
		size: 2852508,
		sha256: 'e9bb3497fa0def62266ef6300d07ce830ef52d52922352723417d3719ef87f0e',
		archive: gconv
	});
}
if (values.help) {
	console.log(
		'Usage: node scripts/prepare-unkernel-assets.mjs [--from DIRECTORY] [--out DIRECTORY] [--time-zones] [--iconv] [--durante]'
	);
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

// Built from source by producers/unkernel-guest/build.py.
const guestPrograms = {
	'qemu-x86_64': unkernelAssets.emulator,
	'guest-run': unkernelAssets.launcher
};
const prebuilt = fileURLToPath(new URL('../producers/unkernel-guest/prebuilt/', import.meta.url));
const destination = path.resolve(
	values.out ?? fileURLToPath(new URL('../examples/gcc-cross/public/unkernel', import.meta.url))
);

async function debArchive(name, bytes) {
	const deb = path.join(stage, name);
	await writeFile(deb, bytes);
	const archive = execFileSync('ar', ['p', deb, 'data.tar.xz'], { maxBuffer: bytes.length });
	await rm(deb);
	return archive;
}

async function packData(asset, bytes) {
	const { gzipSync } = await import('fflate');
	const script = fileURLToPath(new URL('./pack-unkernel-data.py', import.meta.url));
	const output = path.join(stage, asset.archive.path);
	const tar = execFileSync('python3', ['-I', script, asset.name, output + '.copyright'], {
		input: await debArchive(asset.name, bytes),
		maxBuffer: 16 * 1024 * 1024
	});
	await writeFile(output, gzipSync(tar, { level: 9, mtime: 0 }));
	await verifyLock(asset.archive);
}

async function extractLocale(archive) {
	// Extract only the verified Debian locale and its notice. No host glibc or dpkg required.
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
		throw new Error(
			`Existing ${file} differs from the pinned asset. Use --out with a fresh directory.`
		);
	}
}

/** The package refuses files that differ from its lock, so never publish any. */
async function verifyLock({ path: name, integrity }) {
	const bytes = await readFile(path.join(stage, name));
	const actual = `sha256-${createHash('sha256').update(bytes).digest('base64')}`;
	if (actual !== integrity)
		throw new Error(`${name} is ${actual}, but packages/unkernel expects ${integrity}`);
}

await mkdir(path.dirname(destination), { recursive: true });
const stage = await mkdtemp(path.join(path.dirname(destination), '.unkernel-'));
const directoryMode = 0o777 & ~process.umask();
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
		} else if (asset.name === 'libc-bin.deb') {
			await extractLocale(await debArchive(asset.name, bytes));
		} else if (asset.archive) {
			await packData(asset, bytes);
		} else {
			await writeFile(path.join(stage, asset.name), bytes);
		}
	}
	for (const [name, asset] of Object.entries(guestPrograms)) {
		const bytes = gunzipSync(await readFile(path.join(prebuilt, `${name}.gz`)));
		await writeFile(path.join(stage, asset.path), bytes);
	}
	if (values.durante) {
		const { duranteDelta } = await import('../packages/unkernel/src/durante.ts');
		await copyFile(
			path.join(prebuilt, 'qemu-x86_64-durante.gz'),
			path.join(stage, duranteDelta.path)
		);
		await verifyLock(duranteDelta);
		await copyFile(path.join(prebuilt, 'DURANTE.txt'), path.join(stage, 'DURANTE.txt'));
	}
	for (const name of ['NOTICE.txt', 'COPYING', 'COPYING.LIB'])
		await copyFile(path.join(prebuilt, name), path.join(stage, name));
	for (const asset of Object.values(unkernelAssets)) {
		if ('integrity' in asset) await verifyLock(asset);
	}
	for (const [name, integrity] of Object.entries(localeFiles)) {
		await verifyLock({ path: `C.utf8/${name}`, integrity });
	}
	// mkdtemp creates a private directory. Apply the installer's umask before publishing it.
	await chmod(stage, directoryMode);
	if (!(await publishDirectory(stage, destination))) {
		// A previous or concurrent preparation may already have installed files. The names of the
		// guest programs carry their digest, so Workers that still use older ones keep working.
		for (const name of await readdir(stage)) {
			const source = path.join(stage, name);
			const target = path.join(destination, name);
			if ((await lstat(source)).isDirectory()) {
				if (await publishDirectory(source, target)) continue;
			} else {
				try {
					await link(source, target);
				} catch (error) {
					if (error.code !== 'EEXIST') throw error;
				}
			}
			await verifyInstalled(name);
		}
	}
	console.log(`Prepared unkernel ${version} at ${destination}`);
} finally {
	await rm(stage, { recursive: true, force: true });
}
