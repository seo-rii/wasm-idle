import { expect, it } from 'vitest';
import { pythonDebugLanguageAdapter as python } from '../../src/language/python.js';
import { cppDebugLanguageAdapter as cpp } from '../../src/language/cpp.js';
it('respect Python comparison chains and not precedence', () => {
	for (const [expr, result] of [
		['3 < 2 < 1', 'false'],
		['0 < 2 < 3', 'true'],
		['not 2 == 1', 'true'],
		['1 == 1 < 3', 'true'],
		['3 < 2 < missing', 'false'],
		['not not 0', 'false']
	]) {
		expect(python.evaluateExpression(expr!, [])).toBe(result);
	}
	expect(cpp.evaluateExpression('3 < 2 < 1', [])).toBe('true');
});
