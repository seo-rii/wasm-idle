import { expect, it } from 'vitest';
import { executeBrowserLuaArtifact } from '../src/index';

it('verify EOF on zero-byte Lua stdin reads', async () => {
	for (const [chunks, expected] of [
		[[], 'true\n'],
		[['A'], 'false\nA\ntrue\n']
	] as const) {
		const input = [...chunks];
		const result = await executeBrowserLuaArtifact(
			{
				source: 'local empty=io.read(0)==nil;print(empty);if not empty then print(io.read(1));print(io.read(0)==nil) end',
				fileName: 'eof.lua'
			},
			{ stdin: () => input.shift() ?? null }
		);
		expect(result.stdout).toBe(expected);
	}
});
