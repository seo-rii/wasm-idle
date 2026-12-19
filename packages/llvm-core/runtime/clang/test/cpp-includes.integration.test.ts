import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { executeBrowserClangArtifact } from '../src/browser-execution.js';
import { createClangCompiler } from '../src/compiler.js';

const assets = new URL('../../../../../static/', import.meta.url);

it.skipIf(process.env.WASM_IDLE_RUN_REAL_CLANG !== '1')(
	'requires <algorithm> for std::sort when the only other header is <iostream>',
	{ timeout: 180_000 },
	async () => {
		const compiler = await createClangCompiler({
			runtimeBaseUrl: 'https://assets.test/clang/',
			reuseRuntime: true,
			fetchImpl: async (input) => {
				const url = new URL(input instanceof Request ? input.url : input);
				return new Response(await readFile(new URL(`.${url.pathname}`, assets)));
			}
		});
		const code = `#include <iostream>
int main() {
    int a[] = {3, 1, 2};
    std::sort(a, a + 3);
    std::cout << a[0] << a[1] << a[2];
}`;
		const missing = await compiler.compile({ language: 'CPP', code });
		expect(missing.success).toBe(false);
		expect(missing.stderr).toContain("no member named 'sort' in namespace 'std'");

		const fixed = await compiler.compile({
			language: 'CPP',
			code: `#include <algorithm>\n${code}`
		});
		expect(fixed.success, fixed.stderr).toBe(true);
		if (!fixed.artifact) throw new Error('Missing compiled C++ artifact');
		const run = await executeBrowserClangArtifact(fixed.artifact);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(run.stdout).toBe('123');
	}
);
