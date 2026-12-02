import { expect, it } from 'vitest';
import { pythonDebugLanguageAdapter as python } from '../../src/language/python.js';
it('evaluate Python string arithmetic with operand types', () => {
	for (const [expr, result] of [
		['"ab" * 3', 'ababab'],
		['3 * "x"', 'xxx'],
		['"a" * -2', ''],
		['"a" + "b"', 'ab'],
		['0 and (1 + "x")', '0']
	])
		expect(python.evaluateExpression(expr!, [])).toBe(result);
	for (const expr of ['"a" + 2', '1 + "2"', '3 - "x"', '"a" * 1.5'])
		expect(() => python.evaluateExpression(expr, [])).toThrow();
});
