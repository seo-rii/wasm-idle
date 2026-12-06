import { expect, it } from 'vitest';
import { pythonDebugLanguageAdapter as python } from '../../src/language/python.js';
it('decode Python hexadecimal escapes in snapshot values', () => {
	for (const [expr, expected] of [
		['"\\x41" == "A"', 'true'],
		['"\\u03A9"', 'Ω'],
		['"\\U0001f600"', '😀'],
		['"\\\\x41"', '\\x41']
	])
		expect(python.evaluateExpression(expr!, [])).toBe(expected);
	expect(python.evaluateExpression('letter == "A"', [{ name: 'letter', value: "'\\x41'" }])).toBe(
		'true'
	);
	expect(() => python.evaluateExpression('"\\x4"', [])).toThrow();
});
