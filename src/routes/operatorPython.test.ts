// @vitest-environment node
import { loadPyodide, type PyodideInterface } from 'pyodide';
import { beforeAll, expect, it } from 'vitest';
import type { Recording } from './operatorReplay';
import tracer from './operatorSteps.py?raw';

let runtime: PyodideInterface;
beforeAll(async () => {
	runtime = await loadPyodide();
	runtime.FS.writeFile('operatorSteps.py', tracer);
}, 120_000);

function record(source: string): Recording {
	runtime.FS.writeFile('lesson.json', JSON.stringify([source, '']));
	runtime.runPython(
		[
			'import sys',
			'previous = sys.stdin',
			'try:',
			'    with open("operatorSteps.py", encoding="utf-8") as code, open("lesson.json", encoding="utf-8") as data:',
			'        sys.stdin = data',
			'        exec(compile(code.read(), "operatorSteps.py", "exec"), {})',
			'finally:',
			'    sys.stdin = previous'
		].join('\n')
	);
	const json = runtime.FS.readFile('operator-trace.json', { encoding: 'utf8' });
	runtime.FS.unlink('operator-trace.json');
	return JSON.parse(json);
}

it('keeps previews bounded without converting huge integers or changing the program', () => {
	const result = record(
		'n = 10**5000\nitems = [n, "x" * 500000]\nprint(n.bit_length(), len(items[1]))'
	);
	expect(result).toMatchObject({ exitCode: 0, stdout: '16610 500000\n', stderr: '' });
	const last = result.events.at(-1)!.frames[0].locals;
	expect(last.n).toBe('<int 16610 bits>');
	expect(String(last.items)).toContain('<int 16610 bits>');
	expect(String(last.items).length).toBeLessThanOrEqual(120);
});

it.each([
	['import sys\nsys.exit(0)', 0, ''],
	['raise SystemExit', 0, ''],
	['def done():\n    raise SystemExit(7)\ndone()', 7, ''],
	['raise SystemExit("done")', 1, 'done\n']
] as const)('preserves Python exit semantics for %s', (source, status, stderr) => {
	const result = record(source);
	expect(result).toMatchObject({ exitCode: status, stderr });
	const event = result.events.at(-1)!;
	expect(event.operator).toBe('exit');
	expect(event.value).toBe(String(status));
	expect(source.slice(event.start, event.end).trim()).toBe(
		status === 7 ? 'raise SystemExit(7)' : source.split('\n').at(-1)
	);
});

it('keeps a caught SystemExit in the program and reports ordinary exceptions', () => {
	const caught = record('try:\n    raise SystemExit(5)\nexcept SystemExit:\n    print("ok")');
	expect(caught).toMatchObject({ stdout: 'ok\n', stderr: '', exitCode: 0 });
	expect(caught.events.some((e) => e.operator === 'exit')).toBe(false);
	const error = record('n = 2\nprint(n/0)');
	expect(error.exitCode).toBe(1);
	expect(error.stderr).toContain('ZeroDivisionError');
});
