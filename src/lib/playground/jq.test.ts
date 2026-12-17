import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ constructor: vi.fn(), run: vi.fn() }));
vi.mock('./wasm', () => ({
	default: class {
		constructor(profile: unknown) {
			calls.constructor(profile);
		}
		run(...args: unknown[]) {
			calls.run(...args);
			return Promise.resolve(true);
		}
	}
}));

import Jq from './jq';
import { WASM_JQ_INTERPRETER } from './wasmJqVersion';

describe('Jq execution adapter', () => {
	beforeEach(() => vi.clearAllMocks());
	it('loads the verified upstream interpreter profile', () => {
		new Jq();
		expect(calls.constructor).toHaveBeenCalledWith(WASM_JQ_INTERPRETER);
		expect(WASM_JQ_INTERPRETER).toMatchObject({
			id: 'JQ',
			folder: 'wasm-jq',
			sourcePath: 'main.jq',
			command: 'jq',
			args: ['-f'],
			forwardProgramArgs: true,
			env: ['NO_COLOR=1']
		});
	});
	it('forwards explicit program arguments with source and workspace options', async () => {
		const sandbox = new Jq();
		const options = {
			programArgs: ['-c', '--arg', 'name', '한글'],
			activePath: 'src/main.jq',
			workspaceFiles: [{ path: 'data.json', content: '[1, 2]' }],
			stdin: '[3]\n'
		};
		await expect(
			sandbox.run('.[] | . * 2\n', false, false, undefined, ['ignored'], options)
		).resolves.toBe(true);
		expect(calls.run).toHaveBeenCalledWith(
			'.[] | . * 2\n',
			false,
			false,
			undefined,
			['-c', '--arg', 'name', '한글'],
			options
		);
	});
	it('accepts legacy arguments and rejects compiler arguments before worker execution', async () => {
		const sandbox = new Jq();
		await sandbox.run('. + 1\n', false, false, undefined, ['-r']);
		expect(calls.run).toHaveBeenCalledWith('. + 1\n', false, false, undefined, ['-r'], {});
		calls.run.mockClear();
		await expect(
			sandbox.run('. + 1\n', false, false, undefined, [], { compileArgs: ['-O2'] })
		).rejects.toMatchObject({
			code: 'runtime-configuration',
			runtimeId: 'JQ'
		});
		expect(calls.run).not.toHaveBeenCalled();
	});
});
