// A private, in-process session for the caller's own JS thread. It never
// listens on a port, connects to another process or changes lesson code.
import { Session } from 'node:inspector/promises';
import { observeBrowserWrites } from './browser-write-checkpoints.mjs';
import { installWriteBreakpoints } from './browser-write-breakpoints.mjs';

export async function observeLoadedWrites(scriptURL, select, options = {}) {
	const file = new URL(scriptURL);
	if (file.protocol !== 'file:' || file.host)
		throw new TypeError('Select an already loaded local lesson module');
	const observer = observeBrowserWrites(select, options);
	const session = new Session();
	const release = observer.expose(options.name);
	let closed = false;
	try {
		session.connect();
		const listeners = new Map();
		const adapter = {
			on(event, callback) {
				const handle = ({ params }) => callback(params);
				listeners.set(callback, handle);
				session.on(event, handle);
			},
			off(event, callback) {
				session.off(event, listeners.get(callback));
				listeners.delete(callback);
			},
			send(method, params) {
				return session.post(method, params);
			}
		};
		const points = await installWriteBreakpoints(adapter, file, options);
		return {
			observer,
			count: points.count,
			async close() {
				if (closed) return;
				closed = true;
				try {
					await points.remove();
				} finally {
					session.disconnect();
					release();
				}
			}
		};
	} catch (error) {
		session.disconnect();
		release();
		throw error;
	}
}
