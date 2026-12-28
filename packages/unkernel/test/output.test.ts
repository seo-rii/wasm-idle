import { describe, expect, it } from 'vitest';
import { forwardOutput } from '../src/output.js';

async function forward(
	chunks: (string | number[])[],
	name: 'stdout' | 'stderr',
	judgeLimit?: number,
	stdoutCaptureBytes?: number
) {
	let text = '';
	async function* stream() {
		for (const chunk of chunks)
			yield typeof chunk === 'string'
				? new TextEncoder().encode(chunk)
				: new Uint8Array(chunk);
	}
	const truncated = await forwardOutput(
		stream(),
		name,
		judgeLimit,
		(part) => (text += part),
		stdoutCaptureBytes
	);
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

	it('captures complete UTF-8 characters up to the stdout byte limit', async () => {
		const chunks = ['A', [0xea], [0xb0, 0x80]];
		expect(await forward(chunks, 'stdout', 5, 3)).toEqual({ text: 'A', truncated: true });
		expect(await forward(chunks, 'stdout', 5, 4)).toEqual({ text: 'A가', truncated: false });
		expect(await forward([...chunks, 'Z'], 'stdout', 5, 4)).toEqual({
			text: 'A가',
			truncated: true
		});
	});

	it('reports zero stdout capture as truncated only when stdout was written', async () => {
		expect(await forward([], 'stdout', 3, 0)).toEqual({ text: '', truncated: false });
		expect(await forward(['a'], 'stdout', 3, 0)).toEqual({ text: '', truncated: true });
		expect(await forward(['a'], 'stderr', 3, 0)).toEqual({ text: 'a', truncated: false });
	});

	it('forwards the valid judge stdout prefix before failing at any chunk boundary', async () => {
		const ascii = new TextEncoder().encode('abcd');
		const korean = new TextEncoder().encode('A가Z');
		for (const [bytes, limit, expected, capture] of [
			[ascii, 3, 'abc'],
			[ascii, 3, '', 0],
			[ascii, 3, 'a', 1],
			[ascii, 3, 'abc', 5],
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
				const run = forwardOutput(
					stream(),
					'stdout',
					limit,
					(part) => (text += part),
					capture
				);
				await expect(run).rejects.toThrow(`Guest stdout exceeds ${limit} bytes.`);
				expect(text).toBe(expected);
			}
		}
	});

	it('drains stderr without callbacks when its capture is disabled', async () => {
		expect(await forward([], 'stderr', 0)).toEqual({ text: '', truncated: false });
		let drained = false;
		async function* stream() {
			yield new Uint8Array([1]);
			yield new Uint8Array([2]);
			drained = true;
		}
		const sent: string[] = [];
		expect(await forwardOutput(stream(), 'stderr', 0, (s) => sent.push(s))).toBe(true);
		expect(drained).toBe(true);
		expect(sent).toEqual([]);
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
