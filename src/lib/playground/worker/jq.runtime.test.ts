// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supportsJspi } from '@wasm-idle/core/jspi';
import { editorDefaults } from '../../../routes/editor-defaults';
import { WASM_JQ_INTERPRETER as profile } from '../wasmJqVersion';

const messages: any[] = [];

beforeEach(async () => {
	vi.resetModules();
	vi.stubGlobal('self', globalThis);
	vi.stubGlobal('postMessage', (message: unknown) => messages.push(message));
	messages.length = 0;
	const bytes = await readFile(`static/${profile.folder}/${profile.fileName}`);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(bytes))
	);
	await import('./wasm');
	await (globalThis as any).onmessage({
		data: {
			load: true,
			interpreter: profile,
			interpreterUrl: `https://wasm-idle.test/${profile.folder}/${profile.fileName}`,
			persistentCache: false
		}
	});
	expect(messages).toContainEqual(expect.objectContaining({ load: true }));
	messages.length = 0;
});

afterEach(() => vi.unstubAllGlobals());

async function run(code: string, stdin = '', extra: Record<string, unknown> = {}) {
	messages.length = 0;
	await (globalThis as any).onmessage({
		data: { code, stdin, activePath: profile.sourcePath, ...extra }
	});
	return {
		output: messages.map((message) => message.output ?? '').join(''),
		error: messages.find((message) => message.error)?.error,
		completed: messages.some((message) => message.results === true)
	};
}

describe('original jq 1.8.2 WASI program', () => {
	it('runs the editor sample over stdin JSON without terminal colours', async () => {
		expect(await run(editorDefaults.jq, '{"name": "Ada", "scores": [90, 85, 77]}\n')).toEqual({
			output: '{\n  "name": "Ada",\n  "total": 252,\n  "average": 84,\n  "best": 90\n}\n',
			error: undefined,
			completed: true
		});
	});

	it('filters a stream of inputs and forwards jq options and named arguments', async () => {
		expect(
			await run(
				'.[] | select(.n > $min) | "\\($prefix)\\(.name)"',
				'[{"name":"a","n":1}]\n[{"name":"한글🙂","n":3}]',
				{
					args: ['-r', '--arg', 'prefix', '>', '--argjson', 'min', '2']
				}
			)
		).toEqual({ output: '>한글🙂\n', error: undefined, completed: true });
		expect(await run('add', '1 2 3', { args: ['-s', '-c'] })).toMatchObject({
			output: '6\n',
			completed: true
		});
		expect(await run('[limit(3; range(10))]', '', { args: ['-n', '-c'] })).toMatchObject({
			output: '[0,1,2]\n',
			completed: true
		});
		expect((await run('{a: [1, null]}', '', { args: ['-n', '-C', '-c'] })).output).toContain(
			'\u001b['
		);
	});

	it('uses Oniguruma regular expressions and preserves big number literals', async () => {
		expect(
			await run(
				'[test("^a.c$"), sub("(?<x>b)"; "[\\(.x)]"), (match("é+").length), ([scan("\\\\d+")] | length)]',
				'"abc 12 éé 345"\n"axc"\n',
				{ args: ['-c'] }
			)
		).toEqual({
			output: '[false,"a[b]c 12 éé 345",2,2]\n[true,"axc",0]\n',
			error: undefined,
			completed: true
		});
		expect((await run('.', '100000000000000000000000001\n')).output).toBe(
			'100000000000000000000000001\n'
		);
	});

	it('reads workspace input files, raw files and modules', async () => {
		expect(
			await run('import "lib" as lib; [inputs | lib::double] + [$raw]', '', {
				activePath: 'src/main.jq',
				args: [
					'-n',
					'-c',
					'-L',
					'/modules',
					'--rawfile',
					'raw',
					'notes.txt',
					'data/a.json'
				],
				workspaceFiles: [
					{ path: 'data/a.json', content: '1 2' },
					{ path: 'notes.txt', content: 'note\n' },
					{ path: 'modules/lib.jq', content: 'def double: . * 2;' }
				]
			})
		).toEqual({ output: '[2,4,"note\\n"]\n', error: undefined, completed: true });
	});

	it('reports compile errors with jq exit status 3 and runtime errors with status 5', async () => {
		const compile = await run('.a +', '{}');
		expect(compile.completed).toBe(false);
		expect(compile.output).toContain('jq: error: syntax error');
		expect(compile.output).toContain('jq: 1 compile error');
		expect(compile.error).toBe('WASM module exited with code 3');
		const runtime = await run('.[] | error("bad \\(.)")', '[1]\n');
		expect(runtime.output).toBe('jq: error (at <stdin>:1): bad 1\n');
		expect(runtime.error).toBe('WASM module exited with code 5');
		const input = await run('.', '{"a": ');
		expect(input.output).toBe(
			'jq: parse error: Unfinished JSON term at EOF at line 1, column 6\n'
		);
		expect(input.error).toBe('WASM module exited with code 5');
		const halted = await run('"stop\\n" | halt_error(7)', '', { args: ['-n'] });
		expect(halted).toEqual({
			output: 'stop\n',
			error: 'WASM module exited with code 7',
			completed: false
		});
		expect(await run('.', '{"ok":true}', { args: ['-c'] })).toMatchObject({
			output: '{"ok":true}\n',
			completed: true
		});
	});

	it.skipIf(!supportsJspi())(
		'emits each complete input before later stdin chunks and stops at EOF',
		async () => {
			const worker = (globalThis as any).self;
			messages.length = 0;
			const running = worker.onmessage({
				data: { code: '.x * 2', activePath: profile.sourcePath, runId: 1, args: ['-c'] }
			});
			const reads = () =>
				messages.filter((message) => message.buffer && message.runId === 1).length;
			await vi.waitFor(() => expect(reads()).toBe(1));
			await worker.onmessage({ data: { control: 'stdin', runId: 1, chunk: '{"x": 21}\n' } });
			await vi.waitFor(() =>
				expect(messages.map((message) => message.output ?? '').join('')).toBe('42\n')
			);
			await vi.waitFor(() => expect(reads()).toBe(2));
			await worker.onmessage({ data: { control: 'stdin', runId: 1, chunk: '{"x": 1}' } });
			await vi.waitFor(() => expect(reads()).toBe(3));
			await worker.onmessage({ data: { control: 'stdin', runId: 1, chunk: null } });
			await running;
			expect(messages.map((message) => message.output ?? '').join('')).toBe('42\n2\n');
			expect(messages.at(-1)).toEqual({ results: true });
		}
	);
});
