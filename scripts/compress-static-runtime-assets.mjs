import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const THIS_FILE = fileURLToPath(import.meta.url);
const THIS_DIR = path.dirname(THIS_FILE);
const REPO_ROOT = path.resolve(THIS_DIR, '..');
const STATIC_DIR = path.resolve(REPO_ROOT, 'static');
const BUILD_DIR = path.resolve(REPO_ROOT, 'build');
const MANIFEST_FILE_NAME = 'compressed-runtime-assets.v1.json';
export const STATIC_RUNTIME_MIN_COMPRESS_BYTES = 256 * 1024;
const COMPRESSIBLE_EXTENSIONS = new Set([
	'.a',
	'.avm',
	'.bin',
	'.data',
	'.dat',
	'.dll',
	'.js',
	'.json',
	'.mjs',
	'.o',
	'.oct',
	'.pdb',
	'.qch',
	'.so',
	'.symbols',
	'.tar',
	'.wasm',
	'.webc'
]);
const PRECOMPRESSED_EXTENSIONS = new Set(['.br', '.brotli', '.gz', '.tgz', '.zip', '.zst']);
const PRECOMPRESSED_SUFFIXES = ['.gz.bin'];
const INERT_JAVASCRIPT_SUFFIXES = ['.js.bin', '.js.gz.bin'];
const RUNTIME_TOP_LEVEL_DIRS = new Set(['clang', 'clangd', 'pyodide', 'teavm', 'webr']);

/**
 * @typedef {object} CompressedAsset
 * @property {string} compressedPath
 * @property {number} compressedSize
 * @property {string} originalPath
 * @property {number} originalSize
 */

/**
 * @typedef {object} CompressedManifestEntry
 * @property {string} assetPath
 * @property {number} originalSize
 */

/** @param {string | undefined} value */
function rootDirFromArg(value) {
	if (!value || value === 'static') return STATIC_DIR;
	if (value === 'build') return BUILD_DIR;
	return path.resolve(REPO_ROOT, value);
}

/** @param {string} rootDir @param {string} filePath */
function relativeToRoot(rootDir, filePath) {
	return path.relative(rootDir, filePath).split(path.sep).join('/');
}

/** @param {string} rootDir @param {string} filePath */
function isUnderCompressibleRuntime(rootDir, filePath) {
	const relativePath = relativeToRoot(rootDir, filePath);
	// The workspace starts this module Worker before a new page is necessarily
	// controlled by the decompression service worker. Its initial URL must exist.
	if (/^_app\/immutable\/workers\/owner\.worker-[^/]+\.js$/u.test(relativePath)) return false;
	// TinyGo's receipt-verified executable graph fetches exact identity URLs. Its
	// service worker deliberately preserves those network Responses, so replacing
	// these files with .gz siblings makes the verified URLs disappear.
	if (
		/^wasm-tinygo\/(?:upstream\.js|assets\/upstream-compile-worker-[^/]+\.js)$/.test(
			relativePath
		)
	)
		return false;
	// Coq's SDK preflight fetches these exact receipt-pinned identity URLs before
	// any service worker controls the page. The library ZIPs are already compressed;
	// keep the original kernel/archives and the two small profile entry points.
	if (
		/^wasm-coq\/(?:jscoq_worker\.bc\.js|(?:init|coq-base)\.coq-pkg\.bin|runner-worker\.js|runtime-build\.json)$/u.test(
			relativePath
		)
	)
		return false;
	if (/^_app\/immutable\/(assets|workers)\//.test(relativePath)) return true;
	const [topLevel] = relativePath.split('/');
	return topLevel.startsWith('wasm-') || RUNTIME_TOP_LEVEL_DIRS.has(topLevel);
}

/** @param {string} filePath */
function hasCompressibleExtension(filePath) {
	const normalizedPath = filePath.toLowerCase();
	if (INERT_JAVASCRIPT_SUFFIXES.some((suffix) => normalizedPath.endsWith(suffix))) return false;
	if (PRECOMPRESSED_SUFFIXES.some((suffix) => normalizedPath.endsWith(suffix))) return false;
	const extension = path.extname(filePath).toLowerCase();
	if (!extension) return true;
	if (PRECOMPRESSED_EXTENSIONS.has(extension)) return false;
	return COMPRESSIBLE_EXTENSIONS.has(extension);
}

/**
 * @param {string} rootDir
 * @param {string} filePath
 * @param {import('node:fs').Stats} fileStats
 */
function isCompressibleFile(rootDir, filePath, fileStats) {
	if (!isUnderCompressibleRuntime(rootDir, filePath)) return false;
	if (!hasCompressibleExtension(filePath)) return false;
	if (path.basename(filePath) === MANIFEST_FILE_NAME) return false;
	return fileStats.size >= STATIC_RUNTIME_MIN_COMPRESS_BYTES;
}

/** @param {string} rootDir @returns {Promise<string[]>} */
async function collectFiles(rootDir) {
	const entries = await readdir(rootDir, { withFileTypes: true });
	/** @type {string[]} */
	const files = [];
	for (const entry of entries) {
		const entryPath = path.join(rootDir, entry.name);
		if (entry.isDirectory()) {
			files.push(...(await collectFiles(entryPath)));
			continue;
		}
		if (entry.isFile()) files.push(entryPath);
	}
	return files.sort();
}

/** @param {Buffer} bytes @param {string} filePath */
function gzipOriginalSize(bytes, filePath) {
	if (bytes.byteLength < 18 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
		throw new Error(`invalid gzip runtime asset at ${filePath}`);
	}
	// gzip ISIZE is exact for these single-member runtime assets, which are all below 4 GiB.
	return bytes.readUInt32LE(bytes.byteLength - 4);
}

/** @param {string} rootDir @returns {Promise<{ assets?: unknown }>} */
async function readExistingCompressedAssetManifest(rootDir) {
	const manifest = await readFile(path.join(rootDir, MANIFEST_FILE_NAME), 'utf8')
		.then((value) => /** @type {unknown} */ (JSON.parse(value)))
		.catch(() => /** @type {unknown} */ ({}));
	return manifest && typeof manifest === 'object'
		? /** @type {{ assets?: unknown }} */ (manifest)
		: {};
}

/**
 * @param {string} rootDir
 * @param {CompressedAsset[]} compressed
 * @param {string[]} files
 * @returns {Promise<CompressedManifestEntry[]>}
 */
async function collectCompressedManifestEntries(rootDir, compressed, files) {
	const existingManifest = await readExistingCompressedAssetManifest(rootDir);
	/** @type {Set<string>} */
	const assetPaths = new Set();
	if (Array.isArray(existingManifest.assets)) {
		for (const assetPath of existingManifest.assets) {
			if (typeof assetPath === 'string') assetPaths.add(assetPath);
		}
	}
	for (const entry of compressed) {
		assetPaths.add(relativeToRoot(rootDir, entry.originalPath));
	}
	for (const filePath of files) {
		if (!filePath.endsWith('.gz')) continue;
		const originalPath = filePath.slice(0, -3);
		// Canonical .tar.gz archives are not aliases for .tar URLs. Entries from
		// archives compressed here are already retained above or in the manifest.
		if (path.extname(originalPath).toLowerCase() === '.tar') continue;
		if (!isUnderCompressibleRuntime(rootDir, originalPath)) continue;
		if (!hasCompressibleExtension(originalPath)) continue;
		if (path.basename(originalPath) === MANIFEST_FILE_NAME) continue;
		assetPaths.add(relativeToRoot(rootDir, originalPath));
	}
	/** @type {CompressedManifestEntry[]} */
	const entries = [];
	for (const assetPath of [...assetPaths].sort()) {
		const originalPath = path.resolve(rootDir, assetPath);
		if (relativeToRoot(rootDir, originalPath) !== assetPath) continue;
		if (!isUnderCompressibleRuntime(rootDir, originalPath)) continue;
		if (!hasCompressibleExtension(originalPath)) continue;
		const compressedPath = `${originalPath}.gz`;
		const compressedBytes = await readFile(compressedPath).catch(() => null);
		if (!compressedBytes) continue;
		entries.push({
			assetPath,
			originalSize: gzipOriginalSize(compressedBytes, compressedPath)
		});
	}
	return entries;
}

/** @param {Buffer} bytes */
function sha256(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}

/** @param {string} filePath @returns {Promise<CompressedAsset>} */
async function compressFile(filePath) {
	const sourceBytes = await readFile(filePath);
	const compressedBytes = gzipSync(sourceBytes, { level: 9 });
	const compressedPath = `${filePath}.gz`;
	const existingCompressedBytes = await readFile(compressedPath).catch(() => null);
	if (!existingCompressedBytes || sha256(existingCompressedBytes) !== sha256(compressedBytes)) {
		await mkdir(path.dirname(compressedPath), { recursive: true });
		await writeFile(compressedPath, compressedBytes);
	}
	return {
		compressedPath,
		compressedSize: compressedBytes.byteLength,
		originalPath: filePath,
		originalSize: sourceBytes.byteLength
	};
}

/** @param {string} rootDir @param {CompressedAsset[]} compressed @param {string[]} files */
async function writeCompressedAssetManifest(rootDir, compressed, files) {
	const entries = await collectCompressedManifestEntries(rootDir, compressed, files);
	const assets = entries.map((entry) => entry.assetPath);
	const sizes = Object.fromEntries(entries.map((entry) => [entry.assetPath, entry.originalSize]));
	const manifestPath = path.join(rootDir, MANIFEST_FILE_NAME);
	await writeAtomic(manifestPath, `${JSON.stringify({ assets, sizes }, null, 2)}\n`);
	return assets;
}

/** @param {string} filePath @param {Buffer | string} contents */
async function writeAtomic(filePath, contents) {
	const temporaryPath = `${filePath}.tmp-${process.pid}`;
	try {
		await writeFile(temporaryPath, contents);
		await rename(temporaryPath, filePath);
	} finally {
		await rm(temporaryPath, { force: true });
	}
}

/** @param {string} assetPath */
function needsDirectUrl(assetPath) {
	// Lean verifies this index directly. Browsers also fetch the bundled Worker
	// entry modules and their imports before a service worker controls the page.
	return (
		assetPath === 'wasm-lean4/lean-init.index.json' ||
		/^_app\/immutable\/workers\/.+\.m?js$/u.test(assetPath)
	);
}

/** @param {{ rootDir?: string }} [options] */
export async function compressStaticRuntimeAssets({ rootDir = STATIC_DIR } = {}) {
	const rootStats = await stat(rootDir).catch(() => null);
	if (!rootStats?.isDirectory()) {
		throw new Error(`runtime asset root directory was not found at ${rootDir}`);
	}

	/** @type {CompressedAsset[]} */
	const compressed = [];
	const files = await collectFiles(rootDir);
	const existing = new Set(files);
	for (const filePath of files) {
		// A previous release or build cache may contain just the gzip delivery.
		if (filePath.endsWith('.gz')) {
			const identityPath = filePath.slice(0, -3);
			if (
				!existing.has(identityPath) &&
				needsDirectUrl(relativeToRoot(rootDir, identityPath))
			) {
				await writeAtomic(identityPath, gunzipSync(await readFile(filePath)));
			}
		}
		const fileStats = await stat(filePath);
		if (!isCompressibleFile(rootDir, filePath, fileStats)) continue;
		compressed.push(await compressFile(filePath));
	}
	const manifestAssets = await writeCompressedAssetManifest(rootDir, compressed, files);
	for (const entry of compressed) {
		if (!needsDirectUrl(relativeToRoot(rootDir, entry.originalPath)))
			await rm(entry.originalPath);
	}
	return { compressed, manifestAssets, rootDir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === THIS_FILE) {
	const targetArg = process.argv[2] || 'static';
	const result = await compressStaticRuntimeAssets({
		rootDir: rootDirFromArg(targetArg)
	});
	for (const entry of result.compressed) {
		const originalRelativePath = relativeToRoot(result.rootDir, entry.originalPath);
		const compressedRelativePath = relativeToRoot(result.rootDir, entry.compressedPath);
		const savedBytes = entry.originalSize - entry.compressedSize;
		console.log(
			`${originalRelativePath} -> ${compressedRelativePath} (${entry.originalSize} -> ${entry.compressedSize}, saved ${savedBytes})`
		);
	}
	console.log(
		`Compressed ${result.compressed.length} runtime assets and wrote ${result.manifestAssets.length} manifest entries for ${path.relative(REPO_ROOT, result.rootDir) || '.'}.`
	);
}
