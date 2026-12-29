import { describe, expect, it, vi } from 'vitest';
import type { DebugSessionEvent } from '@wasm-idle/core';
import {
	createOperatorReplay,
	describeWrite,
	writeEvidence,
	type OperatorPosition,
	type Recording
} from './operatorReplay';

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

function start(input: Recording = recording) {
	const log: DebugSessionEvent[] = [];
	const display = vi.fn<(position: OperatorPosition) => void>();
	const finish = vi.fn();
	const session = createOperatorReplay(input, source, path, (e) => log.push(e), display, finish);
	session.seek(0, 'entry');
	return { session, log, display, finish };
}

describe('operator replay', () => {
	it('only attributes a stored value to the writer when its operand is known', () => {
		const word = { order: 7, writer: 3, target: 'v[9]', value: 42, exact: false };
		expect(describeWrite({ ...word, wordObserved: true })).toBe(
			'#7 · Writer 3 · v[9] observed as 42 (data breakpoint · a competing write may already be visible)'
		);
		expect(describeWrite({ ...word, writer: 0, sampled: true, lineObserved: true })).toContain(
			'Unknown writer · v[9] observed as 42'
		);
		expect(describeWrite({ ...word, writer: 0, sampled: true, checkpointObserved: true })).toBe(
			'#7 · Unknown writer · v[9] observed as 42 (browser checkpoint · writer and time unknown)'
		);
		expect(describeWrite({ ...word, exact: true })).toContain('Writer 3 · v[9] ← 42');
	});

	it('distinguishes page observations, passive samples and inferred store sequences', () => {
		const word = { order: 1, writer: 2, target: 'v[0]', value: 5, exact: false };
		expect(writeEvidence({ ...word, wordObserved: true })).toBe(
			'data breakpoint · a competing write may already be visible'
		);
		expect(writeEvidence({ ...word, pageObserved: true })).toBe(
			'page watch · value after instruction'
		);
		expect(writeEvidence({ ...word, overlap: { count: 3, positions: [1, 2] } })).toBe(
			'possible position 1 or 2 of 3 overlapping stores'
		);
		expect(writeEvidence({ ...word, sampled: true, lineObserved: true })).toBe(
			'cache line · observed change · time unknown'
		);
		expect(writeEvidence({ ...word, sampled: true })).toBe('memory sample · time unknown');
		expect(writeEvidence({ ...word, exact: true, inferred: true, ordered: false })).toBe(
			'inferred order · stored value'
		);
		expect(writeEvidence({ ...word, exact: true, ordered: false })).toBe(
			'order uncertain · stored value'
		);
	});

	it('separates the order on one element from the possible positions across elements', () => {
		const w = {
			order: 1,
			writer: 2,
			target: 'v[0]',
			value: 5,
			exact: true,
			ordered: false,
			elementOrder: { position: 2, count: 2 }
		};
		expect(writeEvidence({ ...w, overlap: { count: 4, positions: [2, 3, 4] } })).toBe(
			'store 2 of 2 to this element · possible position 2 or 3 or 4 of 4 overlapping stores'
		);
		expect(writeEvidence(w)).toBe('store 2 of 2 to this element · overall order uncertain');
	});

	it('keeps the source of a memory observation attached to its step across seeks', () => {
		const events = recording.events.map((e) => ({ ...e }));
		events[1].multiWriter = 1;
		events[1].writes = [
			{ order: 1, writer: 2, target: 'v[92]', value: 7, exact: true, ordered: true },
			{ order: 2, writer: 1, target: 'v[92]', value: 2, exact: false, ordered: false }
		];
		events[1].discovered = 1;
		events[1].skippedWrites = 12;
		events[2].recovered = 1;
		events[2].elementChanges = ['v[92] 2 → 5'];
		const { session, display } = start({ ...recording, events });
		session.seek(2);
		expect(display.mock.lastCall?.[0].changes).toEqual([
			'Change first observed on read.',
			'v[92] 2 → 5'
		]);
		session.seek(1);
		expect(display.mock.lastCall?.[0].changes[0]).toContain('Multiple writers');
		expect(display.mock.lastCall?.[0].changes[1]).toContain('Writer and time unknown');
		expect(display.mock.lastCall?.[0].changes[2]).toContain('Omitted 12');
		expect(display.mock.lastCall?.[0].writes).toEqual(events[1].writes);
		session.seek(2);
		expect(display.mock.lastCall?.[0].writes).toBeUndefined();
		expect(display.mock.lastCall?.[0].changes).toHaveLength(2);
		expect(events[2].elementChanges).toEqual(['v[92] 2 → 5']);
	});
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
it('fetches just the selected range and discards a late page after stepping', async () => {
	const readPage = vi.fn(async (_ref: number, start: number, count: number) =>
		Array.from({ length: count }, (_, i) => ({
			name: '[' + (i + start) + ']',
			value: start + i
		}))
	);
	const events = recording.events.slice(0, 2).map((step, page) => ({
		...step,
		frames: [
			{
				...caller,
				locals: { big: 'vector' },
				members: { big: [{ name: 'size', value: 1205, page }] }
			}
		]
	}));
	const replay = createOperatorReplay(
		{ ...recording, events, readPage },
		source,
		path,
		vi.fn(),
		vi.fn(),
		vi.fn()
	);
	replay.seek(0);
	const groups = await replay.loadVariables(replay.locals()[0].variablesReference!);
	expect(groups[0]).toEqual({ name: 'size', value: '1205' });
	expect(readPage).not.toHaveBeenCalled();
	const id = groups.find((group) => group.name === '[1100 … 1149]')!.variablesReference!;
	const pending = replay.loadVariables(id);
	replay.scopes(1);
	expect((await pending)[3]).toEqual({ name: '[1103]', value: '1103' });
	expect(readPage).toHaveBeenCalledWith(0, 1100, 50);
	const late = replay.loadVariables(groups.at(-1)!.variablesReference!);
	expect(readPage).toHaveBeenLastCalledWith(0, 1200, 5);
	replay.seek(1);
	expect(await late).toEqual([]);
	expect(await replay.loadVariables(id)).toEqual([]);
	expect(readPage).toHaveBeenCalledTimes(2);
});
