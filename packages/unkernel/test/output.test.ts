import { describe, expect, it } from 'vitest';
import { forwardOutput } from '../src/output.js';

async function forward(
	chunks: (string | number[])[],
	name: 'stdout' | 'stderr',
	judgeLimit?: number
) {
	let text = '';
	async function* stream() {
		for (const chunk of chunks)
			yield typeof chunk === 'string'
				? new TextEncoder().encode(chunk)
				: new Uint8Array(chunk);
	}
	const truncated = await forwardOutput(stream(), name, judgeLimit, (part) => (text += part));
	return { text, truncated };
}

const mark = [0xef, 0xbb, 0xbf];

describe('guest output', () => {
	it('joins characters that span chunks', async () => {
		const chunks = [
			[0xea, 0xb0],
			[0x80, 0x0a]
		];
		expect(await forward(chunks, 'stdout')).toEqual({ text: '가\n', truncated: false });
		expect(await forward(chunks, 'stdout', 9)).toEqual({ text: '가\n', truncated: false });
	});

	it('keeps the byte order mark only for the judge', async () => {
		expect((await forward([mark, 'a'], 'stdout')).text).toBe('a');
		expect((await forward([mark, 'a'], 'stdout', 9)).text).toBe('\ufeffa');
	});

	it('ends judge output at the first invalid byte', async () => {
		const chunks = ['ab', [0x63, 0xff, 0x64], 'e'];
		expect(await forward(chunks, 'stderr', 9)).toEqual({ text: 'abc', truncated: true });
		expect(await forward(chunks, 'stderr')).toEqual({ text: 'abc\ufffdde', truncated: false });
		expect(await forward(['a', [0xea]], 'stdout', 9)).toEqual({ text: 'a', truncated: true });
	});

	it('forwards the valid judge stdout prefix before failing at any chunk boundary', async () => {
		const korean = new TextEncoder().encode('A가Z');
		for (const [bytes, limit, expected] of [
			[new TextEncoder().encode('abcd'), 3, 'abc'],
			[korean, 3, 'A'],
			[korean, 4, 'A가'],
			[Uint8Array.of(0x61, 0xff, 0x62, 0x63), 3, 'a']
		] as const) {
			for (let split = 0; split <= bytes.length; split++) {
				async function* stream() {
					yield bytes.subarray(0, split);
					yield bytes.subarray(split);
					throw new Error('Read past the overflowing chunk.');
				}
				let text = '';
				const run = forwardOutput(stream(), 'stdout', limit, (part) => (text += part));
				await expect(run).rejects.toThrow(`Guest stdout exceeds ${limit} bytes.`);
				expect(text).toBe(expected);
			}
		}
	});

	it('cuts judge stderr and rejects oversized ordinary output without forwarding the chunk', async () => {
		expect(await forward(['ab', 'cd', 'ef'], 'stderr', 3)).toEqual({
			text: 'abc',
			truncated: true
		});
		async function* large() {
			yield new Uint8Array(1024 * 1024 + 1);
		}
		for (const name of ['stdout', 'stderr'] as const) {
			let text = '';
			const run = forwardOutput(large(), name, undefined, (part) => (text += part));
			await expect(run).rejects.toThrow(`Guest ${name} exceeds 1 MiB.`);
			expect(text).toBe('');
		}
	});
});
