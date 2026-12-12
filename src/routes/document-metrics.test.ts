import { expect, it } from 'vitest';
import { documentMetrics, updateDocumentMetrics } from './document-metrics';

it.each(['한글\r\n😀x\ny', '\ufeffheader\nabc', 'a\ud83d\udcbb', 'a\ud83dz\udcbb'])(
	'keeps line and UTF-8 byte counts for replacements within %j',
	(previous) => {
		for (let start = 0; start <= previous.length; start++) {
			for (const text of ['', '😀', '가\r\n']) {
				const length = start === previous.length ? 0 : 1;
				const next = previous.slice(0, start) + text + previous.slice(start + length);
				const lines = next.split(/\r\n|\r|\n/).length;
				expect(
					updateDocumentMetrics(previous, documentMetrics(previous).bytes, next, {
						lines,
						changes: [{ rangeOffset: start, rangeLength: length, text }]
					})
				).toEqual({ lines, bytes: new TextEncoder().encode(next).length });
			}
		}
	}
);
