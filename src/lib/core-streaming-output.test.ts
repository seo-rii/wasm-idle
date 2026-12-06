import { createPlaygroundBinding, type Sandbox } from '@wasm-idle/core';
import { expect, it } from 'vitest';

it('counts UTF-8 bytes across split surrogate pairs and resets between runs', async () => {
	const sandbox: Sandbox = {
		load: async () => {}, clear: async () => {}, terminate() {}, eof() {},
		async run(code) {
			for (const chunk of code.split('')) {
				this.output?.(chunk);
				this.output?.('');
			}
			return true;
		}
	};
	const binding = createPlaygroundBinding('', async () => sandbox);
	const bound = await binding.load('C');
	const output: string[] = [];
	bound.output = (chunk) => output.push(chunk);
	const run = (code: string, maxOutputBytes: number) =>
		bound.run(code, false, false, undefined, [], { limits: { maxOutputBytes } });
	try {
		await expect(run('😀', 4)).resolves.toBe(true);
		expect(output.join('')).toBe('😀');
		await expect(run('\ud83d', 3)).resolves.toBe(true);
		await expect(run('\ude00', 2)).rejects.toMatchObject({ code: 'output-limit' });
	} finally {
		await binding.dispose();
	}
});
