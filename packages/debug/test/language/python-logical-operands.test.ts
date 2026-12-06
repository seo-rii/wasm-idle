import { expect, it } from 'vitest';
import { pythonDebugLanguageAdapter as python } from '../../src/language/python.js';
it('return selected operands from Python logical watches', () => {
	const locals = [
		{ name: 'empty', value: '[]' },
		{ name: 'record', value: '{}' }
	];
	for (const [source, expected] of [
		['0 or 7', '7'],
		['5 and 9', '9'],
		['0 and missing', '0'],
		['7 or missing', '7'],
		['empty or 2', '2'],
		['not record', 'true']
	]) {
		expect(python.evaluateExpression(source!, locals)).toBe(expected);
	}
});
