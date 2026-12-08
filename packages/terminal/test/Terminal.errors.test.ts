import type { ITerminalOptions, Terminal as XtermTerminal } from '@xterm/xterm';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
	BoundSandbox,
	PlaygroundBinding,
	TerminalControl,
	TerminalShellBinding
} from '../src/types.js';
import TerminalHarness from './TerminalHarness.svelte';

const renderer = vi.hoisted(() => ({
	terminals: [] as XtermTerminal[],
	writes: [] as string[]
}));

vi.stubGlobal(
	'ResizeObserver',
	class {
		observe() {}
		unobserve() {}
		disconnect() {}
	}
);

vi.mock('@xterm/xterm', async (importOriginal) => {
	// The parser works without canvas; xterm probes for one while importing its renderer.
	const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
	const actual = await importOriginal<typeof import('@xterm/xterm')>().finally(() =>
		getContext.mockRestore()
	);
	return {
		...actual,
		// Keep the real parser and buffer; only skip the DOM renderer in jsdom.
		Terminal: class extends actual.Terminal {
			constructor(options: ITerminalOptions) {
				super({ ...options, cols: 120, rows: 10 });
				renderer.terminals.push(this);
			}
			open() {}
			focus() {}
			write(data: string | Uint8Array, callback?: () => void) {
				if (typeof data === 'string') renderer.writes.push(data);
				super.write(data, callback);
			}
		}
	};
});

vi.mock('../src/plugin/index.js', () => ({
	registerBasicPlugins: vi.fn(async () => ({})),
	loadWebglPlugin: vi.fn(async () => undefined)
}));

const mounted: Array<ReturnType<typeof mount>> = [];

afterEach(async () => {
	for (const component of mounted.splice(0)) await unmount(component);
	renderer.terminals.length = 0;
	renderer.writes.length = 0;
	document.body.replaceChildren();
});

async function mountTerminal({
	error,
	compilerOutput,
	stdout,
	shell
}: {
	error?: unknown;
	compilerOutput?: string;
	stdout?: string;
	shell?: TerminalShellBinding;
}) {
	let ready!: (terminal: TerminalControl) => void;
	const loaded = new Promise<TerminalControl>((resolve) => (ready = resolve));
	const sandbox = {
		clear: vi.fn(async () => {}),
		load: vi.fn(async () => {}),
		run: vi.fn(async (_code: string, prepare: boolean) => {
			if (prepare) {
				if (compilerOutput) sandbox.output?.(compilerOutput);
				return true;
			}
			if (error !== undefined) throw error;
			if (stdout) sandbox.output?.(stdout);
			return true;
		}),
		elapse: 1
	} as unknown as BoundSandbox;
	const component = mount(TerminalHarness, {
		target: document.body,
		props: {
			shell,
			playground: {
				runtimeAssets: {},
				load: vi.fn(async () => sandbox)
			} as unknown as PlaygroundBinding,
			onReady: ready
		}
	});
	mounted.push(component);
	flushSync();
	return await loaded;
}

async function renderedRows() {
	const term = renderer.terminals[0];
	await new Promise<void>((resolve) => term.write('', resolve));
	const rows = [];
	for (let row = 0; row < term.buffer.active.length; row += 1) {
		rows.push(term.buffer.active.getLine(row)!.translateToString(true));
	}
	while (rows.at(-1) === '') rows.pop();
	return rows;
}

const shell: TerminalShellBinding = {
	async connect() {},
	async dispose() {},
	async eof() {},
	async interrupt() {},
	async write() {}
};

async function prepareAndRun(terminal: TerminalControl) {
	await terminal.clear();
	expect(await terminal.prepare('JAVA', '')).toBe(true);
	return await terminal.run('JAVA', '');
}

describe('Terminal output after Run', () => {
	it.each([
		{ label: 'with a shell', shell },
		{ label: 'without a shell', shell: undefined }
	])('prints the first output on the top row $label', async ({ shell }) => {
		const terminal = await mountTerminal({ shell, stdout: 'Hello\n' });
		await prepareAndRun(terminal);
		expect((await renderedRows())[0]).toBe('Hello');
	});

	it('preserves blank lines explicitly printed by the program', async () => {
		const terminal = await mountTerminal({ shell, stdout: '\n\nHello\n' });
		await prepareAndRun(terminal);
		expect((await renderedRows()).slice(0, 3)).toEqual(['', '', 'Hello']);
	});

	it('keeps the first row available when preparation only resets text styling', async () => {
		const terminal = await mountTerminal({ shell, compilerOutput: '\x1b[0m', stdout: 'Hello' });
		await prepareAndRun(terminal);
		await expect.poll(renderedRows).toEqual(['Hello', 'Process finished after 1ms']);
	});

	it('preserves output when the program leaves the cursor at the start of an occupied row', async () => {
		const terminal = await mountTerminal({ shell, stdout: 'first\nsecond\n\x1b[2A\n' });
		await prepareAndRun(terminal);
		await expect.poll(renderedRows).toEqual(['first', 'second', 'Process finished after 1ms']);
	});

	it.each(['warning', 'warning\n'])(
		'keeps compiler output %j above the program output',
		async (compilerOutput) => {
			const terminal = await mountTerminal({ shell, compilerOutput, stdout: 'Hello' });
			await prepareAndRun(terminal);
			expect(await renderedRows()).toEqual([
				'warning',
				'Hello',
				'Process finished after 1ms'
			]);
		}
	);

	it('shows the completion message on the first row when the program prints nothing', async () => {
		const terminal = await mountTerminal({ shell });
		await prepareAndRun(terminal);
		expect((await renderedRows())[0]).toBe('Process finished after 1ms');
	});
});

describe('Terminal execution error rendering', () => {
	it('aligns multiline compiler errors at column zero and preserves diagnostic indentation', async () => {
		const error =
			'Main.java:3: error: one\n  detail: missing semicolon\nMain.java:4: error: two';
		const terminal = await mountTerminal({ error, shell });

		await expect(prepareAndRun(terminal)).resolves.toBe(false);

		expect(await renderedRows()).toEqual([
			'Main.java:3: error: one',
			'  detail: missing semicolon',
			'Main.java:4: error: two'
		]);
		expect(terminal.getExecutionError?.()).toBe(error);
	});

	it('preserves existing CRLF and carriage-return control characters while normalizing bare LF', async () => {
		const error = 'first\r\nsecond\nold\rnew';
		const terminal = await mountTerminal({ error });

		await expect(terminal.run('JAVA', '')).resolves.toBe(false);

		expect(renderer.writes.join('')).toContain('first\r\nsecond\r\nold\rnew');
		expect(await renderedRows()).toEqual(['first', 'second', 'new']);
	});

	it('aligns multiline timeout errors while preserving their rejection', async () => {
		const error = Object.assign(new Error('execution timed out\ntry a shorter input'), {
			name: 'TimeoutError'
		});
		const terminal = await mountTerminal({ error });

		await expect(terminal.run('JAVA', '')).rejects.toBe(error);

		expect(await renderedRows()).toEqual([
			'TimeoutError: execution timed out',
			'try a shorter input'
		]);
		expect(terminal.getExecutionError?.()).toBe(error);
	});
});
