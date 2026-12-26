import { describe, expect, it, vi } from 'vitest';
import type { DebugSessionEvent } from '@wasm-idle/core';
import { createOperatorReplay, type OperatorPosition, type Recording } from './operatorReplay';

const source = '// 계산 🧮\nf(n-1)\nx++';
const path = '/workspace/main.cpp';
const call = source.indexOf('f(');
const increase = source.indexOf('x++');
const caller = { id: 1, start: call, functionName: 'f', locals: { n: 2, x: 14 } };
const child = { id: 2, start: call + 2, functionName: 'f', locals: { n: 1, x: 0 } };
const returned = { ...caller, start: increase, locals: { n: 2, x: 15 } };
const recording: Recording = {
	stdout: '',
	stderr: '',
	exitCode: 0,
	truncated: false,
	events: [
		{ start: call + 2, end: call + 5, operator: '-', value: 1, frames: [caller] },
		{ start: call, end: call + 1, operator: 'enter', value: 1, frames: [child, caller] },
		{ start: call, end: call + 6, operator: 'call', value: 1, frames: [caller] },
		{ start: increase, end: increase + 3, operator: 'post++', value: 14, frames: [returned] }
	]
};

function start() {
	const log: DebugSessionEvent[] = [];
	const display = vi.fn<(position: OperatorPosition) => void>();
	const finish = vi.fn();
	const session = createOperatorReplay(
		recording,
		source,
		path,
		(e) => log.push(e),
		display,
		finish
	);
	session.seek(0, 'entry');
	return { session, log, display, finish };
}

describe('operator replay', () => {
	it('distinguishes recursive frames and preserves previous values across seeks', () => {
		const { session, log, display } = start();
		session.command('stepInto');
		expect(log.at(-1)).toMatchObject({
			type: 'pause',
			line: 2,
			frameId: 2,
			callStack: [
				{ functionName: 'f', id: 2 },
				{ functionName: 'f', id: 1 }
			]
		});
		expect(session.locals()[0].value).toBe('1');
		session.select(1);
		expect(session.locals()[0].value).toBe('2');
		session.command('stepOut');
		expect(log.at(-1)).toMatchObject({ frameId: 1, reason: 'stepOut' });
		session.command('stepInto');
		expect(display).toHaveBeenLastCalledWith(
			expect.objectContaining({
				expression: 'x++',
				value: '14',
				changes: ['x 14 → 15']
			})
		);
		session.seek(2);
		expect(session.locals()[1].value).toBe('14');
		session.seek(-1);
		session.seek(8);
		expect(log.at(-1)).toMatchObject({ stopId: 5, line: 2 });
	});
	it('steps over deeper invocations, stops at breakpoints and finishes from the end', () => {
		const { session, log, display, finish } = start();
		session.command('nextLine');
		expect(display.mock.lastCall?.[0].index).toBe(2);
		session.setBreakpoints([3], path);
		session.setBreakpoints([], '/workspace/another.cpp');
		session.command('continue');
		expect(log.at(-1)).toMatchObject({ reason: 'breakpoint', line: 3 });
		expect(finish).not.toHaveBeenCalled();
		session.command('continue');
		expect(finish).toHaveBeenCalledOnce();
	});
	it('retains the last stop for inspection and rejects empty recordings', () => {
		const { session, display, finish } = start();
		session.command('continue');
		expect(display.mock.lastCall?.[0].index).toBe(3);
		expect(finish).not.toHaveBeenCalled();
		expect(() =>
			createOperatorReplay(
				{ ...recording, events: [] },
				source,
				path,
				vi.fn(),
				display,
				finish
			)
		).toThrow('No supported expressions');
	});
});
it('loads nested members from the selected snapshot and invalidates stale handles', () => {
	const events = [2, 6].map((value) => ({
		start: call,
		end: call + 1,
		operator: 'init',
		value,
		frames: [
			{
				...caller,
				locals: { s: 'Shape#1' },
				members: {
					s: [
						{
							name: 'center',
							value: 'Point#2',
							children: [
								{ name: 'x', value },
								{ name: 'y', value: 0 }
							]
						}
					]
				}
			}
		]
	}));
	const session = createOperatorReplay(
		{ ...recording, events },
		source,
		path,
		vi.fn(),
		vi.fn(),
		vi.fn()
	);
	const expand = () =>
		session.variables(session.locals()[0].variablesReference!)[0].variablesReference!;
	session.seek(1);
	const handle = expand();
	expect(session.variables(handle, 0, 1)).toEqual([{ name: 'x', value: '6' }]);
	session.seek(0);
	expect(session.variables(handle)).toEqual([]);
	expect(session.variables(expand())[0].value).toBe('2');
});
