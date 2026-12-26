import type { DebugCommand, DebugScope, DebugSessionEvent } from '@wasm-idle/core';

export type OperatorLanguage = 'C' | 'CPP' | 'PYTHON';
type Frame = {
	id: number;
	functionName: string;
	start: number;
	locals: Record<string, number | string>;
};
export type RecordedStep = {
	start: number;
	end: number;
	operator: string;
	value: string | number;
	frames: Frame[];
};
export type Recording = {
	events: RecordedStep[];
	stdout: string;
	stderr: string;
	exitCode: number;
	truncated: boolean;
};
export type OperatorPosition = {
	index: number;
	total: number;
	truncated: boolean;
	sourcePath: string;
	source: string;
	start: number;
	end: number;
	frameId: number;
	expression: string;
	value: string;
	changes: string[];
};

// The same pause protocol drives Locals, Watches, Call stack and Monaco in both modes.
export function createOperatorReplay(
	recording: Recording,
	source: string,
	sourcePath: string,
	emit: (event: DebugSessionEvent) => void,
	display: (current: OperatorPosition) => void,
	finish: () => void
) {
	const { events, truncated } = recording;
	if (!events.length) throw new Error('No supported expressions were recorded.');
	const lines = [0];
	for (let i = 0; i < source.length; i++) if (source[i] === '\n') lines.push(i + 1);
	function location(offset: number) {
		let lo = 0,
			hi = lines.length;
		while (lo + 1 < hi) {
			const mid = (lo + hi) >>> 1;
			if (lines[mid] <= offset) lo = mid;
			else hi = mid;
		}
		return { line: lo + 1, column: offset - lines[lo] + 1 };
	}
	const stops = events.map((step) => location(step.start).line);
	let index = -1;
	let stopId = 0;
	let selected = 0;
	let breaks = new Set<number>();
	function scopes(id: number): DebugScope[] {
		const frame = events[index]?.frames.find((f) => f.id === id);
		if (!frame) return [];
		const variables = Object.entries(frame.locals).map(([name, value]) => ({
			name,
			value: String(value)
		}));
		return [
			{
				name: 'Locals',
				presentationHint: 'locals',
				variablesReference: 0,
				namedVariables: variables.length,
				expensive: false,
				variables
			}
		];
	}
	function seek(
		next: number,
		reason: Extract<DebugSessionEvent, { type: 'pause' }>['reason'] = 'step'
	) {
		if (!Number.isInteger(next) || !events[next] || index === next) return;
		index = next;
		const { frames, start, end, value, operator } = events[index];
		const frame = frames[0];
		selected = frame.id;
		const before = events[index - 1]?.frames.find((f) => f.id === selected)?.locals;
		const changes = Object.entries(frame.locals).flatMap(([name, v]) =>
			before && Object.hasOwn(before, name) && before[name] !== v
				? [name + ' ' + before[name] + ' → ' + v]
				: []
		);
		display({
			index,
			total: events.length,
			truncated,
			sourcePath,
			source,
			start,
			end,
			frameId: selected,
			expression: source.slice(start, end),
			value:
				operator === 'enter' ? 'entry' : operator === 'void call' ? 'void' : String(value),
			changes
		});
		const locals = scopes(selected);
		emit({
			type: 'pause',
			stopId: ++stopId,
			reason,
			line: stops[index],
			sourcePath,
			frameId: selected,
			locals: locals[0].variables,
			scopes: locals,
			stoppedReason: operator,
			callStack: frames.map(({ id, functionName, start }) => ({
				id,
				functionName,
				sourcePath,
				...location(start)
			}))
		});
	}
	function command(command: DebugCommand) {
		if (index < 0) return;
		emit({ type: 'resume', command });
		const current = events[index].frames;
		for (let i = index + 1; i < events.length; i++) {
			const candidate = events[i].frames;
			const hit =
				breaks.has(stops[i]) &&
				(stops[i - 1] !== stops[i] ||
					candidate[0].id !== events[i - 1].frames[0].id ||
					events[i].start === events[index].start);
			if (hit) return seek(i, 'breakpoint');
			if (command === 'stepInto') return seek(i);
			if (command === 'nextLine' && candidate.length <= current.length)
				return seek(i, 'nextLine');
			if (command === 'stepOut' && !candidate.some((f) => f.id === current[0].id))
				return seek(i, 'stepOut');
		}
		// Keep the last recorded state inspectable until Continue is pressed again.
		if (index < events.length - 1) seek(events.length - 1);
		else finish();
	}
	return {
		seek,
		command,
		scopes,
		setBreakpoints(lines: number[], path?: string) {
			if (!path || path === sourcePath) breaks = new Set(lines);
		},
		select(id: number) {
			selected = id;
			return scopes(id);
		},
		locals() {
			return scopes(selected)[0]?.variables ?? [];
		}
	};
}
