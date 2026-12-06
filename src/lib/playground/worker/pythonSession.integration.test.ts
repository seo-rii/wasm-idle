// @vitest-environment node
import { expect, it } from 'vitest';
import { loadPyodide } from 'pyodide';
import type { PythonSessionDisplayEvent, PythonSessionStreamName } from '../pythonSessionOptions';
import { createPythonSessionKernel, type PythonSessionKernelExecute } from './pythonSession';
import { PYTHON_FLUSH_HOOK_FACTORY } from './pythonStdio';

type Output =
	| { stream: PythonSessionStreamName; text: string }
	| Pick<PythonSessionDisplayEvent, 'type' | 'data' | 'metadata'>;

async function createSession() {
	const runtime = await loadPyodide();
	const install = runtime.runPython(PYTHON_FLUSH_HOOK_FACTORY);
	const kernel = createPythonSessionKernel(runtime, { installFlushHooks: install });
	let executionCount = 0;
	return {
		runtime,
		kernel,
		async run(code: string, request: Partial<PythonSessionKernelExecute> = {}) {
			const outputs: Output[] = [];
			const reply = await kernel.execute({
				code,
				executionCount: ++executionCount,
				maxDisplayBytes: 1024 * 1024,
				onStream: (stream, text) => outputs.push({ stream, text }),
				onDisplay: (output) => outputs.push(output),
				...request
			});
			const text = (name: PythonSessionStreamName) =>
				outputs
					.map((output) =>
						'stream' in output && output.stream === name ? output.text : ''
					)
					.join('');
			const displays = outputs.filter(
				(output): output is Exclude<Output, { stream: string }> => 'type' in output
			);
			return { reply, outputs, displays, stdout: text('stdout'), stderr: text('stderr') };
		},
		dispose() {
			kernel.dispose();
			install.destroy();
		}
	};
}

/** Just enough of matplotlib for the session hooks: a figure registry and a PNG writer. */
const FAKE_MATPLOTLIB = {
	'matplotlib/__init__.py': 'import os\nbackend = os.environ.get("MPLBACKEND")\n',
	'matplotlib/figure.py': `class Figure:
    def __init__(self, number):
        self.number, self.axes, self.lines = number, [], []
    def __repr__(self):
        return f"<Figure {self.number}>"
    def savefig(self, target, format=None, bbox_inches=None):
        target.write(b"\\x89PNG" + f"{format}:{bbox_inches}:{self.number}:{self.lines}".encode())
    def show(self):
        raise RuntimeError("the original Figure.show needs a display")
`,
	'matplotlib/pyplot.py': `from matplotlib.figure import Figure
_figures = {}
def figure(num=None):
    if num is None:
        num = max(_figures, default=0) + 1
    return _figures.setdefault(num, Figure(num))
def gcf():
    return _figures[max(_figures)] if _figures else figure()
def plot(*values):
    gcf().lines.append(list(values))
def get_fignums():
    return sorted(_figures)
def close(which="all"):
    _figures.clear()
def show():
    raise RuntimeError("the original pyplot.show needs a display")
`
};

const FAKE_IPYTHON = {
	'IPython/__init__.py': '',
	'IPython/core/__init__.py': '',
	'IPython/core/display_functions.py': `__all__ = ["display", "publish_display_data"]
def display(*objs, **kwargs):
    print("unpatched display", *objs)
def publish_display_data(data, metadata=None, **kwargs):
    print("unpatched publish", data)
`,
	'IPython/display.py': `from IPython.core.display_functions import *
class HTML:
    def __init__(self, data):
        self.data = data
    def _repr_html_(self):
        return self.data
`
};

const png = (text: string) => Buffer.from(`\x89PNG${text}`, 'latin1').toString('base64');

const displayWireBytes = (output: Exclude<Output, { stream: string }>) =>
	JSON.stringify(output).replace(/[\u007f-\uffff]/g, (character) =>
		`\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
	).length;

it('keeps one namespace across executes and reports the last expression', async () => {
	const session = await createSession();
	try {
		expect((await session.run('value = 20\nimport math')).reply).toEqual({
			status: 'ok',
			error: null
		});
		const second = await session.run('value += 1\nprint("printed")\nvalue * 2');
		expect(second.reply.status).toBe('ok');
		expect(second.outputs).toEqual([
			{ stream: 'stdout', text: 'printed\n' },
			{ type: 'execute_result', data: { 'text/plain': '42' }, metadata: {} }
		]);
		// None, statements and a trailing semicolon produce no result.
		for (const code of ['None', 'value = 5', 'value * 2;', '']) {
			expect((await session.run(code)).displays).toEqual([]);
		}
		const awaited = await session.run(
			'import asyncio\nawait asyncio.sleep(0)\nawait asyncio.sleep(0, math.floor(value / 2))'
		);
		expect(awaited.displays).toEqual([
			{ type: 'execute_result', data: { 'text/plain': '2' }, metadata: {} }
		]);
		// An un-awaited coroutine is a value, not something the session runs.
		const coroutine = await session.run('asyncio.sleep(0)');
		expect(coroutine.displays[0].data['text/plain']).toContain('coroutine object sleep');
		const main = await session.run(
			'import sys, __main__\ndef double(n):\n    return n * 2\n(__name__, sys.modules["__main__"].value, __main__.double(4))'
		);
		expect(main.displays[0].data['text/plain']).toBe("('__main__', 5, 8)");
	} finally {
		session.dispose();
	}
}, 120_000);

it('returns Python exceptions as results and keeps the session alive', async () => {
	const session = await createSession();
	try {
		await session.run('kept = "state"');
		const failed = await session.run(
			'def fail(n):\n    return 1 / n\nprint("before")\nfail(0)'
		);
		expect(failed.reply.status).toBe('error');
		expect(failed.reply.error).toMatchObject({
			ename: 'ZeroDivisionError',
			evalue: 'division by zero'
		});
		const traceback = failed.reply.error!.traceback;
		expect(traceback[0]).toBe('Traceback (most recent call last):');
		expect(traceback).toContain('  File "<cell-2>", line 4, in <module>');
		expect(traceback).toContain('    fail(0)');
		expect(traceback).toContain('  File "<cell-2>", line 2, in fail');
		expect(traceback.at(-1)).toBe('ZeroDivisionError: division by zero');
		// Frames of the session machinery are not part of the user's traceback.
		expect(traceback.join('\n')).not.toMatch(/run_cell|<exec>|in execute/);
		expect(failed.stdout).toBe('before\n');
		expect(failed.stderr).toBe('');

		const syntax = await session.run('if');
		expect(syntax.reply).toMatchObject({ status: 'error', error: { ename: 'SyntaxError' } });
		expect(syntax.reply.error!.traceback[0]).toBe('  File "<cell-3>", line 1');
		const exit = await session.run('import sys\nsys.exit(3)');
		expect(exit.reply).toMatchObject({
			status: 'error',
			error: { ename: 'SystemExit', evalue: '3' }
		});
		// A function defined in an earlier cell still shows its source line.
		const later = await session.run('fail(0)');
		expect(later.reply.error!.traceback).toContain('    return 1 / n');

		const survived = await session.run('kept');
		expect(survived.reply.status).toBe('ok');
		expect(survived.displays[0].data).toEqual({ 'text/plain': "'state'" });
	} finally {
		session.dispose();
	}
}, 120_000);

it('delivers stdout and stderr separately, in order, with prebuffered stdin', async () => {
	const session = await createSession();
	try {
		const streams = await session.run(
			'import sys\nprint("out 1")\nprint("err 1", file=sys.stderr)\nprint("out 2")\nprint("한글🙂", file=sys.stderr)'
		);
		expect(streams.outputs).toEqual([
			{ stream: 'stdout', text: 'out 1\n' },
			{ stream: 'stderr', text: 'err 1\n' },
			{ stream: 'stdout', text: 'out 2\n' },
			{ stream: 'stderr', text: '한글🙂\n' }
		]);
		const input = await session.run('print(input("name? "))\nprint(input())', {
			stdin: 'Ada\nlast'
		});
		expect(input.stdout).toBe('name? Ada\nlast\n');
		// A session never blocks on input: reading past the supplied text is EOF.
		const eof = await session.run('input()', { stdin: '' });
		expect(eof.reply).toMatchObject({ status: 'error', error: { ename: 'EOFError' } });
		expect((await session.run('input()')).reply.error?.ename).toBe('EOFError');
		// Text printed around a display keeps its position relative to it.
		const ordered = await session.run(
			'print("a", end="")\ndisplay(1)\nprint("b", end="")\nprint("c", file=sys.stderr, end="")'
		);
		expect(ordered.outputs).toEqual([
			{ stream: 'stdout', text: 'a' },
			{ type: 'display_data', data: { 'text/plain': '1' }, metadata: {} },
			{ stream: 'stdout', text: 'b' },
			{ stream: 'stderr', text: 'c' }
		]);
	} finally {
		session.dispose();
	}
}, 120_000);

it('builds MIME bundles from repr methods, display() and publish()', async () => {
	const session = await createSession();
	try {
		await session.run(`import wasm_idle_display
class Table:
    def __repr__(self):
        return "Table()"
    def _repr_html_(self):
        return "<table><tr><td>한글</td></tr></table>"
    def _repr_markdown_(self):
        return None
    def _repr_png_(self):
        return b"\\x89PNG-table"
    def _repr_jpeg_(self):
        return (b"jpeg-bytes", {"width": 2})
    def _repr_json_(self):
        return {"rows": [1, 2]}
    def _repr_latex_(self):
        raise ValueError("broken latex")
class Bundle:
    def _repr_mimebundle_(self, include=None, exclude=None):
        return {"application/vnd.custom+json": {"a": 1}, "text/html": "<b>bundle</b>"}, {"source": "bundle"}
    def _repr_html_(self):
        raise AssertionError("the bundle already has text/html")
class Mock:
    def __getattr__(self, name):
        return lambda *args, **kwargs: "mock"
`);
		const result = await session.run('Table()');
		expect(result.displays).toEqual([
			{
				type: 'execute_result',
				data: {
					'text/plain': 'Table()',
					'text/html': '<table><tr><td>한글</td></tr></table>',
					'image/png': png('-table'),
					'image/jpeg': Buffer.from('jpeg-bytes').toString('base64'),
					'application/json': '{"rows": [1, 2]}'
				},
				metadata: { 'image/jpeg': { width: 2 } }
			}
		]);
		// A failing representation is reported on stderr and skipped, as in IPython.
		expect(result.stderr).toContain('ValueError: broken latex');
		expect(result.reply.status).toBe('ok');

		const shown = await session.run(
			'display(Bundle(), Mock())\nwasm_idle_display.display(Table(), include=["text/html"], metadata={"k": 1})\ndisplay(Table)'
		);
		expect(shown.reply.status).toBe('ok');
		expect(shown.displays).toEqual([
			{
				type: 'display_data',
				data: {
					'text/plain': expect.stringContaining('Bundle object'),
					'application/vnd.custom+json': '{"a": 1}',
					'text/html': '<b>bundle</b>'
				},
				metadata: { source: 'bundle' }
			},
			{
				type: 'display_data',
				data: { 'text/plain': expect.stringContaining('Mock object') },
				metadata: {}
			},
			{
				type: 'display_data',
				data: { 'text/html': '<table><tr><td>한글</td></tr></table>' },
				metadata: { k: 1 }
			},
			// A class is not an instance: its unbound repr methods are not called.
			{
				type: 'display_data',
				data: { 'text/plain': "<class '__main__.Table'>" },
				metadata: {}
			}
		]);

		const published = await session.run(`from wasm_idle_display import publish
publish({"text/html": "<i>published</i>", "image/png": b"\\x89PNG-raw", "application/json": [1, {"b": None}], "skipped": None},
        {"image/png": {"width": 10}})
publish({"text/plain": "second"})`);
		expect(published.displays).toEqual([
			{
				type: 'display_data',
				data: {
					'text/html': '<i>published</i>',
					'image/png': png('-raw'),
					'application/json': '[1, {"b": null}]'
				},
				metadata: { 'image/png': { width: 10 } }
			},
			{ type: 'display_data', data: { 'text/plain': 'second' }, metadata: {} }
		]);
		const invalid = await session.run('publish("not a bundle")');
		expect(invalid.reply).toMatchObject({ status: 'error', error: { ename: 'TypeError' } });
	} finally {
		session.dispose();
	}
}, 120_000);

it('bounds one bundle and marks what it dropped', async () => {
	const session = await createSession();
	try {
		const limits = { maxDisplayBytes: 1100 };
		const dropped = await session.run(
			`from wasm_idle_display import publish
publish({"text/plain": "small", "text/html": "h" * 900, "image/png": b"p" * 1500})`,
			limits
		);
		expect(dropped.displays).toEqual([
			{
				type: 'display_data',
				data: { 'text/plain': 'small', 'text/html': 'h'.repeat(900) },
				metadata: {
					wasm_idle: { truncated: true, limit: 1100, omitted: { 'image/png': 2000 } }
				}
			}
		]);
		const fallback = await session.run('publish({"image/png": b"p" * 1500})', limits);
		expect(fallback.displays[0]).toEqual({
			type: 'display_data',
			data: {
				'text/plain':
					'[output omitted: image/png (2000 bytes) exceeds the 1100 byte display limit]'
			},
			metadata: {
				wasm_idle: { truncated: true, limit: 1100, omitted: { 'image/png': 2000 } }
			}
		});
		const truncated = await session.run('"가" * 2000', limits);
		const text = truncated.displays[0].data['text/plain'];
		expect(text).toMatch(
			/^'가+\n\.\.\. \[truncated: 6002 bytes exceed the 1100 byte display limit\]$/
		);
		expect(displayWireBytes(truncated.displays[0])).toBeLessThanOrEqual(limits.maxDisplayBytes);
		expect(truncated.displays[0].metadata).toEqual({
			wasm_idle: { truncated: true, limit: 1100, omitted: {} }
		});
		expect(truncated.reply.status).toBe('ok');
	} finally {
		session.dispose();
	}
}, 120_000);

it('caps encoded display bundles when metadata, escape sequences or notices exceed the limit', async () => {
	const session = await createSession();
	try {
		const tiny = await session.run(
			'from wasm_idle_display import publish\npublish({"image/png": b"p" * 100})',
			{ maxDisplayBytes: 1 }
		);
		expect(tiny.reply.status).toBe('ok');
		expect(tiny.displays).toEqual([]);

		const maxDisplayBytes = 200;
		const html = JSON.stringify('"'.repeat(90));
		for (const code of [
			`publish({"text/plain": "kept", "text/html": ${html}})`,
			'publish({"text/plain": "kept"}, {"comment": "😀" * 1000})'
		]) {
			const limited = await session.run(code, { maxDisplayBytes });
			expect(limited.reply.status).toBe('ok');
			expect(limited.displays).toHaveLength(1);
			expect(limited.displays[0].data).toEqual({ 'text/plain': 'kept' });
			expect(limited.displays[0].metadata).not.toHaveProperty('comment');
			expect(limited.displays[0].metadata.wasm_idle).toMatchObject({ truncated: true });
			expect(displayWireBytes(limited.displays[0])).toBeLessThanOrEqual(maxDisplayBytes);
		}
	} finally {
		session.dispose();
	}
}, 120_000);

// The Node test runtime has no matplotlib wheel, so a stand-in module with the same pyplot
// surface exercises the import hook, plt.show(), the end-of-execute flush and Figure results.
it('publishes figures of a matplotlib first imported in a later execute', async () => {
	const session = await createSession();
	try {
		session.kernel.writeFiles(
			Object.entries(FAKE_MATPLOTLIB).map(([path, content]) => ({ path, content }))
		);
		expect((await session.run('before = 1')).displays).toEqual([]);
		// First import and show() in the same execute: the image appears where show() was called.
		const shown = await session.run(`import matplotlib.pyplot as plt
plt.plot(1, 2)
print("before show")
plt.show()
print("after show", plt.get_fignums())`);
		expect(shown.reply).toEqual({ status: 'ok', error: null });
		expect(shown.outputs).toEqual([
			{ stream: 'stdout', text: 'before show\n' },
			{
				type: 'display_data',
				data: { 'text/plain': '<Figure 1>', 'image/png': png('png:tight:1:[[1, 2]]') },
				metadata: {}
			},
			{ stream: 'stdout', text: 'after show []\n' }
		]);
		expect(session.runtime.runPython('import matplotlib\nmatplotlib.backend')).toBe('Agg');

		// Figures left open are published when the execute ends, then closed; empty ones are not.
		const left = await session.run(
			'plt.plot(3)\nplt.figure(7).lines.append([4])\nplt.figure(9)\nprint("done")'
		);
		expect(left.outputs).toEqual([
			{ stream: 'stdout', text: 'done\n' },
			{
				type: 'display_data',
				data: { 'text/plain': '<Figure 1>', 'image/png': png('png:tight:1:[[3]]') },
				metadata: {}
			},
			{
				type: 'display_data',
				data: { 'text/plain': '<Figure 7>', 'image/png': png('png:tight:7:[[4]]') },
				metadata: {}
			}
		]);
		expect((await session.run('plt.get_fignums()')).displays[0].data['text/plain']).toBe('[]');

		// A figure shown as the result, with display() or with fig.show() is not repeated.
		const result = await session.run(
			'plt.plot(5)\nfigure = plt.gcf()\nfigure.show()\ndisplay(figure)\nfigure'
		);
		expect(result.displays).toEqual([
			{
				type: 'display_data',
				data: { 'text/plain': '<Figure 1>', 'image/png': png('png:tight:1:[[5]]') },
				metadata: {}
			},
			{
				type: 'display_data',
				data: { 'text/plain': '<Figure 1>', 'image/png': png('png:tight:1:[[5]]') },
				metadata: {}
			},
			{
				type: 'execute_result',
				data: { 'text/plain': '<Figure 1>', 'image/png': png('png:tight:1:[[5]]') },
				metadata: {}
			}
		]);
		// Figures of a failing execute are still published.
		const failed = await session.run('plt.plot(6)\nraise ValueError("after plot")');
		expect(failed.reply.error?.ename).toBe('ValueError');
		expect(failed.displays.map((output) => output.data['image/png'])).toEqual([
			png('png:tight:1:[[6]]')
		]);
		// A reload rebinds pyplot.show; the hook is applied again.
		const reloaded = await session.run(
			'import importlib\nimportlib.reload(plt)\nplt.plot(8)\nplt.show()'
		);
		expect(reloaded.reply.status).toBe('ok');
		expect(reloaded.displays).toHaveLength(1);
	} finally {
		session.dispose();
	}
}, 120_000);

// IPython is not available offline either; the stand-in mirrors how IPython.display re-exports
// IPython.core.display_functions.
it('routes IPython.display.display through the session', async () => {
	const session = await createSession();
	try {
		session.kernel.writeFiles(
			Object.entries(FAKE_IPYTHON).map(([path, content]) => ({ path, content }))
		);
		const shown =
			await session.run(`from IPython.display import display as ipython_display, HTML
from IPython.core.display_functions import publish_display_data
ipython_display(HTML("<b>rich</b>"), metadata={"note": 1})
publish_display_data({"text/markdown": "**raw**"})
ipython_display({"text/plain": "bundle"}, raw=True)`);
		expect(shown.reply).toEqual({ status: 'ok', error: null });
		expect(shown.stdout).toBe('');
		expect(shown.displays).toEqual([
			{
				type: 'display_data',
				data: {
					'text/plain': expect.stringContaining('HTML object'),
					'text/html': '<b>rich</b>'
				},
				metadata: { note: 1 }
			},
			{ type: 'display_data', data: { 'text/markdown': '**raw**' }, metadata: {} },
			{ type: 'display_data', data: { 'text/plain': 'bundle' }, metadata: {} }
		]);
	} finally {
		session.dispose();
	}

	// IPython imported before the session exists is patched at the next execute.
	const runtime = await loadPyodide();
	for (const [path, content] of Object.entries(FAKE_IPYTHON)) {
		(runtime.FS as any).mkdirTree(path.slice(0, path.lastIndexOf('/')));
		runtime.FS.writeFile(path, content);
	}
	runtime.runPython('import IPython.display');
	const kernel = createPythonSessionKernel(runtime);
	const displays: unknown[] = [];
	try {
		const reply = await kernel.execute({
			code: 'from IPython.display import display as shown, HTML\nshown(HTML("<i>late</i>"))',
			executionCount: 1,
			maxDisplayBytes: 1024,
			onStream: () => {},
			onDisplay: (output) => displays.push(output.data['text/html'])
		});
		expect(reply.status).toBe('ok');
		expect(displays).toEqual(['<i>late</i>']);
	} finally {
		kernel.dispose();
	}
}, 120_000);

it('round-trips files through the working directory and validates paths', async () => {
	const session = await createSession();
	try {
		const bytes = new Uint8Array([0, 255, 10, 13]);
		session.kernel.writeFiles([
			{ path: 'data/input.txt', content: '입력🙂' },
			{ path: 'data/raw.bin', content: bytes }
		]);
		const written = await session.run(`import os
os.makedirs("out/nested", exist_ok=True)
open("out/result.txt", "w", encoding="utf-8").write(open("data/input.txt", encoding="utf-8").read() + "!")
open("out/nested/copy.bin", "wb").write(open("data/raw.bin", "rb").read())
os.symlink("result.txt", "out/link")`);
		expect(written.reply).toEqual({ status: 'ok', error: null });
		expect(new TextDecoder().decode(session.kernel.readFile('out/result.txt', 1024))).toBe(
			'입력🙂!'
		);
		expect(session.kernel.readFile('out/nested/copy.bin', 4)).toEqual(bytes);
		expect(session.kernel.listFiles(undefined, { recursive: false, maxEntries: 100 })).toEqual({
			entries: [
				{ path: 'data', type: 'directory', size: 0 },
				{ path: 'out', type: 'directory', size: 0 }
			],
			truncated: false
		});
		expect(session.kernel.listFiles('out', { recursive: true, maxEntries: 100 })).toEqual({
			entries: [
				{ path: 'out/link', type: 'symlink', size: 0 },
				{ path: 'out/nested', type: 'directory', size: 0 },
				{ path: 'out/nested/copy.bin', type: 'file', size: 4 },
				{ path: 'out/result.txt', type: 'file', size: 11 }
			],
			truncated: false
		});
		expect(session.kernel.listFiles('', { recursive: true, maxEntries: 3 })).toMatchObject({
			truncated: true,
			entries: { length: 3 }
		});

		for (const path of [
			'/etc/passwd',
			'../outside',
			'out/../../outside',
			'',
			'out//result.txt'
		]) {
			expect(() => session.kernel.readFile(path, 1024)).toThrow('Invalid workspace path');
			expect(() =>
				session.kernel.listFiles(path || '/', { recursive: false, maxEntries: 10 })
			).toThrow('Invalid workspace path');
			expect(() => session.kernel.writeFiles([{ path, content: '' }])).toThrow(
				'Invalid workspace path'
			);
		}
		expect(() => session.kernel.readFile('missing.txt', 1024)).toThrow(
			'No such file or directory'
		);
		expect(() => session.kernel.readFile('out', 1024)).toThrow('Not a regular file');
		expect(() => session.kernel.readFile('out/result.txt', 10)).toThrow('limit is 10');
		expect(() =>
			session.kernel.listFiles('out/result.txt', { recursive: false, maxEntries: 10 })
		).toThrow('Not a directory');
		expect(() =>
			session.kernel.writeFiles([{ path: 'big.txt', content: 'xx' }], { maxFileBytes: 1 })
		).toThrow('limit is 1');

		// The working directory is session state: later executes and file calls follow it.
		await session.run('os.chdir("out")\nos.environ["WASM_IDLE_SESSION"] = "kept"');
		const moved = await session.run(
			'(os.path.basename(os.getcwd()), os.environ["WASM_IDLE_SESSION"])'
		);
		expect(moved.displays[0].data['text/plain']).toBe("('out', 'kept')");
		expect(new TextDecoder().decode(session.kernel.readFile('result.txt', 1024))).toBe(
			'입력🙂!'
		);
	} finally {
		session.dispose();
	}
}, 120_000);

it('reports symlinks in listings without traversing explicit symlink directory paths', async () => {
	const session = await createSession();
	try {
		const created = await session.run(`import os
os.makedirs("/tmp/listing-target/nested", exist_ok=True)
open("/tmp/listing-target/nested/note.txt", "w").close()
os.symlink("/tmp/listing-target", "alias")
os.mkdir("local")
os.symlink("/tmp/listing-target", "local/alias")`);
		expect(created.reply.status).toBe('ok');
		const options = { recursive: true, maxEntries: 10 };
		expect(session.kernel.listFiles(undefined, options)).toEqual({
			entries: [
				{ path: 'alias', type: 'symlink', size: 0 },
				{ path: 'local', type: 'directory', size: 0 },
				{ path: 'local/alias', type: 'symlink', size: 0 }
			],
			truncated: false
		});
		for (const directory of ['alias', 'alias/nested', 'local/alias', 'local/alias/nested']) {
			expect(() => session.kernel.listFiles(directory, options)).toThrow();
		}
	} finally {
		session.dispose();
	}
}, 120_000);

it('interrupts the synchronous start of a cell and leaves the namespace usable', async () => {
	const session = await createSession();
	const interrupt = new Uint8Array(new SharedArrayBuffer(1));
	session.runtime.setInterruptBuffer(interrupt);
	try {
		await session.run('value = 10');
		const interrupted = await session.run('value = 20', {
			onStart: () => void Atomics.store(interrupt, 0, 2)
		});
		expect(interrupted.reply).toMatchObject({ status: 'interrupted' });
		expect(Atomics.load(interrupt, 0)).toBe(0);
		const next = await session.run('value + 1');
		expect(next.reply.status).toBe('ok');
		expect(next.displays[0].data).toEqual({ 'text/plain': '11' });
	} finally {
		session.dispose();
	}
}, 120_000);

it('interrupts running and awaiting code without losing the namespace', async () => {
	const session = await createSession();
	const interrupt = new Uint8Array(new SharedArrayBuffer(1));
	session.runtime.setInterruptBuffer(interrupt);
	(globalThis as any).__wasm_idle_test_interrupt = () => {
		interrupt[0] = 2;
	};
	try {
		await session.run('kept = [1]');
		const running = await session.run(`from js import __wasm_idle_test_interrupt
def spin():
    __wasm_idle_test_interrupt()
    while True:
        kept.append(len(kept))
spin()`);
		expect(running.reply).toMatchObject({
			status: 'interrupted',
			error: { ename: 'KeyboardInterrupt' }
		});
		expect(running.reply.error!.traceback).toContain('  File "<cell-2>", line 6, in <module>');
		expect(interrupt[0]).toBe(0);

		// Awaiting code is not running bytecode: it is cancelled through its task instead.
		const awaiting = session.run(
			'import asyncio\nprint("waiting")\nawait asyncio.sleep(60)\nkept.clear()'
		);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(session.kernel.cancel()).toBe(true);
		const cancelled = await awaiting;
		expect(cancelled.reply).toMatchObject({
			status: 'interrupted',
			error: { ename: 'CancelledError' }
		});
		expect(cancelled.stdout).toBe('waiting\n');

		// A cancellation the host did not request is an ordinary error.
		const raised = await session.run('raise asyncio.CancelledError()');
		expect(raised.reply.status).toBe('error');
		// An interrupt during package loading skips the code.
		const started: string[] = [];
		const prepared = await session.run('kept.clear()', {
			prepare: async () => void session.kernel.cancel(),
			onStart: () => started.push('cancelled cell')
		});
		expect(prepared.reply).toEqual({ status: 'interrupted' });
		await session.run('started.append("cell")', {
			prepare: () => void session.runtime.globals.set('started', started),
			onStart: () => started.push('start')
		});
		expect(started).toEqual(['start']);
		expect(session.kernel.cancel()).toBe(false);

		const survived = await session.run('len(kept) > 1');
		expect(survived.reply.status).toBe('ok');
		expect(survived.displays[0].data['text/plain']).toBe('True');
	} finally {
		delete (globalThis as any).__wasm_idle_test_interrupt;
		session.dispose();
	}
}, 120_000);

it('starts every interpreter with an empty namespace', async () => {
	const first = await createSession();
	try {
		await first.run('value = 1');
		expect((await first.run('value')).reply.status).toBe('ok');
		first.kernel.dispose();
		await expect(first.run('value')).rejects.toThrow('disposed');
	} finally {
		first.dispose();
	}
	// A restart replaces the worker, so the next execute sees a new interpreter.
	const second = await createSession();
	try {
		const fresh = await second.run('value');
		expect(fresh.reply).toMatchObject({ status: 'error', error: { ename: 'NameError' } });
	} finally {
		second.dispose();
	}
}, 120_000);
