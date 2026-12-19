import { testStandaloneSandbox } from './standalone-sandbox-browser.mjs';

testStandaloneSandbox({
	id: 'COCONUT',
	path: 'main.coco',
	source: 'def twice(n) = n * 2\ninput() |> int |> twice |> print\n',
	stdin: '21\n',
	output: '42',
	invalid: 'broken = (1 +\n'
});
