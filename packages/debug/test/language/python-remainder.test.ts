import { expect, it } from 'vitest';
import { pythonDebugLanguageAdapter as python } from '../../src/language/python.js';
it('use Python division errors and signed remainders in watches', () => {
	for (const [expr, result] of [
		['-3 % 2', '1'],
		['3 % -2', '-1'],
		['-3 % -2', '-1'],
		['5 / 2', '2.5'],
		['0 and (1 / 0)', '0']
	]) {
		expect(python.evaluateExpression(expr!, [])).toBe(result);
	}
	for (const op of ['/', '%'])
		expect(() => python.evaluateExpression('1 ' + op + ' 0', [])).toThrow('division by zero');
});
