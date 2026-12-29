// Pick sparse addresses from a large layout before the native observer runs.
// The callback sees byte start/end/stride triples, not a copy of the data.
export function selectHostWrites(observer, select) {
	const { mode } = observer;
	if ((mode !== 'words' && mode !== 'lines') || typeof select !== 'function')
		throw new TypeError('Expected a word or cache-line observer and a selector');
	function selection(ranges) {
		const picked = new Map();
		const slots = new Set();
		for (const address of select(ranges.slice())) {
			let lo = 0,
				hi = ranges.length / 3;
			while (lo < hi) {
				const mid = (lo + hi) >>> 1;
				if (ranges[mid * 3 + 1] <= address) lo = mid + 1;
				else hi = mid;
			}
			const start = ranges[lo * 3],
				end = ranges[lo * 3 + 1],
				width = ranges[lo * 3 + 2];
			if (!Number.isSafeInteger(address) || !(start <= address && address < end))
				throw new RangeError('Selected byte outside a live range');
			const size = mode === 'lines' ? 64 : width;
			const base = address - (address % size);
			const begin = Math.max(start, base);
			if (start % width || ![1, 2, 4, 8].includes(width))
				throw new RangeError('Select aligned scalar storage');
			// Several selected ranges can share a line.
			if (slots.add(base).size > 4)
				throw new RangeError('Select at most four hardware slots');
			picked.set(begin, [begin, Math.min(end, base + size), width]);
		}
		return Float64Array.from([...picked.values()].sort((a, b) => a[0] - b[0]).flat());
	}
	function capture(memory, ranges, invoke) {
		const layout = selection(ranges);
		if (layout.length) return observer(memory, layout, invoke);
		invoke();
		return new Uint32Array();
	}
	capture.mode = mode;
	if (observer.begin)
		capture.begin = (memory, ranges, ...args) => {
			const layout = selection(ranges);
			return layout.length
				? observer.begin(memory, layout, ...args)
				: () => new Uint32Array();
		};
	capture.isPromise = observer.isPromise;
	return capture;
}
