// A sparse observer for original views, including closures already loaded by
// the browser. No prototypes, source text, timers or view objects are changed.
// A breakpoint or import return is an observation point, not a store log.
function wordLookup(layout) {
	if (!(layout instanceof Float64Array) || layout.length % 3 !== 0)
		throw new TypeError('Expected a list of live byte ranges');
	let prior = 0;
	for (let i = 0; i < layout.length; i += 3) {
		const start = layout[i],
			end = layout[i + 1],
			size = layout[i + 2];
		if (
			!Number.isSafeInteger(start) ||
			start < prior ||
			!Number.isSafeInteger(end) ||
			end <= start ||
			end > 2 ** 32 ||
			![1, 2, 4, 8].includes(size) ||
			(end - start) % size
		)
			throw new RangeError('Invalid live range');
		prior = end;
	}
	return (address) => {
		if (!Number.isSafeInteger(address)) throw new RangeError('Expected a byte address');
		let lo = 0,
			hi = layout.length / 3;
		while (lo < hi) {
			const mid = Math.floor((lo + hi) / 2);
			if (layout[3 * mid + 1] <= address) lo = mid + 1;
			else hi = mid;
		}
		const begin = layout[3 * lo],
			width = layout[3 * lo + 2];
		if (!(begin <= address && address < layout[3 * lo + 1]))
			throw new RangeError('Selected byte outside a live range');
		const at = address - ((address - begin) % width);
		return { at, width };
	};
}
function read(data, at, width) {
	if (width === 1) return data.getUint8(at);
	if (width === 2) return data.getUint16(at, true);
	if (width === 4) return data.getUint32(at, true);
	return data.getBigUint64(at, true);
}

// A native event may already carry the boundary we need. Capture sees the
// state at entry, bubbling can see the handler's result, and one posted task
// catches microtask edits or stopped propagation. An idle observer runs no
// tasks. Never replace a listener, edit a script or read the event payload.
function listen(events, sample) {
	if (!events?.length) return () => {};
	const { port1, port2 } = new MessageChannel();
	const subscribed = [];
	let open = true,
		queued = false;
	function boundary() {
		if (!open) return;
		sample();
		if (!queued && open) {
			queued = true;
			port2.postMessage(null);
		}
	}
	port1.onmessage = () => {
		queued = false;
		if (open) sample();
	};
	function close() {
		open = false;
		port1.close();
		port2.close();
		for (const [target, type] of subscribed) {
			target.removeEventListener(type, boundary, true);
			target.removeEventListener(type, boundary, false);
		}
	}
	try {
		for (const { target, type } of events) {
			if (
				!target?.addEventListener ||
				!target.removeEventListener ||
				typeof type !== 'string' ||
				!type
			)
				throw new TypeError('Expected an event target and event type');
			target.addEventListener(type, boundary, { capture: true, passive: true });
			subscribed.push([target, type]);
			target.addEventListener(type, boundary, { passive: true });
		}
		return close;
	} catch (error) {
		close();
		throw error;
	}
}

export function observeBrowserWrites(select, { resolveIndex, events } = {}) {
	if (events !== undefined && !Array.isArray(events))
		throw new TypeError('Expected an array of events');
	if (resolveIndex !== undefined && typeof resolveIndex !== 'function')
		throw new TypeError('Expected a local index resolver');
	if (typeof select !== 'function') throw new TypeError('Select the byte addresses to observe');
	let active;
	function checkpoint(index) {
		if (active) active(index);
		// Conditional breakpoints should never pause a lesson.
		return false;
	}
	function begin(memory, layout, args = [], onChange) {
		if (onChange !== undefined && typeof onChange !== 'function')
			throw new TypeError('Expected a change listener');
		if (active) throw new Error('An observation is already active');
		const lookup = wordLookup(layout instanceof Float64Array ? layout.slice() : layout);
		const ranges = layout.slice();
		const words = new Map();
		let data = new DataView(memory.buffer);
		function sample(word) {
			word.prior = read(data, word.at, word.width);
			return word;
		}
		for (const address of select(ranges, args)) {
			const word = lookup(address);
			if (!words.has(word.at)) words.set(word.at, sample(word));
		}
		const history = [];
		function takeRecords() {
			const result = Uint32Array.from(history);
			history.length = 0;
			return result;
		}
		function collect(w) {
			const bits = read(data, w.at, w.width);
			if (bits === w.prior) return;
			w.prior = bits;
			history.push(
				w.at,
				w.width,
				w.width === 8 ? Number(bits & 0xffffffffn) : bits,
				w.width === 8 ? Number(bits >> 32n) : 0
			);
		}
		let dynamic, failure;
		function observe(index) {
			if (failure) return;
			try {
				// Growth preserves offsets but can detach the prior buffer.
				if (data.buffer !== memory.buffer) data = new DataView(memory.buffer);
				for (const w of words.values()) collect(w);
				// Drain the destination from the preceding statement before the
				// local loop index changes. Keep at most one dynamic baseline.
				if (dynamic) collect(dynamic);
				if (onChange && history.length) onChange(takeRecords());
				if (resolveIndex && Number.isSafeInteger(index)) {
					const address = resolveIndex(ranges, index, args);
					if (address != null) {
						const word = lookup(address);
						if (word.at === dynamic?.at) return;
						dynamic = words.has(word.at) ? undefined : sample(word);
						return;
					}
				}
				dynamic = undefined;
			} catch (cause) {
				// DevTools can swallow exceptions in a condition. Surface them
				// from the owning import instead of returning a partial result.
				failure = new Error('Cannot sample the selected write location', { cause });
			}
		}
		const close = listen(events, () => observe());
		active = observe;
		function finish() {
			if (active !== observe) throw new Error('Observation already ended');
			active = undefined;
			close();
			observe();
			if (failure) throw failure;
			return takeRecords();
		}
		return Object.assign(finish, { takeRecords });
	}
	function capture(memory, layout, invoke) {
		const finish = begin(memory, layout);
		try {
			invoke();
		} catch (error) {
			// Preserve the host error, even when a sample also failed.
			try {
				finish();
			} catch {
				/* Host failure takes precedence. */
			}
			throw error;
		}
		return finish();
	}
	// Expose only a numeric index callback for a developer-set conditional
	// breakpoint in this specific realm. Never replace an existing binding.
	function expose(name = '__operatorCheckpoint') {
		if (typeof name !== 'string' || !/^[a-zA-Z_$][\w$]*$/u.test(name) || name in globalThis)
			throw new TypeError('Choose an unused checkpoint name');
		const visible = (index) => checkpoint(index);
		Object.defineProperty(globalThis, name, { value: visible, configurable: true });
		return () => {
			if (Object.getOwnPropertyDescriptor(globalThis, name)?.value === visible)
				delete globalThis[name];
		};
	}
	return Object.assign(capture, { mode: 'checkpoints', begin, checkpoint, expose });
}

// For an existing numeric typed array or subarray. Indices are relative to
// this view. Rows contain absolute byte offsets in its original buffer.
// A live consumer drains changes at each boundary. Without one the caller
// can drain recorded rows with takeRecords() and receives the tail on close.
export function watchViewEvents(view, indices, events, onChange) {
	if (!ArrayBuffer.isView(view) || ![1, 2, 4, 8].includes(view.BYTES_PER_ELEMENT) || !view.length)
		throw new TypeError('Expected a nonempty numeric typed array');
	if (!Array.isArray(events) || !events.length)
		throw new TypeError('Select at least one existing event');
	const { byteOffset, byteLength, BYTES_PER_ELEMENT: width } = view;
	const positions = Array.from(indices, (i) => {
		if (!Number.isSafeInteger(i) || i < 0 || i >= view.length)
			throw new RangeError('Index outside the observed view');
		return byteOffset + i * width;
	});
	if (!positions.length) throw new RangeError('Select at least one element');
	return observeBrowserWrites(() => positions, { events }).begin(
		view,
		Float64Array.of(byteOffset, byteOffset + byteLength, width),
		[],
		onChange
	);
}

// In-memory .opwrites sink for the existing debugger's local file picker.
// Only new samples enter this encoder. No memory snapshots or invented IDs.
export function createEventLog() {
	const chunks = [];
	const header = new DataView(new ArrayBuffer(32));
	new Uint8Array(header.buffer).set(new TextEncoder().encode('OPWRITE1'));
	header.setUint32(8, 32, true);
	header.setUint32(12, 24, true);
	header.setUint32(24, 6, true);
	chunks.push(header.buffer);
	let block,
		cursor = 0,
		count = 0,
		finished = false;
	function append(rows) {
		if (finished) throw new Error('Recording already closed');
		if (!(rows instanceof Uint32Array) || rows.length % 4)
			throw new TypeError('Invalid event rows');
		for (let i = 0; i < rows.length; i += 4) {
			const width = rows[i + 1];
			if (
				![1, 2, 4, 8].includes(width) ||
				rows[i] + width > 2 ** 32 ||
				(width < 8 && rows[i + 3]) ||
				(width < 4 && rows[i + 2] >= 2 ** (width * 8))
			)
				throw new RangeError('Invalid event value');
			if (!block || cursor === block.byteLength) {
				if (block) chunks.push(block.buffer);
				block = new DataView(new ArrayBuffer(24 * 2048));
				cursor = 0;
			}
			block.setUint32(cursor, rows[i], true);
			block.setUint32(cursor + 8, rows[i + 2], true);
			block.setUint32(cursor + 12, rows[i + 3], true);
			block.setUint32(cursor + 16, width, true);
			block.setUint32(cursor + 20, 6, true);
			cursor += 24;
			count++;
		}
	}
	function seal() {
		if (finished) throw new Error('Recording already closed');
		finished = true;
		if (block) chunks.push(block.buffer.slice(0, cursor));
		const end = new DataView(new ArrayBuffer(16));
		new Uint8Array(end.buffer).set(new TextEncoder().encode('OPEND001'));
		end.setBigUint64(8, BigInt(count), true);
		const blob = new Blob([...chunks, end.buffer], { type: 'application/octet-stream' });
		chunks.length = 0;
		block = undefined;
		return blob;
	}
	return {
		append,
		seal,
		get count() {
			return count;
		}
	};
}
