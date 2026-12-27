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
				extra += `(func ${name} (param ${params}) ${returns ? '(result ' + type + ')' : ''}
                  ${operands} ${op}
                  global.get $__wi_watching if
                    i32.const ${read ? 1 : 0} local.get 0 i32.const ${offset ?? 0} i32.add
                    ${length} call ${hook} drop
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
type Sample = { address: number; bits: bigint; writer: number; multiple: boolean };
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
export function writeJournal(instance: { current: WebAssembly.Instance | null }) {
	const ranges: Interval[] = [];
	let pending = new Map<number, Sample>();
	let delivery: Sample[] = [];
	let open = true;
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
				for (const address of pending.keys())
					if (address >= p + n && address < prior.end) pending.delete(address);
			}
			if (n) prior.end = p + n;
			else ranges.splice(index, 1);
		} else if (n) ranges.splice(index, 0, { start: p, end: p + n, stride });
		const gate = instance.current!.exports.__wi_watching as WebAssembly.Global;
		gate.value = Number(ranges.length > 0);
	}
	function record(p: number, n: number, writer: number) {
		if (!n || !ranges.length) return;
		const first = find(p);
		if (!ranges[first] || ranges[first].start >= p + n) return;
		const data = new DataView(memory());
		for (let i = first; i < ranges.length && ranges[i].start < p + n; i++) {
			const { start, end, stride } = ranges[i];
			const at = p <= start ? start : p - ((p - start) % stride);
			for (let address = at; address < Math.min(p + n, end); address += stride) {
				const bits = sampleBits(data, address, stride);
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
		if (op === 0 || op === 1) record(p, n, op === 0 ? 1 : 0);
		else if (op > 16 && op <= 24) resize(p, n, op - 16);
		else if (op === 3) {
			delivery = [...pending.values()];
			pending = new Map();
		} else if (op === 4) return delivery.at(-1)?.address ?? 0;
		else if (op === 5) {
			const sample = delivery.pop()!;
			new DataView(memory()).setBigUint64(p, sample.bits, true);
			return (sample.writer ? 0 : 1) | (sample.multiple ? 2 : 0);
		}
		return 0;
	}
	function view(address: number, length: number) {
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
	function write(address: number, bytes: Uint8Array) {
		view(address, bytes.length).set(bytes);
		record(address >>> 0, bytes.length, 2);
	}
	function changed(address: number, length: number) {
		view(address, length);
		record(address >>> 0, length, 2);
	}
	return {
		writes,
		write,
		host: { view, changed },
		close() {
			open = false;
			ranges.length = 0;
			pending.clear();
			delivery = [];
		}
	};
}
