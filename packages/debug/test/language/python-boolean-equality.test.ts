import { expect, it } from 'vitest';
import { pythonDebugLanguageAdapter as python } from '../../src/language/python.js';
it('compare Python booleans as numeric operands in watches', () => {
	for (const [expr, result] of [
		['1 == True', 'true'],
		['False == 0', 'true'],
		['True != 2', 'true'],
		['"1" == True', 'false'],
		['None == False', 'false'],
		['True == 1 < 2', 'true']
	])
		expect(python.evaluateExpression(expr!, [])).toBe(result);
});
