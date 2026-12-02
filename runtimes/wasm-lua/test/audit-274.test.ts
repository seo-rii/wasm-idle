import { expect, it } from 'vitest';
import { executeBrowserLuaArtifact } from '../src/index';

it('isolate the Lua filesystem for each execution', async () => {
	const artifact = (source: string) => ({ source, fileName: 'main.lua' });
	const first = await executeBrowserLuaArtifact(
		artifact('local f=assert(io.open("prior.txt","w")); f:write("old"); f:close()')
	);
	expect(first.exitCode).toBe(0);
	const second = await executeBrowserLuaArtifact(artifact('print(io.open("prior.txt")==nil)'));
	expect(second.stdout).toBe('true\n');
});
