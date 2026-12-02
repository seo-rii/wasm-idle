import { expect, it } from 'vitest';
import { executeBrowserLuaArtifact } from '../src/index';

it('verify the Lua stdin handle shares the default input cursor', async () => {
	const chunks = ['one\ntwo\nthree\n'];
	const result = await executeBrowserLuaArtifact(
		{
			source: 'print(io.stdin:read("l"));print(io.read("l"));print(io.input():read("l"));print(io.stdin:read("l")==nil)',
			fileName: 'handle.lua'
		},
		{ stdin: () => chunks.shift() ?? null }
	);
	expect(result.stdout).toBe('one\ntwo\nthree\ntrue\n');
});
