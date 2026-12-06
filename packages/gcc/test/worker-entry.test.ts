import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ compile: vi.fn(), run: vi.fn() }));
vi.mock('../src/compiler.js', () => ({
	createGccCompiler: vi.fn(async ({ target }: { target: string }) => ({
		manifest: { target },
		identity: { target },
		compile: fixture.compile,
		...(target === 'wasm32-wasi' ? { run: fixture.run } : {})
	})),
	createCrossGccCompiler: vi.fn()
}));

type Request = { id: number; type: string; [key: string]: unknown };
let posted: { message: any; transfer: Transferable[] }[];
async function send(data: Request) {
	await (globalThis.onmessage as unknown as (event: { data: Request }) => Promise<void>)({
		data
	});
}

beforeEach(async () => {
	vi.resetModules();
	fixture.compile.mockReset();
	fixture.run.mockReset();
	posted = [];
	vi.stubGlobal('onmessage', null);
	vi.stubGlobal('postMessage', (message: unknown, transfer: Transferable[] = []) => {
		posted.push({ message: structuredClone(message, { transfer }), transfer });
	});
	await import('../src/worker-entry.js');
});
async function initialize(target = 'wasm32-wasi') {
	await send({ id: 0, type: 'initialize', options: { target } });
	posted = [];
}
afterEach(() => vi.unstubAllGlobals());

describe('GCC Worker entry binary ownership (synthetic transport only)', () => {
	it('reuses only independently owned binary buffers in an x86 workspace', async () => {
		await initialize('x86_64-linux-gnu');
		const { gccCompileInputs } = await import('../src/plan.js');
		const full = Uint8Array.of(1, 2, 3);
		const shared = new Uint8Array(new SharedArrayBuffer(3)).fill(4);
		const resizable = new Uint8Array(new ArrayBuffer(3, { maxByteLength: 8 })).fill(5);
		const request = Object.freeze(
			structuredClone({
				code: '',
				files: [full, full, full.subarray(1), shared, resizable].map((contents, i) => ({
					path: 'file' + i,
					contents
				}))
			})
		);
		const received = request.files.map((file) => file.contents);
		const plan = () =>
			gccCompileInputs(request, [])
				.files.slice(1)
				.map((file) => file.contents);
		let planned: Uint8Array[] = [];
		fixture.compile.mockImplementationOnce(() => {
			planned = plan();
			return { exitCode: 0 };
		});
		await send({ id: 1, type: 'compile', request });
		expect(posted[0].message.type).toBe('result');
		expect(planned).toEqual(received);
		expect(planned[0].buffer).toBe(received[0].buffer);
		expect(planned[0].buffer).not.toBe(full.buffer);
		for (const [i, bytes] of planned.entries()) {
			expect(bytes.buffer.byteLength).toBe(bytes.byteLength);
			if (i > 0) expect(bytes.buffer).not.toBe(received[i].buffer);
		}
		expect(new Set(planned.map((bytes) => bytes.buffer)).size).toBe(planned.length);
		shared.fill(7);
		expect([...planned[3]]).toEqual([4, 4, 4]);
		// A direct compile must snapshot even if the same object was already consumed.
		for (const [i, bytes] of plan().entries())
			expect(bytes.buffer).not.toBe(received[i].buffer);
	});

	it('transfers the private artifact and every exact coverage note buffer once', async () => {
		await initialize();
		const artifactBytes = Uint8Array.of(0, 97, 115, 109);
		const notes = ['program', 'program.1'].map((stem, i) => ({
			path: `${stem}.gcno`,
			dataPath: `/profile/${stem}.gcda`,
			contents: Uint8Array.of(0, 255, i)
		}));
		fixture.compile.mockResolvedValue({
			exitCode: 0,
			stdout: '',
			stderr: '',
			stages: [],
			artifact: { bytes: artifactBytes },
			coverage: {
				format: 'gcc-gcov',
				compilerVersion: '17.0.0',
				compilerCommit: 'a'.repeat(40),
				notes
			}
		});
		await send({ id: 1, type: 'compile', request: { code: '', coverage: true } });
		expect(posted).toHaveLength(1);
		expect(posted[0].transfer).toHaveLength(3);
		expect(posted[0].message.result.artifact.bytes).toEqual(Uint8Array.of(0, 97, 115, 109));
		expect(
			posted[0].message.result.coverage.notes.map((note: { contents: Uint8Array }) => [
				...note.contents
			])
		).toEqual([
			[0, 255, 0],
			[0, 255, 1]
		]);
		expect(artifactBytes.byteLength).toBe(0);
		expect(notes.map((note) => note.contents.byteLength)).toEqual([0, 0]);
	});

	it('preserves legacy successful/failed response shapes without coverage buffers', async () => {
		await initialize();
		for (const exitCode of [0, 9]) {
			const result = { exitCode, stdout: '', stderr: '', stages: [] };
			fixture.compile.mockResolvedValue(result);
			await send({ id: 1, type: 'compile', request: { code: '' } });
			expect(posted.at(-1)).toEqual({
				message: { id: 1, type: 'result', result },
				transfer: []
			});
		}
	});
});
