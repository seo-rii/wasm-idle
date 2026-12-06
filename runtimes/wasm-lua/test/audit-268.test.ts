import { expect, it } from 'vitest';
import { executeBrowserLuaArtifact } from '../src/index';

it('verify multiple input formats in one Lua read', async () => {
	const chunks = ['ab first\nsecond\n'];
	const result = await executeBrowserLuaArtifact(
		{
			source: 'local a,b,c,d=io.read(2,"*l","*l","*l"); print(a,b,c,d);print(io.read(1)==nil)',
			fileName: 'multiple.lua'
		},
		{ stdin: () => chunks.shift() ?? null }
	);
	expect(result.stdout).toBe('ab\t first\tsecond\tnil\ntrue\n');
});
