import { expect, it } from 'vitest';
import { pythonDebugLanguageAdapter as python } from '../../src/language/python.js';
import { cppDebugLanguageAdapter as cpp } from '../../src/language/cpp.js';
it('preserve wide integer arithmetic in snapshot watches', () => {
	const locals = [
		{ name: 'large', value: '9007199254740993' },
		{ name: 'items', value: '[9007199254740992]' }
	];
	for (const adapter of [python, cpp]) {
		for (const [source, result] of [
			['9007199254740993 - 9007199254740992', '1'],
			['large - items[0]', '1'],
			['large > 9007199254740992.0', 'true'],
			['large == 9007199254740992.0', 'false'],
			['large + True', '9007199254740994'],
			['large * 3', '27021597764222979']
		])
			expect(adapter.evaluateExpression(source!, locals)).toBe(result);
	}
	expect(python.evaluateExpression('-3 % 2', [])).toBe('1');
	expect(() => python.evaluateExpression('"x" * 2.0', [])).toThrow();
});
