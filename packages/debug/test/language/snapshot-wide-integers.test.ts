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

it('rounds Python integer division after dividing the exact operands', () => {
	const evaluate = (expression: string) => python.evaluateExpression(expression, []);
	expect(evaluate('9007199254740993 / 3')).toBe('3002399751580331');
	expect(evaluate('-9007199254740993 / 3')).toBe('-3002399751580331');
	expect(evaluate('9007199254740993 / 1')).toBe('9007199254740992');
	expect(evaluate('9007199254740995 / 1')).toBe('9007199254740996');
	const huge = 10n ** 400n;
	expect(evaluate(`${huge} / ${huge}`)).toBe('1');
	expect(evaluate(`1 / ${2n ** 1074n}`)).toBe(String(Number.MIN_VALUE));
	expect(evaluate(`1 / ${2n ** 1075n}`)).toBe('0');
	expect(() => evaluate(`${huge} / 1`)).toThrow();
});

it('preserves integer types after unary signs on boolean operands', () => {
	expect(python.evaluateExpression('"x" * +True', [])).toBe('x');
	expect(python.evaluateExpression('"x" * -False', [])).toBe('');
	expect(cpp.evaluateExpression('7 / (+true + 1)', [])).toBe('3');
});
