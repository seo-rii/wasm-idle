const MiB = 1024 * 1024;

/**
 * Forward one guest stream as text. Returns whether output was dropped. `judgeLimit` selects the
 * judge's rules: a byte order mark is kept, output ends at the first invalid UTF-8, and standard
 * error is cut at its limit instead of failing the run. A smaller stdout capture limit only
 * restricts the text sent to the caller. All bytes still count toward the execution limit.
 */
export async function forwardOutput(
	stream: AsyncIterable<Uint8Array>,
	name: 'stdout' | 'stderr',
	judgeLimit: number | undefined,
	emit: (text: string) => void,
	stdoutCaptureBytes?: number
): Promise<boolean> {
	// A leading BOM is part of the bytes compared by the judge.
	const judge = judgeLimit !== undefined;
	const decoder = new TextDecoder('utf-8', { ignoreBOM: judge, fatal: judge });
	// Match execute.clipUTF8. Checking a chunk first lets the output decoder
	// retain a partial character from the previous chunk if this one is invalid.
	const check = judge ? new TextDecoder('utf-8', { fatal: true }) : undefined;
	const limit = judgeLimit ?? MiB;
	const capture =
		judge && name === 'stdout' ? Math.min(stdoutCaptureBytes ?? limit, limit) : limit;
	let received = 0;
	let invalid = false;

	function decode(chunk: Uint8Array) {
		if (!chunk.byteLength || invalid) return '';
		if (check) {
			try {
				check.decode(chunk, { stream: true });
			} catch {
				// Only the first malformed chunk needs a byte-wise scan. Keep
				// draining and counting the rest against the byte limit.
				let prefix = '';
				try {
					for (let i = 0; i < chunk.length; i++)
						prefix += decoder.decode(chunk.subarray(i, i + 1), { stream: true });
				} catch {
					invalid = true;
				}
				return prefix;
			}
		}
		return decoder.decode(chunk, { stream: true });
	}

	// Drain a clipped stream so the writer can finish.
	for await (const bytes of stream) {
		const overflow = received + bytes.byteLength > limit;
		// The judge reports the valid prefix even when stdout exceeds its limit.
		if (received < capture && (judge || !overflow)) {
			const text = decode(bytes.subarray(0, capture - received));
			if (text) emit(text);
		}
		received += bytes.byteLength;
		if (overflow && (!judge || name === 'stdout')) {
			const size = limit % MiB ? `${limit} bytes` : `${limit / MiB} MiB`;
			throw new Error(`Guest ${name} exceeds ${size}.`);
		}
	}
	if (invalid || received > capture) return true;
	let tail;
	try {
		tail = decoder.decode();
	} catch {
		return true; // Incomplete UTF-8 at EOF.
	}
	if (tail) emit(tail);
	return false;
}
