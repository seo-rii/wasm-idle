import {
	CollectionPages,
	collectionReader,
	collectionStart,
	elementChanges,
	showByte
} from './operator-stl.js';
export interface OperatorMember {
	/** A size row may refer to a recording-local child list. */
	page?: number;
	name: string;
	value: number | string;
	children?: OperatorMember[];
}
export interface OperatorFrame {
	id: number;
	functionName: string;
	start: number;
	locals: Record<string, number | string>;
	members?: Record<string, OperatorMember[]>;
}

export interface OperatorStep {
	/** Offsets are UTF-16, with an exclusive end. */
	start: number;
	end: number;
	operator: string;
	value: number | string;
	/** Innermost first. Each invocation has its own id, including recursive calls. */
	frames: OperatorFrame[];
	elementChanges?: string[];
	writes?: {
		order: number;
		writer: number;
		target: string;
		value: number | string;
		exact: boolean;
		ordered: boolean;
		inferred?: boolean;
		external?: boolean;
		sampled?: boolean;
		lineObserved?: boolean;
		checkpointObserved?: boolean;
		wordObserved?: boolean;
		pageObserved?: boolean;
		overlap?: { count: number; positions: number[] };
		/** Unique rank in this overlap only. */
		elementOrder?: { position: number; count: number };
		/** Adjacent writes to this element. Both are indices into this step's writes. */
		previousWrite?: number;
		nextWrite?: number;
	}[];
	skippedWrites?: number;
	discovered?: number;
	multiWriter?: number;
	recovered?: number;
	locals: Record<string, number | string>;
}

export type Field = { name: string; slot: number; type?: string; children?: Field[] };

export type Scope = Map<string, string>;
export type Site = Pick<OperatorStep, 'start' | 'end' | 'operator'> & {
	scope: Scope;
	target?: string;
	inputs?: string[];
	fn?: string;
	/** Canonical definition id, shared by declarations and their definition. */
	definition?: string;
	/** For non-scalar results the callee cleanup reports the return, leaving the expression intact. */
	returns?: { type: string; operator: string };
	/** Which earlier return initializes a local, receiver or argument at this site. */
	bindings?: Map<string, Site>;
	objectType?: string;
	objectInputs?: Map<string, string>;
	fields?: Field[];
	construction?: 'default' | 'copy' | 'move';
	copyFrom?: string;
	collectionResult?: 'preview' | 'char' | 'void';
	write?: { base: string; field: string };
};

interface ObjectValue {
	label: string;
	collection?: { value: string; children?: OperatorMember[] };
	fields: Map<string, number | ObjectValue | undefined>;
	alive: boolean;
}
interface Invocation {
	frame: OperatorFrame;
	values: Map<string, number | ObjectValue>;
	scope: Scope;
	calls: Site[];
	callerSite?: Site;
	results: Map<Site, OperatorStep>;
	destroy?: ObjectValue;
}

function inspect(object: ObjectValue, depth = 0): { value: string; children?: OperatorMember[] } {
	if (object.collection) return object.collection;
	if (depth >= 8 || !object.fields.size) return { value: object.label };
	const children: OperatorMember[] = Array.from(object.fields, ([name, v]) =>
		typeof v === 'object' ? { name, ...inspect(v, depth + 1) } : { name, value: v ?? '?' }
	);
	const summary = children.map((m) => m.name + '=' + m.value).join(', ');
	return {
		value:
			object.label +
			' {' +
			(summary.length > 180 ? summary.slice(0, 179) + '…' : summary) +
			'}',
		children
	};
}

function snapshot(active: Invocation) {
	const locals: OperatorFrame['locals'] = Object.create(null);
	const members: Record<string, OperatorMember[]> = Object.create(null);
	for (const [name, key] of active.scope) {
		const v = active.values.get(key);
		if (typeof v === 'number') locals[name] = v;
		else if (v?.alive) {
			const preview = inspect(v);
			locals[name] = preview.value;
			if (preview.children) members[name] = preview.children;
		}
	}
	active.frame = { ...active.frame, locals, members };
}

// Negative ids carry auxiliary samples immediately before the corresponding site.
// -1 through -1024 are shared by arguments, field values and postfix results.
export const writeAddress = -1025;
export const leaveFrame = -2048;
export function fieldAddress(index: number) {
	return -2049 - index;
}

/** Only plain data crosses the worker boundary. Addresses are internal to one Wasm run. */
export function createOperatorTrace(sites: Site[], maxSteps: number) {
	const events: OperatorStep[] = [];
	const pending = new Map<number, number>();
	const pages = new CollectionPages();
	let writes: NonNullable<OperatorStep['writes']> = [];
	const sequences = new Map<number, number[]>();
	const latestWrite = new Map<string, number>();
	function link(a: number | undefined, b: number | undefined) {
		if (a !== undefined && b !== undefined) {
			writes[a].nextWrite = b;
			writes[b].previousWrite = a;
		}
	}
	let skipped = 0,
		discovered = 0;
	const readCollection = collectionReader(pages, (type, address, index, source, value, local) => {
		const object = objects.get(type + ':' + address);
		let label = object?.label ?? type;
		if (object)
			search: for (let j = stack.length - 1; j >= 0; --j) {
				for (const [name, key] of stack[j].scope)
					if (stack[j].values.get(key) === object) {
						label = name;
						break search;
					}
			}
		const inferred = Boolean(Math.floor(source / 2 ** 40) & 1);
		// Bits 43–51 encode possible positions. Bit 52 marks a
		// hardware observation. Writer zero denotes an anonymous line
		// change, nonzero IDs denote a particular thread's breakpoint.
		const candidates = Math.floor(source / 2 ** 43) & 511;
		const count = 31 - Math.clz32(candidates);
		const overlap = candidates
			? {
					count,
					positions: Array.from({ length: count }, (_, i) => i + 1).filter(
						(i) => candidates & (1 << (i - 1))
					)
				}
			: undefined;
		const at = writes.length;
		writes.push({
			order: pages.stats.writes,
			writer: Math.floor((source % 2 ** 40) / 4),
			...(inferred ? { inferred: true } : {}),
			...(overlap ? { overlap } : {}),
			...(local
				? {
						elementOrder: {
							position: local % 2 ** 18,
							count: Math.floor(local / 2 ** 18) % 2 ** 18
						}
					}
				: {}),
			...(source === 0 ? { sampled: true } : {}),
			...(source === 2 ** 42 ? { sampled: true, checkpointObserved: true } : {}),
			...(source === 2 ** 52 ? { sampled: true, lineObserved: true } : {}),
			...(source > 2 ** 52 ? { wordObserved: true } : {}),
			...(source !== 2 ** 42 && Math.floor(source / 2 ** 42) & 1
				? { pageObserved: true }
				: {}),
			...(Math.floor(source / 2 ** 41) & 1 ? { external: true } : {}),
			ordered: !inferred && Boolean(source & 2),
			exact: Boolean(source % 2),
			target: label + '[' + index + ']',
			value
		});
		// Match the owner and subscript rather than a potentially shadowed
		// display name. An unresolved record ends an ordered run.
		const location = address + ':' + index;
		if (source & 2) {
			link(latestWrite.get(location), at);
			latestWrite.set(location, at);
		} else latestWrite.delete(location);
		if (local) {
			// A locally unique sequence can arrive in reverse. Connect only
			// adjacent ranks from this overlap, preserving publication order.
			const group = Math.floor(local / 2 ** 36);
			const sequence = sequences.get(group) ?? [];
			const i = (local % 2 ** 18) - 1;
			sequence[i] = at;
			sequences.set(group, sequence);
			link(sequence[i - 1], at);
			link(at, sequence[i + 1]);
		}
	});
	let multiWriter = 0,
		recovered = 0;
	let updated: ObjectValue | undefined;
	let nestedResult: string | undefined;
	const stack: Invocation[] = [];
	const objects = new Map<string, ObjectValue>();
	const members = new Map<number, { object: ObjectValue; field: string }>();
	let nextFrame = 0,
		nextObject = 0,
		truncated = false;

	function objectAt(type: string, address: number, fresh = false) {
		const key = type + ':' + address;
		let object = objects.get(key);
		if (fresh || !object?.alive) {
			if (object) object.alive = false;
			object = { label: type + '#' + ++nextObject, fields: new Map(), alive: true };
			objects.set(key, object);
		}
		return object;
	}
	function populate(
		obj: ObjectValue,
		fields: Field[],
		offset: number,
		source?: ObjectValue,
		fresh = false
	) {
		for (const { slot, name, type, children } of fields) {
			const address = pending.get(fieldAddress(slot));
			if (address === undefined) continue;
			const original = source?.fields.get(name);
			if (type) {
				const child = objectAt(type, address, fresh && typeof original === 'object');
				obj.fields.set(name, child);
				populate(
					child,
					children ?? [],
					offset,
					typeof original === 'object' ? original : undefined,
					fresh
				);
			} else {
				members.set(address, { object: obj, field: name });
				const sample = pending.get(-1 - offset - slot);
				if (sample !== undefined || !obj.fields.has(name))
					obj.fields.set(
						name,
						sample ?? (typeof original === 'number' ? original : undefined)
					);
			}
		}
	}
	function save(active: Invocation, site: Site, operator: string, value: number | string) {
		const previous = active.frame;
		active.scope = site.scope;
		active.frame = { ...active.frame, start: site.start };
		snapshot(active);
		if (operator === 'invoke') return;
		const step: OperatorStep = {
			start: site.start,
			end: site.end,
			operator,
			value,
			locals: active.frame.locals,
			elementChanges: elementChanges(previous, active.frame, pages),
			frames: stack.map((s) => s.frame).reverse()
		};
		if (writes.length) {
			latestWrite.clear();
			sequences.clear();
			step.writes = writes;
			writes = [];
		}
		if (pages.stats.skippedWrites > skipped)
			step.skippedWrites = pages.stats.skippedWrites - skipped;
		if (pages.stats.discovered > discovered)
			step.discovered = pages.stats.discovered - discovered;
		skipped = pages.stats.skippedWrites;
		discovered = pages.stats.discovered;
		if (pages.stats.multiWriter > multiWriter)
			step.multiWriter = pages.stats.multiWriter - multiWriter;
		if (pages.stats.recovered > recovered) step.recovered = pages.stats.recovered - recovered;
		multiWriter = pages.stats.multiWriter;
		recovered = pages.stats.recovered;
		events.push(step);
		return step;
	}
	function leave() {
		const ended = stack.pop();
		if (ended?.destroy) {
			ended.destroy.alive = false;
			// Adjacent destructors can run without an intervening caller event.
			for (const caller of stack) snapshot(caller);
		}
		const site = ended?.callerSite;
		const parent = stack.at(-1);
		if (!site?.returns || !parent) return;
		const step = save(parent, site, site.returns.operator, site.returns.type);
		if (step) parent.results.set(site, step);
	}
	function value(id: number, raw: number) {
		if (events.length >= maxSteps) {
			truncated = true;
			return;
		}
		if (id <= collectionStart) {
			const result = readCollection(id, raw);
			if (result?.address === -1) {
				nestedResult = String(result.view.value);
				return;
			}
			if (result) {
				nestedResult = result.selected;
				for (const item of [...result.ancestors, result]) {
					const object = objectAt(item.type, item.address);
					const children = item.view.children;
					const size = children?.[0].value;
					object.collection = {
						value: object.label + ' (size=' + size + ') ' + item.view.value,
						children
					};
					updated ??= object;
				}
			}
			return;
		}
		if (id === leaveFrame) {
			leave();
			return;
		}
		if (id < 0) {
			pending.set(id, raw);
			return;
		}
		const site = sites[id];
		if (!site) throw new Error('Unknown operator id');
		if (site.fn) {
			if (stack.length >= 128)
				throw new Error('Operator recording exceeded 128 nested calls');
			const parent = stack.at(-1);
			// Argument calls can occur after an outer call's marker and before its entry.
			const match = parent?.calls.at(-1);
			const callerSite =
				match && match.definition === site.definition ? parent?.calls.pop() : undefined;
			stack.push({
				values: new Map(),
				scope: site.scope,
				calls: [],
				results: new Map(),
				callerSite,
				frame: { id: ++nextFrame, functionName: site.fn, start: site.start, locals: {} }
			});
		}
		const active = stack.at(-1);
		if (!active) throw new Error('Missing operator frame');
		if (site.operator === 'invoke' && (site.returns || site.bindings)) active.calls.push(site);
		const { values } = active;
		let display: number | string = raw;
		if (site.objectType) {
			const obj = objectAt(
				site.objectType,
				raw,
				site.operator === 'construct' || !!site.construction
			);
			const original = site.copyFrom && values.get(site.copyFrom);
			populate(
				obj,
				site.fields ?? [],
				site.inputs?.length ?? 0,
				typeof original === 'object' ? original : undefined,
				!!site.construction
			);
			if (site.target) values.set(site.target, obj);
			if (site.operator === 'destroy') active.destroy = obj;
			display = inspect(obj).value;
		} else if (site.target) values.set(site.target, pending.get(-1) ?? raw);
		// A reference result such as a[i] can alias a member even when there is no
		// MemberExpr on the left. Use the address of the completed store, never
		// evaluate the receiver or subscript again.
		const address = pending.get(writeAddress);
		const base = site.write && values.get(site.write.base);
		const member =
			site.write && base && typeof base !== 'number'
				? { object: base, field: site.write.field }
				: address !== undefined
					? members.get(address)
					: undefined;
		if (member?.object.alive) {
			member.object.fields.set(member.field, pending.get(-1) ?? raw);
			if (address !== undefined) members.set(address, member);
			for (const caller of stack) if (caller !== active) snapshot(caller);
		}
		site.inputs?.forEach((key, i) => {
			const arg = pending.get(-1 - i);
			if (arg === undefined) return;
			const type = site.objectInputs?.get(key);
			values.set(key, type ? objectAt(type, arg) : arg);
		});
		// Observe the fully initialized destination. This also resolves temporaries
		// consumed as arguments, without changing their lifetimes or older snapshots.
		const binding = site.fn ? active.callerSite : site;
		const source = site.fn ? stack.at(-2) : active;
		if (site.operator !== 'invoke') {
			binding?.bindings?.forEach((from, key) => {
				const object = values.get(key);
				const result = source?.results.get(from);
				if (result && object && typeof object !== 'number')
					result.value = inspect(object).value;
				source?.results.delete(from);
			});
		}
		if (updated) {
			// A reference parameter and the caller's variable can share one object.
			for (const caller of stack) if (caller !== active) snapshot(caller);
			if (site.collectionResult === 'preview')
				display = nestedResult ?? inspect(updated).value;
			if (site.collectionResult === 'char') display = showByte(raw);
			if (site.collectionResult === 'void') display = 'void';
			updated = undefined;
			nestedResult = undefined;
		}
		pending.clear();
		if (site.construction) {
			// A synthesized constructor has no source body. Stop at the declarator
			// once the destination exists, before the normal binding event.
			save(active, site, 'implicit ' + site.construction, display);
			if (events.length >= maxSteps) {
				truncated = true;
				return;
			}
		}
		save(active, site, site.operator, display);
	}
	return {
		events,
		pages,
		value,
		get truncated() {
			return truncated;
		}
	};
}
