import { expect, it, vi } from 'vitest';
import { compile } from '../../packages/core/src/runtime-asset-loader.js';

it('reports completion to each caller sharing a compiled module', async () => {
	const fetch = vi.fn(async () => new Response(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)));
	const url = 'https://runtime.test/empty.wasm';
	const first = await compile(url, undefined, undefined, 1024, fetch);
	const set = vi.fn();
	await expect(compile(url, { set }, undefined, 1024, fetch)).resolves.toBe(first);
	expect(fetch).toHaveBeenCalledOnce();
	expect(set).toHaveBeenCalledWith(1);
});
