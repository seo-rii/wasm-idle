import { afterEach, expect, it, vi } from 'vitest';
import type { GuestRequest, GuestResponse } from '../src/protocol.js';

const vm = vi.hoisted(() => ({
	exec: vi.fn(),
	snapshot: vi.fn(),
	stats: vi.fn(),
	vsock: { listen: vi.fn() }
}));
const close = vi.fn();

vi.mock('../src/sdk.js', () => ({
	BaseDisk: class {},
	MemoryFs: class {
		mkdir() {}
		writeFile() {}
	},
	createKernel: () => vm,
	decodeSnapshot: () => ({ version: 1 }),
	encodeSnapshot: () => new Uint8Array([42])
}));

async function request(data: GuestRequest) {
	const receive: (event: MessageEvent<GuestRequest>) => Promise<void> = globalThis.onmessage!;
	await receive(new MessageEvent('message', { data }));
}

async function restoredGuest(cpus: number, durante?: true | bigint) {
	vi.resetModules();
	const replies: GuestResponse[] = [];
	vi.stubGlobal('postMessage', (reply: GuestResponse) => replies.push(reply));
	vi.stubGlobal('onmessage', null);
	vm.stats.mockReturnValue({ cpus });
	vm.vsock.listen.mockReturnValue({ close });
	vm.exec.mockResolvedValue({ exitCode: 0 });
	await import('../src/guest-worker.js');
	const blob = new Blob();
	await request({
		type: 'prepare',
		files: {
			sdkUrl: './sdk.js',
			distro: blob,
			emulator: blob,
			durante,
			launcher: blob,
			locale: new Map()
		}
	});
	expect(replies.at(-1)).toEqual({ type: 'prepared' });
	await request({
		type: 'open',
		source: { kernelUrl: 'kernel.wasm', module: {}, cpus, snapshot: new Uint8Array([1]) }
	});
	expect(replies.at(-1)?.type).toBe('done');
	return replies;
}

afterEach(() => {
	vi.resetAllMocks();
	vi.unstubAllGlobals();
});

const warm = () => request({ type: 'warm', blocks: new Uint8Array([1, 2]) });

it('warms the SMP guest on a different port from start and resume', async () => {
	const replies = await restoredGuest(2);
	await warm();
	expect(vm.vsock.listen.mock.calls).toEqual([[49152], [49153]]);
	expect(vm.vsock.listen).toHaveBeenCalledBefore(vm.exec);
	expect(vm.exec).toHaveBeenCalledOnce();
	expect(vm.exec).toHaveBeenCalledBefore(close);
	expect(close).toHaveBeenCalledTimes(2);
	expect(close).toHaveBeenCalledBefore(vm.snapshot);
	expect(vm.snapshot).toHaveBeenCalledOnce();
	expect(replies.at(-1)).toEqual({ type: 'done', result: new Uint8Array([42]) });
});

it('also skips the port used to protect the Durante report on SMP', async () => {
	await restoredGuest(2, 0n);
	await warm();
	expect(vm.vsock.listen.mock.calls).toEqual([[49152], [49153], [49154]]);
	expect(close).toHaveBeenCalledTimes(3);
	expect(close).toHaveBeenCalledBefore(vm.snapshot);
});

it('releases the port and keeps the good checkpoint if translation disconnects', async () => {
	const replies = await restoredGuest(8);
	vm.exec.mockRejectedValueOnce(new Error('disconnected'));
	await warm();
	expect(close).toHaveBeenCalledTimes(2);
	expect(vm.snapshot).not.toHaveBeenCalled();
	expect(replies.at(-1)).toEqual({ type: 'error', message: 'disconnected' });
});

it('keeps single-CPU warm-up unchanged', async () => {
	await restoredGuest(1);
	await warm();
	expect(vm.vsock.listen).not.toHaveBeenCalled();
	expect(vm.exec).toHaveBeenCalledOnce();
	expect(vm.snapshot).toHaveBeenCalledOnce();
});

it('releases the port without saving a failed translation', async () => {
	const replies = await restoredGuest(2);
	vm.exec.mockResolvedValueOnce({ exitCode: 1 });
	await warm();
	expect(close).toHaveBeenCalledTimes(2);
	expect(vm.snapshot).not.toHaveBeenCalled();
	expect(replies.at(-1)).toEqual({ type: 'done', result: undefined });
});

it('closes the first listener even if the second one is unavailable', async () => {
	const replies = await restoredGuest(2);
	vm.vsock.listen.mockReturnValueOnce({ close }).mockImplementationOnce(() => {
		throw new Error('already in use');
	});
	await warm();
	expect(close).toHaveBeenCalledOnce();
	expect(vm.exec).not.toHaveBeenCalled();
	expect(vm.snapshot).not.toHaveBeenCalled();
	expect(replies.at(-1)).toEqual({ type: 'error', message: 'already in use' });
});
