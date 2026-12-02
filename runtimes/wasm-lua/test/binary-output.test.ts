import { expect, it } from 'vitest';
import { executeBrowserLuaArtifact } from '../src/index';

it('write full Lua print lines through the native output stream', async () => {
	const chunks: string[] = [];
	const result = await executeBrowserLuaArtifact(
		{
			source: 'print(string.char(65,0,66));io.write(string.char(0,67));io.stdout:flush()',
			fileName: 'zero.lua'
		},
		{ stdout: (text) => chunks.push(text) }
	);
	expect(result.stdout).toBe('A\0B\n\0C');
	expect(chunks.join('')).toBe(result.stdout);
});
