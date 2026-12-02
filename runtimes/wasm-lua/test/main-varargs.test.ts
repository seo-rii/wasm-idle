import { expect, it } from 'vitest';
import { executeBrowserLuaArtifact } from '../src/index';

it('forward program arguments to the main Lua chunk', async () => {
	const result = await executeBrowserLuaArtifact(
		{
			source: 'print(arg[1],select("#",...),...)',
			fileName: 'args.lua'
		},
		{ args: ['hi', 'there'] }
	);
	expect(result.stdout).toBe('hi\t2\thi\tthere\n');
});
