export interface DocumentEdit {
	lines: number;
	changes?: readonly { rangeOffset: number; rangeLength: number; text: string }[];
}

const encoder = new TextEncoder();

export function documentMetrics(text: string) {
	let lines = 1;
	const endings = /\r\n|[\r\n]/g;
	while (endings.exec(text)) lines++;
	return { lines, bytes: encoder.encode(text).length };
}

/** Monaco edit ranges are in the old model's UTF-16 offsets, excluding its BOM. */
export function updateDocumentMetrics(
	previous: string,
	bytes: number,
	text: string,
	edit: DocumentEdit
) {
	const measure = () => ({ lines: edit.lines, bytes: encoder.encode(text).length });
	if (!edit.changes?.length || previous.charCodeAt(0) === 0xfeff || text.charCodeAt(0) === 0xfeff)
		return measure();
	let length = previous.length;
	for (const change of edit.changes) {
		const { rangeOffset: start, rangeLength } = change;
		const end = start + rangeLength;
		// An edit may join two halves of a surrogate pair, or split one in two.
		if (
			/[\uD800-\uDBFF]/u.test(previous.charAt(start - 1)) ||
			/[\uDC00-\uDFFF]/u.test(previous.charAt(end))
		)
			return measure();
		bytes +=
			encoder.encode(change.text).length - encoder.encode(previous.slice(start, end)).length;
		length += change.text.length - rangeLength;
	}
	return length === text.length ? { lines: edit.lines, bytes } : measure();
}
