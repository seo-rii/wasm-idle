import { afterEach, expect, it, vi } from 'vitest';

const channel = vi.hoisted(() => ({
	createSyncChannel: vi.fn(() => 'https://editor.test/io?channel=1'),
	closeSyncChannel: vi.fn(),
	writeSyncChannel: vi.fn(),
	readSyncChannel: vi.fn()
}));
vi.mock('@wasm-idle/core/sync-worker-channel', () => channel);
import { openJsLspInput, runJsLsp } from '../src/js-stdio.js';
import {
	createJsLspInput,
	createLspInput,
	createLspInputStream,
	openLspInput
} from '../src/stdio-input.js';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it('preserves byte boundaries across partial service-worker reads including split UTF-8', async () => {
	vi.stubGlobal('SharedArrayBuffer', undefined);
	const input = await createLspInput();
	const reader = openLspInput(input.descriptor);
	const payload = Uint8Array.from({ length: 16_400 }, (_, i) => i % 256);
	await input.write(payload.subarray(0, 139));
	await input.write(payload.subarray(139));
	input.end();
	for (const [, value] of channel.writeSyncChannel.mock.calls as unknown as Array<
		[string, string | null]
	>) {
		channel.readSyncChannel.mockReturnValueOnce(value);
	}
	const bytes = [];
	const scratch = new Uint8Array(73);
	let n;
	while ((n = reader.readBlocking(scratch)) !== 0) bytes.push(...scratch.subarray(0, n));
	expect(Uint8Array.from(bytes)).toEqual(payload);
	input.close();
	expect(channel.closeSyncChannel).toHaveBeenCalledWith('https://editor.test/io?channel=1');
});

it('delivers one complete message at a time to synchronous CLI reads on a transferable stream', async () => {
	vi.stubGlobal('SharedArrayBuffer', undefined);
	const pipe = await createJsLspInput();
	if (!('stream' in pipe.descriptor)) throw new Error('Expected transferable stream');
	const ready = vi.fn();
	const stream = structuredClone(pipe.descriptor.stream, { transfer: [pipe.descriptor.stream] });
	const input = openJsLspInput({ stream }, ready);
	const encode = (s: string) => new TextEncoder().encode(s);
	try {
		for (const text of ['한💻'.repeat(16000), 'second']) {
			const bytes = encode(text);
			const header = encode('Content-Length: ' + bytes.length + '\r\n\r\n');
			const next = input.nextFrame!();
			await pipe.write(header);
			await pipe.write(bytes);
			expect(await next).toBe(true);
			const buffer = new Uint8Array(header.length + bytes.length);
			for (let i = 0; i < buffer.length; i += 41) {
				const chunk = buffer.subarray(i, i + 41);
				expect(input.readBlocking(chunk)).toBe(chunk.length);
			}
			expect(new TextDecoder().decode(buffer)).toEqual(
				new TextDecoder().decode(header) + text
			);
		}
		pipe.end();
		expect(await input.nextFrame!()).toBe(false);
		expect(ready).toHaveBeenCalledOnce();
		expect(channel.createSyncChannel).not.toHaveBeenCalled();
	} finally {
		pipe.close();
	}
});
it('rejects a truncated frame and a mismatched CLI glue before execution', async () => {
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new TextEncoder().encode('Content-Length: 3\r\n\r\n'));
			controller.close();
		}
	});
	const input = openJsLspInput({ stream }, vi.fn());
	await expect(input.nextFrame!()).rejects.toThrow(/Invalid LSP message frame/);
	for (const server of ['grain', 'cobol'] as const)
		await expect(runJsLsp(new Uint8Array(), input, server)).rejects.toThrow(/LSP input loop/);
});

it('rejects a backpressured write when a worker is disposed without reading', async () => {
	const pipe = createLspInputStream();
	const pending = pipe.write(new Uint8Array([1]));
	await Promise.resolve();
	pipe.close();
	await expect(pending).rejects.toBeInstanceOf(TypeError);
});
