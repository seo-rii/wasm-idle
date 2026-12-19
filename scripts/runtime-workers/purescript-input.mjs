/**
 * Synchronous Judge effects in QuickJS yield to the host only when more input is needed.
 * @param {() => Promise<string | null>} nextChunk
 * @param {number} maxBytes
 */
export function judgeInput(nextChunk, maxBytes) {
	let buffer = '';
	let eof = false;
	let afterCR = false;
	let received = 0;
	const encoder = new TextEncoder();

	/** @returns {Promise<boolean>} */
	async function available() {
		while (!buffer && !eof) {
			const chunk = await nextChunk();
			if (chunk === null) {
				eof = true;
				break;
			}
			received += encoder.encode(chunk).byteLength;
			if (received > maxBytes) throw new Error('Judge input exceeds the workspace limit');
			buffer = chunk;
		}
		if (afterCR) {
			afterCR = false;
			if (buffer.startsWith('\n')) {
				buffer = buffer.slice(1);
				return available();
			}
		}
		return Boolean(buffer);
	}

	/** @param {RegExp} [delimiter] */
	async function readUntil(delimiter) {
		const blocks = [];
		while (await available()) {
			const end = delimiter ? buffer.search(delimiter) : -1;
			if (end < 0) {
				blocks.push(buffer);
				buffer = '';
				continue;
			}
			blocks.push(buffer.slice(0, end));
			const separator = buffer[end];
			buffer = buffer.slice(end + 1);
			afterCR = separator === '\r';
			return { text: blocks.join(''), terminated: true };
		}
		return { text: blocks.join(''), terminated: false };
	}

	return {
		async readLine() {
			const { text, terminated } = await readUntil(/\n/u);
			return terminated && text.endsWith('\r') ? text.slice(0, -1) : text;
		},
		async readAll() {
			return (await readUntil()).text;
		},
		async readInt() {
			while (await available()) {
				buffer = buffer.replace(/^[\t-\r ]+/u, '');
				if (buffer) break;
			}
			const { text } = await readUntil(/[\t-\r ]/u);
			if (!/^[+-]?[0-9]+$/u.test(text))
				throw new Error('Judge.readInt expected a decimal integer');
			const value = Number(text);
			if (value < -2147483648 || value > 2147483647)
				throw new Error('Judge.readInt is outside the signed 32-bit range');
			return value || 0;
		}
	};
}
