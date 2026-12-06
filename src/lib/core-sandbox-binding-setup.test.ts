import { createPlaygroundBinding, type Sandbox } from '@wasm-idle/core';
import { expect, it, vi } from 'vitest';

const adapter = () => ({
	load: async () => {}, run: async () => true, clear: async () => {},
	eof() {}, output: undefined, terminate: vi.fn()
} satisfies Sandbox);

it('accepts a sealed sandbox without an optional diagnostic sink', async () => {
	const raw = Object.seal(adapter());
	const binding = createPlaygroundBinding('', async () => raw);
	const sandbox = await binding.load('C');
	await expect(sandbox.run('', false)).resolves.toBe(true);
	await binding.dispose();
	expect(raw.terminate).toHaveBeenCalledOnce();
});

it('cleans up an acquired adapter when installing its output sink fails', async () => {
	const raw = adapter();
	Object.defineProperty(raw, 'output', { set() { throw new Error('closed output'); } });
	const binding = createPlaygroundBinding('', async () => raw);
	await expect(binding.load('C')).rejects.toThrow('closed output');
	await binding.dispose();
	expect(raw.terminate).toHaveBeenCalledOnce();
});
