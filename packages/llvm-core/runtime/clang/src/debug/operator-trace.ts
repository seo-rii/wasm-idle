import type { OperatorFrame, OperatorStep } from './operator-steps.js';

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
	fields?: string[];
	write?: { base: string; field: string };
};

interface ObjectValue {
	label: string;
	fields: Map<string, number>;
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

function show(object: ObjectValue) {
	const fields = Array.from(object.fields, ([name, v]) => name + '=' + v).join(', ');
	return object.label + (fields ? ' {' + fields + '}' : '');
}

function snapshot(active: Invocation) {
	const locals: OperatorFrame['locals'] = Object.create(null);
	for (const [name, key] of active.scope) {
		const v = active.values.get(key);
		if (typeof v === 'number') locals[name] = v;
		else if (v?.alive) locals[name] = show(v);
	}
	active.frame = { ...active.frame, locals };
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
	function save(active: Invocation, site: Site, operator: string, value: number | string) {
		active.scope = site.scope;
		active.frame = { ...active.frame, start: site.start };
		snapshot(active);
		if (operator === 'invoke') return;
		const step = {
			start: site.start,
			end: site.end,
			operator,
			value,
			locals: active.frame.locals,
			frames: stack.map((s) => s.frame).reverse()
		};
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
			const obj = objectAt(site.objectType, raw, site.operator === 'construct');
			site.fields?.forEach((field, i) => {
				const sample = pending.get(-1 - (site.inputs?.length ?? 0) - i);
				const address = pending.get(fieldAddress(i));
				if (address !== undefined) members.set(address, { object: obj, field });
				if (sample !== undefined) obj.fields.set(field, sample);
			});
			if (site.target) values.set(site.target, obj);
			if (site.operator === 'destroy') active.destroy = obj;
			display = show(obj);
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
				if (result && object && typeof object !== 'number') result.value = show(object);
				source?.results.delete(from);
			});
		}
		pending.clear();
		save(active, site, site.operator, display);
	}
	return {
		events,
		value,
		get truncated() {
			return truncated;
		}
	};
}
