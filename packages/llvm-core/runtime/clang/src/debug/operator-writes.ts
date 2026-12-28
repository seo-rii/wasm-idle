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
				const mask = bits
					? ' ' + type + '.const ' + (2 ** Number(bits) - 1) + ' ' + type + '.and'
					: '';
				extra += `(func ${name} (param ${params}) ${returns ? '(result ' + type + ')' : ''}
                  ${rmw ? '(local $old ' + type + ')' : ''}
                  ${operands} ${op} ${rmw ? 'local.tee $old' : ''}
                  global.get $__wi_watching if
                    ${compare ? 'local.get $old local.get 1' + mask + ' ' + type + '.eq if' : ''}
                    ${publish}
                    ${compare ? 'end' : ''}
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
// Clone the port into a worker alongside the shared Wasm memory. One
// queue per recording gives all producers a common reservation order.
// A worker publishes its ID last, so a paused worker cannot expose half
// a value or make the recording thread spin at a step boundary.
export type OperatorWritePort = {
	writer: number;
	start: number;
	end: number;
	queue: Int32Array<SharedArrayBuffer>;
	live: Int32Array<SharedArrayBuffer>;
};
export function createOperatorWorkerObserver(port: OperatorWritePort) {
	const { queue, live, start, end, writer } = port;
	let low = 0;
	return (op: number, address: number, bits: number) => {
		const p = address >>> 0;
		if (p < start || p >= end || !Atomics.load(live, 0)) return 0;
		if (op === 38) {
			low = bits;
			return 0;
		}
		if (op !== 33 && op !== 34 && op !== 36 && op !== 40) return 0;
		const width = op - 32;
		if (p + width > end) return 0;
		const index = Atomics.add(queue, 0, 1) >>> 0;
		const offset = 1 + index * 5;
		if (offset >= queue.length) return 0;
		queue[offset + 1] = p;
		queue[offset + 2] = width;
		queue[offset + 3] = width === 8 ? low : bits;
		queue[offset + 4] = width === 8 ? bits : 0;
		Atomics.store(queue, offset, writer);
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
	const exposed = new Map<number, { stride: number; bits: bigint }>();
	let sourceId = 2,
		low = 0;
	let queue: Int32Array<SharedArrayBuffer> | undefined;
	const ports = new Map<number, OperatorWritePort>();
	let next = 0,
		overflow = 0;
	function worker(address: number, length: number): OperatorWritePort {
		if (typeof SharedArrayBuffer === 'undefined' || !(memory() instanceof SharedArrayBuffer))
			throw new Error('A worker observer requires shared Wasm memory');
		if (!Number.isSafeInteger(length) || length <= 0 || length > 4096)
			throw new RangeError('Worker observation window must be 1 to 4096 bytes');
		view(address, length);
		queue ??= new Int32Array(new SharedArrayBuffer((1 + 5 * historyLimit) * 4));
		const live = new Int32Array(new SharedArrayBuffer(4));
		live[0] = 1;
		const start = address >>> 0;
		const port = { writer: ++sourceId, start, end: start + length, queue, live };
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
			const offset = 1 + next * 5;
			const writer = Atomics.load(queue, offset);
			if (!writer) break;
			++next;
			if (!ports.has(writer)) continue;
			const address = queue[offset + 1] >>> 0;
			const width = queue[offset + 2];
			const bits = BigInt(queue[offset + 3] >>> 0) | (BigInt(queue[offset + 4] >>> 0) << 32n);
			record(address, width, writer, bits, true);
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
				for (const address of exposed.keys()) if (retired(address)) exposed.delete(address);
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
	function record(p: number, n: number, writer: number, operand?: bigint, fromWorker = false) {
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
							source: writer * 2 + Number(exact)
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
		if (op === 38) low = n;
		else if (op === 40) record(p, 8, 1, (BigInt(n) << 32n) | BigInt(low));
		else if (op === 33 || op === 34 || op === 36) record(p, op - 32, 1, BigInt(n));
		else if (op === 0 || op === 1) record(p, n, op === 0 ? 1 : 0);
		else if (op > 16 && op <= 24) resize(p, n, op - 16);
		else if (op === 3) {
			drain();
			if (exposed.size) {
				const data = new DataView(memory());
				for (const [address, cell] of exposed) {
					const bits = sampleBits(data, address, cell.stride);
					const sample = pending.get(address);
					if (bits !== (sample?.bits ?? cell.bits)) {
						pending.set(address, {
							address,
							bits,
							writer: 0,
							multiple: sample?.multiple ?? false,
							passive: true
						});
					}
					cell.bits = bits;
				}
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
	function view(address: number, length: number) {
		const bytes = checked(address, length),
			p = address >>> 0;
		const range = ranges[find(p)];
		// Raw host views can outlive the call. Only inspect their explicit
		// window, never the rest of the backing buffer.
		if (length && length <= 4096) {
			const data = new DataView(memory());
			const { start, stride } = range;
			for (let a = p - ((p - start) % stride); a < p + length; a += stride) {
				if (!exposed.has(a)) exposed.set(a, { stride, bits: sampleBits(data, a, stride) });
			}
		}
		return bytes;
	}
	function producer(writer: number) {
		return (address: number, bytes: Uint8Array) => {
			checked(address, bytes.length).set(bytes);
			const operand =
				bytes.length <= 8
					? bytes.reduceRight((v, b) => (v << 8n) | BigInt(b), 0n)
					: undefined;
			record(address >>> 0, bytes.length, writer, operand);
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
			exposed.clear();
			for (const port of ports.values()) Atomics.store(port.live, 0, 0);
			ports.clear();
			queue = undefined;
			log = [];
			frozen = [];
		}
	};
}
