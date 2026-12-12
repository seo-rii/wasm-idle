// @vitest-environment node
import { expect, it, vi } from 'vitest';
import {
	acceptSyncWorkerRelay,
	getServiceWorkerContainer,
	closeSyncChannel,
	resetSyncChannel,
	syncChannelUrl,
	writeSyncChannel,
	writeSyncChannelFrame
} from './syncWorkerChannel';

it('keeps queued input and EOF with their run when a container reuses its buffer', async () => {
	const { port1, port2 } = new MessageChannel();
	acceptSyncWorkerRelay({ port: port1, endpoint: 'https://playground.test/io?owner=1' });
	const read = (url: string, poll = false) => {
		const reply = new MessageChannel();
		const result = new Promise((done) => {
			reply.port1.onmessage = ({ data }) => {
				reply.port1.close();
				done(data);
			};
		});
		port2.postMessage({ type: 'wasm-idle:read-sync-io', url, poll }, [reply.port2]);
		return result;
	};
	const a = new ArrayBuffer(256);
	const b = new ArrayBuffer(256);
	try {
		resetSyncChannel(a);
		resetSyncChannel(b);
		const first = syncChannelUrl(a)!;
		const parallel = syncChannelUrl(b)!;
		expect(first).not.toBe(parallel);
		writeSyncChannel(a, '\uFEFF한글🙂');
		writeSyncChannel(a, '');
		writeSyncChannel(a, null);
		expect(await read(parallel, true)).toEqual({ status: 204 });
		expect(await read(first)).toEqual({ status: 200, value: '\uFEFF한글🙂' });
		expect(await read(first)).toEqual({ status: 200, value: '' });
		expect(await read(first)).toEqual({ status: 410 });

		const pending = read(parallel);
		resetSyncChannel(b);
		expect(await pending).toEqual({ status: 410 });
		const next = syncChannelUrl(b)!;
		expect(next).not.toBe(parallel);
		writeSyncChannel(parallel, 'late input');
		writeSyncChannel(b, 'new run');
		expect(await read(next)).toEqual({ status: 200, value: 'new run' });
	} finally {
		closeSyncChannel(a);
		closeSyncChannel(b);
		port1.close();
		port2.close();
	}
});

it('uses the service-worker-unavailable path in an origin-sandboxed frame', () => {
	vi.stubGlobal('navigator', {
		get serviceWorker() {
			throw new DOMException('Opaque origin', 'SecurityError');
		}
	});
	try {
		expect(getServiceWorkerContainer()).toBeUndefined();
	} finally {
		vi.unstubAllGlobals();
	}
});

it('negotiates transferred frames per read, including a controller change with queued replies', async () => {
	const { port1, port2 } = new MessageChannel();
	acceptSyncWorkerRelay({ port: port1, endpoint: 'https://playground.test/io?owner=2' });
	const buffer = new ArrayBuffer(256);
	resetSyncChannel(buffer);
	const url = syncChannelUrl(buffer)!;
	const read = (binary: boolean) => {
		const reply = new MessageChannel();
		const result = new Promise((resolve) => {
			reply.port1.onmessage = ({ data }) => {
				reply.port1.close();
				resolve(data);
			};
		});
		port2.postMessage({ type: 'wasm-idle:read-sync-io', url, binary }, [reply.port2]);
		return result;
	};
	try {
		const first = Uint8Array.of(1, 255).buffer;
		const legacy = vi.fn(() => 'legacy');
		writeSyncChannelFrame(url, first, legacy);
		expect(await read(true)).toEqual({ status: 200, value: Uint8Array.of(1, 255).buffer });
		expect(first.byteLength).toBe(0);
		expect(legacy).not.toHaveBeenCalled();
		writeSyncChannelFrame(url, Uint8Array.of(2).buffer, legacy);
		expect(await read(false)).toEqual({ status: 200, value: 'legacy' });
		expect(legacy).toHaveBeenCalledOnce();
	} finally {
		closeSyncChannel(buffer);
		port1.close();
		port2.close();
	}
});
