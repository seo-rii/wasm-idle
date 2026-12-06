import { expect, it } from 'vitest';
import { executeBrowserLuaArtifact } from '../src/index';

it('forward Lua standard output and error to execution callbacks', async () => {
	const output: string[] = [];
	const result = await executeBrowserLuaArtifact(
		{
			source: 'io.write("first"); io.stdout:flush(); io.stderr:write("second"); io.stderr:flush()',
			fileName: 'main.lua'
		},
		{ stdout: (text) => output.push(text), stderr: (text) => output.push(text) }
	);
	expect(result.stdout).toBe('first');
	expect(result.stderr).toBe('second');
	expect(output.join('')).toBe('firstsecond');
});
