// @vitest-environment node
import { expect, it } from 'vitest';
import { patchGlue, privateToolProfile } from '../../packages/lsp/src/private-profile';
import { preparePrivateLspProfiles } from '../../scripts/private-lsp-profiles';

it('skips absent tool assets and defaults independent SDKs to their original release', async () => {
	const output = await preparePrivateLspProfiles('/unused/no-release');
	expect(output.profiles).toEqual({});
	expect(output.assets.size).toBe(0);
	expect(privateToolProfile('clangd')).toBeUndefined();
	expect(privateToolProfile('nim')).toBeUndefined();
});

it('checks the number of glue changes and rejects unexpected versions', () => {
	expect(patchGlue('a = true', [['true', 'false']])).toBe('a = false');
	expect(() => patchGlue('a = true; b = true', [['true', 'false']])).toThrow('exactly one');
	expect(() => patchGlue('a = 1', [['true', 'false']])).toThrow('exactly one');
});
