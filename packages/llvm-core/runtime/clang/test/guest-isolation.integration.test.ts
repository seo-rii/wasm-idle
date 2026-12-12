import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import {
	BrowserClangRuntime,
	ExperimentalIncrementalClangRuntime,
	supportsJspi
} from '../src/index.js';

for (const Runtime of [BrowserClangRuntime, ExperimentalIncrementalClangRuntime]) {
	it.skipIf(process.env.WASM_IDLE_RUN_REAL_CLANG !== '1')(
		'keeps files, stdin, paths, trace locations and limits independent with ' + Runtime.name,
		{ timeout: 180_000 },
		async () => {
			const chunks: string[] = [];
			const runtime = new Runtime({
				runtimeBaseUrl: 'https://assets.test/clang/',
				manifest: JSON.parse(
					await readFile(
						new URL(
							'../../../../../static/clang/runtime-manifest.v1.json',
							import.meta.url
						),
						'utf8'
					)
				),
				stdout: (chunk) => {
					chunks.push(chunk);
					if (chunk.includes('before')) setTimeout(() => chunks.push('tick\n'), 0);
				},
				fetchImpl: async (input) => {
					const url = new URL(input instanceof Request ? input.url : input);
					const file = new URL(`../../../../../static${url.pathname}`, import.meta.url);
					return new Response(await readFile(file));
				}
			});
			await runtime.ready;
			const code = `#include <stdio.h>
#include "한글.h"
#include "main.o"
int main(int argc, char **argv) {
    FILE *f = fopen("입력.txt", "r");
    printf("%c %s %d %d\\n", fgetc(f), argv[1], VALUE, __LINE__);
    fclose(f);
    f = fopen("입력.txt", "w");
    fputs("B", f);
    fclose(f);
    fclose(stdin);
    return 0;
}`;
			const options = {
				language: 'C' as const,
				activePath: 'main.c',
				programArgs: ['한💻'],
				workspaceFiles: [
					{ path: '한글.h', content: '#define BASE 41\n' },
					{ path: 'main.o', content: '#define VALUE (BASE+1)\n' },
					{ path: '입력.txt', content: 'A' }
				]
			};
			for (const debugMode of ['none', 'none', 'trace'] as const) {
				chunks.length = 0;
				await runtime.compileLinkRun(code, { ...options, debugMode }).catch((error) => {
					throw new Error(chunks.join(''), { cause: error });
				});
				expect(chunks.join('')).toBe('A 한💻 42 6\n');
			}
			await runtime.compileLinkRun(code, { ...options, activePath: '한글.c' });
			if (supportsJspi()) {
				chunks.length = 0;
				await runtime.compileLinkRun(
					'#include <stdio.h>\n#include <unistd.h>\nint main(void) { puts("before"); fflush(stdout); usleep(80000); puts("after"); }',
					{ language: 'C' }
				);
				expect(chunks.join('')).toBe('before\ntick\nafter\n');
			}
			await expect(
				runtime.compileLinkRun(code, { ...options, maxWasmMemoryBytes: 65536 })
			).rejects.toThrow();
		}
	);
}
