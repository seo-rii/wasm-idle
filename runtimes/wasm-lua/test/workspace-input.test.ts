import { expect, it } from 'vitest';
import { executeBrowserLuaArtifact } from '../src/index';

it('mount Lua workspace files before running a program', async () => {
	const result = await executeBrowserLuaArtifact(
		{
			source: 'local f=assert(io.open("nested/data.bin","rb")); print(string.byte(f:read("*a"),1,3)); print(require("helper"))',
			fileName: 'main.lua'
		},
		{
			workspaceFiles: [
				{ path: 'nested/data.bin', content: Uint8Array.of(0, 128, 255) },
				{ path: 'helper.lua', content: 'return 42' }
			]
		}
	);
	expect(result.stdout.split('\n')[0]).toBe('0\t128\t255');
	expect(result.stdout).toContain('42');
});
