// @vitest-environment node
import { expect, it, vi } from 'vitest';
import {
	acceptSyncWorkerRelay,
	getServiceWorkerContainer,
	closeSyncChannel,
	resetSyncChannel,
	syncChannelUrl,
	writeSyncChannel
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
