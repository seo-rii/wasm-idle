import { expect, it } from 'vitest';
import { executeBrowserLuaArtifact } from '../src/index';

it('verify numeric and keep-newline Lua input formats', async () => {
	const chunks = ['  -0x1', '0 3.5\n', 'second\n'];
	const result = await executeBrowserLuaArtifact(
		{
			source: 'print(io.read("*n"),io.read("n"));print(io.read("*L")=="\\n");print(io.read("L")=="second\\n"); print(io.read("L")==nil)',
			fileName: 'formats.lua'
		},
		{ stdin: () => chunks.shift() ?? null }
	);
	expect(result.stdout).toBe('-16\t3.5\ntrue\ntrue\ntrue\n');
});
