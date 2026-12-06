import type {
	DebugCommand,
	DebugFrame,
	DebugScope as RuntimeScope,
	DebugSessionEvent,
	DebugVariable as RuntimeVariable
} from '@wasm-idle/core';

import { createDebugAdapterEventChannel } from './event-channel.js';
import { cloneDebugSource, sameDebugSource, validateBreakpointLines } from './source.js';
import {
	UnsupportedDebugOperationError,
	type DebugAdapter,
	type DebugAdapterEvent,
	type DebugCapabilities,
	type DebugDataBreakpoint,
	type DebugDataBreakpointInfo,
	type DebugDataBreakpointInfoArguments,
	type DebugDisconnectOptions,
	type DebugEvaluateResult,
	type DebugLaunchConfig,
	type DebugMemory,
	type DebugScope,
	type DebugSource,
	type DebugStackFrame,
	type DebugThread,
	type DebugVariable,
	type DebugWriteMemoryResult,
	type ResolvedDataBreakpoint,
	type ResolvedBreakpoint
} from './types.js';

type MaybePromise<T> = T | Promise<T>;

export interface TraceDebugControl {
	debugCommand(command: DebugCommand): MaybePromise<void>;
	setBreakpoints(lines: number[]): MaybePromise<void>;
	debugVariables?(
		reference: number,
		start?: number,
		count?: number
	): MaybePromise<RuntimeVariable[]>;
	debugEvaluate?(expression: string): MaybePromise<string>;
	stop(): MaybePromise<void>;
}

export interface TraceDebugAdapterOptions {
	control: TraceDebugControl;
	launch(config: DebugLaunchConfig): MaybePromise<void>;
	subscribe?(listener: (event: DebugSessionEvent) => void): (() => void) | void;
	source?: DebugSource;
}

const traceThread: DebugThread = {
	id: 1,
	name: 'Main Thread'
};

function assertTraceThread(threadId: number) {
	if (threadId !== traceThread.id) {
		throw new RangeError(`Trace debugging only exposes thread ${traceThread.id}.`);
	}
}

function assertPositiveInteger(value: number, name: string) {
	if (!Number.isInteger(value) || value < 1) {
		throw new RangeError(`${name} must be a positive integer.`);
	}
}

function assertNonNegativeInteger(value: number, name: string) {
	if (!Number.isInteger(value) || value < 0) {
		throw new RangeError(`${name} must be a non-negative integer.`);
	}
}

export class TraceDebugAdapter implements DebugAdapter {
	readonly kind = 'trace' as const;

	readonly #options: TraceDebugAdapterOptions;
	readonly #events = createDebugAdapterEventChannel();
	readonly #capabilities: DebugCapabilities;
	#source: DebugSource | null;
	#active = false;
	#launchGeneration = 0;
	#unsubscribe?: () => void;
	#pendingDisconnect?: object;
	#frames: DebugStackFrame[] = [];
	#framesById = new Map<number, DebugStackFrame>();
	#pause?: Extract<DebugSessionEvent, { type: 'pause' }>;
	#frameHandlesByRuntimeId = new Map<number, number>();
	#scopesByFrameId = new Map<number, DebugScope[]>();
	#pendingScopes = new Map<number, RuntimeScope[]>();
	#variablesByReference = new Map<
		number,
		{ variables: RuntimeVariable[]; runtimeReference?: number }
	>();
	#childHandles = new Map<number, number>();
	#nextFrameId = 1;
	#nextVariablesReference = 1;

	constructor(options: TraceDebugAdapterOptions) {
		this.#options = options;
		this.#source = options.source ? cloneDebugSource(options.source) : null;
		this.#capabilities = Object.freeze({
			supportsConfigurationDone: false,
			supportsBreakpoints: true,
			supportsConditionalBreakpoints: false,
			supportsLogPoints: false,
			supportsContinue: true,
			supportsPause: false,
			supportsStepIn: true,
			supportsStepOver: true,
			supportsStepOut: true,
			supportsThreads: true,
			supportsStackTrace: true,
			supportsScopes: true,
			supportsVariables: true,
			supportsEvaluate: typeof options.control.debugEvaluate === 'function',
			supportsEvaluateForHovers: false,
			supportsReadMemory: false,
			supportsWriteMemory: false,
			supportsDataBreakpoints: false,
			supportsSetVariable: false,
			supportsRestart: false,
			supportsTerminate: true
		});
		this.#subscribe();
	}

	#subscribe() {
		if (this.#unsubscribe || !this.#options.subscribe) return;
		let listening = true;
		const unsubscribe = this.#options.subscribe((event) => {
			if (listening) this.handleEvent(event);
		});
		this.#unsubscribe = () => {
			listening = false;
			unsubscribe?.();
		};
	}

	get capabilities() {
		return this.#capabilities;
	}

	async initialize() {
		return this.#capabilities;
	}

	async launch(config: DebugLaunchConfig) {
		if (this.#pendingDisconnect) {
			this.#pendingDisconnect = undefined;
			this.#unsubscribe?.();
			this.#unsubscribe = undefined;
		}
		this.#subscribe();
		this.#clearPauseState();
		if (config.source) this.#source = cloneDebugSource(config.source);
		const generation = ++this.#launchGeneration;
		try {
			await this.#options.launch(config);
			if (generation === this.#launchGeneration) this.#active = true;
		} catch (error) {
			if (generation === this.#launchGeneration) {
				this.#active = false;
				this.#clearPauseState();
			}
			throw error;
		}
	}

	async disconnect(_options: DebugDisconnectOptions = {}) {
		this.#launchGeneration++;
		const request = {};
		this.#pendingDisconnect = request;
		try {
			await this.#options.control.stop();
		} finally {
			if (this.#pendingDisconnect === request) {
				this.#pendingDisconnect = undefined;
				this.#active = false;
				this.#clearPauseState();
				const unsubscribe = this.#unsubscribe;
				this.#unsubscribe = undefined;
				unsubscribe?.();
			}
		}
	}

	async setBreakpoints(source: DebugSource, lines: number[]) {
		const requestedLines = validateBreakpointLines(lines);
		if (this.#source && !sameDebugSource(this.#source, source)) {
			return requestedLines.map<ResolvedBreakpoint>((line) => ({
				verified: false,
				source: cloneDebugSource(source),
				requestedLine: line,
				line,
				message: 'Trace debugging supports breakpoints in only one source file.'
			}));
		}

		if (!this.#source) this.#source = cloneDebugSource(source);
		await this.#options.control.setBreakpoints(requestedLines);
		return requestedLines.map<ResolvedBreakpoint>((line) => ({
			verified: true,
			source: cloneDebugSource(source),
			requestedLine: line,
			line
		}));
	}

	async continue(threadId: number) {
		await this.#sendCommand(threadId, 'continue');
	}

	async pause(threadId: number) {
		assertTraceThread(threadId);
		throw new UnsupportedDebugOperationError('pause');
	}

	async next(threadId: number) {
		await this.#sendCommand(threadId, 'nextLine');
	}

	async stepIn(threadId: number) {
		await this.#sendCommand(threadId, 'stepInto');
	}

	async stepOut(threadId: number) {
		await this.#sendCommand(threadId, 'stepOut');
	}

	async threads() {
		return this.#active ? [{ ...traceThread }] : [];
	}

	async stackTrace(threadId: number, startFrame = 0, levels = 0) {
		assertTraceThread(threadId);
		assertNonNegativeInteger(startFrame, 'startFrame');
		assertNonNegativeInteger(levels, 'levels');
		const endFrame = levels === 0 ? undefined : startFrame + levels;
		return this.#frames.slice(startFrame, endFrame).map((frame) => ({
			...frame,
			...(frame.source ? { source: cloneDebugSource(frame.source) } : {})
		}));
	}

	async scopes(frameId: number) {
		assertPositiveInteger(frameId, 'frameId');
		return (this.#scopesByFrameId.get(frameId) ?? []).map((scope) => ({ ...scope }));
	}

	async variables(variablesReference: number, start = 0, count?: number) {
		assertPositiveInteger(variablesReference, 'variablesReference');
		assertNonNegativeInteger(start, 'start');
		if (count !== undefined) assertNonNegativeInteger(count, 'count');
		const entry = this.#variablesByReference.get(variablesReference);
		if (!entry) return [];
		let page: RuntimeVariable[];
		if (entry.runtimeReference && this.#options.control.debugVariables) {
			page = await this.#options.control.debugVariables(entry.runtimeReference, start, count);
			if (entry !== this.#variablesByReference.get(variablesReference)) return [];
		} else {
			const end = count === undefined ? undefined : start + count;
			page = entry.variables.slice(start, end);
		}
		return page.map<DebugVariable>(
			({ presentationHint: _hint, variablesReference: runtimeReference, ...fields }) => {
				let handle = 0;
				if (runtimeReference && this.#options.control.debugVariables) {
					handle =
						this.#childHandles.get(runtimeReference) ?? this.#nextVariablesReference++;
					this.#childHandles.set(runtimeReference, handle);
					if (!this.#variablesByReference.has(handle)) {
						this.#variablesByReference.set(handle, { variables: [], runtimeReference });
					}
				}
				return { ...fields, variablesReference: handle };
			}
		);
	}

	async readMemory(
		_memoryReference: string,
		_offset: number,
		_count: number
	): Promise<DebugMemory> {
		throw new UnsupportedDebugOperationError('read memory');
	}

	async writeMemory(
		_memoryReference: string,
		_offset: number,
		_data: Uint8Array,
		_allowPartial = false
	): Promise<DebugWriteMemoryResult> {
		throw new UnsupportedDebugOperationError('write memory');
	}

	async dataBreakpointInfo(
		_arguments: DebugDataBreakpointInfoArguments
	): Promise<DebugDataBreakpointInfo> {
		throw new UnsupportedDebugOperationError('data breakpoints');
	}

	async setDataBreakpoints(
		_breakpoints: DebugDataBreakpoint[]
	): Promise<ResolvedDataBreakpoint[]> {
		throw new UnsupportedDebugOperationError('data breakpoints');
	}

	async evaluate(expression: string, frameId?: number): Promise<DebugEvaluateResult> {
		const evaluate = this.#options.control.debugEvaluate;
		if (!evaluate) throw new UnsupportedDebugOperationError('evaluate expressions');
		if (frameId !== undefined) {
			assertPositiveInteger(frameId, 'frameId');
			if (!this.#framesById.has(frameId)) {
				throw new RangeError(`Unknown trace frame ${frameId}.`);
			}
		}
		return {
			result: await evaluate.call(this.#options.control, expression),
			variablesReference: 0
		};
	}

	onEvent(listener: (event: DebugAdapterEvent) => void) {
		return this.#events.subscribe(listener);
	}

	handleEvent(event: DebugSessionEvent) {
		if (event.type === 'output') {
			this.#events.emit({
				type: 'output',
				category: event.category,
				output: event.output,
				...(event.sourcePath ? { source: { path: event.sourcePath } } : {}),
				...(event.line !== undefined ? { line: event.line } : {})
			});
			return;
		}
		if (event.type === 'pauseDetails') {
			if (
				!this.#pause ||
				this.#pause.stopId !== event.stopId ||
				(event.sessionId !== undefined && this.#pause.sessionId !== event.sessionId)
			)
				return;
			if (event.callStack) this.#updateFrames(event.callStack);
			if (event.scopes) this.#setScopes(event.frameId ?? this.#pause.frameId, event.scopes);
			if (event.callStack || event.scopes) {
				this.#events.emit({
					type: 'dap',
					event: 'invalidated',
					body: { areas: ['stacks', 'variables'], threadId: traceThread.id }
				});
			}
			return;
		}
		if (event.type === 'pause') {
			this.#active = true;
			this.#populatePauseState(event);
			this.#events.emit({
				type: 'stopped',
				reason: event.reason,
				threadId: traceThread.id,
				allThreadsStopped: true
			});
			return;
		}

		if (event.type === 'resume') {
			this.#clearPauseState();
			this.#events.emit({
				type: 'continued',
				threadId: traceThread.id,
				allThreadsContinued: true
			});
			return;
		}

		if (event.type === 'breakpoints') {
			for (const breakpoint of event.breakpoints) {
				this.#events.emit({
					type: 'breakpoint',
					reason: 'changed',
					breakpoint: { ...breakpoint, source: { path: event.sourcePath } }
				});
			}
			return;
		}
		this.#launchGeneration++;
		this.#active = false;
		this.#clearPauseState();
		this.#events.emit({ type: 'terminated' });
	}

	async #sendCommand(threadId: number, command: DebugCommand) {
		assertTraceThread(threadId);
		await this.#options.control.debugCommand(command);
	}

	#populatePauseState(event: Extract<DebugSessionEvent, { type: 'pause' }>) {
		this.#clearPauseState();
		this.#pause = event;
		this.#updateFrames(
			event.callStack.length
				? event.callStack
				: [{ id: event.frameId, functionName: '<trace>', line: event.line }]
		);
		if (event.scopes?.length) {
			this.#setScopes(event.frameId, event.scopes);
		} else if (event.locals.length) {
			this.#setScopes(undefined, [
				{
					name: 'Locals',
					presentationHint: 'locals',
					variablesReference: 0,
					expensive: false,
					variables: event.locals
				}
			]);
		}
	}

	#updateFrames(traceFrames: DebugFrame[]) {
		const previousHandles = this.#frameHandlesByRuntimeId;
		const previousFrames = this.#frames;
		const identified = new Set(previousHandles.values());
		this.#frameHandlesByRuntimeId = new Map();
		this.#framesById.clear();
		this.#frames = traceFrames.map((frame, index) => {
			const runtimeId = frame.id ?? (index === 0 ? this.#pause?.frameId : undefined);
			const previous = previousFrames[index]?.id;
			const id =
				(runtimeId === undefined ? undefined : previousHandles.get(runtimeId)) ??
				(previous !== undefined && !identified.has(previous)
					? previous
					: this.#nextFrameId++);
			if (runtimeId !== undefined) this.#frameHandlesByRuntimeId.set(runtimeId, id);
			const path = frame.sourcePath ?? (index === 0 ? this.#pause?.sourcePath : undefined);
			const source = path && this.#source?.path !== path ? { path } : this.#source;
			const result: DebugStackFrame = {
				id,
				name: frame.functionName,
				...(source ? { source: cloneDebugSource(source) } : {}),
				line: frame.line,
				column: frame.column ?? 1
			};
			this.#framesById.set(id, result);
			return result;
		});
		for (const [runtimeId, scopes] of this.#pendingScopes) {
			if (this.#frameHandlesByRuntimeId.has(runtimeId)) {
				this.#pendingScopes.delete(runtimeId);
				this.#setScopes(runtimeId, scopes);
			}
		}
		for (const previous of previousFrames) {
			if (this.#framesById.has(previous.id)) continue;
			for (const scope of this.#scopesByFrameId.get(previous.id) ?? []) {
				this.#variablesByReference.delete(scope.variablesReference);
			}
			this.#scopesByFrameId.delete(previous.id);
		}
	}

	#setScopes(runtimeFrameId: number | undefined, scopes: RuntimeScope[]) {
		const frameId =
			runtimeFrameId === undefined
				? this.#frames[0]?.id
				: this.#frameHandlesByRuntimeId.get(runtimeFrameId);
		if (frameId === undefined) {
			if (runtimeFrameId !== undefined) this.#pendingScopes.set(runtimeFrameId, scopes);
			return;
		}
		const previous = this.#scopesByFrameId.get(frameId) ?? [];
		const unused = new Set(previous);
		const next = scopes.map<DebugScope>((scope) => {
			const old = previous.find((entry) => unused.has(entry) && entry.name === scope.name);
			if (old) unused.delete(old);
			const variablesReference = old?.variablesReference ?? this.#nextVariablesReference++;
			const count = (scope.namedVariables ?? 0) + (scope.indexedVariables ?? 0);
			const lazy =
				scope.variablesReference > 0 &&
				this.#options.control.debugVariables !== undefined &&
				(!scope.variables.length || count > scope.variables.length);
			this.#variablesByReference.set(variablesReference, {
				variables: scope.variables,
				...(lazy ? { runtimeReference: scope.variablesReference } : {})
			});
			const hint = scope.presentationHint;
			return {
				name: scope.name,
				...(hint === 'locals' ||
				hint === 'arguments' ||
				hint === 'registers' ||
				hint === 'returnValue'
					? { presentationHint: hint }
					: {}),
				variablesReference,
				...(scope.namedVariables !== undefined || !lazy
					? { namedVariables: scope.namedVariables ?? scope.variables.length }
					: {}),
				...(scope.indexedVariables !== undefined
					? { indexedVariables: scope.indexedVariables }
					: {}),
				expensive: scope.expensive
			};
		});
		for (const old of unused) this.#variablesByReference.delete(old.variablesReference);
		this.#scopesByFrameId.set(frameId, next);
	}

	#clearPauseState() {
		this.#frames = [];
		this.#framesById.clear();
		this.#pause = undefined;
		this.#frameHandlesByRuntimeId.clear();
		this.#scopesByFrameId.clear();
		this.#pendingScopes.clear();
		this.#variablesByReference.clear();
		this.#childHandles.clear();
	}
}

export function createTraceDebugAdapter(options: TraceDebugAdapterOptions) {
	return new TraceDebugAdapter(options);
}
