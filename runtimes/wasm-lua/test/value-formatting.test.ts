import { expect, it } from 'vitest';
import { executeBrowserLuaArtifact } from '../src/index';

it('format printed values inside Lua', async () => {
	const result = await executeBrowserLuaArtifact({
		source: 'local t=setmetatable({}, {__tostring=function() return "label" end}); print(t,9007199254740993,nil)',
		fileName: 'display.lua'
	});
	expect(result.stdout).toBe('label\t9007199254740993\tnil\n');
});
