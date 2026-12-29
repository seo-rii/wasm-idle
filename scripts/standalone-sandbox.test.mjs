import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildStandaloneSandbox } from './build-standalone-sandbox.mjs';

test('builds a deterministic module with the original browser Worker embedded', async () => {
	const bytes = await buildStandaloneSandbox('lua');
	assert.ok(bytes.equals(await buildStandaloneSandbox('lua')));
	const { default: Lua } = await import(
		'data:text/javascript;base64,' + bytes.toString('base64')
	);
	assert.equal(typeof Lua.prototype.run, 'function');
	assert.ok(!bytes.includes('?worker'));
	assert.ok(!bytes.includes('wasm-jq/runtime-build.json'));
});

test('accepts only lowercase runtime names', async () => {
	await assert.rejects(buildStandaloneSandbox('../other'), /lowercase runtime name/);
});

for (const language of ['purescript', 'rattle']) {
	test(`${language} adapter still matches after its own receipt is recorded`, () => {
		const script = new URL(`./sync-wasm-${language}.mjs`, import.meta.url);
		execFileSync(process.execPath, [fileURLToPath(script), '--adapter-only', '--check']);
	});
}
