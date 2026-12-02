import { expect, it } from 'vitest';
import { cppDebugLanguageAdapter as cpp } from '../../src/language/cpp.js';
import { pythonDebugLanguageAdapter as python } from '../../src/language/python.js';
it('preserve C++ integer division in snapshot watches', () => {
	const locals = [
		{ name: 'i', type: 'int', value: '5' },
		{ name: 'x', type: 'double', value: '5' }
	];
	for (const [source, result] of [
		['5 / 2', '2'],
		['-5 / 2', '-2'],
		['5.0 / 2', '2.5'],
		['(5 + 0) / 2', '2'],
		['i / 2', '2'],
		['x / 2', '2.5'],
		['2 == 2.0', 'true']
	])
		expect(cpp.evaluateExpression(source!, locals)).toBe(result);
	expect(python.evaluateExpression('5 / 2', [])).toBe('2.5');
});
