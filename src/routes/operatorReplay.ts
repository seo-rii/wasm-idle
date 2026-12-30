import type { DebugCommand, DebugScope, DebugSessionEvent, DebugVariable } from '@wasm-idle/core';

export type OperatorLanguage = 'C' | 'CPP' | 'PYTHON';
export type Member = { page?: number; name: string; value: string | number; children?: Member[] };
type Frame = {
	id: number;
	functionName: string;
	start: number;
	locals: Record<string, number | string>;
	members?: Record<string, Member[]>;
};
export type RecordedStep = {
	start: number;
	end: number;
	operator: string;
	value: string | number;
	frames: Frame[];
	elementChanges?: string[];
	recovered?: number;
	multiWriter?: number;
	writes?: {
		order: number;
		writer: number;
		target: string;
		value: number | string;
		exact: boolean;
		ordered?: boolean;
		inferred?: boolean;
		sampled?: boolean;
		lineObserved?: boolean;
		checkpointObserved?: boolean;
		wordObserved?: boolean;
		pageObserved?: boolean;
		overlap?: { count: number; positions: number[] };
		elementOrder?: { position: number; count: number };
		/** Adjacent writes to this element. Both are indices into this step's writes. */
		previousWrite?: number;
		nextWrite?: number;
	}[];
	skippedWrites?: number;
	discovered?: number;
};
export type Recording = {
	events: RecordedStep[];
	readPage?: (ref: number, start: number, count: number) => Promise<Member[]>;
	close?: () => void;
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
	writes?: RecordedStep['writes'];
};

type WriteEntry = NonNullable<RecordedStep['writes']>[number];
export function describeWrite(entry: WriteEntry) {
	const writer = entry.sampled ? 'Unknown writer' : 'Writer ' + entry.writer;
	const relation = entry.exact ? ' ← ' : ' observed as ';
	return `#${entry.order} · ${writer} · ${entry.target}${relation}${entry.value} (${writeEvidence(entry)})`;
}

export function writeEvidence(entry: WriteEntry) {
	if (entry.checkpointObserved) return 'browser checkpoint · writer and time unknown';
	if (entry.wordObserved) return 'data breakpoint · a competing write may already be visible';
	if (entry.pageObserved) return 'page watch · value after instruction';
	if (entry.lineObserved) return 'cache line · observed change · time unknown';
	if (entry.sampled) return 'memory sample · time unknown';
	const rank = entry.elementOrder;
	const local = rank ? `store ${rank.position} of ${rank.count} to this element · ` : '';
	if (entry.overlap) {
		const { count, positions } = entry.overlap;
		return (
			local +
			'possible position ' +
			positions.join(' or ') +
			' of ' +
			count +
			' overlapping stores'
		);
	}
	if (entry.inferred) return 'inferred order · stored value';
	if (entry.ordered) return 'verified order · stored value';
	if (local) return local + 'overall order uncertain';
	return entry.exact ? 'order uncertain · stored value' : 'sampled value';
}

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
	// References belong to one pause. A late expansion must never read the next step.
	let serial = 0;
	const references = new Map<number, Member[]>();
	type Range = { ref: number; offset: number; length: number; includeSize: boolean };
	const ranges = new Map<number, Range>();
	function stride(length: number) {
		let step = 50;
		while (Math.ceil(length / step) > 40) step *= 40;
		return step;
	}
	function describe(item: DebugVariable, range: Range) {
		const id = item.variablesReference!;
		ranges.set(id, range);
		if (range.length > 500) {
			item.namedVariables =
				Number(range.includeSize) + Math.ceil(range.length / stride(range.length));
		} else {
			item.namedVariables = Number(range.includeSize);
			item.indexedVariables = range.length;
		}
	}
	const ids = new WeakMap<Member[], number>();
	function variable({ name, value, children }: Member): DebugVariable {
		const item: DebugVariable = { name, value: String(value) };
		if (children?.length) {
			let id = ids.get(children);
			if (id === undefined || !references.has(id)) {
				id = ++serial;
				ids.set(children, id);
				references.set(id, children);
			}
			item.variablesReference = id;
			item.namedVariables = children.length;
			const meta = children[0];
			if (meta.page !== undefined)
				describe(item, {
					ref: meta.page,
					offset: 0,
					length: Number(meta.value),
					includeSize: true
				});
		}
		return item;
	}
	function variables(reference: number, start = 0, count?: number) {
		const fields = references.get(reference) ?? [];
		return fields.slice(start, count === undefined ? undefined : start + count).map(variable);
	}
	async function loadVariables(
		reference: number,
		start = 0,
		count = 50
	): Promise<DebugVariable[]> {
		const range = ranges.get(reference);
		if (!range) return variables(reference, start, count);
		if (!Number.isSafeInteger(start) || start < 0 || count <= 0) return [];
		const { ref, offset, length, includeSize } = range;
		const result: DebugVariable[] = [];
		if (includeSize && start === 0) result.push({ name: 'size', value: String(length) });
		const first = Math.max(0, start - Number(includeSize));
		const limit = Math.min(count, 50) - result.length;
		// Bound the fan-out so the last element is accessible without loading
		// all the preceding pages. No element fetch is needed for a range list.
		if (length > 500) {
			const step = stride(length);
			for (let i = first; i < first + limit && i * step < length; i++) {
				const from = offset + i * step,
					size = Math.min(step, length - i * step);
				const group: DebugVariable = {
					name: '[' + from + ' … ' + (from + size - 1) + ']',
					value: size + ' items',
					variablesReference: ++serial
				};
				describe(group, { ref, offset: from, length: size, includeSize: false });
				result.push(group);
			}
			return result;
		}
		if (first >= length || !limit) return result;
		const rows = await recording.readPage?.(
			ref,
			offset + first,
			Math.min(limit, length - first)
		);
		if (!ranges.has(reference)) return [];
		return result.concat((rows ?? []).map(variable));
	}
	function scopes(id: number): DebugScope[] {
		const frame = events[index]?.frames.find((f) => f.id === id);
		if (!frame) return [];
		const variables = Object.entries(frame.locals).map(([name, value]) =>
			variable({ name, value, children: frame.members?.[name] })
		);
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
		references.clear();
		ranges.clear();
		index = next;
		const { frames, start, end, value, operator } = events[index];
		const frame = frames[0];
		selected = frame.id;
		const before = events[index - 1]?.frames.find((f) => f.id === selected)?.locals;
		const changes =
			events[index].elementChanges ??
			Object.entries(frame.locals).flatMap(([name, v]) =>
				before && Object.hasOwn(before, name) && before[name] !== v
					? [name + ' ' + before[name] + ' → ' + v]
					: []
			);
		const notes: string[] = [];
		if (events[index].multiWriter)
			notes.push('Multiple writers touched the same element. Showing the last observation.');
		if (events[index].discovered)
			notes.push('Change detected while checking exposed memory. Writer and time unknown.');
		if (events[index].skippedWrites)
			notes.push(
				'Write history limit reached. Omitted ' +
					events[index].skippedWrites +
					' observations.'
			);
		if (events[index].recovered) notes.push('Change first observed on read.');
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
				operator === 'enter'
					? 'entry'
					: operator === 'void call'
						? 'void'
						: operator.startsWith('implicit ')
							? operator + ' constructor · ' + value
							: String(value),
			writes: events[index].writes,
			changes: notes.length ? [...notes, ...changes] : changes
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
		variables,
		loadVariables,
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
