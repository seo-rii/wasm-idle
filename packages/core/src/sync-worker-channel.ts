// Synchronous guest callbacks run in dedicated workers. Their service worker forwards a read
// to the owning window, where input can arrive while the guest is blocked.
const handshake = 'wasm-idle:connect-sync-io';
const readRequest = 'wasm-idle:read-sync-io';
const marker = 0x57494f31;
const utf8 = new TextEncoder();
const decoder = new TextDecoder();
// A frame owns its buffer. Only the service worker that requested binary replies
// receives ownership; an older controller can finish its pending reads as JSON.
type Frame = { buffer: ArrayBuffer; legacy: () => string };
type Reply = { status: number; value?: string | Frame };
type Channel = {
	queued: (string | Frame | undefined)[];
	head: number;
	eof: boolean;
	reader?: (reply: Reply) => void;
};
// The host SDK and language packages may bundle separate copies of this module in the
// same window or owner worker. A transferred MessagePort must have exactly one reader.
const stateKey = Symbol.for('wasm-idle.sync-worker-channel.v1');
function createState() {
	return {
		channels: new Map<string, Channel>(),
		bufferOwners: new FinalizationRegistry<string>((url) => closeSyncChannel(url)),
		ownerPorts: new Map<string, MessagePort>(),
		listeners: new Set<(ready: boolean) => void>(),
		endpoint: undefined as string | undefined,
		connected: false,
		// Some runtimes install an asynchronous asset-only XHR adapter during startup.
		NativeXHR: globalThis.XMLHttpRequest
	};
}
const realm = globalThis as typeof globalThis & { [stateKey]?: ReturnType<typeof createState> };
const state = (realm[stateKey] ??= createState());
const { channels, bufferOwners, ownerPorts, listeners, NativeXHR } = state;

export function getServiceWorkerContainer(): ServiceWorkerContainer | undefined {
	try {
		return globalThis.navigator?.serviceWorker;
	} catch {
		// Reading Navigator.serviceWorker itself throws in an origin-sandboxed iframe.
		return undefined;
	}
}

function setEndpoint(next?: string) {
	if (next === state.endpoint) return;
	state.endpoint = next;
	for (const listener of listeners) listener(!!state.endpoint);
}

export function syncChannelAvailable() {
	return !!state.endpoint;
}

export const syncChannelStatus = {
	subscribe(listener: (ready: boolean) => void) {
		listeners.add(listener);
		listener(syncChannelAvailable());
		return () => {
			listeners.delete(listener);
		};
	}
};

function receiveRead(event: MessageEvent) {
	if (
		event.data?.type !== readRequest ||
		event.source !== getServiceWorkerContainer()?.controller
	)
		return;
	const port = event.ports[0];
	if (!port) return;
	const owner = new URL(event.data.url).searchParams.get('owner');
	const relay = owner && ownerPorts.get(owner);
	if (relay) {
		relay.postMessage(event.data, [port]);
		return;
	}
	answerRead(event.data, port);
}

function answerRead(data: { url: string; poll: boolean; binary?: boolean }, port: MessagePort) {
	const channel = channels.get(data.url);
	const send = (reply: Reply) => {
		if (typeof reply.value === 'object') {
			const { buffer, legacy } = reply.value;
			if (data.binary) port.postMessage({ status: reply.status, value: buffer }, [buffer]);
			else port.postMessage({ status: reply.status, value: legacy() });
		} else port.postMessage(reply);
		port.close();
	};
	if (!channel) return send({ status: 410 });
	const head = channel.head ?? 0;
	if (head < channel.queued.length) {
		const value = channel.queued[head];
		channel.queued[head] = undefined;
		channel.head = head + 1;
		if (channel.head === channel.queued.length) {
			channel.queued.length = channel.head = 0;
		} else if (channel.head >= 1024 && channel.head * 2 >= channel.queued.length) {
			channel.queued = channel.queued.slice(channel.head);
			channel.head = 0;
		}
		return send({ status: 200, value });
	}
	if (channel.eof) return send({ status: 410 });
	if (data.poll) return send({ status: 204 });
	if (channel.reader) return send({ status: 409 });
	// Complete each fetch within the service worker's lifetime. A still-blocked worker
	// reissues its read, and the window retains any input received between the two fetches.
	const timer = setTimeout(() => channel.reader?.({ status: 204 }), 8_000);
	channel.reader = (reply) => {
		clearTimeout(timer);
		channel.reader = undefined;
		send(reply);
	};
}

const container = typeof window === 'undefined' ? undefined : getServiceWorkerContainer();
if (!state.connected && container) {
	state.connected = true;
	container.addEventListener('message', receiveRead);
	const connect = () => {
		setEndpoint();
		const controller = container.controller;
		if (!controller) return;
		const { port1, port2 } = new MessageChannel();
		const timer = setTimeout(() => port1.close(), 5_000);
		port1.onmessage = ({ data }) => {
			clearTimeout(timer);
			port1.close();
			if (container.controller !== controller || typeof data?.clientId !== 'string') return;
			const url = new URL('__wasm_idle_io__', data.scope);
			if (url.origin !== window.location.origin) return;
			url.searchParams.set('client', data.clientId);
			setEndpoint(url.href);
		};
		controller.postMessage({ type: handshake }, [port2]);
	};
	container.addEventListener('controllerchange', connect);
	connect();
}

// Container-backed languages own their sandbox in a parent worker. Route service-worker
// reads through its document and into that owner, including after a controller change.
export type SyncWorkerRelay = { port: MessagePort; endpoint?: string };

export function createSyncWorkerRelay() {
	if (typeof window === 'undefined' || !getServiceWorkerContainer()) return;
	const owner = crypto.randomUUID();
	const { port1, port2 } = new MessageChannel();
	ownerPorts.set(owner, port1);
	const address = () => {
		if (!state.endpoint) return;
		const url = new URL(state.endpoint);
		url.searchParams.set('owner', owner);
		return url.href;
	};
	const update = () => port1.postMessage({ endpoint: address() });
	listeners.add(update);
	return {
		connection: { endpoint: address(), port: port2 },
		close() {
			listeners.delete(update);
			ownerPorts.delete(owner);
			port1.close();
		}
	};
}

export function acceptSyncWorkerRelay(connection: SyncWorkerRelay) {
	setEndpoint(connection.endpoint);
	connection.port.onmessage = ({ data, ports }) => {
		if (data.type === readRequest && ports[0]) answerRead(data, ports[0]);
		else if ('endpoint' in data) setEndpoint(data.endpoint);
	};
}

export function createSyncChannel() {
	if (!state.endpoint) return;
	const url = new URL(state.endpoint);
	url.searchParams.set('channel', crypto.randomUUID());
	channels.set(url.href, { queued: [], head: 0, eof: false });
	return url.href;
}

// Existing run messages carry an ArrayBuffer. Put the endpoint in its non-shared copy
// before structured clone so cached workers and parallel runs address the correct window.
export function syncChannelUrl(buffer: ArrayBufferLike) {
	if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 8) return;
	const view = new DataView(buffer);
	if (view.getUint32(0) !== marker) return;
	const size = view.getUint32(4);
	if (size > buffer.byteLength - 8) return;
	return decoder.decode(new Uint8Array(buffer, 8, size));
}

export function resetSyncChannel(buffer: ArrayBufferLike) {
	if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 8) return false;
	closeSyncChannel(buffer);
	const url = createSyncChannel();
	if (!url) return false;
	const bytes = utf8.encode(url);
	if (bytes.length > buffer.byteLength - 8) {
		closeSyncChannel(url);
		throw new RangeError('Worker input channel URL exceeds the control buffer size');
	}
	const view = new DataView(buffer);
	view.setUint32(0, marker);
	view.setUint32(4, bytes.length);
	new Uint8Array(buffer, 8, bytes.length).set(bytes);
	bufferOwners.register(buffer, url, buffer);
	return true;
}

export function closeSyncChannel(address: string | ArrayBufferLike) {
	const url = typeof address === 'string' ? address : syncChannelUrl(address);
	if (!url) return;
	if (typeof address !== 'string') {
		bufferOwners.unregister(address);
		new DataView(address).setUint32(0, 0);
	}
	const channel = channels.get(url);
	channels.delete(url);
	channel?.reader?.({ status: 410 });
}

export function writeSyncChannel(address: string | ArrayBufferLike, value: string | null) {
	queueChannelValue(address, value);
}

/** Transfer a private binary frame to the next read. Caller relinquishes buffer ownership. */
export function writeSyncChannelFrame(address: string, buffer: ArrayBuffer, legacy: () => string) {
	queueChannelValue(address, { buffer, legacy });
}

function queueChannelValue(address: string | ArrayBufferLike, value: string | Frame | null) {
	const url = typeof address === 'string' ? address : syncChannelUrl(address);
	const channel = url && channels.get(url);
	if (!channel || channel.eof) return;
	if (value === null) channel.eof = true;
	if (channel.reader) channel.reader(value === null ? { status: 410 } : { status: 200, value });
	else if (value !== null) channel.queued.push(value);
}

export function readSyncChannel(url: string, blocking = true): string | null {
	const address = new URL(url);
	if (!blocking) address.searchParams.set('poll', '1');
	for (;;) {
		const request = new NativeXHR();
		request.open('POST', address.href, false);
		request.send();
		if (request.getResponseHeader('X-Wasm-Idle-IO') !== '1') {
			throw new Error(
				`Worker input requires the active wasm-idle service worker (HTTP ${request.status})`
			);
		}
		if (request.status === 200) return JSON.parse(request.responseText) as string;
		if (request.status === 410) return null;
		if (request.status !== 204)
			throw new Error(`Worker input read failed (HTTP ${request.status})`);
		if (!blocking) return '';
	}
}
