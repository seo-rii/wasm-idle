import { expect, it } from 'vitest';
import { executeBrowserLuaArtifact } from '../src/index';

it('connect the runtime input supplier to the native Lua stdin stream', async () => {
	const chunks = ['éQ'];
	const result = await executeBrowserLuaArtifact(
		{
			source: 'local a,b=io.read(1),io.read(1); print(#a,string.byte(a),#b,string.byte(b)); print(io.read(1))',
			fileName: 'bytes.lua'
		},
		{ stdin: () => chunks.shift() ?? null }
	);
	expect(result.stdout).toBe('1\t195\t1\t169\nQ\n');
});
