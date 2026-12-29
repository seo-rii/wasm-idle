import { waitForRuntimeAssetOperation } from '@wasm-idle/core';
import { getJspi } from '@wasm-idle/core/jspi';
import type { BrowserClangArtifact } from '../types.js';

// Instrument accesses in the linked program, including sibling objects.
export async function observeLinkedWrites(artifact: BrowserClangArtifact) {
	const bytes = Uint8Array.from(
		artifact.bytes instanceof Uint8Array ? artifact.bytes : new Uint8Array(artifact.bytes)
	);
	const module = artifact.wasm ?? (await WebAssembly.compile(bytes));
	const imports = WebAssembly.Module.imports(module).filter((i) => i.kind === 'function');
	const hook = imports.findIndex((i) => i.module === 'wasm_idle_step' && i.name === 'writes');
	if (hook < 0) return artifact;
	const factory = await import('wabt').catch((cause) => {
		throw new Error(
			'Linked memory observation requires the optional peer wabt. Install wabt@^1.0.39 in the host project.',
			{ cause }
		);
	});
	const wabt = await factory.default();
	const binary = wabt.readWasm(bytes, { readDebugNames: false, threads: true });
	let listing: string;
	try {
		listing = binary.toText({ inlineExport: false, foldExprs: false }).trimEnd();
	} finally {
		binary.destroy();
	}
	const shared = /\(memory [^\n]*\bshared\b/u.test(listing);
	const helpers = new Map<string, string>();
	let extra = '(global $__wi_watching (export "__wi_watching") (mut i32) (i32.const 0))\n';
	// WASI performs the actual copies in the host. After fd_read returns
	// (possibly via JSPI), report only the prefix actually transferred.
	const read = imports.findIndex(
		(i) =>
			i.name === 'fd_read' &&
			(i.module === 'wasi_snapshot_preview1' || i.module === 'wasi_unstable')
	);
	if (read >= 0) {
		listing = listing.replace(/^( +)call (\d+)(?=\)*$)/gmu, (line, indent, index) =>
			Number(index) === read ? indent + 'call $__wi_read' : line
		);
		extra += `(func $__wi_read (param i32 i32 i32 i32) (result i32)
          (local $status i32) (local $left i32) (local $size i32)
          local.get 0 local.get 1 local.get 2 local.get 3 call ${read}
          local.tee $status i32.eqz global.get $__wi_watching i32.and
          if
            local.get 3 i32.load local.set $left
            block loop
              local.get 2 i32.eqz br_if 1
              local.get $left i32.eqz br_if 1
              local.get 1 i32.load offset=4 local.set $size
              local.get $size local.get $left i32.gt_u if local.get $left local.set $size end
              i32.const 0 local.get 1 i32.load local.get $size call ${hook} drop
              local.get $left local.get $size i32.sub local.set $left
              local.get 1 i32.const 8 i32.add local.set 1
              local.get 2 i32.const 1 i32.sub local.set 2
              br 0
            end end
          end local.get $status)\n`;
	}
	// Preserve the stack signature, including results of loads and atomic
	// read-modify-write operations. A trapping instruction cannot publish.
	const instructions =
		/^( +)((?:(i32|i64|f32|f64|v128)\.(atomic\.)?(store|load|rmw)(8|16|32)?(?:\.(?:add|sub|and|or|xor|xchg|cmpxchg))?(?:_[su])?(?: offset=(\d+))?(?: align=\d+)?|memory\.(?:copy|fill|init \d+)))(?=\)*$)/gmu;
	const body = listing.replace(
		instructions,
		(
			_line,
			indent: string,
			op: string,
			type: string,
			_atomic: string,
			kind: string,
			bits: string,
			offset: string
		) => {
			let name = helpers.get(op);
			if (!name) {
				name = '$__wi_op_' + helpers.size;
				helpers.set(op, name);
				const read = kind === 'load';
				const returns = read || kind === 'rmw';
				const params = !type
					? 'i32 i32 i32'
					: read
						? 'i32'
						: 'i32 ' + type + (op.includes('cmpxchg') ? ' ' + type : '');
				const operands = params
					.split(' ')
					.map((_, i) => 'local.get ' + i)
					.join(' ');
				const length = type
					? 'i32.const ' + Number(bits ?? type.slice(1)) / 8
					: 'local.get 2';
				const width = Number(bits ?? type?.slice(1)) / 8;
				const rmw = kind === 'rmw';
				const compare = op.includes('cmpxchg');
				const scalar = (kind === 'store' || rmw) && type !== 'v128';
				const integer = type?.replace('f', 'i');
				const operation = op.match(/\.(add|sub|and|or|xor)(?:_| |$)/u)?.[1];
				// Atomic operations leave the old value on the stack. Compute the
				// stored bits from the operands, independent of competing writes.
				const value = compare
					? 'local.get 2'
					: operation
						? 'local.get $old local.get 1 ' + type + '.' + operation
						: 'local.get 1' +
							(type?.startsWith('f') ? ' ' + integer + '.reinterpret_' + type : '');
				const at = 'local.get 0 i32.const ' + (offset ?? 0) + ' i32.add';
				const notify = (event: number, payload: string) =>
					'i32.const ' + event + ' ' + at + ' ' + payload + ' call ' + hook + ' drop';
				const publish = !scalar
					? notify(read ? 1 : 0, length)
					: width === 8
						? notify(38, value + ' i32.wrap_i64') +
							' ' +
							notify(40, value + ' i64.const 32 i64.shr_u i32.wrap_i64')
						: notify(32 + width, value + (integer === 'i64' ? ' i32.wrap_i64' : ''));
				// Capture the old value returned by a successful RMW, including
				// subword i64 operations. A failed compare never publishes.
				const previous = !rmw
					? ''
					: notify(42, 'local.get $old' + (integer === 'i64' ? ' i32.wrap_i64' : '')) +
						(width === 8
							? ' ' + notify(43, 'local.get $old i64.const 32 i64.shr_u i32.wrap_i64')
							: '');
				const guard =
					shared && scalar
						? `global.get $__wi_watching if
                    ${at} local.get 0 i32.ge_u if
                        ${notify(_atomic ? 11 : 10, length)}
                    end end`
						: '';
				const mask = bits
					? ' ' + type + '.const ' + (2 ** Number(bits) - 1) + ' ' + type + '.and'
					: '';
				extra += `(func ${name} (param ${params}) ${returns ? '(result ' + type + ')' : ''}
                  ${rmw ? '(local $old ' + type + ')' : ''}
                  ${guard}
                  ${operands} ${op} ${rmw ? 'local.tee $old' : ''}
                  global.get $__wi_watching if
                    ${compare ? 'local.get $old local.get 1' + mask + ' ' + type + '.eq if' : ''}
                    ${previous}
                    ${publish}
                    ${compare ? 'end' : ''}
                    ${guard ? notify(12, 'i32.const 0') : ''}
                  end)\n`;
			}
			return indent + 'call ' + name;
		}
	);
	const instrumented = wabt.parseWat('operator.wat', body.slice(0, -1) + '\n' + extra + ')', {
		threads: true
	});
	try {
		instrumented.resolveNames();
		const patched = Uint8Array.from(instrumented.toBinary({}).buffer);
		// WABT's standalone validator disables shared memories by default.
		// Validate the binary against the features supported by this engine.
		if (!WebAssembly.validate(patched)) throw new Error('Invalid operator observation module');
		return { ...artifact, bytes: patched, wasm: undefined };
	} finally {
		instrumented.destroy();
	}
}

// Keep a sparse last observation for each touched element. The JS host
// owns the two batches. No observer reads from live memory during delivery.
type Interval = { start: number; end: number; stride: number };
type Sample = {
	address: number;
	bits: bigint;
	writer: number;
	multiple: boolean;
	passive?: boolean;
	conflict?: boolean;
};
type Occurrence = {
	serial: number;
	address: number;
	bits: bigint;
	source: number;
	stamp?: Stamp;
	elementOrder?: number;
};
function sampleBits(data: DataView, address: number, stride: number): bigint {
	const buffer = data.buffer;
	if (
		typeof SharedArrayBuffer !== 'undefined' &&
		buffer instanceof SharedArrayBuffer &&
		address % stride === 0
	) {
		switch (stride) {
			case 8:
				return Atomics.load(new BigUint64Array(buffer, address, 1), 0);
			case 4:
				return BigInt(Atomics.load(new Uint32Array(buffer, address, 1), 0));
			case 2:
				return BigInt(Atomics.load(new Uint16Array(buffer, address, 1), 0));
			default:
				return BigInt(Atomics.load(new Uint8Array(buffer, address, 1), 0));
		}
	}
	switch (stride) {
		case 8:
			return data.getBigUint64(address, true);
		case 4:
			return BigInt(data.getUint32(address, true));
		case 2:
			return BigInt(data.getUint16(address, true));
		default:
			return BigInt(data.getUint8(address));
	}
}
// Timestamps bracket the original instruction. A writer never waits for a
// peer. The time at which the post hook runs is not the time of the store.
type Stamp = {
	begin: number;
	end: number;
	before?: bigint;
	previous?: bigint;
	width: number;
	sampled?: bigint;
};
const header = 3,
	words = 14;
function tick(q: Int32Array<SharedArrayBuffer>) {
	return Atomics.add(q, 1, 1) >>> 0;
}

// A read immediately before a store can expose a value that every post
// hook missed. It is an observation at a separate time, never the old
// value returned by an atomic exchange.
const inferredOrder = 2 ** 40;
function windowOrder(group: Occurrence[], last?: bigint) {
	const inputs = group.map((entry) => ({
		entry,
		stamp: entry.stamp!,
		seen: Infinity,
		through: -1,
		bound: Infinity
	}));
	type Input = (typeof inputs)[number];
	const byValue = new Map<bigint, Input>();
	let first = inputs[0],
		plain = 0;
	for (const item of inputs) {
		const { entry, stamp } = item;
		if (
			entry.address !== group[0].address ||
			!stamp.width ||
			entry.address % stamp.width ||
			stamp.width !== inputs[0].stamp.width ||
			byValue.has(entry.bits)
		)
			return;
		if (stamp.begin < first.stamp.begin) first = item;
		if (stamp.previous === undefined) ++plain;
		byValue.set(entry.bits, item);
	}

	function witness(bits: bigint, time: number) {
		const owner = byValue.get(bits);
		if (!owner || owner.stamp.begin >= time) return false;
		owner.seen = Math.min(owner.seen, time);
		owner.through = Math.max(owner.through, time);
		return true;
	}
	// The initial word may also be written later. Ignore leading reads
	// of that value until a change or the first instruction completion.
	const initial = first.stamp.before;
	let changed = inputs[0].stamp.end;
	for (const { stamp } of inputs) {
		if (initial !== undefined && stamp.before !== undefined && stamp.before !== initial)
			changed = Math.min(changed, stamp.begin);
		if (stamp.sampled !== undefined && !witness(stamp.sampled, stamp.end)) return;
	}
	for (const { stamp } of inputs)
		if (
			stamp.before !== undefined &&
			stamp.begin >= changed &&
			!witness(stamp.before, stamp.begin)
		)
			return;
	if (last !== undefined && !witness(last, Number.MAX_SAFE_INTEGER)) return;

	let order: Input[] = [];
	if (!plain) {
		// Exchange return values give actual immediate predecessors.
		const byOld = new Map(inputs.map((item) => [item.stamp.previous!, item]));
		if (byOld.size !== inputs.length) return;
		const heads = inputs.filter((item) => !byValue.has(item.stamp.previous!));
		if (heads.length !== 1) return;
		let next: Input | undefined = heads[0];
		while (next && order.length < inputs.length) {
			order.push(next);
			next = byOld.get(next.entry.bits);
		}
		if (next || order.length !== inputs.length) return;
	} else {
		// A single plain store followed by a chain of exchanges can be
		// reconstructed backwards from the surviving word.
		if (plain === 1) {
			let key = last ?? inputs.at(-1)!.stamp.sampled;
			while (key !== undefined && order.length < inputs.length) {
				const item = byValue.get(key);
				if (!item) break;
				order.push(item);
				key = item.stamp.previous;
			}
			if (key === undefined && order.length === inputs.length) order.reverse();
			else order = [];
		}
		if (!order.length) {
			// A hidden store precedes the first sighting of the value that
			// overwrote it. If its post-read raced, use its completion time.
			for (const item of inputs) {
				const { sampled, end } = item.stamp;
				item.bound =
					item.seen !== Infinity
						? item.seen
						: sampled === undefined
							? end
							: byValue.get(sampled)!.seen;
			}
			order = inputs.sort(
				(a, b) =>
					a.bound - b.bound || Number(a.seen !== Infinity) - Number(b.seen !== Infinity)
			);
			for (let i = 1; i < order.length; ++i) {
				if (order[i].seen === Infinity && order[i].stamp.begin <= order[i - 1].bound)
					return;
			}
		}
	}
	// Check independent evidence before changing order or certainty flags.
	let latestStart = -1,
		lastSeen = -1;
	for (const [i, item] of order.entries()) {
		const { begin, end, previous } = item.stamp;
		const predecessor = i ? order[i - 1].entry.bits : initial;
		if (previous !== undefined && predecessor !== undefined && previous !== predecessor) return;
		latestStart = Math.max(latestStart, begin);
		if (latestStart >= end || lastSeen >= end) return;
		if (item.seen !== Infinity) {
			if (item.seen <= latestStart || item.seen <= lastSeen) return;
			lastSeen = item.through;
		}
	}
	return { order, inferred: plain > 0 };
}

function readStamp(
	q: Int32Array<SharedArrayBuffer>,
	p: number,
	width: number,
	buffer?: ArrayBufferLike
) {
	const before = Atomics.load(q, 1) >>> 0;
	const value =
		buffer && !(p % width) && p + width <= buffer.byteLength
			? sampleBits(new DataView(buffer), p, width)
			: undefined;
	const time = tick(q);
	return { time, value: time === before ? value : undefined };
}
function finishStamp(
	q: Int32Array<SharedArrayBuffer>,
	start: ReturnType<typeof readStamp>,
	previous: bigint | undefined,
	p: number,
	width: number,
	buffer?: ArrayBufferLike
): Stamp {
	const { time: end, value: sampled } = readStamp(q, p, width, buffer);
	return { begin: start.time, before: start.value, end, previous, width, sampled };
}

// Reuse a slot on completion. A state remembers the instructions still
// to execute and the current value of each active destination. The same
// ordering around two different read boundaries is one history.
// A null result permits trying each destination independently. Undefined
// means that observations conflicted or the input was invalid.
function possiblePositions(
	group: Occurrence[],
	latest: (address: number) => bigint | undefined,
	localBudget?: { left: number }
) {
	const n = group.length;
	const last = new Map<number, number>();
	const edges = group
		.flatMap(({ address, stamp }, i) => {
			last.set(address, i);
			return [
				{ time: stamp!.begin, value: stamp!.before, start: true, i },
				{ time: stamp!.end, value: stamp!.sampled, start: false, i }
			];
		})
		.sort((a, b) => a.time - b.time);
	if (edges.some((b, i) => i > 0 && edges[i - 1].time === b.time)) return;

	// Zero means that the initial read raced. Encode every real operand,
	// including 0 and UINT64_MAX, as bits + 1. A stable read can bind an
	// unknown word until a store or exchange replaces it.
	type Field = { shift: bigint; mask: bigint; active: number };
	const known = new Map<number, bigint>();
	const fields = new Map<number, Field>();
	const free: bigint[] = [];
	const inputs: { mask: bigint; bits: bigint; old?: bigint }[] = [];
	const fieldMask = (1n << 65n) - 1n;
	type Path = { event?: number; prev?: Path };
	type State = { mask: bigint; word: bigint; path: Path | null; options: bigint };
	const slots: number[] = [];
	const root: Path = {};
	let live: State[] = [{ mask: 0n, word: 0n, path: root, options: 0n }];
	const budget = localBudget ?? { left: 262144 + n * 96 };
	let opened = 0;
	for (const edge of edges) {
		const entry = group[edge.i],
			address = entry.address;
		const { width, previous } = entry.stamp!;
		if (!width || address % width) return;
		const slot = slots.indexOf(edge.start ? -1 : edge.i);
		const index = slot < 0 ? slots.length : slot;
		if (index >= 64) return null;
		if (!edge.start && slot < 0) return;
		const flag = 1n << BigInt(index);
		let field = fields.get(address);
		if (!field) {
			if (!edge.start || fields.size >= 64) return;
			const prior = known.get(address);
			if (prior !== undefined && edge.value !== undefined && edge.value !== prior) return;
			edge.value ??= prior;
			const shift = free.pop() ?? BigInt(fields.size * 65);
			field = { shift, mask: fieldMask << shift, active: 0 };
			fields.set(address, field);
		}
		const { shift, mask: select } = field;
		const encode = (value: bigint) => (value + 1n) << shift;
		if (edge.start) {
			inputs[edge.i] = {
				mask: select,
				bits: encode(entry.bits),
				old: previous === undefined ? undefined : encode(previous)
			};
			field.active++;
		} else if (last.get(address) === edge.i) {
			const final = latest(address);
			if (final !== undefined && edge.value !== undefined && final !== edge.value) return;
			edge.value ??= final;
		}
		const observed = edge.value === undefined ? undefined : encode(edge.value);
		const retire = !edge.start && --field.active === 0 && edge.value !== undefined;
		// Descending number of outstanding stores is a topological order.
		const layers: State[][] = Array.from({ length: slots.length + 1 }, () => []);
		const states = new Map<bigint, State>();
		for (const state of live) {
			let count = 0;
			for (let bits = state.mask; bits; bits &= bits - 1n) ++count;
			layers[count].push(state);
			states.set((state.word << 64n) | state.mask, state);
		}
		live = [];
		for (let depth = slots.length; depth >= 0; --depth) {
			for (const state of layers[depth]) {
				if (--budget.left < 0) return null;
				for (let bits = state.mask, j = 0; bits; bits >>= 1n, ++j) {
					if (!(bits & 1n)) continue;
					if (--budget.left < 0) return null;
					const event = slots[j],
						input = inputs[event];
					const current = state.word & input.mask;
					if (input.old !== undefined && current && current !== input.old) continue;
					const mask = state.mask ^ (1n << BigInt(j));
					const word = (state.word & ~input.mask) | input.bits;
					const key = (word << 64n) | mask;
					const hit = states.get(key);
					const options =
						n <= 8 ? state.options | (1n << BigInt((opened - depth) * n + event)) : 0n;
					if (!hit) {
						if (states.size === 8192) return null;
						const path = state.path && { event, prev: state.path };
						const next = { mask, word, path, options };
						states.set(key, next);
						layers[depth - 1].push(next);
					} else {
						hit.options |= options;
						if (!hit.path) continue;
						if (!state.path || hit.path.event !== event) hit.path = null;
						else {
							let a = hit.path.prev,
								b: Path | undefined = state.path;
							while (a !== b && a && b && a.event === b.event) {
								if (--budget.left < 0) return null;
								a = a.prev;
								b = b.prev;
							}
							if (a !== b) hit.path = null;
						}
					}
				}
				if (!edge.start && state.mask & flag) continue;
				if (observed !== undefined) {
					const current = state.word & select;
					if (current && current !== observed) continue;
					state.word |= observed;
				}
				if (edge.start) state.mask |= flag;
				if (retire) state.word &= ~select;
				live.push(state);
			}
		}
		if (!live.length) return;
		if (retire) {
			known.set(address, edge.value!);
			fields.delete(address);
			free.push(shift);
		}
		if (edge.start) ++opened;
		slots[index] = edge.start ? edge.i : -1;
	}
	if (live.length === 1 && live[0].path) {
		const result: Occurrence[] = [];
		for (let p: Path | undefined = live[0].path; p && p !== root; p = p.prev)
			result.push(group[p.event!]);
		if (result.length === n) return result.reverse();
	}
	if (n > 8) return null;
	// Small groups fit all feasible (position, writer) pairs in one mask.
	const feasible = live.reduce((all, s) => all | s.options, 0n);
	const full = (1 << n) - 1;
	if (!feasible) return;
	const order: Occurrence[] = [];
	const options = group.map((entry, i) => {
		let mask = 0;
		for (let pos = 0; pos < n; pos++)
			if (feasible & (1n << BigInt(pos * n + i))) {
				mask |= 1 << pos;
				order[pos] = entry;
			}
		return mask;
	});
	if (options.every((mask) => !(mask & (mask - 1)))) return order;
	if (localBudget) return null;
	// The highest bit gives the window size. The lower bits identify
	// possible positions. All tags together still fit in a JS integer.
	for (const [i, mask] of options.entries())
		if (mask !== full) group[i].source += ((1 << n) | mask) * 2 ** 43;
	return null;
}

// Project just this overlap onto each word. Keep the global journal, its
// possible positions and writer ids intact. All projections share a budget.
function elementOrders(group: Occurrence[], latest: (address: number) => bigint | undefined) {
	if (group.length < 3 || group.every((e) => e.address === group[0].address)) return;
	const words = new Map<number, Occurrence[]>();
	for (const e of group) {
		const entries = words.get(e.address);
		if (entries) entries.push(e);
		else words.set(e.address, [e]);
	}
	const budget = { left: 262144 + group.length * 96 };
	for (const [address, entries] of words) {
		if (entries.length < 2) continue;
		const order =
			windowOrder(entries, latest(address))?.order.map((x) => x.entry) ??
			possiblePositions(entries, latest, budget);
		// The first published entry's serial identifies this group even
		// when two windows touch the same element. 17 bits for the serial
		// plus two 18-bit one-based fields fit an exact trace double.
		if (order)
			for (const [i, entry] of order.entries())
				entry.elementOrder = entries[0].serial * 2 ** 36 + order.length * 2 ** 18 + i + 1;
	}
}

function resolveOverlap(
	entries: Occurrence[],
	start: number,
	stop: number,
	latest: (address: number) => bigint | undefined
) {
	const last = latest(entries[start].address);
	if (stop === start + 1) {
		const entry = entries[start];
		const { sampled, before, previous } = entry.stamp!;
		if (
			(last === undefined || last === entry.bits) &&
			(sampled === undefined || sampled === entry.bits) &&
			(previous === undefined || before === undefined || previous === before)
		)
			entry.source |= 2;
		return;
	}
	const group = entries.slice(start, stop);
	const result = windowOrder(group, last);
	if (!result) {
		const order = possiblePositions(group, latest);
		if (order === null) elementOrders(group, latest);
		if (order)
			for (const entry of order) {
				entry.source += 2 + inferredOrder;
				entries[start++] = entry;
			}
		return;
	}
	for (const { entry } of result.order) {
		entry.source += 2 + (result.inferred ? inferredOrder : 0);
		entries[start++] = entry;
	}
}
function resolveOrder(
	entries: Occurrence[],
	since: number,
	until: number,
	pending: Map<number, Sample>
) {
	if (
		entries.some(
			(e) =>
				!e.stamp ||
				e.stamp.begin < since ||
				e.stamp.end >= until ||
				e.stamp.begin >= e.stamp.end
		)
	)
		return;
	// Preserve publication order for unresolved overlaps. Disjoint windows
	// can be partitioned backwards using the earliest start in each suffix.
	entries.sort((a, b) => a.stamp!.end - b.stamp!.end);
	const later = new Set<number>();
	for (let stop = entries.length; stop > 0;) {
		let start = stop - 1,
			begin = entries[start].stamp!.begin;
		while (start && entries[start - 1].stamp!.end > begin) {
			begin = Math.min(begin, entries[--start].stamp!.begin);
		}
		let complete = true;
		for (let i = start; i < stop; ++i) {
			const sample = pending.get(entries[i].address);
			if (sample?.passive || sample?.conflict) complete = false;
		}
		if (complete)
			resolveOverlap(entries, start, stop, (p) =>
				later.has(p) ? undefined : pending.get(p)?.bits
			);
		for (let i = start; i < stop; i++) later.add(entries[i].address);
		stop = start;
	}
}
export type OperatorWritePort = {
	writer: number;
	start: number;
	end: number;
	queue: Int32Array<SharedArrayBuffer>;
	live: Int32Array<SharedArrayBuffer>;
	dirty: Int32Array<SharedArrayBuffer>;
};
export function createOperatorWorkerObserver(port: OperatorWritePort, memory?: WebAssembly.Memory) {
	const { queue, live, start, end, writer, dirty } = port;
	let low = 0,
		begin: ReturnType<typeof readStamp> | undefined,
		previous: bigint | undefined;
	return (op: number, address: number, bits: number) => {
		const p = address >>> 0;
		if (op === 12) {
			if (begin !== undefined) Atomics.sub(queue, 2, 1);
			begin = previous = undefined;
			return 0;
		}
		if (!Atomics.load(live, 0)) return 0;
		if (op === 10 || op === 11) {
			if (p >= start && p + bits <= end && (op !== 11 || p % bits === 0)) {
				Atomics.add(queue, 2, 1);
				begin = readStamp(queue, p, bits, memory?.buffer);
			}
			return 0;
		}
		if (op === 42) previous = BigInt(bits >>> 0);
		if (op === 43) previous = previous! | (BigInt(bits >>> 0) << 32n);
		if (op === 38) {
			low = bits;
			return 0;
		}
		if (op !== 0 && op !== 33 && op !== 34 && op !== 36 && op !== 40) return 0;
		const width = op === 0 ? bits >>> 0 : op - 32;
		if (!width || p + width <= start || p >= end) return 0;
		if (begin !== undefined && op !== 0) {
			const stamp = finishStamp(queue, begin, previous, p, width, memory?.buffer);
			const index = Atomics.add(queue, 0, 1) >>> 0;
			const offset = header + index * words;
			if (offset < queue.length) {
				queue[offset + 1] = p;
				queue[offset + 2] = width;
				queue[offset + 3] = width === 8 ? low : bits;
				queue[offset + 4] = width === 8 ? bits : 0;
				queue[offset + 5] = begin.time;
				queue[offset + 6] = stamp.end;
				queue[offset + 9] =
					Number(stamp.sampled !== undefined) + 2 * Number(stamp.before !== undefined);
				queue[offset + 12] = Number(BigInt.asUintN(32, stamp.before ?? 0n));
				queue[offset + 13] = Number((stamp.before ?? 0n) >> 32n);
				queue[offset + 10] = Number(BigInt.asUintN(32, stamp.sampled ?? 0n));
				queue[offset + 11] = Number((stamp.sampled ?? 0n) >> 32n);
				queue[offset + 7] = Number(BigInt.asUintN(32, previous ?? 0n));
				queue[offset + 8] = Number((previous ?? 0n) >> 32n);
				Atomics.store(queue, offset, previous === undefined ? writer : -writer);
				return 0;
			}
		}
		// Bulk/partial transfers and writes beyond the history budget
		// dirty only their own blocks. Do not poll a whole worker range.
		const stop = Math.min(end, p + width) - start;
		for (
			let block = Math.floor((Math.max(start, p) - start) / 4096);
			block * 4096 < stop;
			++block
		)
			Atomics.or(dirty, block >>> 5, 1 << (block & 31));
		Atomics.store(live, 1, 1);
		return 0;
	};
}

// For trusted code in an isolated recording worker. Existing view objects,
// including aliases created before installation, retain their native brand.
// Only the built-in method calls are observable here, never indexed stores.
type NativeSink = (view: ArrayBufferView, offset: number, size: number) => void;
let activeNativeObserver = false;
const copyBytes = Uint8Array.prototype.set;
function observeNativeMethods(report: NativeSink) {
	if (typeof document !== 'undefined') throw new Error('Use an isolated recording worker');
	if (activeNativeObserver) throw new Error('Native method observation is already active');
	const restore: Array<() => void> = [];
	function detach() {
		while (restore.length) restore.pop()!();
		activeNativeObserver = false;
	}
	function install(
		object: object,
		name: string,
		after: (receiver: unknown, args: unknown[], result: unknown) => void
	) {
		const descriptor = Object.getOwnPropertyDescriptor(object, name);
		if (!descriptor) return;
		const fn = descriptor.value;
		// Preserve the receiver, native exceptions and return value. Avoid
		// replacing a method the embedding application subsequently changed.
		const listener = new Proxy(fn, {
			apply(target, receiver, args) {
				const value = Reflect.apply(target, receiver, args);
				after(receiver, args, value);
				return value;
			}
		});
		Object.defineProperty(object, name, { ...descriptor, value: listener });
		restore.push(() => {
			if (Object.getOwnPropertyDescriptor(object, name)?.value === listener)
				Object.defineProperty(object, name, descriptor);
		});
	}
	const isIndex = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);
	try {
		const proto = Object.getPrototypeOf(Uint8Array.prototype);
		for (const method of ['set', 'copyWithin', 'fill', 'sort', 'reverse']) {
			install(proto, method, (receiver, args) => {
				const view = receiver as Uint8Array;
				const n = view.length,
					width = view.BYTES_PER_ELEMENT;
				const at = (x: unknown, fallback: number) =>
					x === undefined
						? fallback
						: !isIndex(x)
							? NaN
							: x < 0
								? Math.max(n + x, 0)
								: Math.min(n, x);
				let start = 0,
					size = n;
				if (method === 'set') {
					const src = args[0];
					if (!ArrayBuffer.isView(src) && !Array.isArray(src)) return;
					start = at(args[1], 0);
					size = (src as Uint8Array).length;
				} else if (method === 'copyWithin') {
					start = at(args[0], 0);
					size = Math.min(n - start, at(args[2], n) - at(args[1], 0));
				} else if (method === 'fill') {
					start = at(args[1], 0);
					size = at(args[2], n) - start;
				}
				if (size > 0) report(view, start * width, size * width);
			});
		}
		for (const key of Object.getOwnPropertyNames(DataView.prototype)) {
			const match = /^set(?:Big)?(?:Uint|Int|Float)(8|16|32|64)$/u.exec(key);
			if (!match) continue;
			install(DataView.prototype, key, (view, [offset = 0]) => {
				if (isIndex(offset)) report(view as DataView, offset, Number(match[1]) / 8);
			});
		}
		if (typeof Atomics !== 'undefined') {
			for (const key of [
				'store',
				'exchange',
				'add',
				'sub',
				'and',
				'or',
				'xor',
				'compareExchange'
			]) {
				install(Atomics, key, (_receiver, [receiver, index, expected], old) => {
					if (!isIndex(index)) return;
					const view = receiver as Uint8Array;
					const width = view.BYTES_PER_ELEMENT;
					if (key === 'compareExchange') {
						// Never re-run a user-defined coercion. A compare that
						// failed performed no store, even if its result was read.
						if (typeof expected === 'bigint') {
							if (
								typeof old !== 'bigint' ||
								BigInt.asUintN(64, expected) !== BigInt.asUintN(64, old)
							)
								return;
						} else if (
							!isIndex(expected) ||
							typeof old !== 'number' ||
							(expected - old) % 2 ** (8 * width) !== 0
						)
							return;
					}
					report(view, index * width, width);
				});
			}
		}
		activeNativeObserver = true;
		return detach;
	} catch (error) {
		detach();
		throw error;
	}
}

/** Input [start, end, stride] in bytes. Rows [address, width, low, high]
 * or [address, 0, length, omitted count] on overflow. */
export type OperatorPageObserver = {
	/** Defaults to page observation. */
	readonly mode?: 'words' | 'lines' | 'checkpoints';
	(memory: WebAssembly.Memory, ranges: Float64Array, invoke: () => void): Uint32Array;
	/** Return a one-shot drain for a suspended JSPI import. */
	begin?(memory: WebAssembly.Memory, ranges: Float64Array, args?: unknown[]): () => Uint32Array;
	isPromise?(value: unknown): boolean;
};

export function writeJournal(
	instance: { current: WebAssembly.Instance | null },
	watchNative = false,
	observePages?: OperatorPageObserver,
	signal?: AbortSignal
) {
	if (observePages && watchNative) throw new Error('Choose a single host observer');
	let insidePages = false;
	let finishPages: (() => Uint32Array) | undefined;
	const ranges: Interval[] = [];
	let pending = new Map<number, Sample>();
	let delivery: Sample[] = [];
	let open = true,
		bufferExposed = false;
	// A finite byte budget protects the worker from a tight loop with no
	// operator boundaries. Keep the final values even after it fills.
	const historyLimit = 131072;
	let recorded = 0,
		missed = 0,
		dropped = 0;
	let log: Occurrence[] = [],
		frozen: Occurrence[] = [],
		cursor = 0;
	let exposed: {
		start: number;
		end: number;
		cursor: number;
		stride: number;
		before: DataView;
	}[] = [];
	let begin: ReturnType<typeof readStamp> | undefined,
		previous: bigint | undefined,
		since = 0;
	let sourceId = 2,
		low = 0;
	let queue: Int32Array<SharedArrayBuffer> | undefined;
	const ports = new Map<number, OperatorWritePort>();
	let next = 0,
		overflow = 0;
	function worker(address: number, length: number): OperatorWritePort {
		if (typeof SharedArrayBuffer === 'undefined' || !(memory() instanceof SharedArrayBuffer))
			throw new Error('A worker observer requires shared Wasm memory');
		if (!length) throw new RangeError('Empty worker range');
		checked(address, length);
		queue ??= new Int32Array(new SharedArrayBuffer((header + words * historyLimit) * 4));
		const live = new Int32Array(new SharedArrayBuffer(8));
		const dirty = new Int32Array(new SharedArrayBuffer(4 * Math.ceil(length / (4096 * 32))));
		live[0] = 1;
		const start = address >>> 0;
		const port = { writer: ++sourceId, start, end: start + length, queue, live, dirty };
		ports.set(port.writer, port);
		return port;
	}
	function drain() {
		if (!queue) return;
		const count = Atomics.load(queue, 0) >>> 0;
		if (count > historyLimit) {
			missed += count - historyLimit - overflow;
			overflow = count - historyLimit;
		}
		while (next < Math.min(count, historyLimit)) {
			const offset = header + next * words;
			const tag = Atomics.load(queue, offset),
				writer = Math.abs(tag);
			if (!writer) break;
			++next;
			if (!ports.has(writer)) continue;
			const address = queue[offset + 1] >>> 0;
			const width = queue[offset + 2];
			const bits = BigInt(queue[offset + 3] >>> 0) | (BigInt(queue[offset + 4] >>> 0) << 32n);
			// A native Worker may publish a hardware data breakpoint
			// observation into this same queue. It carries no store operand
			// or pre-hook and cannot participate in store-order inference.
			if (queue[offset + 9] & 4) {
				// A line wake has no writer. The port ID only guards its lifetime.
				const id = queue[offset + 9] & 8 ? 0 : writer;
				record(address, width, id || 2, bits, true, undefined, 2 ** 52 + id * 4);
				continue;
			}
			const previous =
				tag < 0
					? BigInt(queue[offset + 7] >>> 0) | (BigInt(queue[offset + 8] >>> 0) << 32n)
					: undefined;
			record(address, width, writer, bits, true, {
				begin: queue[offset + 5] >>> 0,
				end: queue[offset + 6] >>> 0,
				previous,
				width,
				before:
					queue[offset + 9] & 2
						? BigInt(queue[offset + 12] >>> 0) |
							(BigInt(queue[offset + 13] >>> 0) << 32n)
						: undefined,
				sampled:
					queue[offset + 9] & 1
						? BigInt(queue[offset + 10] >>> 0) |
							(BigInt(queue[offset + 11] >>> 0) << 32n)
						: undefined
			});
		}
	}
	function memory() {
		if (!open || !instance.current)
			throw new RangeError('Host write outside a live operator buffer');
		return (instance.current.exports.memory as WebAssembly.Memory).buffer;
	}
	function find(p: number) {
		let lo = 0,
			hi = ranges.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (ranges[mid].end <= p) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	}
	function resize(p: number, n: number, stride: number) {
		if (![1, 2, 4, 8].includes(stride) || n % stride || p + n > memory().byteLength)
			throw new RangeError('Invalid watched interval');
		const index = find(p),
			prior = ranges[index];
		if (prior?.start === p) {
			if (p + n < prior.end) {
				const retired = (address: number) => address >= p + n && address < prior.end;
				for (const [id, port] of ports)
					if (port.start < prior.end && port.end > p + n) {
						Atomics.store(port.live, 0, 0);
						ports.delete(id);
					}
				exposed = exposed.filter((slice) => {
					if (retired(slice.start)) return false;
					if (slice.start < p + n && slice.end > p + n) {
						slice.end = p + n;
						if (slice.cursor >= slice.end) slice.cursor = slice.start;
					}
					return true;
				});
				log = log.filter((entry) => !retired(entry.address));
				for (const address of pending.keys())
					if (address >= p + n && address < prior.end) pending.delete(address);
			}
			if (n) prior.end = p + n;
			else ranges.splice(index, 1);
		} else if (n) ranges.splice(index, 0, { start: p, end: p + n, stride });
		const gate = instance.current!.exports.__wi_watching as WebAssembly.Global;
		gate.value = Number(ranges.length > 0);
	}
	function record(
		p: number,
		n: number,
		writer: number,
		operand?: bigint,
		fromWorker = false,
		stamp?: Stamp,
		observation = 0
	) {
		if (!n || !ranges.length || (insidePages && writer >= 2 && !fromWorker)) return;
		const first = find(p);
		if (!ranges[first] || ranges[first].start >= p + n) return;
		if (queue && !fromWorker) drain();
		const data = new DataView(memory());
		for (let i = first; i < ranges.length && ranges[i].start < p + n; i++) {
			const { start, end, stride } = ranges[i];
			const at = p <= start ? start : p - ((p - start) % stride);
			for (let address = at; address < Math.min(p + n, end); address += stride) {
				const bits = sampleBits(data, address, stride);
				if (writer && (!observation || operand !== undefined)) {
					const whole = operand !== undefined && address === p && stride === n;
					const exact = whole && !observation;
					if (recorded < historyLimit) {
						log.push({
							serial: recorded,
							address,
							bits: whole ? BigInt.asUintN(8 * stride, operand) : bits,
							source:
								observation ||
								writer * 4 + 2 * Number(!queue && exact) + Number(exact),
							stamp: exact ? stamp : undefined
						});
						recorded++;
					} else missed++;
				}
				const prev = pending.get(address);
				if (prev) {
					if (writer && prev.writer && prev.writer !== writer) prev.multiple = true;
					if (!writer && prev.writer && prev.bits !== bits) prev.conflict = true;
					if (writer) prev.writer = writer;
					prev.bits = bits;
				} else pending.set(address, { address, bits, writer, multiple: false });
			}
		}
	}
	function checkTouched() {
		if (!pending.size || !log.length) return;
		const buffer = memory();
		if (
			!bufferExposed &&
			!(typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer)
		)
			return;
		const data = new DataView(buffer);
		for (const entry of pending.values()) {
			if (!entry.writer) continue;
			const range = ranges[find(entry.address)];
			if (!range || range.start > entry.address) continue;
			const bits = sampleBits(data, entry.address, range.stride);
			if (entry.bits === bits) continue;
			entry.bits = bits;
			entry.passive = true;
			entry.conflict = true;
		}
	}
	function writes(op: number, a: number, b: number) {
		const p = a >>> 0,
			n = b >>> 0;
		if (op === 10 || op === 11) {
			const range = queue && ranges[find(p)];
			if (
				queue &&
				range &&
				range.start < p + n &&
				p + n <= memory().byteLength &&
				(op !== 11 || p % n === 0)
			) {
				begin = readStamp(queue, p, n, memory());
			}
		} else if (op === 12) {
			begin = previous = undefined;
		} else if (op === 42) previous = BigInt(n);
		else if (op === 43) previous = previous! | (BigInt(n) << 32n);
		else if (op === 38) low = n;
		else if (op === 40)
			record(
				p,
				8,
				1,
				(BigInt(n) << 32n) | BigInt(low),
				false,
				queue && begin !== undefined
					? finishStamp(queue, begin, previous, p, 8, memory())
					: undefined
			);
		else if (op === 33 || op === 34 || op === 36)
			record(
				p,
				op - 32,
				1,
				BigInt(n),
				false,
				queue && begin !== undefined
					? finishStamp(queue, begin, previous, p, op - 32, memory())
					: undefined
			);
		else if (op === 0 || op === 1) record(p, n, op === 0 ? 1 : 0);
		else if (op > 16 && op <= 24) resize(p, n, op - 16);
		else if (op === 3) {
			const cut = queue ? tick(queue) : 0;
			drain();
			checkDirty();
			checkExposed();
			checkTouched();
			for (const entry of log) {
				const sample = pending.get(entry.address);
				if (sample?.passive || sample?.conflict) entry.source -= entry.source & 2;
			}
			if (
				queue &&
				!missed &&
				!Atomics.load(queue, 2) &&
				next === Atomics.load(queue, 0) >>> 0 &&
				Atomics.load(queue, 1) >>> 0 === cut + 1
			)
				resolveOrder(log, since, cut, pending);
			since = cut;
			frozen = log;
			log = [];
			cursor = 0;
			dropped = missed;
			missed = 0;
			delivery = [...pending.values()];
			pending = new Map();
		} else if (op === 4) return delivery.at(-1)?.address ?? 0;
		else if (op === 5) {
			const sample = delivery.pop()!;
			new DataView(memory()).setBigUint64(p, sample.bits, true);
			return (sample.passive ? 4 : sample.writer ? 0 : 1) | (sample.multiple ? 2 : 0);
		}
		if (op === 7 && cursor < frozen.length) {
			const occurrence = frozen[cursor++];
			const data = new DataView(memory());
			data.setBigUint64(p, occurrence.bits, true);
			data.setBigUint64(p + 8, BigInt(occurrence.source), true);
			if (n >= 24) data.setBigUint64(p + 16, BigInt(occurrence.elementOrder ?? 0), true);
			return occurrence.address;
		}
		if (op === 8) return dropped;
		return 0;
	}
	function checked(address: number, length: number) {
		const buffer = memory();
		const p = address >>> 0;
		const range = ranges[find(p)];
		if (
			!Number.isInteger(address) ||
			!Number.isSafeInteger(length) ||
			length < 0 ||
			address < -2147483648 ||
			address > 4294967295 ||
			!range ||
			p < range.start ||
			p + length > range.end
		)
			throw new RangeError('Host write outside a live operator buffer');
		return new Uint8Array(buffer, p, length);
	}
	// Only writes through the returned object are observable. A separately
	// constructed native alias still requires a completion or a passive check.
	const backing = new WeakMap<ArrayBufferView, ArrayBufferView>();
	function view(address: number, length: number) {
		return track(checked(address, length), ranges[find(address >>> 0)]);
	}
	function track<T extends ArrayBufferView>(target: T, owner?: Interval): T {
		if (!ArrayBuffer.isView(target) || target.buffer !== memory())
			throw new RangeError('Expected a view of the current Wasm memory');
		const base = target.byteOffset,
			size = target.byteLength;
		// All typed arrays share indexed access and these mutation methods.
		// Invoke the receiver's own implementation (including for BigInt).
		const typed = target as ArrayBufferView as Uint8Array;
		const stride = typed.BYTES_PER_ELEMENT,
			length = typed.length;
		function validate() {
			if (
				!open ||
				target.buffer !== memory() ||
				size !== target.byteLength ||
				(owner && (ranges[find(base)] !== owner || base + size > owner.end))
			)
				throw new RangeError('Retired operator view');
		}
		function report(i: number, n: number, indexed = false) {
			if ((!watchNative || indexed) && n > 0) record(base + i * stride, n * stride, 2);
		}
		function index(key: PropertyKey) {
			const i = typeof key === 'string' ? Number(key) : NaN;
			return Number.isInteger(i) && i >= 0 && i < length && String(i) === key ? i : -1;
		}
		function bound(value: number | undefined, fallback: number) {
			if (value === undefined) return fallback;
			const i = Math.trunc(value) || 0;
			return i < 0 ? Math.max(0, length + i) : Math.min(length, i);
		}
		const facade: T = new Proxy(target, {
			set(bytes, key, value) {
				validate();
				const i = index(key);
				const success = Reflect.set(bytes, key, value);
				if (success && i >= 0) report(i, 1, true);
				return success;
			},
			defineProperty(bytes, key, descriptor) {
				validate();
				const i = index(key);
				const success = Reflect.defineProperty(bytes, key, descriptor);
				if (success && i >= 0 && 'value' in descriptor) report(i, 1, true);
				return success;
			},
			get(bytes, key) {
				const value = Reflect.get(bytes, key, bytes);
				if (typeof value !== 'function' || key === 'constructor') return value;
				if (key === 'valueOf') return () => facade;
				if (!stride) {
					const width = String(key).match(/^set(?:Big)?(?:Uint|Int|Float)(8|16|32|64)$/u);
					if (width)
						return (offset: number, ...rest: unknown[]) => {
							const at = Math.trunc(offset) || 0;
							validate();
							Reflect.apply(value, bytes, [at, ...rest]);
							if (!watchNative) record(base + at, Number(width[1]) / 8, 2);
						};
				}
				if (key === 'subarray')
					return (start?: number, end?: number) => {
						validate();
						return track(typed.subarray(start, end), owner);
					};
				if (key === 'set')
					return (source: Uint8Array, offset = 0) => {
						const at = Math.trunc(offset) || 0;
						const input = backing.get(source) ?? source;
						validate();
						Reflect.apply(value, bytes, [input, at]);
						report(at, source.length);
					};
				if (key === 'fill')
					return (v: number, start?: number, end?: number) => {
						const p = bound(start, 0),
							stop = bound(end, length);
						validate();
						typed.fill(v, p, stop);
						report(p, stop - p);
						return facade;
					};
				if (key === 'copyWithin')
					return (destination: number, start: number, end?: number) => {
						const p = bound(destination, 0),
							from = bound(start, 0),
							stop = bound(end, length);
						validate();
						typed.copyWithin(p, from, stop);
						report(p, Math.min(length - p, stop - from));
						return facade;
					};
				if (key === 'reverse' || key === 'sort')
					return (...args: unknown[]) => {
						validate();
						Reflect.apply(value, bytes, args);
						report(0, length);
						return facade;
					};
				// Never give the unwrapped receiver to a callback.
				if (
					/^(?:forEach|every|some|find(?:Last)?(?:Index)?|map|filter|reduce(?:Right)?)$/u.test(
						String(key)
					)
				)
					return (fn: (...args: unknown[]) => unknown, ...rest: unknown[]) => {
						if (typeof fn !== 'function') throw new TypeError('Expected a callback');
						return Reflect.apply(value, bytes, [
							function (this: unknown, ...args: unknown[]) {
								args[args.length - 1] = facade;
								return Reflect.apply(fn, this, args);
							},
							...rest
						]);
					};
				return value.bind(bytes);
			}
		});
		backing.set(facade, target);
		return facade;
	}
	// A raw typed array can be handed directly to a browser API. It has
	// no mutation callbacks. Keep disjoint snapshots only for the exposed
	// bytes, aligned outwards to the containing values. Visit a bounded
	// slice per stop, and always check the first and last exposed values.
	function rawView(address: number, length: number) {
		const bytes = checked(address, length),
			p = address >>> 0;
		if (!length || observePages) return bytes;
		const { start, stride } = ranges[find(p)];
		let next = p - ((p - start) % stride);
		const end = start + Math.ceil((p + length - start) / stride) * stride;
		function add(a: number, b: number) {
			const snapshot = new Uint8Array(bytes.buffer, a, b - a).slice();
			exposed.push({
				start: a,
				end: b,
				stride,
				cursor: a,
				before: new DataView(snapshot.buffer)
			});
		}
		const count = exposed.length;
		for (let i = 0; i < count && next < end; ++i) {
			const old = exposed[i];
			if (old.end <= next) continue;
			if (old.start > next) add(next, Math.min(end, old.start));
			next = Math.max(next, old.end);
		}
		if (next < end) add(next, end);
		if (count !== exposed.length) exposed.sort((a, b) => a.start - b.start);
		return bytes;
	}
	function checkExposed() {
		if (!exposed.length) return;
		const data = new DataView(memory());
		for (const slice of exposed) {
			const { start, end, stride, before } = slice;
			function check(address: number) {
				const bits = sampleBits(data, address, stride);
				const offset = address - start;
				const prior = sampleBits(before, offset, stride);
				const sample = pending.get(address);
				if (bits !== (sample?.bits ?? prior)) {
					pending.set(address, {
						address,
						bits,
						writer: 0,
						multiple: sample?.multiple ?? false,
						passive: true
					});
				}
			}
			const stop = Math.min(end, slice.cursor + 65536);
			if (slice.cursor !== start) check(start);
			for (let a = slice.cursor; a < stop; a += stride) check(a);
			if (stop !== end) check(end - stride);
			slice.cursor = stop === end ? start : stop;
		}
		// A reported store outside this stop's slice must also advance
		// the baseline. Otherwise an unreported restoration can look
		// unchanged by the time the cursor reaches that location.
		for (const { address, bits } of pending.values()) {
			let lo = 0,
				hi = exposed.length;
			while (lo < hi) {
				const mid = (lo + hi) >>> 1;
				if (exposed[mid].end <= address) lo = mid + 1;
				else hi = mid;
			}
			const slice = exposed[lo];
			if (!slice || slice.start > address) continue;
			const { before, stride } = slice,
				offset = address - slice.start;
			if (stride === 8) before.setBigUint64(offset, bits, true);
			else if (stride === 4) before.setUint32(offset, Number(bits), true);
			else if (stride === 2) before.setUint16(offset, Number(bits), true);
			else before.setUint8(offset, Number(bits));
		}
	}
	function checkDirty() {
		if (!ports.size) return;
		const data = new DataView(memory());
		for (const { start, end, dirty, live } of ports.values()) {
			if (!Atomics.exchange(live, 1, 0)) continue;
			const r = ranges[find(start)];
			for (let word = 0; word < dirty.length; ++word) {
				let mask = Atomics.exchange(dirty, word, 0);
				while (mask) {
					const bit = 31 - Math.clz32(mask);
					mask &= ~(1 << bit);
					const at = start + (word * 32 + bit) * 4096;
					for (
						let a = at - ((at - r.start) % r.stride);
						a < Math.min(at + 4096, end);
						a += r.stride
					) {
						const bits = sampleBits(data, a, r.stride);
						const prev = pending.get(a);
						if (bits !== prev?.bits)
							pending.set(a, {
								address: a,
								bits,
								writer: 0,
								multiple: prev?.multiple ?? false,
								passive: true
							});
					}
				}
			}
		}
	}
	function producer(writer: number) {
		return (address: number, bytes: Uint8Array) => {
			const target = checked(address, bytes.length);
			const operand =
				bytes.length <= 8
					? bytes.reduceRight((v, b) => (v << 8n) | BigInt(b), 0n)
					: undefined;
			const begin = queue ? tick(queue) : 0;
			copyBytes.call(target, bytes);
			record(
				address >>> 0,
				bytes.length,
				writer,
				operand,
				false,
				queue ? { begin, end: tick(queue), width: 0 } : undefined
			);
		};
	}
	const write = producer(2);
	function wrote(view: ArrayBufferView, byteOffset: number, byteLength: number) {
		if (
			!open ||
			!instance.current ||
			!ArrayBuffer.isView(view) ||
			view.buffer !== memory() ||
			!Number.isSafeInteger(byteOffset) ||
			!Number.isSafeInteger(byteLength) ||
			byteOffset < 0 ||
			byteLength <= 0 ||
			byteOffset + byteLength > view.byteLength
		)
			return;
		record(view.byteOffset + byteOffset, byteLength, 2);
	}
	function changed(address: number, length: number) {
		checked(address, length);
		record(address >>> 0, length, 2);
	}
	function deliverPages(observations: Uint32Array) {
		// Anonymous checkpoint and line samples omit the host's writer ID.
		// The native observer labels private-page and anonymous shared-line fallbacks.
		const mode = observePages?.mode;
		let source = 2 ** 42 + 8;
		if (mode === 'checkpoints') source = 2 ** 42;
		else if (mode === 'lines' || ('lineObserved' in observations && observations.lineObserved))
			source = 2 ** 52;
		else if (mode === 'words' && !('pageObserved' in observations && observations.pageObserved))
			source = 2 ** 52 + 8;
		if (observations.length % 4) throw new Error('Incomplete page observation');
		for (let i = 0; i < observations.length; i += 4) {
			const p = observations[i],
				size = observations[i + 1];
			if (!size) {
				missed += observations[i + 3];
				record(p, observations[i + 2], 2, undefined, false, undefined, source);
				continue;
			}
			const bits = BigInt(observations[i + 2]) | (BigInt(observations[i + 3]) << 32n);
			record(p, size, 2, bits, false, undefined, source);
		}
	}
	function endPages() {
		const finish = finishPages;
		if (!finish) return;
		finishPages = undefined;
		insidePages = false;
		const entries = finish();
		if (open) deliverPages(entries);
	}
	// JSPI resumes the guest after the finally handler drains the samples.
	// Synchronous adapters continue to work without a session or JSPI.
	function imports(original?: WebAssembly.Imports, asGuest = false) {
		if (!observePages || !original) return original;
		const capture = observePages;
		const jspi = asGuest && capture.begin ? getJspi() : undefined;
		// A host can return a native Promise from another JS realm. Bring
		// it into this realm before deciding whether to release the pages.
		function localPromise(value: unknown) {
			return capture.isPromise?.(value) ? Promise.resolve(value) : value;
		}
		function hostResult(raw: unknown) {
			const value = localPromise(raw);
			if (!(value instanceof Promise)) return value;
			if (asGuest && !jspi) {
				void value.catch(() => {});
				throw new Error('Asynchronous page observation requires WebAssembly JSPI');
			}
			return waitForRuntimeAssetOperation(value, signal);
		}
		function invoke(target: CallableFunction, receiver: unknown, args: unknown[]) {
			signal?.throwIfAborted();
			if (!ranges.length) return hostResult(Reflect.apply(target, receiver, args));
			if (insidePages) throw new Error('Nested host page observation');
			const wasm = instance.current!.exports.memory as WebAssembly.Memory;
			if (
				!capture.mode &&
				typeof SharedArrayBuffer !== 'undefined' &&
				wasm.buffer instanceof SharedArrayBuffer
			)
				throw new Error('Page observation requires private Wasm memory');
			const layout = new Float64Array(ranges.length * 3);
			for (const [i, r] of ranges.entries()) {
				layout[3 * i] = r.start;
				layout[3 * i + 1] = r.end;
				layout[3 * i + 2] = r.stride;
			}
			if (capture.begin) {
				finishPages =
					capture.mode === 'checkpoints'
						? capture.begin(wasm, layout, args.slice())
						: capture.begin(wasm, layout);
				insidePages = true;
				let deferred = false;
				try {
					const result = hostResult(Reflect.apply(target, receiver, args));
					if (!(result instanceof Promise)) return result;
					const completion = result.finally(endPages);
					deferred = true;
					return completion;
				} finally {
					if (!deferred) endPages();
				}
			}
			let result: unknown,
				exception: unknown,
				threw = false;
			let observations: Uint32Array;
			insidePages = true;
			try {
				observations = capture(wasm, layout, () => {
					try {
						result = Reflect.apply(target, receiver, args);
					} catch (error) {
						threw = true;
						exception = error;
					}
				});
			} finally {
				insidePages = false;
			}
			deliverPages(observations);
			if (threw) throw exception;
			result = localPromise(result);
			if (result instanceof Promise) {
				void result.catch(() => {});
				throw new Error('This page observer requires a synchronous import');
			}
			return result;
		}
		const wrapped: WebAssembly.Imports = Object.create(null);
		for (const [module, fields] of Object.entries(original)) {
			const members: WebAssembly.ModuleImports = Object.create(null);
			for (const [key, value] of Object.entries(fields)) {
				if (typeof value !== 'function') members[key] = value;
				else {
					const fn = new Proxy(value, { apply: invoke });
					members[key] = jspi ? new jspi.Suspending((...args) => fn(...args)) : fn;
				}
			}
			wrapped[module] = members;
		}
		return wrapped;
	}
	const detach = watchNative ? observeNativeMethods(wrote) : undefined;
	return {
		imports,
		writes,
		write,
		host: {
			buffer: () => {
				if (!observePages) bufferExposed = true;
				return memory();
			},
			view,
			track,
			rawView,
			wrote,
			changed,
			worker,
			writer: () => producer(++sourceId)
		},
		close() {
			if (!open) return;
			open = false;
			detach?.();
			ranges.length = 0;
			pending.clear();
			delivery = [];
			exposed = [];
			for (const port of ports.values()) Atomics.store(port.live, 0, 0);
			ports.clear();
			queue = undefined;
			log = [];
			frozen = [];
			endPages();
		}
	};
}
