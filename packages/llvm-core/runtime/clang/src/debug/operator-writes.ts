import type { BrowserClangArtifact } from '../types.js';

// WABT decodes the linked module, including library objects. In its flat
// instruction listing a store consumes the destination and value on the
// stack. A typed helper consumes exactly those same operands once, reports
// the effective byte range while armed, and executes the original instruction.
export async function observeLinkedWrites(artifact: BrowserClangArtifact) {
	const bytes = Uint8Array.from(
		artifact.bytes instanceof Uint8Array ? artifact.bytes : new Uint8Array(artifact.bytes)
	);
	const module = artifact.wasm ?? (await WebAssembly.compile(bytes));
	const imports = WebAssembly.Module.imports(module).filter((i) => i.kind === 'function');
	const hook = imports.findIndex((i) => i.module === 'wasm_idle_step' && i.name === 'writes');
	if (hook < 0) return artifact;
	const wabt = await (await import('wabt')).default();
	const binary = wabt.readWasm(bytes, { readDebugNames: false });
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
	// Only match complete instructions emitted by WABT. The original offset
	// stays on the store so that out-of-bounds accesses still trap normally.
	const instructions =
		/^( +)((?:(i32|i64|f32|f64|v128)\.store(8|16|32)?(?: offset=(\d+))?(?: align=\d+)?|memory\.(?:copy|fill|init \d+)))(?=\)*$)/gmu;
	const body = listing.replace(
		instructions,
		(_all, indent: string, op: string, type: string, bits: string, offset: string) => {
			let name = helpers.get(op);
			if (!name) {
				name = '$__wi_write_' + helpers.size;
				helpers.set(op, name);
				const params = type ? 'i32 ' + type : 'i32 i32 i32';
				const length = type
					? 'i32.const ' + Number(bits ?? type.slice(1)) / 8
					: 'local.get 2';
				extra +=
					'(func ' +
					name +
					' (param ' +
					params +
					')\n' +
					'global.get $__wi_watching if i32.const 0 local.get 0 i32.const ' +
					(offset ?? 0) +
					' i32.add ' +
					length +
					' call ' +
					hook +
					' drop end\n' +
					'local.get 0 local.get 1 ' +
					(type ? '' : 'local.get 2 ') +
					op +
					')\n';
			}
			return indent + 'call ' + name;
		}
	);
	const instrumented = wabt.parseWat('operator.wat', body.slice(0, -1) + '\n' + extra + ')');
	try {
		instrumented.resolveNames();
		instrumented.validate();
		const patched = Uint8Array.from(instrumented.toBinary({}).buffer);
		return { ...artifact, bytes: patched, wasm: undefined };
	} finally {
		instrumented.destroy();
	}
}

// Only escaped live intervals are registered. Keep them between calls so
// stores from callbacks and asynchronous imports survive until the next step.
export function writeJournal(instance: { current: WebAssembly.Instance | null }) {
	const ranges: [number, number][] = [];
	const dirty = new Map<number, number>();
	let spans: [number, number][] = [];
	let open = true;

	function find(p: number) {
		let lo = 0,
			hi = ranges.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (ranges[mid][1] <= p) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	}
	function record(p: number, n: number) {
		if (!n) return;
		for (let i = find(p); i < ranges.length && ranges[i][0] < p + n; i++) {
			const first = Math.max(p, ranges[i][0]),
				end = Math.min(p + n, ranges[i][1]);
			dirty.set(first, Math.max(dirty.get(first) ?? 0, end));
		}
	}
	function writes(op: number, a: number, b: number) {
		const p = a >>> 0,
			n = b >>> 0;
		if (op === 0) record(p, n);
		else if (op === 2) {
			const index = find(p);
			const prior = ranges[index];
			if (prior?.[0] === p) {
				if (p + n < prior[1]) {
					for (const [start, end] of dirty) {
						if (start < p || start >= prior[1]) continue;
						if (start >= p + n) dirty.delete(start);
						else if (end > p + n) dirty.set(start, p + n);
					}
				}
				if (n) prior[1] = p + n;
				else ranges.splice(index, 1);
			} else if (n) ranges.splice(index, 0, [p, p + n]);
			const gate = instance.current!.exports.__wi_watching as WebAssembly.Global;
			gate.value = Number(ranges.length > 0);
		} else if (op === 3) {
			spans = [...dirty];
			dirty.clear();
		} else if (op === 4) return spans.at(-1)?.[0] ?? 0;
		else if (op === 5) {
			const [first, end] = spans.pop()!;
			return end - first;
		}
		return 0;
	}
	// Keep the host write and notification together. Reacquire memory after
	// possible memory.grow, and reject stale callbacks or abandoned runs.
	function write(address: number, bytes: Uint8Array) {
		const p = address >>> 0;
		const range = ranges[find(p)];
		if (!open || !instance.current || !range || p < range[0] || p + bytes.length > range[1])
			throw new RangeError('Host write outside a live operator buffer');
		const memory = instance.current.exports.memory as WebAssembly.Memory;
		new Uint8Array(memory.buffer, p, bytes.length).set(bytes);
		record(p, bytes.length);
	}
	return {
		writes,
		write,
		close() {
			open = false;
			ranges.length = 0;
			dirty.clear();
		}
	};
}
