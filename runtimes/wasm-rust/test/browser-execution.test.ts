import { describe, expect, it, vi } from 'vitest';

import { BufferedExecutionInput } from '../src/browser-stdin.js';

describe('browser execution stdin buffering', () => {
	it('treats null as EOF', () => {
		const input = new BufferedExecutionInput(() => null);

		expect(input.read(16)).toEqual(new Uint8Array(0));
	});

	it('keeps partial async chunks and EOF across guest reads', async () => {
		const reader = vi
			.fn<() => Promise<string | null>>()
			.mockResolvedValueOnce('한글')
			.mockResolvedValueOnce(null);
		const input = new BufferedExecutionInput(reader);
		expect(input.read(0)).toHaveLength(0);
		expect(reader).not.toHaveBeenCalled();
		await input.fill(true);
		const first = input.readBuffered(3);
		await input.fill(true);
		const second = input.readBuffered(32);
		expect(new TextDecoder().decode(first)).toBe('한');
		expect(new TextDecoder().decode(second)).toBe('글');
		expect(reader).toHaveBeenCalledTimes(1);
		await input.fill(true);
		expect(input.read(16)).toHaveLength(0);
		expect(reader).toHaveBeenCalledTimes(2);
	});

	it('reports an asynchronous reader on engines without JSPI', () => {
		const input = new BufferedExecutionInput(async () => null);
		expect(() => input.read(16)).toThrow(/requires WebAssembly JSPI/);
	});

	it('rejects empty stdin chunks so callers cannot accidentally spin forever', () => {
		const input = new BufferedExecutionInput(() => '');

		expect(() => input.read(16)).toThrow(/empty chunks are not allowed/);
	});

	it('rejects undefined from stdin callbacks and requires an explicit null EOF sentinel', () => {
		const input = new BufferedExecutionInput(() => undefined as never);

		expect(() => input.read(16)).toThrow(/must return null to signal EOF/);
	});
});
