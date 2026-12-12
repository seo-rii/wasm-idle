import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
	mkdtemp,
	mkdir,
	readFile,
	realpath,
	rename,
	rm,
	symlink,
	writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { transform } from 'esbuild';
import ts from 'typescript';
import { release } from '../src/lib/playground/container/release.ts';
import { selectPageContainerSource } from './lib/page-container-source.mjs';
import {
	prepareWebsiteAssetDelivery,
	verifyPreparedPageContainer,
	websiteReleaseModule,
	websiteShellThreadModule
} from './prepare-page-container.mjs';

const packageTemplate = JSON.parse(
	await readFile(new URL('../packages/container/package.json', import.meta.url), 'utf8')
);

const releaseURL = new URL('../src/lib/playground/container/release.ts', import.meta.url);

test('cached page preparation requires the Bash image and metadata selected by the website', async (t) => {
	const output = await mkdtemp(join(tmpdir(), 'cached-page-container-'));
	t.after(() => rm(output, { recursive: true, force: true }));
	const artifacts = new URL('../artifacts/container-bash/readline-control/', import.meta.url);
	const page = JSON.parse(await readFile(new URL('page-config.json', artifacts), 'utf8'));
	const manifest = await readFile(new URL('distribution.json', artifacts));
	const webc = await readFile(new URL('bash.webc.bin', artifacts));
	const shell = release.distribution.packages.find((pkg) => pkg.id === 'shell');
	const bash = shell.assets.find((asset) => asset.id === 'bash');
	const objectPath = join(output, 'objects', bash.delivery.sha256, 'bash.webc.bin');
	const pagePath = join(output, 'page-config.json');
	const distributionPath = join(output, 'distribution.json');
	const verify = () => verifyPreparedPageContainer(output, release);
	await mkdir(dirname(objectPath), { recursive: true });
	await writeFile(objectPath, webc);
	await writeFile(distributionPath, manifest);
	await writeFile(pagePath, JSON.stringify(page));
	await verify();

	await writeFile(pagePath, JSON.stringify({ ...page, manifestSha256: '0'.repeat(64) }));
	await assert.rejects(verify);
	await writeFile(pagePath, JSON.stringify({ ...page, hostHash: '0'.repeat(64) }));
	await assert.rejects(verify);
	await writeFile(pagePath, JSON.stringify(page));

	await writeFile(distributionPath, Buffer.concat([manifest, Buffer.from('\n')]));
	await assert.rejects(verify);
	await writeFile(distributionPath, manifest);

	await rm(objectPath);
	await assert.rejects(verify);
	const damaged = Buffer.from(webc);
	damaged[0] ^= 1;
	await writeFile(objectPath, damaged);
	await assert.rejects(verify);
	await writeFile(objectPath, webc);
	await verify();

	const source = Buffer.from('corresponding source archive fixture');
	const sourceReceipt = {
		bytes: source.length,
		sha256: createHash('sha256').update(source).digest('hex')
	};
	const sourceFile = { package: 'bash', path: 'bash-source-materials.tar.gz', ...sourceReceipt };
	const sourcePath = join(output, 'sources', sourceFile.path);
	await mkdir(dirname(sourcePath));
	await writeFile(sourcePath, source);
	const provenance = {
		bash: {
			artifacts: {
				webc: { bytes: webc.length, sha256: bash.delivery.sha256 },
				sourceMaterials: sourceReceipt
			}
		},
		sourceFiles: [sourceFile]
	};
	const provenancePath = join(output, 'provenance.json');
	await writeFile(provenancePath, JSON.stringify(provenance));
	await verify();

	provenance.bash.artifacts.webc.sha256 = '0'.repeat(64);
	await writeFile(provenancePath, JSON.stringify(provenance));
	await assert.rejects(verify);
	provenance.bash.artifacts.webc.sha256 = bash.delivery.sha256;
	await writeFile(provenancePath, JSON.stringify(provenance));
	await writeFile(sourcePath, Buffer.alloc(source.length));
	await assert.rejects(verify);
});

test('generated full and layered releases satisfy the canonical owner configuration type', async () => {
	assert.equal(
		await readFile(
			new URL(`../static/wasix-shell-thread-${release.hostHash}.mjs`, import.meta.url),
			'utf8'
		),
		websiteShellThreadModule(release.hostHash)
	);
	const {
		sysrootLayers = {
			schemaVersion: 1,
			basePackage: 'llvm-sysroot-c',
			cxxPackage: 'llvm-sysroot-cxx',
			full: { sha256: 'a'.repeat(64), bytes: 1 }
		},
		...fullConfig
	} = release.config;
	const sources = new Map(
		[
			{ ...fullConfig, sysrootProfile: 'full' },
			{ ...fullConfig, sysrootProfile: 'c-base-v1', sysrootLayers }
		].map((config) => [
			fileURLToPath(new URL(`type-check-${config.sysrootProfile}.ts`, releaseURL)),
			websiteReleaseModule({ ...release, config }) +
				`\nconst checkConfiguration: (root: string) => Promise<{
					config: import('../../container/bash-profile.js').BashProfileConfiguration;
				}> = createWebsiteBashConfiguration;\n`
		])
	);
	const options = {
		noEmit: true,
		strict: true,
		skipLibCheck: true,
		target: ts.ScriptTarget.ES2022,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		types: []
	};
	const host = ts.createCompilerHost(options);
	const getSourceFile = host.getSourceFile.bind(host);
	host.getSourceFile = (path, languageVersion, ...args) =>
		sources.has(path)
			? ts.createSourceFile(path, sources.get(path), languageVersion, true)
			: getSourceFile(path, languageVersion, ...args);
	const program = ts.createProgram([...sources.keys()], options, host);
	assert.deepEqual(
		ts
			.getPreEmitDiagnostics(program)
			.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')),
		[]
	);
});

test('sysroot archives retain pinned bytes when using a portable delivery MIME', () => {
	const receipt = {
		bytes: 35328000,
		sha256: 'b5c51389ce2f2b404f8b354788aa4a19a65d7e4af746cf52d24e7276d2eabf7f',
		mediaType: 'application/x-tar'
	};
	const asset = {
		id: 'sysroot',
		encoding: 'identity',
		url: 'https://old.invalid/sysroot.tar',
		delivery: receipt,
		logical: receipt
	};
	const prepared = prepareWebsiteAssetDelivery(
		asset,
		'https://example.com/wasm-idle/container-app/'
	);
	assert.equal(
		prepared.url,
		`https://example.com/wasm-idle/container-app/objects/${receipt.sha256}/sysroot.tar.bin`
	);
	assert.deepEqual(prepared.delivery, { ...receipt, mediaType: 'application/octet-stream' });
	assert.deepEqual(prepared.logical, prepared.delivery);
	assert.equal(asset.delivery.mediaType, 'application/x-tar');
});

for (const capability of [true, false, undefined]) {
	test(`generated page configuration preserves the pinned Worker module-service capability: ${capability}`, async (t) => {
		const root = await mkdtemp(join(tmpdir(), 'page-container-capability-'));
		t.after(() => rm(root, { recursive: true, force: true }));
		const application = pathToFileURL(root + '/');
		const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
		Object.defineProperty(globalThis, 'location', {
			configurable: true,
			value: { href: application.href, origin: application.origin }
		});
		t.after(() => {
			if (location) Object.defineProperty(globalThis, 'location', location);
			else delete globalThis.location;
		});
		const hostHash = 'a'.repeat(64);
		const sdkDirectory = join(root, 'container-app/host', hostHash, 'sdk');
		await mkdir(sdkDirectory, { recursive: true });
		await writeFile(join(sdkDirectory, 'index.mjs'), 'export const pinned = true;\n');
		const { code } = await transform(
			websiteReleaseModule({
				baseURL: 'https://old.invalid/container-app/',
				hostHash,
				distribution: { packages: [] },
				config: {
					clangFilesystem: 'live',
					...(capability === undefined
						? {}
						: { clangModuleServices: capability, liveJspi: capability })
				}
			}),
			{ loader: 'ts', format: 'esm' }
		);
		const module = await import(
			`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
		);
		const { config, sdk } = await module.createWebsiteBashConfiguration(application.href);
		assert.equal(config.clangModuleServices, capability);
		assert.equal(config.liveJspi, capability);
		assert.equal(Object.hasOwn(config, 'clangModuleServices'), capability !== undefined);
		assert.equal(
			config.clangWorkerUrl,
			new URL(`container-app/host/${hostHash}/clang-worker.mjs`, application).href
		);
		assert.equal(
			config.sdkThreadEntryUrl,
			new URL(`wasix-shell-thread-${hostHash}.mjs`, application).href
		);
		assert.equal(sdk.pinned, true);
	});
}

test('prepared sysroot layers use portable gzip delivery with separate logical receipts', () => {
	const asset = {
		id: 'sysroot-c',
		url: 'https://old.invalid/base.tar.gz',
		encoding: 'gzip',
		delivery: { bytes: 123, sha256: 'a'.repeat(64), mediaType: 'application/octet-stream' },
		logical: { bytes: 456, sha256: 'b'.repeat(64), mediaType: 'application/x-tar' }
	};
	const prepared = prepareWebsiteAssetDelivery(asset, 'https://example.com/container-app/');
	assert.equal(
		prepared.url,
		`https://example.com/container-app/objects/${asset.delivery.sha256}/sysroot-c.tar.gz.bin`
	);
	assert.equal(prepared.encoding, 'gzip');
	assert.deepEqual(prepared.delivery, asset.delivery);
	assert.deepEqual(prepared.logical, { ...asset.logical, mediaType: 'application/octet-stream' });
});

async function fixture(t) {
	const root = await mkdtemp(join(tmpdir(), 'page-container-source-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const workspaceRoot = join(root, 'workspace');
	const workspacePackage = join(workspaceRoot, 'packages/container');
	const publishedPackage = join(root, 'published/container');
	for (const [packageRoot, version] of [
		[workspacePackage, '0.1.0-alpha.0'],
		[publishedPackage, '0.1.0']
	]) {
		await mkdir(packageRoot, { recursive: true });
		await writeFile(
			join(packageRoot, 'package.json'),
			JSON.stringify({ ...packageTemplate, version })
		);
		for (const entry of Object.values(packageTemplate.exports)) {
			const path = join(packageRoot, entry.import);
			await mkdir(dirname(path), { recursive: true });
			await writeFile(path, `export const version = '${version}';\n`);
		}
		for (const name of ['wasi-live', 'clang-live'])
			await writeFile(join(packageRoot, `dist/adapters/${name}/worker.js`), 'export {};\n');
	}
	return {
		root,
		workspaceRoot,
		workspacePackage,
		workspaceEntry: join(workspacePackage, 'dist/index.js'),
		publishedPackage,
		publishedEntry: join(publishedPackage, 'dist/index.js')
	};
}

test('explicit workspace selection ignores an older installed SDK and records the actual build identity', async (t) => {
	const paths = await fixture(t);
	const selected = await selectPageContainerSource({
		workspaceRoot: paths.workspaceRoot,
		source: 'workspace',
		resolvedEntry: paths.publishedEntry,
		requiresMetadata: true
	});
	assert.equal(selected.packageRoot, paths.workspacePackage);
	assert.equal(selected.aliases['@wasm-idle/container'], paths.workspaceEntry);
	assert.equal(selected.identity.version, '0.1.0-alpha.0');
	assert.equal(selected.identity.source, 'workspace');
	assert.equal(selected.identity.profile, 'virtual-metadata-v1');
	assert.equal(selected.clangModuleServices, true);
	assert.equal(selected.liveJspi, true);
	assert.equal(
		selected.identity.packageJsonSha256,
		createHash('sha256')
			.update(await readFile(join(paths.workspacePackage, 'package.json')))
			.digest('hex')
	);
	assert.equal(
		selected.identity.files['dist/adapters/wasi-live/worker.js'],
		createHash('sha256').update('export {};\n').digest('hex')
	);
	await writeFile(selected.entryPoints['live-worker'], 'export const changed = true;\n');
	const changed = await selectPageContainerSource({
		workspaceRoot: paths.workspaceRoot,
		source: 'workspace'
	});
	assert.notEqual(
		changed.identity.files['dist/adapters/wasi-live/worker.js'],
		selected.identity.files['dist/adapters/wasi-live/worker.js']
	);
});

test('ordinary workspace resolution accepts a local dist build on another volume', async (t) => {
	const paths = await fixture(t);
	const buildDirectory = join(paths.root, 'external-build');
	await mkdir(buildDirectory);
	await rename(join(paths.workspacePackage, 'dist'), join(buildDirectory, 'dist'));
	await symlink(join(buildDirectory, 'dist'), join(paths.workspacePackage, 'dist'), 'dir');
	const selected = await selectPageContainerSource({
		workspaceRoot: paths.workspaceRoot,
		resolvedEntry: await realpath(paths.workspaceEntry),
		requiresMetadata: true
	});
	assert.equal(selected.packageRoot, paths.workspacePackage);
	assert.equal(selected.identity.source, 'workspace');
});

test('an old installed package cannot silently replace the workspace SDK', async (t) => {
	const paths = await fixture(t);
	await assert.rejects(
		selectPageContainerSource({
			workspaceRoot: paths.workspaceRoot,
			resolvedEntry: paths.publishedEntry
		}),
		/explicitly select published for legacy assets/
	);
});

test('legacy published 0.1.0 preparation remains an explicit option', async (t) => {
	const paths = await fixture(t);
	const selected = await selectPageContainerSource({
		workspaceRoot: paths.workspaceRoot,
		source: 'published',
		resolvedEntry: paths.publishedEntry
	});
	assert.equal(selected.packageRoot, paths.publishedPackage);
	assert.equal(selected.identity.source, 'published');
	assert.equal(selected.identity.version, '0.1.0');
	assert.equal(selected.identity.profile, 'published-0.1.0');
	assert.equal(selected.clangModuleServices, false);
	assert.equal(selected.liveJspi, false);
	await assert.rejects(
		selectPageContainerSource({
			workspaceRoot: paths.workspaceRoot,
			source: 'published',
			resolvedEntry: paths.publishedEntry,
			requiresMetadata: true
		}),
		/metadata imports require the workspace Container SDK/
	);
	await assert.rejects(
		selectPageContainerSource({
			workspaceRoot: paths.workspaceRoot,
			source: 'published',
			resolvedEntry: paths.workspaceEntry
		}),
		/installed published Container package/
	);
});

test('the published compatibility path rejects unqualified versions', async (t) => {
	const paths = await fixture(t);
	await writeFile(
		join(paths.publishedPackage, 'package.json'),
		JSON.stringify({ ...packageTemplate, version: '0.2.0' })
	);
	await assert.rejects(
		selectPageContainerSource({
			workspaceRoot: paths.workspaceRoot,
			source: 'published',
			resolvedEntry: paths.publishedEntry
		}),
		/qualified legacy published SDK/
	);
});

test('source selection cannot redirect a trusted host export or supply an arbitrary path', async (t) => {
	const paths = await fixture(t);
	const modified = structuredClone(packageTemplate);
	modified.exports['./adapters/wasi-live'].import = '../../untrusted.js';
	await writeFile(join(paths.workspacePackage, 'package.json'), JSON.stringify(modified));
	await assert.rejects(
		selectPageContainerSource({ workspaceRoot: paths.workspaceRoot, source: 'workspace' }),
		/Fixed trusted Container export required/
	);
	await assert.rejects(
		selectPageContainerSource({
			workspaceRoot: paths.workspaceRoot,
			source: paths.publishedPackage
		}),
		/containerSource must be workspace or published/
	);
});

test('workspace preparation requires the built worker closure', async (t) => {
	const paths = await fixture(t);
	await rm(join(paths.workspacePackage, 'dist/adapters/wasi-live/worker.js'));
	await assert.rejects(
		selectPageContainerSource({ workspaceRoot: paths.workspaceRoot, source: 'workspace' }),
		{ code: 'ENOENT' }
	);
});
