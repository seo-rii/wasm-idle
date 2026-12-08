// Inserted into the trusted bootstrap before a runner locks down its worker globals.
// Bind the endpoint once. The guest can only ask for bytes from this run's stdin.
/** @param {{protocol: string, url: string} | undefined} channel @param {() => void} notify @param {typeof XMLHttpRequest} NativeXHR */
function createStaticServiceStdin(channel, notify, NativeXHR) {
	if (channel?.protocol !== 'wasm-idle-service-stdin') return;
	const url = new URL(channel.url);
	if (url.origin !== self.location.origin || !url.pathname.endsWith('/__wasm_idle_io__')) {
		throw new Error('Invalid static stdin service endpoint');
	}
	const request = new NativeXHR();
	const open = request.open.bind(request);
	const send = request.send.bind(request);
	const header = request.getResponseHeader.bind(request);
	const encoder = new TextEncoder();
	let pending = new Uint8Array();
	let offset = 0;
	let eof = false;
	/** @param {boolean} blocking */
	const fill = (blocking) => {
		if (offset < pending.length) return true;
		if (eof || !blocking) return false;
		notify();
		for (;;) {
			open('POST', url.href, false);
			send();
			if (header('X-Wasm-Idle-IO') !== '1')
				throw new Error('Static stdin service is unavailable');
			if (request.status === 410) {
				eof = true;
				return false;
			}
			if (request.status === 204) continue;
			if (request.status !== 200) throw new Error('Static stdin service read failed');
			pending = encoder.encode(JSON.parse(request.responseText));
			offset = 0;
			if (pending.length) return true;
			notify();
		}
	};
	return {
		readByte(blocking = true) {
			return fill(blocking) ? pending[offset++] : eof ? null : undefined;
		},
		/** @param {number} maxLength */
		read(maxLength) {
			if (maxLength <= 0 || !fill(true)) return new Uint8Array();
			const bytes = pending.subarray(offset, offset + maxLength);
			offset += bytes.length;
			return bytes;
		}
	};
}
