import { expect, it, vi } from 'vitest';
import { compile, readBuffer } from '../../packages/core/src/runtime-asset-loader.js';

it('resolves relative asset and compiled module keys against the current document', async () => {
	const fetchAsset = vi.fn<typeof fetch>(async (input) => {
		const url = new URL(String(input));
		const value = url.pathname.startsWith('/a/') ? 1 : 2;
		const bytes = url.pathname.endsWith('.wasm')
			? [0,97,115,109,1,0,0,0,0,3,1,120,value]
			: [value];
		return new Response(Uint8Array.from(bytes));
	});
	try {
		for (const [route, value] of [['a', 1], ['b', 2]] as const) {
			vi.stubGlobal('location', new URL('https://runtime.test/' + route + '/'));
			expect(await readBuffer('data.bin', undefined, 100, undefined, fetchAsset))
				.toEqual(Uint8Array.of(value));
			const module = await compile('program.wasm', undefined, undefined, 100, fetchAsset);
			expect(new Uint8Array(WebAssembly.Module.customSections(module, 'x')[0]))
				.toEqual(Uint8Array.of(value));
		}
	} finally {
		vi.unstubAllGlobals();
	}
});
