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
	const wabt = await (await import('wabt')).default();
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
				// Validate address overflow and atomic alignment before taking
				// the gate. A trapping instruction has no matching post hook.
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
};
type Occurrence = { address: number; bits: bigint; source: number };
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
// Serialise only the participating scalar instructions. Nothing else can
// run in this critical section except the instruction and its journal hooks.
// A terminated peer must fail the run instead of hanging the debugger.
function acquire(queue: Int32Array<SharedArrayBuffer>) {
	if (Atomics.compareExchange(queue, 1, 0, 1) === 0) return;
	const deadline = Date.now() + 5000;
	// Workers may park. A window cannot block with Atomics.wait.
	const canWait = typeof document === 'undefined';
	do {
		if (Date.now() >= deadline) throw new Error('Worker stopped during an ordered store');
		if (canWait) Atomics.wait(queue, 1, 1, 10);
	} while (Atomics.compareExchange(queue, 1, 0, 1) !== 0);
}
function release(queue: Int32Array<SharedArrayBuffer>) {
	Atomics.store(queue, 1, 0);
	Atomics.notify(queue, 1, 1);
}
export type OperatorWritePort = {
	writer: number;
	start: number;
	end: number;
	queue: Int32Array<SharedArrayBuffer>;
	live: Int32Array<SharedArrayBuffer>;
	dirty: Int32Array<SharedArrayBuffer>;
};
export function createOperatorWorkerObserver(port: OperatorWritePort) {
	const { queue, live, start, end, writer, dirty } = port;
	let low = 0,
		held = false;
	return (op: number, address: number, bits: number) => {
		const p = address >>> 0;
		if (op === 12) {
			if (held) release(queue);
			held = false;
			return 0;
		}
		if (!Atomics.load(live, 0)) return 0;
		if (op === 10 || op === 11) {
			if (p >= start && p + bits <= end && (op !== 11 || p % bits === 0)) {
				acquire(queue);
				held = true;
			}
			return 0;
		}
		if (op === 38) {
			low = bits;
			return 0;
		}
		if (op !== 0 && op !== 33 && op !== 34 && op !== 36 && op !== 40) return 0;
		const width = op === 0 ? bits >>> 0 : op - 32;
		if (!width || p + width <= start || p >= end) return 0;
		if (held && op !== 0) {
			const index = Atomics.add(queue, 0, 1) >>> 0;
			const offset = 2 + index * 5;
			if (offset < queue.length) {
				queue[offset + 1] = p;
				queue[offset + 2] = width;
				queue[offset + 3] = width === 8 ? low : bits;
				queue[offset + 4] = width === 8 ? bits : 0;
				Atomics.store(queue, offset, writer);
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

export function writeJournal(instance: { current: WebAssembly.Instance | null }) {
	const ranges: Interval[] = [];
	let pending = new Map<number, Sample>();
	let delivery: Sample[] = [];
	let open = true;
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
	let held = false;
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
		queue ??= new Int32Array(new SharedArrayBuffer((2 + 5 * historyLimit) * 4));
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
			const offset = 2 + next * 5;
			const writer = Atomics.load(queue, offset);
			if (!writer) break;
			++next;
			if (!ports.has(writer)) continue;
			const address = queue[offset + 1] >>> 0;
			const width = queue[offset + 2];
			const bits = BigInt(queue[offset + 3] >>> 0) | (BigInt(queue[offset + 4] >>> 0) << 32n);
			record(address, width, writer, bits, true, true);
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
		ordered = false
	) {
		if (!n || !ranges.length) return;
		const first = find(p);
		if (!ranges[first] || ranges[first].start >= p + n) return;
		if (queue && !fromWorker) drain();
		const data = new DataView(memory());
		for (let i = first; i < ranges.length && ranges[i].start < p + n; i++) {
			const { start, end, stride } = ranges[i];
			const at = p <= start ? start : p - ((p - start) % stride);
			for (let address = at; address < Math.min(p + n, end); address += stride) {
				const bits = sampleBits(data, address, stride);
				if (writer) {
					const exact = operand !== undefined && address === p && stride === n;
					if (recorded < historyLimit) {
						log.push({
							address,
							bits: exact ? BigInt.asUintN(8 * stride, operand) : bits,
							source: writer * 4 + 2 * Number(ordered && exact) + Number(exact)
						});
						recorded++;
					} else missed++;
				}
				const prev = pending.get(address);
				if (prev) {
					if (writer && prev.writer && prev.writer !== writer) prev.multiple = true;
					if (writer) prev.writer = writer;
					prev.bits = bits;
				} else pending.set(address, { address, bits, writer, multiple: false });
			}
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
				acquire(queue);
				held = true;
			}
		} else if (op === 12) {
			if (held && queue) release(queue);
			held = false;
		} else if (op === 38) low = n;
		else if (op === 40)
			record(p, 8, 1, (BigInt(n) << 32n) | BigInt(low), false, !queue || held);
		else if (op === 33 || op === 34 || op === 36)
			record(p, op - 32, 1, BigInt(n), false, !queue || held);
		else if (op === 0 || op === 1) record(p, n, op === 0 ? 1 : 0);
		else if (op > 16 && op <= 24) resize(p, n, op - 16);
		else if (op === 3) {
			if (queue) acquire(queue);
			try {
				drain();
				checkDirty();
				checkExposed();
			} finally {
				if (queue) release(queue);
			}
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
	// A raw typed array can be handed directly to a browser API. It has
	// no mutation callbacks. Keep disjoint snapshots only for the exposed
	// bytes, aligned outwards to the containing values. Visit a bounded
	// slice per stop, and always check the first and last exposed values.
	function view(address: number, length: number) {
		const bytes = checked(address, length),
			p = address >>> 0;
		if (!length) return bytes;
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
			if (queue) acquire(queue);
			try {
				const operand =
					bytes.length <= 8
						? bytes.reduceRight((v, b) => (v << 8n) | BigInt(b), 0n)
						: undefined;
				target.set(bytes);
				record(address >>> 0, bytes.length, writer, operand, false, true);
			} finally {
				if (queue) release(queue);
			}
		};
	}
	const write = producer(2);
	function changed(address: number, length: number) {
		checked(address, length);
		record(address >>> 0, length, 2);
	}
	return {
		writes,
		write,
		host: { view, changed, worker, writer: () => producer(++sourceId) },
		close() {
			open = false;
			ranges.length = 0;
			pending.clear();
			delivery = [];
			exposed = [];
			for (const port of ports.values()) Atomics.store(port.live, 0, 0);
			ports.clear();
			queue = undefined;
			log = [];
			frozen = [];
		}
	};
}
