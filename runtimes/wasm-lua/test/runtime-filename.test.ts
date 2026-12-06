import { expect, it } from 'vitest';
import { executeBrowserLuaArtifact } from '../src/index';

it('name executed Lua chunks after their workspace file', async () => {
	const result = await executeBrowserLuaArtifact({
		source: 'print(debug.getinfo(1,"S").source);error("oops")',
		fileName: 'lesson/main.lua'
	});
	expect(result.stdout).toBe('@lesson/main.lua\n');
	expect(result.stderr).toContain('lesson/main.lua:1: oops');
});
