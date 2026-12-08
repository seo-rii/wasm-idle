import { afterEach, expect, it, vi } from 'vitest';

const channel = vi.hoisted(() => ({
	createSyncChannel: vi.fn(() => 'https://editor.test/io?channel=1'),
	closeSyncChannel: vi.fn(),
	writeSyncChannel: vi.fn(),
	readSyncChannel: vi.fn()
}));
vi.mock('@wasm-idle/core/sync-worker-channel', () => channel);
import { createLspInput, openLspInput } from '../src/stdio-input.js';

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
