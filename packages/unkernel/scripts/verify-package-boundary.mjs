#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const result = spawnSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], {
	cwd: fileURLToPath(root),
	encoding: 'utf8'
});
if (result.status !== 0) {
	process.stderr.write(result.stderr || String(result.error ?? 'npm pack failed'));
	process.exit(result.status ?? 1);
}

const packed = JSON.parse(result.stdout)[0];
const paths = new Set(packed.files.map(({ path }) => path));
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
assert.equal(manifest.name, '@wasm-idle/unkernel');
assert.deepEqual(Object.keys(manifest.dependencies), ['@wasm-idle/core']);
for (const field of ['peerDependencies', 'optionalDependencies']) assert.ok(!manifest[field]);

// A package import alone does not exercise the Worker URL. Check its complete
// emitted module closure so npm packaging cannot silently omit the entry script.
for (const path of [
	'dist/index.js',
	'dist/index.d.ts',
	'dist/guest-thread.js',
	'dist/guest-worker.js'
]) {
	assert.ok(paths.has(path), `unkernel package is missing ${path}`);
}
for (const target of Object.values(manifest.exports).flatMap((entry) =>
	typeof entry === 'string' ? [entry] : Object.values(entry)
)) {
	assert.ok(paths.has(target.replace(/^\.\//u, '')), `Unpacked export target: ${target}`);
}

const forbiddenPath =
	/(^|\/)(?:assets?|artifacts?|producer|static)(\/|$)|\.(?:a|bc|br|data|gz|map|o|pack|so|tar|tgz|wasm|zip|zst)$/iu;
for (const path of paths) {
	assert.ok(!forbiddenPath.test(path), `unkernel package contains a guest asset: ${path}`);
	if (!/\.(?:cjs|js|json|mjs|d\.ts)$/iu.test(path)) continue;
	const source = readFileSync(new URL(path, root), 'utf8');
	assert.ok(
		!/data:(?:application\/(?:octet-stream|wasm)|[^,]{0,100};base64),/iu.test(source) &&
			!/(?:AGFzbQ|f0VMRg)[A-Za-z0-9+/]{128}/u.test(source),
		`unkernel package contains an embedded guest payload: ${path}`
	);
	if (path === 'package.json') continue;
	const references = [
		...source.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?)['"]([^'"]+)['"]/gu),
		...source.matchAll(/\bnew URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/gu)
	];
	// A module Worker cannot use the page's import map. Its entry is bundled at build time.
	if (path === 'dist/guest-worker.js')
		assert.deepEqual(references, [], 'The guest Worker must be self-contained.');
	for (const [, reference] of references) {
		if (!reference.startsWith('.')) {
			assert.ok(
				reference === '@wasm-idle/core',
				`Unexpected unkernel dependency in ${path}: ${reference}`
			);
			continue;
		}
		// Declarations refer to other declarations using the corresponding .js specifier.
		// Type-only modules and standalone copies of bundled Worker code stay out of npm.
		const target = path.endsWith('.d.ts') ? reference.replace(/\.js$/u, '.d.ts') : reference;
		const resolved = posix.normalize(posix.join(posix.dirname(path), target));
		assert.ok(paths.has(resolved), `unkernel package omits ${reference} referenced by ${path}`);
	}
}

const thread = readFileSync(new URL('dist/guest-thread.js', root), 'utf8');
assert.match(thread, /new URL\(['"]\.\/guest-worker\.js['"],\s*import\.meta\.url\)/u);
// An asset without a digest would load unchecked.
const { duranteDelta } = await import(new URL('dist/durante.js', root));
const { gconv, localeFiles, unkernelAssets, zoneinfo } = await import(
	new URL('dist/asset-lock.js', root)
);
const { sdk, ...pinned } = unkernelAssets;
assert.ok(sdk.path);
for (const integrity of [
	...Object.values(pinned).map((asset) => asset.integrity),
	zoneinfo.integrity,
	gconv.integrity,
	duranteDelta.integrity,
	duranteDelta.emulatorIntegrity,
	...Object.values(localeFiles)
])
	assert.match(integrity, /^sha256-[A-Za-z0-9+/]{43}=$/u);
console.log(
	`Verified standalone unkernel package (${packed.entryCount} files, ${packed.size} packed bytes).`
);
