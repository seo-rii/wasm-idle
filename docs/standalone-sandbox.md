# Standalone browser sandboxes

A host with its own `@wasm-idle/core` binding can load a single playground adapter from
`static/wasm-<language>/sandbox.mjs`. The default export is the sandbox constructor. It
runs the same implementation as the playground. The adapter carries its module Worker
code, while compilers and runtime data stay in their existing asset directories.

Use an immutable asset root ending in `/static`. Pin the adapter's byte length and SHA-256
from the matching release of `packages/core/src/runtime-asset-lock.generated.ts` in the
host. Fetch with `fetchPinnedRuntimeAsset`, then import the verified bytes as a JavaScript
Blob. This also works when a raw file host serves a module as plain text.

```js
import { createPlaygroundBinding, fetchPinnedRuntimeAsset } from '@wasm-idle/core';

export function bindSandbox(id, assets, { bytes, sha256 }) {
	return createPlaygroundBinding(assets, async (language) => {
		if (language !== id) throw new Error('Unexpected language');
		const file = `wasm-${id.toLowerCase()}/sandbox.mjs`;
		const payload = await fetchPinnedRuntimeAsset({
			url: new URL(file, assets.rootUrl + '/').href,
			receipt: { bytes, sha256 },
			maxAssetBytes: bytes
		});
		const url = URL.createObjectURL(new Blob([payload], { type: 'text/javascript' }));
		try {
			const { default: Sandbox } = await import(url);
			return new Sandbox();
		} finally {
			URL.revokeObjectURL(url);
		}
	});
}
```

Pass the resulting binding to the terminal or call `binding.load(id)`. Await
`sandbox.load(source, false, [], options)` before running the program. Pass a string
in `options.stdin` for preloaded input, or use `sandbox.write(chunk)` and `sandbox.eof()`.
Call `binding.dispose()` when the host closes the session. A host can separate preparation
from execution with `sandbox.run(source, true, ...)` followed by
`sandbox.run(source, false, ...)`. Use the execution progress event with `kind: 'ready'`
and `reason: 'started'` to measure program time. Some compilers finish preparing during
the second call.

For a Python-based runtime, use `assets.python.baseUrl` for a matching Pyodide distribution
that serves the logical files and their JavaScript MIME types. Keep the language-specific
wheels under the pinned `rootUrl`. The browser must allow module Workers and Blob imports.
Languages that load compressed data need `DecompressionStream`. Live terminal input can
also require WebAssembly JSPI or cross-origin isolation.

## Rebuild and test

Run the corresponding runtime's asset sync first. Set `LANGUAGE` to the lowercase
playground module name, then run these commands from the repository root.

```sh
node scripts/build-standalone-sandbox.mjs "$LANGUAGE"
pnpm run assets:lock
node scripts/build-standalone-sandbox.mjs "$LANGUAGE" --check
node --test scripts/standalone-sandbox.test.mjs
WASM_IDLE_RUN_STANDALONE_SANDBOX_BROWSER=1 node --test "scripts/standalone-$LANGUAGE.test.mjs"
```

The build resolves `?worker` imports and embeds the relevant runtime receipts, excluding
the adapter's own digest. A TypeScript file under `scripts/standalone/<language>/` can
override the corresponding `$lib/playground` module when the host needs a different asset
loader. The packaged SDK keeps its ordinary loader.

The browser test serves the checked-in bytes through Playwright in an ordinary page
and in a cross-origin isolated owner Worker. It checks preloaded and terminal input,
output, progress and invalid source. Set `WASM_IDLE_CHROMIUM_EXECUTABLE` to select a
local Chromium build. To verify a released host, set `WASM_IDLE_TEST_CORE_ENTRY` to
its absolute core module path and `WASM_IDLE_TEST_SHARED_ASSET_ROOT` to its shared asset
directory.
