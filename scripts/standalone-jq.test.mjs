import { testStandaloneSandbox } from './standalone-sandbox-browser.mjs';

testStandaloneSandbox({
	id: 'JQ',
	path: 'main.jq',
	source: '.scores | add',
	stdin: '{"scores":[20,22]}\n',
	output: '42',
	invalid: '.scores | ('
});
