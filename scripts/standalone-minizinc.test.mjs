import { testStandaloneSandbox } from './standalone-sandbox-browser.mjs';

testStandaloneSandbox({
	id: 'MINIZINC',
	path: 'main.mzn',
	source: 'int: n;\nvar 1..n: x;\nconstraint x = n;\nsolve satisfy;\noutput [show(x)];',
	stdin: 'n = 42;\n',
	output: '42\n----------',
	invalid: 'solve missing;'
});
