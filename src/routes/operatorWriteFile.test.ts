import { describe, expect, it } from 'vitest';
import { openWriteFile } from './operatorWriteFile.js';

function fixture(
	count = 1000002,
	edit?: (part: 'head' | 'tail' | 'block', data: DataView) => void
) {
	const reads: number[][] = [];
	const size = 48 + count * 24;
	// Supply just the requested bytes. The logical size can exceed 4 GiB.
	const file = {
		size,
		slice(start: number, end: number) {
			reads.push([start, end]);
			if (end - start > 256 * 24 || start < 0 || end > size)
				throw new Error('Oversized read');
			const bytes = new Uint8Array(end - start);
			const view = new DataView(bytes.buffer);
			if (start === 0) {
				bytes.set(new TextEncoder().encode('OPWRITE1'));
				[32, 24, 71, 82].forEach((v, i) => view.setUint32(8 + 4 * i, v, true));
				edit?.('head', view);
			} else if (end === size) {
				bytes.set(new TextEncoder().encode('OPEND001'));
				view.setBigUint64(8, BigInt(count), true);
				edit?.('tail', view);
			} else {
				for (let i = 0; i < bytes.length; i += 24) {
					const index = (start - 32 + i) / 24;
					view.setBigUint64(i, BigInt(index) * 8n, true);
					view.setBigUint64(i + 8, 0xf001122334455667n + BigInt(index), true);
					view.setUint32(i + 16, 8, true);
					view.setUint32(i + 20, 1 + (index % 3), true);
				}
				edit?.('block', view);
			}
			return { arrayBuffer: async () => bytes.buffer };
		}
	} as unknown as Blob;
	return { file, reads };
}

describe('local per-writer file', () => {
	it('seeks to a millionth event, reads adjacent writes once and preserves all 64 bits', async () => {
		const { file, reads } = fixture();
		const log = await openWriteFile(file);
		expect(log).toMatchObject({ count: 1000002, pid: 71, tid: 82 });
		expect(reads).toEqual([
			[0, 32],
			[file.size - 16, file.size]
		]);
		for (const index of [999999, 1000000, 1000001, 1000000, 999999]) {
			expect(await log.readAt(index)).toEqual({
				offset: BigInt(index) * 8n,
				bits: 0xf001122334455667n + BigInt(index),
				width: 8,
				evidence: 1 + (index % 3)
			});
		}
		expect(reads.length).toBe(3);
		const items = await Promise.all([255, 256, 131072, 131073, 0].map(log.readAt));
		expect(items.map((r) => r.offset)).toEqual([2040n, 2048n, 1048576n, 1048584n, 0n]);
		expect(reads.length).toBe(7);
		for (const bad of [-1, 0.5, 1000002, NaN, Infinity])
			await expect(log.readAt(bad)).rejects.toThrow(RangeError);
		expect(reads.length).toBe(7);
	});
	it('never narrows file positions or sequence numbers to 32 bits', async () => {
		const count = 2 ** 32 + 4;
		const { file, reads } = fixture(count);
		const log = await openWriteFile(file);
		expect((await log.readAt(count - 1)).offset).toBe(BigInt(count - 1) * 8n);
		expect(reads[2][0]).toBe(32 + 24 * 2 ** 32);
	});
	it('accepts sealed empty files, rejects missing, truncated or inconsistent headers and footers', async () => {
		const empty = await openWriteFile(fixture(0).file);
		expect(empty.count).toBe(0);
		await expect(empty.readAt(0)).rejects.toThrow(RangeError);
		for (const size of [0, 47, 49, 72.5, Number.MAX_SAFE_INTEGER + 1])
			await expect(openWriteFile({ size } as Blob)).rejects.toThrow(/size/);
		for (const field of [0, 8, 12, 16, 20, 24]) {
			const { file } = fixture(1, (part, v) => {
				if (part === 'head') v.setUint32(field, field === 24 ? 1 : 0, true);
			});
			await expect(openWriteFile(file)).rejects.toThrow(/unsealed/);
		}
		for (const field of [0, 8]) {
			const { file } = fixture(1, (part, v) => {
				if (part === 'tail') v.setUint32(field, 0, true);
			});
			await expect(openWriteFile(file)).rejects.toThrow(/unsealed/);
		}
	});
	it('rejects a malformed record only when requested without scanning other rows', async () => {
		for (const [field, value] of [
			[0, 0xffffffffffffffffn],
			[16, 3n],
			[16, 1n],
			[20, 0n],
			[20, 4n]
		]) {
			const { file } = fixture(2, (part, v) => {
				if (part !== 'block') return;
				if (field === 0) v.setBigUint64(0, BigInt(value), true);
				else v.setUint32(Number(field), Number(value), true);
			});
			const log = await openWriteFile(file);
			expect((await log.readAt(1)).offset).toBe(8n);
			await expect(log.readAt(0)).rejects.toThrow(/record/);
		}
	});
});

describe('read-side provenance', () => {
	it.each([4, 5, 6])('keeps mode %i separate from writer evidence', async (kind) => {
		const { file, reads } = fixture(2000000, (part, v) => {
			if (part === 'head') {
				if (kind === 6) v.setBigUint64(16, 0n, true);
				v.setBigUint64(24, BigInt(kind), true);
			}
			if (part === 'block') v.setUint32(20, kind, true);
		});
		const log = await openWriteFile(file);
		expect(log.kind).toBe(kind);
		expect((await log.readAt(0)).evidence).toBe(kind);
		await expect(log.readAt(1)).rejects.toThrow(/record/);
		expect(reads).toHaveLength(3);
	});
	it('rejects fictitious browser thread IDs and unknown sources', async () => {
		for (const kind of [6n, 7n, 2n ** 63n]) {
			const { file } = fixture(1, (part, v) => {
				if (part === 'head') v.setBigUint64(24, kind, true);
			});
			await expect(openWriteFile(file)).rejects.toThrow(/unsealed/);
		}
	});
});
