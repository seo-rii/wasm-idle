import type { DebugCommand, DebugSessionEvent } from '@wasm-idle/core';
import { describe, expect, it, vi } from 'vitest';

import {
	UnsupportedDebugOperationError,
	createTraceDebugAdapter,
	type DebugAdapterEvent
} from '../../src/adapter/index.js';

import { createAdapterDebugSessionController } from '../../src/adapter-controller.js';

describe('TraceDebugAdapter', () => {
	it('refreshes the controller on deferred details while keeping its selected frame', async () => {
		let completeCommand!: () => void;
		const command = new Promise<void>((resolve) => {
			completeCommand = resolve;
		});
		const adapter = createTraceDebugAdapter({
			control: { debugCommand: () => command, setBreakpoints: vi.fn(), stop: vi.fn() },
			launch: vi.fn()
		});
		const controller = createAdapterDebugSessionController(adapter);
		const callStack = [
			{ id: 2, functionName: 'leaf', line: 3 },
			{ id: 1, functionName: 'parent', line: 2 }
		];
		adapter.handleEvent({
			type: 'pause',
			stopId: 5,
			line: 3,
			reason: 'entry',
			locals: [],
			callStack
		});
		await vi.waitFor(() => expect(controller.frames).toHaveLength(2));
		const selected = controller.frames[1].id;
		await controller.selectFrame(selected);
		adapter.handleEvent({
			type: 'pauseDetails',
			stopId: 5,
			frameId: 1,
			callStack: [...callStack, { id: 3, functionName: 'main', line: 1 }],
			scopes: [
				{
					name: 'Locals',
					variablesReference: 0,
					expensive: false,
					variables: [{ name: 'n', value: '3' }]
				}
			]
		});
		await vi.waitFor(() => {
			expect(controller.frames).toHaveLength(3);
			expect(controller.scopes.map((scope) => scope.name)).toEqual(['Locals']);
		});
		expect(controller.selectedFrameId).toBe(selected);
		expect(controller.stoppedReason).toBe('entry');
		const continuing = controller.continue();
		adapter.handleEvent({ type: 'pauseDetails', stopId: 5, callStack });
		completeCommand();
		await continuing;
		expect(controller.stoppedReason).toBeNull();
		controller.dispose();
	});

	it('keeps the replacement subscription when an earlier disconnect completes', async () => {
		let complete!: () => void;
		const stopping = new Promise<void>((resolve) => {
			complete = resolve;
		});
		const listeners: ((event: DebugSessionEvent) => void)[] = [];
		const unsubscribe = vi.fn();
		const adapter = createTraceDebugAdapter({
			subscribe(listener) {
				listeners.push(listener);
				return unsubscribe;
			},
			control: { debugCommand: vi.fn(), setBreakpoints: vi.fn(), stop: () => stopping },
			launch: vi.fn()
		});
		const disconnect = adapter.disconnect();
		await adapter.launch({});
		listeners[0]({ type: 'stop' });
		complete();
		await disconnect;
		expect(unsubscribe).toHaveBeenCalledTimes(1);
		expect(await adapter.threads()).toHaveLength(1);
		listeners[1]({ type: 'stop' });
		expect(await adapter.threads()).toEqual([]);
	});

	it('detaches a disconnected adapter and subscribes again on relaunch', async () => {
		let send!: (event: DebugSessionEvent) => void;
		const unsubscribe = vi.fn();
		const adapter = createTraceDebugAdapter({
			subscribe(listener) {
				send = listener;
				return unsubscribe;
			},
			control: { debugCommand: vi.fn(), setBreakpoints: vi.fn(), stop: vi.fn() },
			launch: vi.fn()
		});
		const old = send;
		await adapter.disconnect();
		old({ type: 'pause', line: 1, reason: 'entry', locals: [], callStack: [] });
		expect(unsubscribe).toHaveBeenCalledOnce();
		expect(await adapter.threads()).toEqual([]);
		await adapter.launch({});
		old({ type: 'stop' });
		expect(await adapter.threads()).toHaveLength(1);
		send({ type: 'stop' });
		expect(await adapter.threads()).toEqual([]);
	});

	it('forwards diagnostic output without terminating or clearing the current stop', async () => {
		const adapter = createTraceDebugAdapter({
			control: {
				debugCommand: vi.fn(async () => undefined),
				setBreakpoints: vi.fn(async () => undefined),
				stop: vi.fn(async () => undefined)
			},
			launch: vi.fn(async () => undefined)
		});
		const events: DebugAdapterEvent[] = [];
		adapter.onEvent((event) => events.push(event));
		adapter.handleEvent({
			type: 'pause',
			line: 3,
			reason: 'breakpoint',
			locals: [{ name: 'x', value: '42' }],
			callStack: [{ functionName: 'main', line: 3 }]
		});
		const frames = await adapter.stackTrace(1);
		const scopes = await adapter.scopes(frames[0].id);
		adapter.handleEvent({
			type: 'output',
			category: 'console',
			output: 'x = 42\n',
			sourcePath: '/workspace/main.cpp',
			line: 3
		});
		adapter.handleEvent({
			type: 'output',
			category: 'important',
			output: 'Debugger warning\n'
		});
		expect(events.slice(1)).toEqual([
			{
				type: 'output',
				category: 'console',
				output: 'x = 42\n',
				source: { path: '/workspace/main.cpp' },
				line: 3
			},
			{ type: 'output', category: 'important', output: 'Debugger warning\n' }
		]);
		await expect(adapter.threads()).resolves.toEqual([{ id: 1, name: 'Main Thread' }]);
		await expect(adapter.stackTrace(1)).resolves.toEqual(frames);
		await expect(adapter.variables(scopes[0].variablesReference)).resolves.toEqual([
			{ name: 'x', value: '42', variablesReference: 0 }
		]);
	});

	it('retains the paused stack while publishing breakpoint changes', async () => {
		const adapter = createTraceDebugAdapter({
			control: { debugCommand: vi.fn(), setBreakpoints: vi.fn(), stop: vi.fn() },
			launch: vi.fn()
		});
		adapter.handleEvent({ type: 'pause', line: 1, reason: 'step', callStack: [], locals: [] });
		const frames = await adapter.stackTrace(1);
		const listener = vi.fn();
		adapter.onEvent(listener);
		const breakpoint = { requestedLine: 1, line: 2, verified: true };
		adapter.handleEvent({ type: 'breakpoints', sourcePath: 'a.c', breakpoints: [breakpoint] });
		expect(listener).toHaveBeenCalledExactlyOnceWith({
			type: 'breakpoint',
			reason: 'changed',
			breakpoint: { ...breakpoint, source: { path: 'a.c' } }
		});
		expect(await adapter.stackTrace(1)).toEqual(frames);
		expect(await adapter.threads()).toHaveLength(1);
	});

	it('reports trace limitations and maps launch, breakpoint, command, and stop calls', async () => {
		const debugCommand = vi.fn(async (_command: DebugCommand) => undefined);
		const setBreakpoints = vi.fn(async (_lines: number[]) => undefined);
		const stop = vi.fn(async () => undefined);
		const launch = vi.fn(async () => undefined);
		const adapter = createTraceDebugAdapter({
			control: { debugCommand, setBreakpoints, stop },
			launch,
			source: { name: 'main.cpp', path: '/workspace/main.cpp' }
		});

		await expect(adapter.initialize()).resolves.toMatchObject({
			supportsBreakpoints: true,
			supportsContinue: true,
			supportsPause: false,
			supportsStepIn: true,
			supportsStepOver: true,
			supportsStepOut: true,
			supportsEvaluate: false,
			supportsReadMemory: false,
			supportsConditionalBreakpoints: false
		});
		await adapter.launch({
			program: '/workspace/program.wasm',
			source: { name: 'main.cpp', path: '/workspace/main.cpp' }
		});
		await expect(
			adapter.setBreakpoints({ path: '/workspace/main.cpp', name: 'main.cpp' }, [3, 9])
		).resolves.toEqual([
			{
				verified: true,
				source: { path: '/workspace/main.cpp', name: 'main.cpp' },
				requestedLine: 3,
				line: 3
			},
			{
				verified: true,
				source: { path: '/workspace/main.cpp', name: 'main.cpp' },
				requestedLine: 9,
				line: 9
			}
		]);
		await adapter.continue(1);
		await adapter.next(1);
		await adapter.stepIn(1);
		await adapter.stepOut(1);
		await adapter.disconnect({ terminateTarget: true });

		expect(launch).toHaveBeenCalledWith({
			program: '/workspace/program.wasm',
			source: { name: 'main.cpp', path: '/workspace/main.cpp' }
		});
		expect(setBreakpoints).toHaveBeenCalledWith([3, 9]);
		expect(debugCommand.mock.calls.map(([command]) => command)).toEqual([
			'continue',
			'nextLine',
			'stepInto',
			'stepOut'
		]);
		expect(stop).toHaveBeenCalledOnce();
		await expect(adapter.threads()).resolves.toEqual([]);
		await expect(adapter.pause(1)).rejects.toBeInstanceOf(UnsupportedDebugOperationError);
		await expect(adapter.readMemory('memory', 0, 1)).rejects.toBeInstanceOf(
			UnsupportedDebugOperationError
		);
		await expect(
			adapter.dataBreakpointInfo({ name: 'counter', variablesReference: 1 })
		).rejects.toBeInstanceOf(UnsupportedDebugOperationError);
		await expect(adapter.setDataBreakpoints([])).rejects.toBeInstanceOf(
			UnsupportedDebugOperationError
		);
	});

	it('waits for launch readiness and ignores a superseded launch failure', async () => {
		let failFirst!: (error: Error) => void;
		const pending = new Promise<void>((_, reject) => {
			failFirst = reject;
		});
		const adapter = createTraceDebugAdapter({
			control: { debugCommand: vi.fn(), setBreakpoints: vi.fn(), stop: vi.fn() },
			launch: vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(undefined)
		});
		const first = adapter.launch({});
		expect(await adapter.threads()).toEqual([]);
		await adapter.launch({});
		failFirst(new Error('first failed'));
		await expect(first).rejects.toThrow('first failed');
		expect(await adapter.threads()).toHaveLength(1);
	});

	it('keeps a target terminated if it stops before launch resolves', async () => {
		const launch = vi.fn(async () => {
			adapter.handleEvent({ type: 'stop' });
		});
		const adapter = createTraceDebugAdapter({
			control: { debugCommand: vi.fn(), setBreakpoints: vi.fn(), stop: vi.fn() },
			launch
		});
		await adapter.launch({});
		expect(await adapter.threads()).toEqual([]);
		launch.mockRejectedValueOnce(new Error('launch failed'));
		await expect(adapter.launch({})).rejects.toThrow('launch failed');
		expect(await adapter.threads()).toEqual([]);
	});

	it('marks breakpoints in a second source as unverified without replacing trace breakpoints', async () => {
		const setBreakpoints = vi.fn(async (_lines: number[]) => undefined);
		const adapter = createTraceDebugAdapter({
			control: {
				debugCommand: vi.fn(async () => undefined),
				setBreakpoints,
				stop: vi.fn(async () => undefined)
			},
			launch: vi.fn(async () => undefined),
			source: { path: '/workspace/main.cpp' }
		});

		await expect(
			adapter.setBreakpoints({ path: '/workspace/helper.cpp' }, [4])
		).resolves.toEqual([
			{
				verified: false,
				source: { path: '/workspace/helper.cpp' },
				requestedLine: 4,
				line: 4,
				message: 'Trace debugging supports breakpoints in only one source file.'
			}
		]);
		expect(setBreakpoints).not.toHaveBeenCalled();
	});

	it('exposes the source and column reported by individual frames', async () => {
		const adapter = createTraceDebugAdapter({
			control: { debugCommand: vi.fn(), setBreakpoints: vi.fn(), stop: vi.fn() },
			launch: vi.fn(),
			source: { path: '/main.py' }
		});
		adapter.handleEvent({
			type: 'pause',
			line: 2,
			reason: 'step',
			locals: [],
			callStack: [
				{ functionName: 'fn', sourcePath: '/util.py', line: 2, column: 5 },
				{ functionName: 'main', line: 8 }
			]
		});
		expect(await adapter.stackTrace(1)).toMatchObject([
			{ source: { path: '/util.py' }, line: 2, column: 5 },
			{ source: { path: '/main.py' }, line: 8, column: 1 }
		]);
	});

	it('adapts flat pause state to thread, frame, scope, and lazy variable requests', async () => {
		const adapter = createTraceDebugAdapter({
			control: {
				debugCommand: vi.fn(async () => undefined),
				setBreakpoints: vi.fn(async () => undefined),
				debugEvaluate: vi.fn(async (expression: string) => `${expression} = 21`),
				stop: vi.fn(async () => undefined)
			},
			launch: vi.fn(async () => undefined),
			source: { path: '/workspace/main.cpp' }
		});
		const events: DebugAdapterEvent[] = [];
		adapter.onEvent((event) => events.push(event));

		adapter.handleEvent({
			type: 'pause',
			line: 8,
			reason: 'breakpoint',
			locals: [
				{ name: 'sum', value: '21' },
				{ name: 'point', value: '{x = 1, y = 2}' }
			],
			callStack: [
				{ functionName: 'solve', line: 8 },
				{ functionName: 'main', line: 14 }
			]
		});

		await expect(adapter.threads()).resolves.toEqual([{ id: 1, name: 'Main Thread' }]);
		const frames = await adapter.stackTrace(1);
		expect(frames).toEqual([
			{
				id: expect.any(Number),
				name: 'solve',
				source: { path: '/workspace/main.cpp' },
				line: 8,
				column: 1
			},
			{
				id: expect.any(Number),
				name: 'main',
				source: { path: '/workspace/main.cpp' },
				line: 14,
				column: 1
			}
		]);

		const scopes = await adapter.scopes(frames[0]!.id);
		expect(scopes).toEqual([
			{
				name: 'Locals',
				presentationHint: 'locals',
				variablesReference: expect.any(Number),
				namedVariables: 2,
				expensive: false
			}
		]);
		await expect(adapter.scopes(frames[1]!.id)).resolves.toEqual([]);
		await expect(adapter.variables(scopes[0]!.variablesReference, 1, 1)).resolves.toEqual([
			{
				name: 'point',
				value: '{x = 1, y = 2}',
				variablesReference: 0
			}
		]);
		await expect(adapter.evaluate('sum', frames[0]!.id)).resolves.toEqual({
			result: 'sum = 21',
			variablesReference: 0
		});
		expect(events).toEqual([
			{
				type: 'stopped',
				reason: 'breakpoint',
				threadId: 1,
				allThreadsStopped: true
			}
		]);

		adapter.handleEvent({ type: 'resume', command: 'continue' });
		await expect(adapter.stackTrace(1)).resolves.toEqual([]);
		expect(events.at(-1)).toEqual({
			type: 'continued',
			threadId: 1,
			allThreadsContinued: true
		});

		adapter.handleEvent({ type: 'stop' });
		await expect(adapter.threads()).resolves.toEqual([]);
		expect(events.at(-1)).toEqual({ type: 'terminated' });
	});

	it('enriches only the current stop and retains handles for unchanged frames and scopes', async () => {
		const adapter = createTraceDebugAdapter({
			control: { debugCommand: vi.fn(), setBreakpoints: vi.fn(), stop: vi.fn() },
			launch: vi.fn()
		});
		const pause = {
			type: 'pause',
			sessionId: 'run',
			stopId: 2,
			frameId: 40,
			line: 2,
			reason: 'entry',
			callStack: [{ id: 40, functionName: 'leaf', line: 2 }],
			locals: [{ name: 'i', value: '1' }]
		} as const;
		adapter.handleEvent({
			...pause,
			callStack: [...pause.callStack],
			locals: [...pause.locals]
		});
		const [top] = await adapter.stackTrace(1);
		const [initialScope] = await adapter.scopes(top.id);
		const details = {
			type: 'pauseDetails',
			sessionId: 'run',
			stopId: 2,
			frameId: 80,
			callStack: [...pause.callStack, { id: 80, functionName: 'caller', line: 5 }],
			scopes: [
				{
					name: 'Arguments',
					variablesReference: 3,
					expensive: false,
					variables: [{ name: 'n', value: '6' }]
				}
			]
		} satisfies DebugSessionEvent;
		adapter.handleEvent({ ...details, stopId: 1 });
		adapter.handleEvent({ ...details, sessionId: 'another-run' });
		expect(await adapter.stackTrace(1)).toEqual([top]);
		adapter.handleEvent({ ...details, callStack: undefined });
		adapter.handleEvent({ ...details, scopes: undefined });
		const frames = await adapter.stackTrace(1);
		expect(frames).toMatchObject([top, { name: 'caller' }]);
		expect(await adapter.scopes(top.id)).toEqual([initialScope]);
		const [callerScope] = await adapter.scopes(frames[1].id);
		expect(callerScope.name).toBe('Arguments');
		expect(await adapter.variables(callerScope.variablesReference)).toMatchObject([
			{ name: 'n', value: '6' }
		]);
		adapter.handleEvent({ type: 'resume', command: 'continue' });
		adapter.handleEvent(details);
		expect(await adapter.variables(callerScope.variablesReference)).toEqual([]);
		expect(await adapter.stackTrace(1)).toEqual([]);
	});

	it('loads paged runtime scope and child values only within their stop', async () => {
		let finish!: (
			rows: Array<{ name: string; value: string; variablesReference?: number }>
		) => void;
		const debugVariables = vi.fn(async (reference: number, start?: number, _count?: number) => {
			if (reference === 42 && start === 1)
				return [{ name: 'list', value: '[]', variablesReference: 50 }];
			if (reference === 50) return [{ name: '0', value: 'a' }];
			return new Promise<Array<{ name: string; value: string; variablesReference?: number }>>(
				(resolve) => {
					finish = resolve;
				}
			);
		});
		const adapter = createTraceDebugAdapter({
			control: {
				debugCommand: vi.fn(),
				setBreakpoints: vi.fn(),
				stop: vi.fn(),
				debugVariables
			},
			launch: vi.fn()
		});
		adapter.handleEvent({
			type: 'pause',
			stopId: 2,
			line: 2,
			reason: 'entry',
			callStack: [],
			locals: [{ name: 'old', value: '1' }],
			scopes: []
		});
		const [frame] = await adapter.stackTrace(1);
		const [initial] = await adapter.scopes(frame.id);
		expect(await adapter.variables(initial.variablesReference)).toMatchObject([
			{ name: 'old' }
		]);
		adapter.handleEvent({
			type: 'pauseDetails',
			stopId: 2,
			scopes: [
				{
					name: 'Locals',
					variablesReference: 42,
					namedVariables: 3,
					variables: [],
					expensive: false
				}
			]
		});
		const [scope] = await adapter.scopes(frame.id);
		expect(scope.variablesReference).toBe(initial.variablesReference);
		const [child] = await adapter.variables(scope.variablesReference, 1, 1);
		expect(await adapter.variables(child.variablesReference, 0, 1)).toMatchObject([
			{ name: '0', value: 'a' }
		]);
		expect(debugVariables.mock.calls).toEqual([
			[42, 1, 1],
			[50, 0, 1]
		]);
		const stale = adapter.variables(scope.variablesReference);
		adapter.handleEvent({ type: 'resume', command: 'continue' });
		finish([{ name: 'old', value: '{}', variablesReference: 88 }]);
		expect(await stale).toEqual([]);
		expect(await adapter.variables(child.variablesReference)).toEqual([]);
	});

	it('accepts an injected trace event subscription', () => {
		let sendEvent: ((event: DebugSessionEvent) => void) | undefined;
		const adapter = createTraceDebugAdapter({
			control: {
				debugCommand: vi.fn(async () => undefined),
				setBreakpoints: vi.fn(async () => undefined),
				stop: vi.fn(async () => undefined)
			},
			launch: vi.fn(async () => undefined),
			subscribe(listener) {
				sendEvent = listener;
			}
		});
		const events: DebugAdapterEvent[] = [];
		adapter.onEvent((event) => events.push(event));

		sendEvent?.({
			type: 'pause',
			line: 2,
			reason: 'entry',
			locals: [],
			callStack: []
		});

		expect(events).toEqual([
			{
				type: 'stopped',
				reason: 'entry',
				threadId: 1,
				allThreadsStopped: true
			}
		]);
	});
});
