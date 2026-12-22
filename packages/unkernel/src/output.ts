const MiB = 1024 * 1024;

/**
 * Forward one guest stream as text. Returns whether output was dropped. `judgeLimit` selects the
 * judge's rules: a byte order mark is kept, output ends at the first invalid UTF-8, and standard
 * error is cut at its limit instead of failing the run.
 */
export async function forwardOutput(
	stream: AsyncIterable<Uint8Array>,
	name: 'stdout' | 'stderr',
	judgeLimit: number | undefined,
	emit: (text: string) => void
): Promise<boolean> {
	// A leading BOM is part of the bytes compared by the judge.
	const judge = judgeLimit !== undefined;
	const decoder = new TextDecoder('utf-8', { ignoreBOM: judge, fatal: judge });
	// Match execute.clipUTF8. Checking a chunk first lets the output decoder
	// retain a partial character from the previous chunk if this one is invalid.
	const check = judge ? new TextDecoder('utf-8', { fatal: true }) : undefined;
	const limit = judgeLimit ?? MiB;
	let remaining = limit;
	let truncated = false;
	let invalid = false;
	for await (const bytes of stream) {
		if (bytes.byteLength > remaining) {
			if (!judge || name !== 'stderr') {
				const size = limit % MiB ? `${limit} bytes` : `${limit / MiB} MiB`;
				throw new Error(`Guest ${name} exceeds ${size}.`);
			}
			// Keep draining stderr so diagnostics cannot block the program.
			truncated = true;
		}
		const chunk = bytes.subarray(0, remaining);
		remaining -= chunk.byteLength;
		if (!chunk.byteLength || invalid) continue;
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
				if (prefix) emit(prefix);
				continue;
			}
		}
		const text = decoder.decode(chunk, { stream: true });
		if (text) emit(text);
	}
	if (invalid || truncated) return true;
	let tail;
	try {
		tail = decoder.decode();
	} catch {
		return true; // Incomplete UTF-8 at EOF.
	}
	if (tail) emit(tail);
	return false;
}
