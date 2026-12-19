import { testStandaloneSandbox } from './standalone-sandbox-browser.mjs';

testStandaloneSandbox({
	id: 'TEAL',
	path: 'main.tl',
	source: 'local n: integer = 2\nlocal line = io.read("l")\nprint("answer=" .. line .. n)',
	stdin: '4\n',
	output: 'answer=42',
	invalid: 'local n: integer = "bad"\nprint(n)'
});
