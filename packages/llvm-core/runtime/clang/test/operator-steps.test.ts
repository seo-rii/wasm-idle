import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { recordClangOperators } from '../src/debug/operator-steps.js';

const base = new URL('../../../../../static/clang/', import.meta.url);
const runtimeBaseUrl = 'https://example.invalid/clang/';
const fetchImpl: typeof fetch = async (input) => {
	const url = new URL(input instanceof Request ? input.url : String(input));
	if (!url.href.startsWith(runtimeBaseUrl)) throw new Error('Unexpected asset ' + url.href);
	const file = new URL(url.pathname.slice('/clang/'.length), base);
	return new Response(Uint8Array.from(await readFile(file)));
};
const assets = ['bin/clang.wasm.gz', 'bin/lld.wasm.gz', 'bin/memfs.wasm.gz', 'bin/sysroot.tar.gz'];
const available = assets.every((path) => existsSync(new URL(path, base)));

it('rejects an invalid bound before starting the compiler', async () => {
	await expect(
		recordClangOperators(
			{ runtimeBaseUrl, fetchImpl },
			{ code: '', language: 'C', maxSteps: 0 }
		)
	).rejects.toThrow('maxSteps');
});

// Use the staged browser toolchain where available. The npm package contains no binaries.
for (const language of ['C', 'CPP'] as const) {
	it.skipIf(!available)(
		language + ' records recursion, void helpers and independent caller state',
		async () => {
			const cpp = language === 'CPP';
			const code = [
				'// 계산 🧮',
				cpp ? '#include <iostream>' : '#include <stdio.h>',
				'int f(int n){if(n<=1)return 1;int x=n;return x*f(n-1);}',
				'void g(int n){int x=n+2; x++;}',
				cpp ? 'struct Calc { int twice(int a) const {return a*2;} };' : '',
				'int main(){int n;',
				cpp ? 'std::cin>>n;' : 'scanf("%d",&n);',
				cpp ? 'Calc c; int result=c.twice(n);' : '',
				'int x=f(n);g(n);int old=x++;int ok=0 && ++old;',
				cpp ? 'std::cout<<x<<" "<<old;' : 'printf("%d %d",x,old);',
				'return 0;}'
			].join('\n');
			const manifest = JSON.parse(
				await readFile(new URL('runtime-manifest.v1.json', base), 'utf8')
			);
			const result = await recordClangOperators(
				{ runtimeBaseUrl, manifest, fetchImpl },
				{ code, language, stdin: '4\n' }
			);
			expect(result.stdout).toBe('25 24');
			expect(result.exitCode).toBe(0);
			const { events } = result;
			const expressions = events.map((e) => code.slice(e.start, e.end));
			const deepest = events.find((e) => e.frames.length === 5)!;
			expect(deepest.frames.map((f) => f.functionName)).toEqual(['f', 'f', 'f', 'f', 'main']);
			expect(deepest.frames.map((f) => f.locals.n)).toEqual([1, 2, 3, 4, 4]);
			expect(new Set(deepest.frames.map((f) => f.id)).size).toBe(5);
			expect(events[expressions.lastIndexOf('x*f(n-1)')].value).toBe(24);
			expect(events[expressions.indexOf('n+2')].frames[0].functionName).toBe('g');
			if (cpp) {
				expect(events[expressions.indexOf('a*2')].frames[0].functionName).toBe('twice');
				expect(events[expressions.indexOf('c.twice(n)')].value).toBe(8);
			}
			const increment = expressions.lastIndexOf('x++');
			expect(events[increment - 1].operator).toBe('void call');
			expect(events[increment - 1].locals.x).toBe(24);
			expect(events[increment]).toMatchObject({ value: 24, locals: { x: 25 } });
			expect(expressions).not.toContain('++old');
		},
		60000
	);
}
