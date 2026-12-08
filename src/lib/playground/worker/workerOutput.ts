/** Bound output while synchronous Wasm owns the worker, including newline-free output. */
export function createWorkerOutput(
	emit: (text: string) => void,
	options: { maxChars?: number; maxDelayMs?: number; now?: () => number } = {}
) {
	const maxChars = options.maxChars ?? 16384;
	const maxDelayMs = options.maxDelayMs ?? 16;
	const now = options.now ?? (() => performance.now());
	if (
		!Number.isSafeInteger(maxChars) ||
		maxChars < 2 ||
		!Number.isFinite(maxDelayMs) ||
		maxDelayMs < 0
	)
		throw new RangeError('Invalid worker output batch limits');
	let text = '';
	let hasEmitted = false;
	let lastFlush = now();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let closed = false;
	function flush(keepHighSurrogate = false) {
		if (timer !== undefined) clearTimeout(timer);
		timer = undefined;
		const last = text.charCodeAt(text.length - 1);
		const end =
			keepHighSurrogate && last >= 0xd800 && last <= 0xdbff ? text.length - 1 : text.length;
		if (!end) return;
		const output = text.slice(0, end);
		text = text.slice(end);
		hasEmitted = true;
		lastFlush = now();
		emit(output);
	}
	return {
		write(value: string | number) {
			if (closed) return;
			const chunk = typeof value === 'string' ? value : String.fromCharCode(value);
			for (let start = 0; start < chunk.length;) {
				const end = Math.min(chunk.length, start + maxChars - text.length);
				text += chunk.slice(start, end);
				start = end;
				if (text.length === maxChars) flush(true);
			}
			if (!text) return;
			if (!hasEmitted || now() - lastFlush >= maxDelayMs) flush(true);
			else if (timer === undefined) timer = setTimeout(() => flush(true), maxDelayMs);
		},
		flush: () => flush(),
		flushIfDue() {
			if (text && now() - lastFlush >= maxDelayMs) flush(true);
		},
		close() {
			flush();
			closed = true;
		}
	};
}
