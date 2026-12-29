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

export function observeBrowserWrites(select, { resolveIndex } = {}) {
	if (resolveIndex !== undefined && typeof resolveIndex !== 'function')
		throw new TypeError('Expected a local index resolver');
	if (typeof select !== 'function') throw new TypeError('Select the byte addresses to observe');
	let active;
	function checkpoint(index) {
		if (active) active(index);
		// Conditional breakpoints should never pause a lesson.
		return false;
	}
	function begin(memory, layout, args = []) {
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
		active = observe;
		return () => {
			if (active !== observe) throw new Error('Observation already ended');
			active = undefined;
			observe();
			if (failure) throw failure;
			return Uint32Array.from(history);
		};
	}
	function capture(memory, layout, invoke) {
		const finish = begin(memory, layout);
		try {
			invoke();
		} catch (error) {
			active = undefined;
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
