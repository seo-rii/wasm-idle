import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { preparePinnedAssets } from './prepare-pinned-assets.mjs';
import { prepareOcamlBrowserWrapper } from './prepare-ocaml-browser-wrapper.mjs';
import { prepareClangdAssets } from './prepare-clangd-assets.mjs';
import { loadBundledProfile } from './verify-pinned-runtime-assets.mjs';
import { computeBundleFingerprint } from './sync-wasm-of-js-of-ocaml.mjs';
import { renderC3RunnerWorker } from './sync-wasm-c3.mjs';
import { renderLfortranRunnerWorker } from './sync-wasm-lfortran.mjs';

const THIS_FILE = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(THIS_FILE), '..');
const DEFAULT_MANIFEST_PATH = path.join(REPO_ROOT, 'scripts', 'browser-test-assets.v1.json');
const DEFAULT_SCALA_ASSET_DIR = path.join(REPO_ROOT, 'runtimes/wasm-scala/assets');
const DEFAULT_SCALA_LOCK_PATH = path.join(REPO_ROOT, 'runtimes/wasm-scala/assets.lock.json');
const DEFAULT_STATIC_DIR = path.join(REPO_ROOT, 'static');
const DEFAULT_CACHE_DIR = path.join(REPO_ROOT, '.cache', 'browser-test-assets');
const CHECKOUT_SHELL_ASSETS = new Set(
	['bash.webc.bin', 'distribution.json', 'page-config.json'].map(
		(name) => `artifacts/container-bash/readline-control/${name}`
	)
);
const ASSET_GROUPS = [
	'container',
	'clang',
	'clangd',
	'ocaml',
	'c3',
	'lfortran',
	'lean4',
	'commonlisp',
	'picat',
	'minizinc',
	'moonbit',
	'parigp',
	'dart',
	'scala'
];
const SUPPORTED_GROUPS = new Set(['all', ...ASSET_GROUPS]);

/**
 * @typedef {{
 *   group: string;
 *   source: string;
 *   target: string;
 *   size: number;
 *   sha256: string;
 *   decoded?: { size: number; sha256: string };
 * }} BrowserTestAsset
 */

/**
 * @typedef {{
 *   format: 'wasm-idle-browser-test-assets-v1';
 *   defaultBaseUrl: string;
 *   assets: BrowserTestAsset[];
 *   groupBaseUrls?: Record<string, string>;
 *   generatedWorkers?: ('c3' | 'lfortran')[];
 * }} BrowserTestAssetManifest
 */

/** @param {string} value */
function normalizeBaseUrl(value) {
	const url = new URL(value);
	if (!url.pathname.endsWith('/')) url.pathname += '/';
	return url;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isObject(value) {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value */
function parseManifest(value) {
	if (
		!isObject(value) ||
		value.format !== 'wasm-idle-browser-test-assets-v1' ||
		typeof value.defaultBaseUrl !== 'string' ||
		!Array.isArray(value.assets)
	) {
		throw new Error('browser test asset manifest has an invalid root shape');
	}
	if (value.groupBaseUrls !== undefined) {
		if (!isObject(value.groupBaseUrls)) throw new Error('Invalid browser asset group URLs');
		for (const [group, baseUrl] of Object.entries(value.groupBaseUrls)) {
			if (!ASSET_GROUPS.includes(group) || typeof baseUrl !== 'string')
				throw new Error('Invalid browser asset group URL');
			normalizeBaseUrl(baseUrl);
		}
	}
	if (
		value.generatedWorkers !== undefined &&
		(!Array.isArray(value.generatedWorkers) ||
			value.generatedWorkers.some((group) => group !== 'c3' && group !== 'lfortran') ||
			new Set(value.generatedWorkers).size !== value.generatedWorkers.length)
	) {
		throw new Error('Invalid generated browser worker groups');
	}
	const seen = new Set();
	for (const asset of value.assets) {
		if (
			!isObject(asset) ||
			!ASSET_GROUPS.includes(String(asset.group)) ||
			typeof asset.source !== 'string' ||
			asset.source.length === 0 ||
			typeof asset.target !== 'string' ||
			asset.target.length === 0 ||
			typeof asset.size !== 'number' ||
			!Number.isSafeInteger(asset.size) ||
			asset.size < 0 ||
			typeof asset.sha256 !== 'string' ||
			!/^[0-9a-f]{64}$/u.test(asset.sha256)
		) {
			throw new Error('browser test asset manifest contains invalid asset metadata');
		}
		if (
			asset.decoded !== undefined &&
			(!isObject(asset.decoded) ||
				!Number.isSafeInteger(asset.decoded.size) ||
				Number(asset.decoded.size) <= 0 ||
				typeof asset.decoded.sha256 !== 'string' ||
				!/^[0-9a-f]{64}$/u.test(asset.decoded.sha256))
		) {
			throw new Error('browser test asset manifest contains invalid decoded metadata');
		}
		const key = `${asset.group}\0${asset.target}`;
		if (
			Array.isArray(value.generatedWorkers) &&
			value.generatedWorkers.includes(asset.group) &&
			asset.target === `wasm-${asset.group}/runner-worker.js`
		) {
			throw new Error('Generated browser workers must not also be downloaded');
		}
		if (seen.has(key))
			throw new Error(`duplicate browser test asset: ${asset.group}/${asset.target}`);
		seen.add(key);
	}
	return /** @type {BrowserTestAssetManifest} */ (value);
}

/** @param {'c3' | 'lfortran'} group */
async function loadGeneratedWorker(group) {
	if (group === 'c3') {
		const { bundledC3Profile, bundledC3WorkerReceipt } = await loadBundledProfile(
			new URL('../src/lib/playground/wasmC3Version.ts', import.meta.url)
		);
		return {
			receipt: bundledC3WorkerReceipt,
			render: () => renderC3RunnerWorker(bundledC3Profile)
		};
	}
	const { WASM_LFORTRAN_PROFILE } = await loadBundledProfile(
		new URL('../src/lib/playground/wasmLfortranVersion.ts', import.meta.url)
	);
	const lock = JSON.parse(
		await readFile(new URL('./wasm-lfortran-assets.lock.json', import.meta.url), 'utf8')
	);
	return {
		receipt: WASM_LFORTRAN_PROFILE.workerReceipt,
		render: () => renderLfortranRunnerWorker(lock)
	};
}

/** @param {BrowserTestAsset[]} assets @param {string} targetRoot @param {URL} baseUrl @param {{ bypassCookie: string; fetchImpl: typeof fetch; timeoutMs: number }} options */
async function installAssets(assets, targetRoot, baseUrl, { bypassCookie, fetchImpl, timeoutMs }) {
	return preparePinnedAssets({
		assets: assets.map((asset) => ({
			sourcePath: asset.source,
			targetPath: asset.target,
			size: asset.size,
			sha256: asset.sha256
		})),
		targetRoot,
		sourceBaseUrl: baseUrl.href,
		label: 'browser test',
		userAgent: 'wasm-idle-browser-test-assets',
		bypassCookie,
		fetchImpl,
		timeoutMs
	});
}

/** @param {string[]} groups */
export function normalizeBrowserTestAssetGroups(groups) {
	const positionalGroups = groups[0] === '--' ? groups.slice(1) : groups;
	const requested = positionalGroups.length > 0 ? positionalGroups : ['all'];
	for (const group of requested) {
		if (!SUPPORTED_GROUPS.has(group))
			throw new Error(`Unknown browser test asset group: ${group}`);
	}
	if (requested.includes('all'))
		return ASSET_GROUPS.filter((group) => group !== 'clangd' && group !== 'moonbit');
	return [...new Set(requested)];
}

/**
 * @param {{
 *   groups?: string[];
 *   manifestPath?: string;
 *   scalaAssetDir?: string;
 *   scalaLockPath?: string;
 *   staticDir?: string;
 *   cacheDir?: string;
 *   versionModulePath?: string;
 *   temporaryParentDir?: string;
 *   prepareOcamlWrapper?: (options: { sourceRoot: string; staticDir: string; versionModulePath?: string; temporaryParentDir?: string }) => Promise<unknown>;
 *   baseUrl?: string;
 *   clangdSourceDir?: string;
 *   clangdReceiptPath?: string;
 *   bypassCookie?: string;
 *   fetchImpl?: typeof fetch;
 *   timeoutMs?: number;
 *   prepareLean4?: typeof import('./sync-wasm-lean4.mjs').syncWasmLean4Assets;
 *   prepareCommonLisp?: typeof import('./sync-wasm-commonlisp.mjs').syncWasmCommonLispAssets;
 *   prepareMoonbit?: typeof import('./sync-wasm-moonbit.mjs').syncWasmMoonbitAssets;
 *   moonbitLocalResearchOnly?: boolean;
 *   prepareDart?: typeof import('./sync-wasm-dart.mjs').syncWasmDartAssets;
 * }} [options]
 */
export async function prepareBrowserTestAssets({
	groups = ['all'],
	manifestPath = DEFAULT_MANIFEST_PATH,
	staticDir = DEFAULT_STATIC_DIR,
	scalaAssetDir = DEFAULT_SCALA_ASSET_DIR,
	scalaLockPath = DEFAULT_SCALA_LOCK_PATH,
	cacheDir = DEFAULT_CACHE_DIR,
	versionModulePath,
	temporaryParentDir,
	prepareOcamlWrapper = prepareOcamlBrowserWrapper,
	baseUrl,
	clangdSourceDir = manifestPath === DEFAULT_MANIFEST_PATH &&
	!baseUrl &&
	!process.env.WASM_IDLE_TEST_ASSET_BASE_URL
		? process.env.WASM_IDLE_TEST_CLANGD_SOURCE_DIR
		: undefined,
	clangdReceiptPath,
	bypassCookie = process.env.WASM_IDLE_TEST_BYPASS_COOKIE || '',
	fetchImpl = fetch,
	timeoutMs = 120_000,
	prepareLean4 = async (options) =>
		(await import('./sync-wasm-lean4.mjs')).syncWasmLean4Assets(options),
	prepareCommonLisp = async (options) =>
		(await import('./sync-wasm-commonlisp.mjs')).syncWasmCommonLispAssets(options),
	moonbitLocalResearchOnly = false,
	prepareMoonbit = async (options) =>
		(await import('./sync-wasm-moonbit.mjs')).syncWasmMoonbitAssets(options),
	prepareDart = async (options) =>
		(await import('./sync-wasm-dart.mjs')).syncWasmDartAssets(options)
} = {}) {
	const manifest = parseManifest(JSON.parse(await readFile(manifestPath, 'utf8')));
	const selectedGroups = normalizeBrowserTestAssetGroups(groups);
	if (selectedGroups.includes('moonbit') && moonbitLocalResearchOnly !== true)
		throw new Error(
			'MoonBit asset preparation is blocked pending MPSL §14 service-license review; see docs/moonbit.md.'
		);
	const compressionManifest = path.join(staticDir, 'compressed-runtime-assets.v1.json');
	const compressedTargets = (await stat(compressionManifest).catch(() => null))
		? new Set(JSON.parse(await readFile(compressionManifest, 'utf8')).assets)
		: new Set();
	const resolvedBaseUrl = normalizeBaseUrl(
		baseUrl || process.env.WASM_IDLE_TEST_ASSET_BASE_URL || manifest.defaultBaseUrl
	);
	let downloaded = 0;
	let reused = 0;
	let copied = 0;
	let preparedClangd = false;
	const useCurrentClangdReceipt =
		!!clangdSourceDir ||
		!!clangdReceiptPath ||
		(manifestPath === DEFAULT_MANIFEST_PATH &&
			!baseUrl &&
			!process.env.WASM_IDLE_TEST_ASSET_BASE_URL);

	for (const group of selectedGroups) {
		if (group === 'moonbit') {
			await prepareMoonbit({
				targetDir: path.join(staticDir, 'wasm-moonbit'),
				localResearchOnly: true
			});
			continue;
		}
		if (group === 'dart') {
			await prepareDart({ targetDir: path.join(staticDir, 'wasm-dart') });
			continue;
		}
		if (group === 'scala') {
			/** @type {{repository: string; revision: string; files: {path: string; bytes: number; sha256: string}[]}} */
			const lock = JSON.parse(await readFile(scalaLockPath, 'utf8'));
			const result = await installAssets(
				lock.files.map((entry) => ({
					group: 'scala',
					source: entry.path,
					target: entry.path,
					size: entry.bytes,
					sha256: entry.sha256
				})),
				scalaAssetDir,
				new URL(
					`https://raw.githubusercontent.com/${lock.repository}/${lock.revision}/compiler/browser-ide/assets/`
				),
				{ bypassCookie: '', fetchImpl, timeoutMs }
			);
			downloaded += result.downloaded;
			reused += result.reused;
			continue;
		}
		if (group === 'picat') {
			await (
				await import('./sync-wasm-picat.mjs')
			).syncWasmPicatAssets({ targetDir: path.join(staticDir, 'wasm-picat'), fetchImpl });
			continue;
		}
		if (group === 'minizinc') {
			await (
				await import('./sync-wasm-minizinc.mjs')
			).syncWasmMiniZincAssets({
				targetDir: path.join(staticDir, 'wasm-minizinc'),
				fetchImpl
			});
			continue;
		}
		if (group === 'parigp') {
			await (
				await import('./sync-wasm-parigp.mjs')
			).syncWasmPariGpAssets({ targetDir: path.join(staticDir, 'wasm-parigp'), fetchImpl });
			continue;
		}
		if (group === 'lean4' || group === 'commonlisp') {
			const prepareRuntime = group === 'lean4' ? prepareLean4 : prepareCommonLisp;
			await prepareRuntime({ targetDir: path.join(staticDir, `wasm-${group}`), fetchImpl });
			continue;
		}
		if (
			useCurrentClangdReceipt &&
			(group === 'clang' || group === 'clangd') &&
			!preparedClangd
		) {
			const result = await prepareClangdAssets({
				receiptPath: clangdReceiptPath || path.join(staticDir, 'clang/runtime-build.json'),
				staticDir,
				baseUrl:
					baseUrl ||
					process.env.WASM_IDLE_TEST_ASSET_BASE_URL ||
					manifest.groupBaseUrls?.clangd,
				sourceDir: clangdSourceDir,
				bypassCookie,
				fetchImpl,
				timeoutMs
			});
			downloaded += result.downloaded;
			reused += result.reused;
			if ('copied' in result && typeof result.copied === 'number') copied += result.copied;
			preparedClangd = true;
		}
		const assets = manifest.assets.filter(
			(candidate) =>
				candidate.group === group &&
				!(useCurrentClangdReceipt && candidate.target.startsWith('clangd/'))
		);
		const inputRoot =
			group === 'ocaml'
				? path.join(
						cacheDir,
						createHash('sha256').update(JSON.stringify(assets)).digest('hex')
					)
				: staticDir;
		const groupBaseUrl = normalizeBaseUrl(
			baseUrl ||
				process.env.WASM_IDLE_TEST_ASSET_BASE_URL ||
				manifest.groupBaseUrls?.[group] ||
				resolvedBaseUrl.href
		);
		const mirrorContainer =
			group === 'container' && (baseUrl || process.env.WASM_IDLE_TEST_ASSET_BASE_URL);
		const directAssets = [];
		for (const asset of assets.filter((asset) => !asset.decoded)) {
			if (
				group === 'container' &&
				!mirrorContainer &&
				CHECKOUT_SHELL_ASSETS.has(asset.source)
			) {
				const result = await installAssets([asset], inputRoot, groupBaseUrl, {
					bypassCookie: '',
					fetchImpl: async () =>
						new Response(await readFile(path.join(REPO_ROOT, asset.source))),
					timeoutMs
				});
				copied += result.downloaded;
				reused += result.reused;
			} else {
				// A container mirror serves the assembled website paths.
				directAssets.push(mirrorContainer ? { ...asset, source: asset.target } : asset);
			}
		}
		const result = await installAssets(directAssets, inputRoot, groupBaseUrl, {
			bypassCookie,
			fetchImpl,
			timeoutMs
		});
		downloaded += result.downloaded;
		reused += result.reused;
		for (const asset of assets.filter((asset) => asset.decoded)) {
			const receipt = /** @type {{ size: number; sha256: string }} */ (asset.decoded);
			const encodedRoot = path.join(cacheDir, 'encoded');
			const result = await installAssets([asset], encodedRoot, groupBaseUrl, {
				bypassCookie,
				fetchImpl,
				timeoutMs
			});
			const encoded = await readFile(path.join(encodedRoot, asset.target));
			const bytes = gunzipSync(encoded, {
				maxOutputLength: receipt.size
			});
			if (
				bytes.length !== receipt.size ||
				createHash('sha256').update(bytes).digest('hex') !== receipt.sha256
			) {
				throw new Error(
					`Decoded browser test asset failed receipt validation: ${asset.target}`
				);
			}
			const target = path.resolve(inputRoot, asset.target);
			if (!target.startsWith(path.resolve(inputRoot) + path.sep))
				throw new Error('Decoded browser test asset escapes the target directory');
			await mkdir(path.dirname(target), { recursive: true });
			if (compressedTargets.has(asset.target)) {
				await writeFile(`${target}.gz`, encoded);
				await rm(target, { force: true });
			} else {
				await writeFile(target, bytes);
			}
			downloaded += result.downloaded;
			reused += result.reused;
		}
		if (group === 'ocaml') {
			await prepareOcamlWrapper({
				sourceRoot: inputRoot,
				staticDir,
				...(versionModulePath ? { versionModulePath } : {}),
				...(temporaryParentDir ? { temporaryParentDir } : {})
			});
		}
		if (manifest.generatedWorkers?.some((generatedGroup) => generatedGroup === group)) {
			const { receipt, render } = await loadGeneratedWorker(
				/** @type {'c3' | 'lfortran'} */ (group)
			);
			const bytes = await render();
			if (
				bytes.length !== receipt.bytes ||
				createHash('sha256').update(bytes).digest('hex') !== receipt.sha256
			) {
				throw new Error(`Generated browser worker failed receipt validation: ${group}`);
			}
			const target = path.join(staticDir, `wasm-${group}/runner-worker.js`);
			await mkdir(path.dirname(target), { recursive: true });
			await writeFile(target, bytes);
		}
	}

	return {
		baseUrl: resolvedBaseUrl.href,
		downloaded,
		groups: selectedGroups,
		reused,
		...(copied ? { copied } : {})
	};
}

/** Check the bytes that the selected suites will actually serve, including reused builds.
 * @param {{ groups: string[]; staticDir?: string; manifestPath?: string; scalaAssetDir?: string; scalaLockPath?: string }} options
 */
export async function verifyBrowserTestAssets({
	groups,
	staticDir = DEFAULT_STATIC_DIR,
	manifestPath = DEFAULT_MANIFEST_PATH,
	scalaAssetDir = DEFAULT_SCALA_ASSET_DIR,
	scalaLockPath = DEFAULT_SCALA_LOCK_PATH
}) {
	const selectedGroups = normalizeBrowserTestAssetGroups(groups);
	const manifest = parseManifest(JSON.parse(await readFile(manifestPath, 'utf8')));
	if (selectedGroups.includes('scala')) {
		/** @type {{files: {path: string; bytes: number; sha256: string}[]}} */
		const lock = JSON.parse(await readFile(scalaLockPath, 'utf8'));
		for (const receipt of lock.files) {
			const filename = path.resolve(scalaAssetDir, receipt.path);
			if (!filename.startsWith(path.resolve(scalaAssetDir) + path.sep))
				throw new Error('Scala browser asset escapes its target directory');
			const bytes = await readFile(filename);
			if (
				bytes.length !== receipt.bytes ||
				createHash('sha256').update(bytes).digest('hex') !== receipt.sha256
			)
				throw new Error(`Required Scala browser asset receipt mismatch: ${receipt.path}`);
		}
	}
	const receipts = manifest.assets
		.filter((asset) => selectedGroups.includes(asset.group) && asset.group !== 'ocaml')
		.map((asset) => ({ target: asset.target, ...(asset.decoded || asset) }));
	for (const group of manifest.generatedWorkers || []) {
		if (!selectedGroups.includes(group)) continue;
		const { receipt } = await loadGeneratedWorker(group);
		receipts.push({
			target: `wasm-${group}/runner-worker.js`,
			size: receipt.bytes,
			sha256: receipt.sha256
		});
	}
	if (selectedGroups.includes('ocaml')) {
		const { WASM_OCAML_RUNTIME_PROFILE: profile } = await loadBundledProfile(
			new URL('../src/lib/playground/wasmOcamlVersion.ts', import.meta.url)
		);
		const fingerprint = await computeBundleFingerprint(
			[
				path.join(staticDir, 'wasm-of-js-of-ocaml/browser-native'),
				path.join(staticDir, 'wasm-of-js-of-ocaml/browser-native-bundle')
			],
			{
				compressedManifestPath: path.join(staticDir, 'compressed-runtime-assets.v1.json'),
				preserveCompressedPaths: manifest.assets
					.filter((asset) => asset.group === 'ocaml')
					.map((asset) => path.join(staticDir, asset.target))
			}
		);
		if (fingerprint !== profile.fingerprint)
			throw new Error('Required OCaml browser bundle fingerprint mismatch');
	}
	if (selectedGroups.includes('moonbit')) {
		const manifest = JSON.parse(
			await readFile(path.join(REPO_ROOT, 'static/wasm-moonbit/upstream.json'), 'utf8')
		);
		const { WASM_MOONBIT_RUNTIME: profile } = await loadBundledProfile(
			new URL('../src/lib/playground/wasmMoonbitVersion.ts', import.meta.url)
		);
		for (const [name, pin] of Object.entries({
			...manifest.assets,
			...manifest.notices,
			'runner-worker.js': profile.worker
		}))
			receipts.push({ target: `wasm-moonbit/${name}`, size: pin.bytes, sha256: pin.sha256 });
	}
	if (selectedGroups.includes('dart')) {
		const manifest = JSON.parse(
			await readFile(path.join(REPO_ROOT, 'static/wasm-dart/upstream.json'), 'utf8')
		);
		const { WASM_DART_RUNTIME: profile } = await loadBundledProfile(
			new URL('../src/lib/playground/wasmDartVersion.ts', import.meta.url)
		);
		for (const [name, receipt] of Object.entries({
			...manifest.assets,
			'LICENSE.txt': manifest.license,
			'runner-worker.js': profile.worker
		}))
			receipts.push({
				target: `wasm-dart/${name}`,
				size: receipt.bytes,
				sha256: receipt.sha256
			});
	}
	if (selectedGroups.includes('picat')) {
		const { WASM_PICAT_PROFILE: profile } = await loadBundledProfile(
			new URL('../src/lib/playground/wasmPicatVersion.ts', import.meta.url)
		);
		for (const [name, receipt] of Object.entries({
			...profile.storage,
			...profile.notices,
			'runner-worker.js': profile.workerReceipt
		})) {
			receipts.push({
				target: `wasm-picat/${name}`,
				size: receipt.bytes,
				sha256: receipt.sha256
			});
		}
	}
	if (selectedGroups.includes('minizinc')) {
		const { WASM_MINIZINC_PROFILE: profile } = await loadBundledProfile(
			new URL('../src/lib/playground/wasmMiniZincVersion.ts', import.meta.url)
		);
		for (const [name, receipt] of Object.entries({
			...profile.storage,
			...profile.notices,
			'runner-worker.js': profile.workerReceipt
		})) {
			receipts.push({
				target: `wasm-minizinc/${name}`,
				size: receipt.bytes,
				sha256: receipt.sha256
			});
		}
	}
	if (selectedGroups.includes('parigp')) {
		const { WASM_PARIGP_PROFILE: profile } = await loadBundledProfile(
			new URL('../src/lib/playground/wasmPariGpVersion.ts', import.meta.url)
		);
		for (const [name, receipt] of Object.entries({
			...profile.delivery,
			'runner-worker.js': profile.workerReceipt
		})) {
			receipts.push({
				target: `wasm-parigp/${name}`,
				size: receipt.bytes,
				sha256: receipt.sha256
			});
		}
	}
	for (const group of ['lean4', 'commonlisp']) {
		if (!selectedGroups.includes(group)) continue;
		// Node verification needs the self-contained metadata before the SDK is built.
		const exports = await loadBundledProfile(
			new URL(
				group === 'lean4'
					? '../packages/llvm-core/runtime/lean4/src/profile.ts'
					: '../src/lib/playground/wasmCommonLispVersion.ts',
				import.meta.url
			)
		);
		const profile =
			exports[group === 'lean4' ? 'WASM_LEAN4_PROFILE' : 'WASM_COMMONLISP_PROFILE'];
		const lock = JSON.parse(
			await readFile(new URL(`./wasm-${group}-assets.lock.json`, import.meta.url), 'utf8')
		);
		for (const [name, receipt] of Object.entries({
			...profile.assets,
			...Object.fromEntries(
				Object.values(lock.cooperative?.assets ?? {}).map((asset) => [asset.path, asset])
			),
			...lock.notices,
			'runner-worker.js': profile.workerReceipt
		})) {
			const storedName =
				group === 'commonlisp' && name === 'ecl.wasm.gz' ? 'ecl.wasm.gz.bin' : name;
			receipts.push({
				target: `wasm-${group}/${storedName}`,
				size: receipt.bytes,
				sha256: receipt.sha256
			});
		}
	}
	const compressedPath = path.join(staticDir, 'compressed-runtime-assets.v1.json');
	const compressed = (await stat(compressedPath).catch(() => null))
		? new Set(JSON.parse(await readFile(compressedPath, 'utf8')).assets)
		: new Set();
	for (const receipt of receipts) {
		const target = path.resolve(staticDir, receipt.target);
		if (!target.startsWith(path.resolve(staticDir) + path.sep))
			throw new Error('Browser test asset escapes the target directory');
		const stored = target + (compressed.has(receipt.target) ? '.gz' : '');
		const metadata = await stat(stored).catch(() => null);
		if (!metadata?.isFile() || metadata.size > receipt.size + 65_536)
			throw new Error(`Missing or oversized required browser test asset: ${receipt.target}`);
		const encoded = await readFile(stored);
		const bytes = compressed.has(receipt.target)
			? gunzipSync(encoded, { maxOutputLength: receipt.size })
			: encoded;
		if (
			bytes.length !== receipt.size ||
			createHash('sha256').update(bytes).digest('hex') !== receipt.sha256
		)
			throw new Error(`Required browser test asset size/SHA-256 mismatch: ${receipt.target}`);
	}
	return { groups: selectedGroups, assetCount: receipts.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const result = await prepareBrowserTestAssets({ groups: process.argv.slice(2) });
	console.log(
		`Prepared browser test assets for ${result.groups.join(', ')} from ${result.baseUrl} (${result.downloaded} downloaded, ${'copied' in result ? result.copied : 0} copied, ${result.reused} reused).`
	);
}
